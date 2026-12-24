//! Sell path orchestration: `_evaluateSellPath`, confirmation window driver,
//! `_reconfirmAndSell`, `_emitSellSignal`, hard-exit emitters, card sizing,
//! exit-kind / cum-loss / round-lock side effects
//! (abstract-engine-mechanisms.md §6.1–§6.6).

use richer_analysis::engine_contract::stall_trigger_context;
use richer_core::js::js_number_to_string;
use richer_core::sell_debounce::{
    resolve_sell_leg_debounce, sell_debounce_bypass_trace, sell_debounce_fire_trace, FireInfo,
    FireTrace,
};
use richer_core::sell_confirm_debouncer::{SellConfirmFireEvent, SellLegOpts};
use richer_core::timer::FiredTimer;
use richer_fa::types::SlamHit;
use richer_strategy::js_value::FactorResults;
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::Strategy;
use serde_json::{Map, Value};

use crate::entities::TradeSignal;
use crate::js_format::js_to_fixed;
use crate::r#abstract::hard_exit::{
    burst_cooldown_strategy, cheat_exit_strategy, classify_exit_kind, external_trailing_exit_strategy,
    first_block_exit_strategy, graduation_sell_strategy, is_stall_sell_leg, no_buy_exit_strategy,
    post_fill_rt_wave_exit_strategy, post_fill_wash_exit_strategy, slam_no_cover_exit_strategy,
    stop_loss_price_strategy, stop_loss_time_strategy,
};
use crate::r#abstract::lifecycle::{
    build_factor_values_for_time_series, factor_map_to_jsval, jsval_to_json, pool_token_to_jsval,
    AbstractEngine,
};
use crate::r#abstract::premise::revert_premise_round;
use crate::r#abstract::sell_gate_wrapper::{sell_debounce_type_key, SellGateWrapper};
use crate::r#abstract::signals::{CardTrade, EngineSignal, TradeOutcome};
use crate::token_pool::PoolToken;

// ───────────────────────────── small helpers ─────────────────────────────

pub fn jsval_number(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn js_factors_number(factors: &JsVal, key: &str) -> Option<f64> {
    jsval_number(&factors.prop(key))
}

fn factors_current_price(factors: &JsVal) -> f64 {
    match factors.prop("currentPrice") {
        JsVal::Number(n) if n.is_finite() && n != 0.0 => n,
        _ => 0.0,
    }
}

fn js_fmt_prop(factors: &JsVal, key: &str) -> String {
    match factors.prop(key) {
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        JsVal::Number(n) => js_number_to_string(n),
        JsVal::String(s) => s,
        JsVal::Bool(b) => b.to_string(),
        _ => "[object Object]".to_string(),
    }
}

fn js_truthy_number(v: f64) -> bool {
    v != 0.0 && !v.is_nan()
}

/// `factorResults` (JsVal) → `FactorResults` for strategy evaluation.
pub fn factor_results_from_jsval(factors: &JsVal) -> FactorResults {
    FactorResults::from_js_value(&factors.to_js_value())
}

/// `Strategy` loaded object → JsVal view (fixture encoding keeps all fields).
pub fn strategy_jsval(strategy: &Strategy) -> JsVal {
    JsVal::from_json_value(&strategy.to_fixture_json())
}

fn strategy_id(leg: &JsVal) -> Option<String> {
    match leg.prop("id") {
        JsVal::String(s) => Some(s),
        _ => None,
    }
}

fn strategy_name(leg: &JsVal) -> String {
    match leg.prop("name") {
        JsVal::String(s) => s,
        _ => String::new(),
    }
}

fn token_symbol_or_prefix(token: &PoolToken) -> String {
    match token.symbol.as_deref() {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => {
            let units: Vec<u16> = token.token.encode_utf16().take(10).collect();
            String::from_utf16_lossy(&units)
        }
    }
}

fn fire_trace_to_value(trace: &FireTrace) -> Value {
    serde_json::to_value(trace).unwrap_or(Value::Null)
}

impl AbstractEngine {
    // ── factor sell filter wrapper (§6.1) ──

    pub fn factor_sell_filter_evaluate(
        &mut self,
        token: &PoolToken,
        strategy: &JsVal,
        factors: &JsVal,
        now_ts: f64,
    ) -> JsVal {
        let token_js = pool_token_to_jsval(token);
        let active = self.point_types.sell_active_jsval();
        let policy = self.point_types.sell_policy_jsval();
        let cfg_present = self.sell_gate_wrapper.cfg_present();
        let detection = matches!(strategy.prop("sellKind"), JsVal::String(ref s) if s == "detection");
        if !cfg_present && !detection {
            return JsVal::object_pairs([
                ("blocked", JsVal::Bool(false)),
                ("rule", JsVal::Null),
                ("info", JsVal::Null),
            ]);
        }
        let outcome = self.sell_gate_wrapper.evaluate(
            Some(&active),
            Some(&policy),
            &token_js,
            strategy,
            factors,
            now_ts,
            &self.experiment_id,
        );
        for l in &outcome.logs {
            self.log_info("SellEval", l);
        }
        if let Some(persisted) = &outcome.persisted {
            let exp_js = JsVal::String(self.experiment_id.clone());
            let now_js = JsVal::Number(now_ts);
            let fallback = self.now_ms();
            let shape = SellGateWrapper::blocked_signal_shape(
                &exp_js,
                &token_js,
                strategy,
                factors,
                &outcome.result,
                &now_js,
                fallback,
            );
            let mut meta = Map::new();
            for (k, v) in &shape.metadata {
                if matches!(v, JsVal::Undefined) {
                    continue;
                }
                meta.insert(k.clone(), jsval_to_json(&v));
            }
            let mut row = Map::new();
            row.insert(
                "experimentId".into(),
                jsval_to_json(&shape.experiment_id),
            );
            row.insert("tokenAddress".into(), jsval_to_json(&shape.token_address));
            row.insert("tokenSymbol".into(), jsval_to_json(&shape.token_symbol));
            row.insert("chain".into(), Value::String("bsc".into()));
            row.insert("signalType".into(), Value::String("SELL".into()));
            row.insert("action".into(), Value::String("sell".into()));
            row.insert("confidence".into(), Value::from(0));
            row.insert("reason".into(), Value::String(shape.reason.clone()));
            row.insert("metadata".into(), Value::Object(meta));
            row.insert("executed".into(), Value::Bool(false));
            row.insert("createdAt".into(), serde_json::json!(shape.created_at_ms));
            let sig = match TradeSignal::from_js(
                &Value::Object(row),
                &*self.ports.ids,
                &*self.ports.clock,
            ) {
                Ok(s) => s,
                Err(e) => {
                    let sym = token.symbol.clone().unwrap_or_default();
                    let msg = format!("因子卖出过滤拦截行构造失败（已吞） | {sym} {e}");
                    self.log_warn("SellEval", &msg);
                    return outcome.result;
                }
            };
            if let Err(e) = self.save_signal_once(&sig) {
                let sym = token.symbol.clone().unwrap_or_default();
                let msg = format!("因子卖出过滤拦截行落库失败（已吞） | {sym} {e}");
                self.log_warn("SellEval", &msg);
            }
            let _ = persisted;
        }
        outcome.result
    }

    fn fsf_blocked(res: &JsVal) -> bool {
        matches!(res.prop("blocked"), JsVal::Bool(true))
    }

    fn fsf_rule(res: &JsVal) -> String {
        match res.prop("rule") {
            JsVal::String(s) => s,
            _ => String::new(),
        }
    }

    // ── sell leg cooldown ──

    pub fn start_sell_leg_cooldown(&mut self, token: &PoolToken, leg: &JsVal, now_ms: f64) {
        let cd = leg.prop("cooldownSec");
        if matches!(cd, JsVal::Null | JsVal::Undefined) {
            return;
        }
        // `cooldownSec != null` → touch (even for non-number values JS passes through).
        if let Some(id) = strategy_id(leg) {
            self.token_pool.touch_strategy_cooldown(
                &token.token,
                Some(&token.chain),
                &id,
                Some(now_ms),
                &*self.ports.clock,
            );
        }
    }

    // ── `_evaluateSellPath` (−§6.2) ──

    pub fn evaluate_sell_path(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        tick: Option<&Value>,
    ) -> TradeOutcome {
        if self.manual_sell_locks.contains(token_address) {
            return TradeOutcome::fail("手动卖出锁定中（停止卖出）");
        }
        let token = match self.get_token(token_address).cloned() {
            Some(t) if t.status == "bought" => t,
            _ => return TradeOutcome::fail("非持有状态"),
        };
        if self.selling_tokens.contains(token_address) {
            return TradeOutcome::fail("卖出执行中");
        }
        if self.is_live() && self.external_managed_tokens.contains(&token_address.to_lowercase()) {
            return TradeOutcome::fail("外盘回撤策略接管中（原自动卖腿抑制）");
        }
        let now = self.now_ms();
        let token_js = pool_token_to_jsval(&token);
        let factor_results = factor_results_from_jsval(factors);
        let eval = self.strategy_engine.evaluate(
            &factor_results,
            now,
            Some(&token_js),
            Some("sell"),
            None,
        );
        let strategy = match eval {
            Ok(Some(s)) => s.clone(),
            Ok(None) => {
                self.clear_sell_confirm(token_address);
                return TradeOutcome::fail("无触发卖出策略");
            }
            Err(e) => {
                let msg = format!("卖出策略评估失败: {}", e.message());
                self.log_error("SellEval", &msg);
                return TradeOutcome::fail(msg);
            }
        };
        let leg_js = strategy_jsval(&strategy);
        let fsf = self.factor_sell_filter_evaluate(&token, &leg_js, factors, now);
        if Self::fsf_blocked(&fsf) {
            self.clear_sell_confirm(token_address);
            self.start_sell_leg_cooldown(&token, &leg_js, now);
            return TradeOutcome::fail(format!("因子卖出过滤拦截（{}）", Self::fsf_rule(&fsf)));
        }
        let active = self.point_types.sell_active_jsval();
        let type_key = sell_debounce_type_key(
            Some(factors),
            Some(&fsf),
            Some(&leg_js),
            Some(&active),
        );
        let leg_value = strategy.to_fixture_json();
        let sd = match resolve_sell_leg_debounce(Some(&leg_value), type_key.as_deref()) {
            Ok(sd) => sd,
            Err(e) => {
                let msg = format!("卖出腿去抖配置非法: {}", e);
                self.log_error("SellEval", &msg);
                return TradeOutcome::fail(msg);
            }
        };
        if sd.immediate {
            self.clear_sell_confirm(token_address);
            let trace = sell_debounce_bypass_trace();
            let trace_val = serde_json::json!({"mode": trace.mode});
            return self.emit_sell_signal(
                &token,
                &leg_js,
                factors,
                tick,
                Some(&fsf),
                Some(trace_val),
            );
        }
        let params = match &sd.params {
            Some(p) => p,
            None => return TradeOutcome::fail("卖出确认去抖中"),
        };
        let opts = SellLegOpts::from_f64s(
            Some(params.debounce_ms),
            Some(params.min_ticks),
            Some(params.max_wait_ms),
            type_key.as_deref(),
        );
        let events = self.sell_confirm_debouncer.touch_real(
            &mut *self.ports.timer,
            token_address,
            tick,
            Some(&opts),
            now,
        );
        for ev in events {
            self.handle_sell_confirm_fire(ev);
        }
        TradeOutcome::fail("卖出确认去抖中")
    }

    fn clear_sell_confirm(&mut self, token_address: &str) {
        self.sell_confirm_debouncer
            .clear_with_scheduler(&mut *self.ports.timer, token_address);
    }

    fn handle_sell_confirm_fire(&mut self, ev: SellConfirmFireEvent) {
        let info = ev.info.clone();
        let fire_ts = ev.fire_ts.to_number();
        let tick = ev.tick.clone();
        self.on_sell_debounce_fire(&ev.token, tick.as_ref(), fire_ts, info);
    }

    /// Sell-confirm debounce timer callback (real mode).
    pub fn on_sell_confirm_timer(&mut self, fired: &FiredTimer) {
        let ev = self
            .sell_confirm_debouncer
            .on_timer_fired(&mut *self.ports.timer, fired);
        if let Some(ev) = ev {
            self.handle_sell_confirm_fire(ev);
        }
    }

    /// `_onSellDebounceFire(tokenAddress, tick, fireTs, info)`.
    pub fn on_sell_debounce_fire(
        &mut self,
        token_address: &str,
        _tick: Option<&Value>,
        _fire_ts: f64,
        info: Option<FireInfo>,
    ) {
        let now = self.now_ms();
        let factors = match self.build_factors_jsval(token_address, now) {
            Some(f) => f,
            None => return,
        };
        let token = match self.get_token(token_address).cloned() {
            Some(t) if t.status == "bought" => t,
            _ => return,
        };
        if self.buying_tokens.contains(token_address) {
            return;
        }
        let _ = self.reconfirm_and_sell(&token, &factors, info);
    }

    /// `_reconfirmAndSell(token, factors, fireInfo)`.
    pub fn reconfirm_and_sell(
        &mut self,
        token: &PoolToken,
        factors: &JsVal,
        fire_info: Option<FireInfo>,
    ) -> TradeOutcome {
        let addr = token.token.clone();
        if self.selling_tokens.contains(&addr) {
            return TradeOutcome::fail("卖出执行中");
        }
        if self.is_live() && self.external_managed_tokens.contains(&addr.to_lowercase()) {
            return TradeOutcome::fail("外盘回撤策略接管中（原自动卖腿抑制）");
        }
        let now = self.now_ms();
        let token_js = pool_token_to_jsval(token);
        let factor_results = factor_results_from_jsval(factors);
        let eval = self.strategy_engine.evaluate(
            &factor_results,
            now,
            Some(&token_js),
            Some("sell"),
            None,
        );
        let strategy = match eval {
            Ok(Some(s)) => s.clone(),
            Ok(None) => return TradeOutcome::fail("条件恢复，不卖"),
            Err(e) => {
                let msg = format!("卖出策略评估失败: {}", e.message());
                self.log_error("SellEval", &msg);
                return TradeOutcome::fail(msg);
            }
        };
        let leg_js = strategy_jsval(&strategy);
        let fsf = self.factor_sell_filter_evaluate(token, &leg_js, factors, now);
        if Self::fsf_blocked(&fsf) {
            self.start_sell_leg_cooldown(token, &leg_js, now);
            return TradeOutcome::fail(format!("因子卖出过滤拦截（{}）", Self::fsf_rule(&fsf)));
        }
        let trace = fire_info
            .as_ref()
            .map(|info| fire_trace_to_value(&sell_debounce_fire_trace(info, now)));
        self.emit_sell_signal(token, &leg_js, factors, None, Some(&fsf), trace)
    }

    // ── `_emitSellSignal` (§6.4) ──

    pub fn emit_sell_signal(
        &mut self,
        token: &PoolToken,
        strategy: &JsVal,
        factors: &JsVal,
        _tick: Option<&Value>,
        sell_gate: Option<&JsVal>,
        debounce: Option<Value>,
    ) -> TradeOutcome {
        let addr = token.token.clone();
        if self.selling_tokens.contains(&addr) {
            return TradeOutcome::fail("卖出执行中");
        }
        let tag = "SellEval";
        if self.manual_sell_locks.contains(&addr) {
            let msg = format!(
                "🔒 停止卖出拦截（自动卖出被阻断）| {} {}",
                token_symbol_or_prefix(token),
                addr
            );
            self.log_warn("ManualSellLock", &msg);
            return TradeOutcome::fail("手动卖出锁定中（停止卖出）");
        }
        let is_external_leg = strategy_id(strategy).as_deref() == Some("externalTrailingExit");
        if self.is_live()
            && self.external_managed_tokens.contains(&addr.to_lowercase())
            && !is_external_leg
        {
            return TradeOutcome::fail("外盘回撤策略接管中（原自动卖腿抑制）");
        }
        let now = self.now_ms();
        if let Some(until) = self.sell_cooldown_until.get(&addr).copied() {
            if now < until {
                return TradeOutcome::fail("卖出冷却中");
            }
        }
        self.selling_tokens.insert(addr.clone());
        if self.is_live() {
            self.prefetch_live_nonce();
        }
        let outcome = self.emit_sell_signal_inner(token, strategy, factors, sell_gate, debounce, now);
        self.selling_tokens.shift_remove(&addr);
        if outcome.success {
            // no `signalId` here (process_signal owns the row); latency write is observation-only.
        }
        let _ = tag;
        outcome
    }

    fn emit_sell_signal_inner(
        &mut self,
        token: &PoolToken,
        strategy: &JsVal,
        factors: &JsVal,
        sell_gate: Option<&JsVal>,
        debounce: Option<Value>,
        now: f64,
    ) -> TradeOutcome {
        let tag = "SellEval";
        let sname = strategy_name(strategy);
        let sid = strategy_id(strategy);
        let tick_suffix = "";
        let msg = format!(
            "触发卖出策略: {}{} | profitPercent={}% holdDuration={}s drawdown={}%",
            sname,
            tick_suffix,
            js_fmt_prop(factors, "profitPercent"),
            js_fmt_prop(factors, "holdDuration"),
            js_fmt_prop(factors, "drawdownFromHighest")
        );
        self.log_info(tag, &msg);
        let latest_price = factors_current_price(factors);
        if !(latest_price > 0.0) {
            return TradeOutcome::fail("无有效价格");
        }
        // Spec §6.4 step 8: PM position has no `averagePurchasePrice` field in JS →
        // always falls back to `token.buyPrice`.
        let buy_price = token
            .buy_price
            .filter(|v| js_truthy_number(*v))
            .or_else(|| {
                // fallback path kept explicit: holding has no averagePurchasePrice in JS.
                None
            });
        // Card sizing
        let mut card_trade: Option<CardTrade> = None;
        let mut sell_pct = 1.0f64;
        let cards_raw = strategy.prop("cards");
        let cards_non_null = !matches!(cards_raw, JsVal::Null | JsVal::Undefined);
        if self.cards_enabled && cards_non_null {
            let token_cards = *self.token_cards.get(&token.token).unwrap_or(&0);
            if token_cards > 0 {
                let sold_n = match &cards_raw {
                    JsVal::String(s) if s == "all" => token_cards,
                    _ => {
                        let n = cards_raw.js_to_number();
                        if n.is_finite() { (n as i64).min(token_cards) } else { 0 }
                    }
                };
                sell_pct = if sold_n >= token_cards {
                    1.0
                } else {
                    sold_n as f64 / token_cards as f64
                };
                card_trade = Some(CardTrade {
                    cards: sold_n,
                    before: token_cards,
                    after: token_cards - sold_n,
                });
            }
        }
        let profit_percent = match (buy_price, latest_price) {
            (Some(bp), lp) if js_truthy_number(bp) && js_truthy_number(lp) => {
                Some((lp - bp) / bp * 100.0)
            }
            _ => None,
        };
        let hold_duration = token
            .buy_time
            .filter(|t| js_truthy_number(*t))
            .map(|t| (now - t) / 1000.0);
        let mut metadata = Map::new();
        if is_stall_sell_leg(Some(strategy)) {
            let ctx = stall_trigger_context(Some(factors), Some(strategy));
            metadata.insert(
                "stallClose".into(),
                ctx.map(|v| jsval_to_json(&v)).unwrap_or(Value::Null),
            );
        }
        if let Some(gate) = sell_gate {
            let gl = gate.prop("gateLayer");
            if gl.js_truthy() {
                let pt = gate.prop("pointType");
                if !pt.is_nullish() && !matches!(pt, JsVal::Undefined) {
                    metadata.insert("sellPointType".into(), jsval_to_json(&pt));
                }
                metadata.insert("sellGateLayer".into(), jsval_to_json(&gl));
            }
        }
        if let Some(db) = &debounce {
            metadata.insert("sellDebounce".into(), db.clone());
        }
        let emit_meta = strategy.prop("emitMetadata");
        if let JsVal::Object(entries) = emit_meta {
            for (k, v) in entries.iter() {
                metadata.insert(k.clone(), jsval_to_json(v));
            }
        }
        let factors_json = build_factor_values_for_time_series(factors);
        let mut factors_obj = Map::new();
        factors_obj.insert("trendFactors".into(), factors_json);
        let chain = if token.chain.is_empty() {
            "bsc".to_string()
        } else {
            token.chain.clone()
        };
        let signal = EngineSignal::new_sell(
            token.symbol.as_deref().unwrap_or(""),
            &token.token,
            &chain,
            latest_price,
            &sname,
            sid.as_deref(),
            Some(&sname),
            buy_price,
            profit_percent,
            hold_duration,
            sell_pct,
            card_trade,
            metadata,
            Value::Object(factors_obj),
            now,
        );
        let result = match self.process_signal(&signal, None) {
            Ok(r) => r,
            Err(e) => TradeOutcome::fail(e),
        };
        if result.success {
            if let Some(id) = sid.as_deref() {
                self.token_pool.record_strategy_execution(
                    &token.token,
                    Some(&chain),
                    id,
                    None,
                    &*self.ports.clock,
                );
            }
            self.clear_sell_confirm(&token.token);
            if crate::r#abstract::hard_exit::is_premise_fail_leg(strategy) {
                let enabled = self.premise_enabled;
                let sell_time = self.now_ms();
                let ok = revert_premise_round(
                    enabled,
                    &mut self.token_pool,
                    &mut *self.ports.fa,
                    &token.token,
                    Some(&chain),
                    sell_time,
                );
                if !ok && enabled {
                    let m = format!("前提离场后撤回回合失败 | {}", token.token);
                    self.log_warn("Premise", &m);
                }
            }
            let exit_kind = classify_exit_kind(strategy);
            self.ports
                .fa
                .mark_last_exit_kind(&token.token, exit_kind, Some(signal.timestamp_ms));
            if exit_kind == "stall" {
                let mut wz_hit = false;
                if let Some(gate) = sell_gate {
                    let gl = gate.prop("gateLayer");
                    if let JsVal::Array(rows) = gl.prop("rows") {
                        for r in rows.iter() {
                            if matches!(r.prop("id"), JsVal::String(ref s) if s == "weak_zhuang")
                                && matches!(r.prop("hit"), JsVal::Bool(true))
                            {
                                wz_hit = true;
                                break;
                            }
                        }
                    }
                }
                self.ports.fa.mark_last_exit_weak_zhuang(&token.token, wz_hit);
            }
            // cumulative loss lock accounting
            let pct_opt = profit_percent.or_else(|| {
                if let (Some(bp), lp) = (token.buy_price, latest_price) {
                    if bp > 0.0 && lp > 0.0 {
                        return Some((lp - bp) / bp * 100.0);
                    }
                }
                None
            });
            if let Some(pct0) = pct_opt {
                if pct0.is_finite() {
                    let pct = pct0 * signal.sell_percentage.unwrap_or(1.0);
                    let cum = self.cum_loss_totals.get(&token.token).copied().unwrap_or(0.0) + pct;
                    self.cum_loss_totals.insert(token.token.clone(), cum);
                    if let Some(lock) = self.cumulative_loss_lock_pct {
                        if cum <= lock {
                            let m = format!(
                                "[cumLossLock] {} 累计 {:.2}% <= 阈值 {}%，禁买",
                                token.token, cum, lock
                            );
                            self.log_info("SellEval", &m);
                        }
                    }
                }
            }
            let lock_after = matches!(strategy.prop("lockTokenAfterSell"), JsVal::Bool(true));
            if lock_after {
                self.token_locks.insert(token.token.clone());
                let m = format!("[stopLossLock] {} 卖后锁定禁止再买", token.token);
                self.log_info("SellEval", &m);
            }
            return TradeOutcome::ok();
        }
        TradeOutcome::fail(
            result
                .reason
                .or(result.message)
                .unwrap_or_else(|| "卖出执行失败".to_string()),
        )
    }

    // ── hard-exit emitters (§6.5) ──

    pub fn emit_first_block_exit_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        hit: Option<&richer_fa::types::FirstBlockExit>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat = first_block_exit_strategy().to_jsval();
        let wallet_desc = match hit {
            Some(h) => {
                let ws = factor_value_string(&h.wallet);
                let units: Vec<u16> = ws.encode_utf16().take(10).collect();
                String::from_utf16_lossy(&units)
            }
            None => "?".to_string(),
        };
        let msg = format!(
            "{} 触发{} | 钱包={} | profitPercent={}%",
            token_symbol_or_prefix(&token),
            strategy_name(&strat),
            wallet_desc,
            js_to_fixed(js_factors_number(factors, "profitPercent").unwrap_or(f64::NAN), 1)
        );
        self.log_info("FirstBlockExit", &msg);
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }

    pub fn emit_no_buy_exit_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        hit: Option<&crate::r#abstract::hard_exit::NoBuyExitHit>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat = no_buy_exit_strategy(hit, None, None).to_jsval();
        let msg = format!(
            "{} 触发{} | profitPercent={}%",
            token_symbol_or_prefix(&token),
            strategy_name(&strat),
            js_to_fixed(js_factors_number(factors, "profitPercent").unwrap_or(f64::NAN), 1)
        );
        self.log_info("NoBuyExit", &msg);
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }

    pub fn emit_slam_no_cover_exit_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        hit: Option<&SlamHit>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat = slam_no_cover_exit_strategy(hit).to_jsval();
        let msg = format!(
            "{} 触发{} | profitPercent={}%",
            token_symbol_or_prefix(&token),
            strategy_name(&strat),
            js_to_fixed(js_factors_number(factors, "profitPercent").unwrap_or(f64::NAN), 1)
        );
        self.log_info("SlamNoCoverExit", &msg);
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }

    pub fn emit_post_fill_wash_exit_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        hit: Option<&crate::r#abstract::hard_exit::PostFillWashExitHit>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat = post_fill_wash_exit_strategy(hit, None).to_jsval();
        let msg = format!(
            "{} 触发{} | profitPercent={}%",
            token_symbol_or_prefix(&token),
            strategy_name(&strat),
            js_to_fixed(js_factors_number(factors, "profitPercent").unwrap_or(f64::NAN), 1)
        );
        self.log_info("PostFillWashExit", &msg);
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }

    pub fn emit_post_fill_rt_wave_exit_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        hit: Option<&crate::r#abstract::hard_exit::PostFillRtWaveExitHit>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat = post_fill_rt_wave_exit_strategy(hit, None).to_jsval();
        let msg = format!(
            "{} 触发{} | profitPercent={}%",
            token_symbol_or_prefix(&token),
            strategy_name(&strat),
            js_to_fixed(js_factors_number(factors, "profitPercent").unwrap_or(f64::NAN), 1)
        );
        self.log_info("PostFillRtWaveExit", &msg);
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }

    pub fn emit_stop_loss_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        hit: &crate::r#abstract::hard_exit::StopLossHit,
        tick: Option<&Value>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat = match hit.kind {
            crate::r#abstract::hard_exit::StopLossKind::Price => {
                let pct = self.stop_loss.price_stop_pct.unwrap_or(0.0);
                stop_loss_price_strategy(pct).to_jsval()
            }
            crate::r#abstract::hard_exit::StopLossKind::Time => {
                let sec = self.stop_loss.time_stop_sec.unwrap_or(0.0);
                stop_loss_time_strategy(richer_core::js::js_math_round(sec / 60.0)).to_jsval()
            }
        };
        let sname = strategy_name(&strat);
        let mut msg = format!(
            "{} 触发{} | profitPercent={}%",
            token_symbol_or_prefix(&token),
            sname,
            js_to_fixed(hit.profit_percent, 1)
        );
        if hit.kind == crate::r#abstract::hard_exit::StopLossKind::Time {
            let min = hit.hold_duration.unwrap_or(0.0) / 60.0;
            msg.push_str(&format!(" holdDuration={}min", js_to_fixed(min, 1)));
        }
        if tick.is_none() {
            msg.push_str(" | 持仓扫描触发(断流兜底)");
        }
        self.log_info("StopLoss", &msg);
        self.emit_sell_signal(&token, &strat, factors, tick, None, None)
    }

    pub fn emit_burst_cooldown_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        batch_desc: &str,
        burst_info: Value,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let strat =
            burst_cooldown_strategy(batch_desc, JsVal::from_json_value(&burst_info)).to_jsval();
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }

    pub fn emit_graduation_sell(&mut self, token_address: &str, funds_bnb: Option<f64>) -> TradeOutcome {
        if self.graduation_sold_tokens.contains(token_address) {
            return TradeOutcome::fail("已毕业卖出");
        }
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let now = self.now_ms();
        let factors = match self.build_factors_jsval(token_address, now) {
            Some(f) => f,
            None => return TradeOutcome::fail("无因子表"),
        };
        let strat = graduation_sell_strategy().to_jsval();
        let funds = funds_bnb.unwrap_or(0.0);
        let progress = js_fmt_prop(&factors, "graduationProgress");
        let msg = format!(
            "毕业事件驱动全清 | funds={} BNB 余仓按断流前最后可靠价落袋 graduationProgress={}",
            js_number_to_string(funds),
            progress
        );
        self.log_info("Graduation", &msg);
        let result = self.emit_sell_signal(&token, &strat, &factors, None, None, None);
        if result.success {
            self.graduation_sold_tokens.insert(token_address.to_string());
        }
        result
    }

    pub fn cheat_exit_position(&mut self, token_address: &str, why: &str, _now_ms: f64) -> TradeOutcome {
        if self.selling_tokens.contains(token_address) || self.buying_tokens.contains(token_address)
        {
            return TradeOutcome::fail("卖出执行中");
        }
        let token = match self.get_token(token_address).cloned() {
            Some(t) if t.status == "bought" => t,
            _ => return TradeOutcome::fail("非持有状态"),
        };
        let now = self.now_ms();
        let factors = match self.build_factors_jsval(token_address, now) {
            Some(f) => f,
            None => return TradeOutcome::fail("无因子表"),
        };
        let strat = cheat_exit_strategy(why).to_jsval();
        self.log_warn("CheatExit", &format!("作弊盘门全清 | {} {why}", token.token));
        self.emit_sell_signal(&token, &strat, &factors, None, None, None)
    }

    /// Build factors JsVal from FA at `now_ms` (wall/virtual clock injected).
    pub fn build_factors_jsval(&mut self, token_address: &str, now_ms: f64) -> Option<JsVal> {
        let map = self.ports.fa.build_factor_map(token_address, now_ms)?;
        Some(factor_map_to_jsval(&map))
    }

    /// External trailing exit emit helper (§6.8).
    pub fn emit_external_trailing_exit_sell(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        evt: &crate::traits::ExternalPriceEvent,
        state: &Map<String, Value>,
        drawdown_pct: f64,
        quote_token: Option<&str>,
        platform: Option<&str>,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("非持有状态"),
        };
        let price_bnb_str = match state.get("lastPriceBnb") {
            Some(Value::String(s)) => s.clone(),
            Some(v) => crate::entities::js_to_string(v),
            None => evt.price_bnb.clone(),
        };
        let mut ext = Map::new();
        ext.insert("pair".into(), evt.pair.clone().map(Value::String).unwrap_or(Value::Null));
        ext.insert(
            "quoteToken".into(),
            quote_token
                .map(|s| Value::String(s.to_string()))
                .unwrap_or(Value::Null),
        );
        ext.insert(
            "platform".into(),
            platform
                .map(|s| Value::String(s.to_string()))
                .unwrap_or(Value::Null),
        );
        ext.insert(
            "peakPriceBnb".into(),
            state
                .get("peakPriceBnb")
                .cloned()
                .unwrap_or(Value::String("null".into())),
        );
        ext.insert("triggerPriceBnb".into(), Value::String(price_bnb_str));
        ext.insert(
            "drawdownPct".into(),
            state.get("drawdownPct").cloned().unwrap_or(Value::Null),
        );
        ext.insert("thresholdPct".into(), serde_json::json!(drawdown_pct));
        ext.insert("source".into(), Value::String("ankr_wss".into()));
        ext.insert(
            "eventKind".into(),
            Value::String(evt.kind.clone().unwrap_or_else(|| "retry".to_string())),
        );
        ext.insert(
            "txHash".into(),
            evt.tx_hash.clone().map(Value::String).unwrap_or(Value::Null),
        );
        ext.insert(
            "blockNumber".into(),
            evt.block_number.map(Value::from).unwrap_or(Value::Null),
        );
        ext.insert(
            "logIndex".into(),
            evt.log_index.map(Value::from).unwrap_or(Value::Null),
        );
        let strat = external_trailing_exit_strategy(drawdown_pct, Value::Object(ext).into_jsval_compat()).to_jsval();
        self.emit_sell_signal(&token, &strat, factors, None, None, None)
    }
}

trait ValueIntoJsVal {
    fn into_jsval_compat(self) -> JsVal;
}

impl ValueIntoJsVal for Value {
    fn into_jsval_compat(self) -> JsVal {
        JsVal::from_json_value(&self)
    }
}

fn factor_value_string(v: &richer_fa::types::FactorValue) -> String {
    match v {
        richer_fa::types::FactorValue::Str(s) => (*s).to_string(),
        richer_fa::types::FactorValue::StrOwned(s) => s.clone(),
        richer_fa::types::FactorValue::Number(n) => js_number_to_string(*n),
        richer_fa::types::FactorValue::Bool(b) => b.to_string(),
        richer_fa::types::FactorValue::Null => "null".to_string(),
        richer_fa::types::FactorValue::Undefined => "undefined".to_string(),
    }
}
