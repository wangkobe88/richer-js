//! Periodic scans & event hooks: holdings stop-loss/scans, stalled-sell-leg
//! driver, burst-cooldown scan, premise exit scan, WSS down guard, market
//! regime snapshot, monitoring eviction, graduation and new-token callbacks
//! (abstract-engine-mechanisms.md §4.4, §6.6, §6.7, §8.5).

use richer_core::fa_pure_monitors::evaluate_burst_cooldown;
use richer_core::fa_pure_monitors::BurstCooldownVerdict;
use richer_core::js::js_number_to_string;
use serde_json::{Map, Value};

use crate::js_format::js_to_fixed;
use crate::material_id::extract_narrative_material_id;
use crate::r#abstract::hard_exit::{is_stall_sell_leg, stop_loss_hit};
use crate::r#abstract::lifecycle::{jsval_to_json, AbstractEngine};
use crate::r#abstract::premise::{PremiseConfirmGateOutcome, PremiseObserveVerdict};
use crate::r#abstract::sell_path::jsval_number;

#[derive(Debug, Clone, Default)]
pub struct GraduationInfo {
    pub token: String,
    pub funds_bnb: Option<f64>,
    pub quote_token: Option<String>,
    pub dex_pool: Option<String>,
    pub quote: Option<String>,
    pub platform: Option<String>,
    // Full collector payload fields (collector-core §2.2):
    pub offers: Option<f64>,
    pub token_amount: Option<f64>,
    pub funds_quote: Option<f64>,
    pub block_number: Option<i64>,
    pub block_time_ms: Option<f64>,
    pub tx_hash: Option<String>,
    /// JS `info.quote !== undefined` (key present, even if null/empty).
    pub quote_defined: bool,
}

impl GraduationInfo {
    pub fn quote_is_defined(&self) -> bool {
        self.quote_defined || self.quote.is_some()
    }

    /// Parse a full collector `graduation` info object (fourmeme / flap shapes).
    pub fn from_collector_value(info: &Value) -> Self {
        let str_field = |k: &str| info.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
        let num_field = |k: &str| value_num(info.get(k));
        let quote_defined = info
            .as_object()
            .map(|m| m.contains_key("quote"))
            .unwrap_or(false);
        let block_number = value_num(info.get("blockNumber")).map(|n| n as i64);
        Self {
            token: str_field("token").unwrap_or_default(),
            funds_bnb: num_field("fundsBnb"),
            quote_token: str_field("quoteToken"),
            dex_pool: str_field("dexPool"),
            quote: str_field("quote"),
            platform: str_field("platform"),
            offers: num_field("offers"),
            token_amount: num_field("tokenAmount"),
            funds_quote: num_field("fundsQuote"),
            block_number,
            block_time_ms: num_field("blockTimeMs"),
            tx_hash: str_field("txHash"),
            quote_defined,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct NewTokenInfo {
    pub token: String,
    pub symbol: Option<String>,
    pub name: Option<String>,
    pub total_supply: Option<f64>,
    pub creator: Option<String>,
    pub request_id: Option<String>,
    pub block_number: Option<i64>,
    pub block_time_ms: f64,
    pub tx_hash: Option<String>,
    pub nonce: Option<Value>,
    pub event_ts_sec: Option<f64>,
    pub meta: Option<String>,
    pub tax_token: Option<Value>,
}

impl NewTokenInfo {
    /// Parse a full collector `token_create` info object (fourmeme / flap).
    pub fn from_collector_value(info: &Value) -> Self {
        let str_field = |k: &str| info.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
        let block_number = value_num(info.get("blockNumber")).map(|n| n as i64);
        Self {
            token: str_field("token").unwrap_or_default(),
            symbol: str_field("symbol"),
            name: str_field("name"),
            total_supply: value_num(info.get("totalSupply")),
            creator: str_field("creator"),
            request_id: str_field("requestId"),
            block_number,
            block_time_ms: value_num(info.get("blockTimeMs")).unwrap_or(0.0),
            tx_hash: str_field("txHash"),
            nonce: info.get("nonce").cloned(),
            event_ts_sec: value_num(info.get("eventTsSec")),
            meta: str_field("meta"),
            tax_token: info.get("taxToken").cloned(),
        }
    }
}

fn value_num(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) => {
            let n = crate::config::to_js_number(x);
            if n.is_finite() {
                Some(n)
            } else {
                None
            }
        }
    }
}

/// Shared burst cooldown batch description (`burst承接冷盘(<desc>)`), used by
/// both the shared AbstractEngine scan and the M2 backtest runtime.
pub fn burst_cooldown_desc(
    batch: &str,
    cfg: &richer_core::fa_shared_constants::BurstCooldownConfig,
    info: &richer_core::fa_pure_monitors::BurstCdInfo,
) -> String {
    use richer_core::js as jsnum;
    match batch {
        "w1" => format!(
            "{}s承接{}<{}B",
            jsnum::js_number_to_string(cfg.check1_sec),
            jsnum::js_number_to_string(info.w1_bnb),
            jsnum::js_number_to_string(cfg.check1_min_absorb_bnb)
        ),
        "w2-fast" => format!(
            "段内承接枯竭{}s",
            jsnum::js_number_to_string(cfg.check2_confirm_sec)
        ),
        _ => format!(
            "{}s承接{}<{}B",
            jsnum::js_number_to_string(cfg.check2_sec),
            jsnum::js_number_to_string(info.w2_bnb),
            jsnum::js_number_to_string(cfg.check2_min_absorb_bnb)
        ),
    }
}

impl AbstractEngine {
    fn scan_skip(
        &self,
        token_address: &str,
        require_bought: bool,
    ) -> Option<crate::token_pool::PoolToken> {
        if token_address.is_empty() {
            return None;
        }
        if self.selling_tokens.contains(token_address) || self.buying_tokens.contains(token_address)
        {
            return None;
        }
        if self.is_live() && self.external_managed_tokens.contains(&token_address.to_lowercase())
        {
            return None;
        }
        let token = self.get_token(token_address)?.clone();
        if require_bought && token.status != "bought" {
            return None;
        }
        Some(token)
    }

    /// `_scanHoldingsStopLoss()` (§6.6).
    pub fn scan_holdings_stop_loss(&mut self) {
        let holdings = self.get_all_holdings();
        for holding in holdings {
            let token_address = holding.token_address.clone();
            let token = match self.scan_skip(&token_address, true) {
                Some(t) => t,
                None => continue,
            };
            let now = self.now_ms();
            let factors = match self.build_factors_jsval(&token_address, now) {
                Some(f) => f,
                None => continue,
            };
            if !self.is_live() {
                let st = self.ports.fa.token_snapshot(&token_address);
                let graduated = st.as_ref().map(|s| s.graduated).unwrap_or(false);
                if graduated && !self.graduation_sold_tokens.contains(&token_address) {
                    let funds = st.as_ref().map(|s| s.last_funds_bnb);
                    let _ = self.emit_graduation_sell(&token_address, funds);
                    continue;
                }
            }
            if let Some(hit) = stop_loss_hit(
                self.stop_loss.enabled,
                self.stop_loss.price_stop_pct,
                self.stop_loss.time_stop_sec,
                &factors,
            ) {
                let _ = self.emit_stop_loss_sell(&token.token, &factors, &hit, None);
                continue;
            }
            if self.sell_leg_scan_enabled {
                let last_tick_at = self
                    .ports
                    .fa
                    .token_snapshot(&token_address)
                    .and_then(|s| s.last_tick_at);
                let stale = match last_tick_at {
                    None => true,
                    Some(t) if !t.is_finite() => false,
                    Some(t) => now - t > self.sell_leg_stall_ms,
                };
                if stale {
                    let _ = self.evaluate_sell_path(&token_address, &factors, None);
                }
            }
        }
    }

    /// `_scanStalledSellLegs()` (§6.6).
    pub fn scan_stalled_sell_legs(&mut self) {
        if !self.stalled_sell_leg_scan_enabled {
            return;
        }
        let pre_scan_ms = self.stalled_scan_after_sec * 1000.0;
        let holdings = self.get_all_holdings();
        for holding in holdings {
            let token_address = holding.token_address.clone();
            if self.scan_skip(&token_address, true).is_none() {
                continue;
            }
            let st = match self.ports.fa.token_snapshot(&token_address) {
                Some(s) => s,
                None => continue,
            };
            let water_at = match st.last_substantial_tick_at.or(st.last_tick_at) {
                Some(t) => t,
                None => continue,
            };
            let now = self.now_ms();
            if now - water_at <= pre_scan_ms {
                continue;
            }
            let factors = match self.build_factors_jsval(&token_address, now) {
                Some(f) => f,
                None => continue,
            };
            let _ = self.evaluate_sell_path(&token_address, &factors, None);
        }
    }

    /// `_scanBurstCooldown()` (§6.6).
    pub fn scan_burst_cooldown(&mut self) {
        let cfg = match self.burst_cooldown {
            Some(c) => c,
            None => return,
        };
        let holdings = self.get_all_holdings();
        for holding in holdings {
            let token_address = holding.token_address.clone();
            let token = match self.scan_skip(&token_address, true) {
                Some(t) => t,
                None => continue,
            };
            let view = self.ports.fa.burst_cooldown_view(&token_address, Some(&cfg));
            let now = self.now_ms();
            let verdict = match evaluate_burst_cooldown(view.as_ref(), now, &cfg) {
                Some(v) => v,
                None => continue,
            };
            match verdict {
                BurstCooldownVerdict::Release { .. } => {
                    self.ports.fa.clear_burst_cooldown(&token_address);
                }
                BurstCooldownVerdict::Sell {
                    batch,
                    reason,
                    info,
                } => {
                    let factors = match self.build_factors_jsval(&token_address, now) {
                        Some(f) => f,
                        None => continue,
                    };
                    let desc = burst_cooldown_desc(&batch, &cfg, &info);
                    let mut burst_info = Map::new();
                    burst_info.insert("batch".into(), Value::String(info.batch.clone()));
                    burst_info.insert("w1Bnb".into(), serde_json::json!(info.w1_bnb));
                    burst_info.insert("w2Bnb".into(), serde_json::json!(info.w2_bnb));
                    burst_info.insert("crewSize".into(), Value::from(info.crew_size));
                    burst_info.insert("elapsedSec".into(), Value::from(info.elapsed_sec));
                    burst_info.insert("reason".into(), Value::String(reason.clone()));
                    let msg = format!(
                        "{} 触发burst承接冷盘({}) | 波成员={} 承接w1={}B/w2={}B | profitPercent={}%",
                        token.symbol.clone().unwrap_or_else(|| token.token.chars().take(10).collect()),
                        desc,
                        info.crew_size,
                        js_number_to_string(info.w1_bnb),
                        js_number_to_string(info.w2_bnb),
                        js_to_fixed(
                            jsval_number(&factors.prop("profitPercent")).unwrap_or(f64::NAN),
                            1
                        )
                    );
                    self.log_info("BurstCooldown", &msg);
                    let _ = self.emit_burst_cooldown_sell(
                        &token_address,
                        &factors,
                        &desc,
                        Value::Object(burst_info),
                    );
                }
            }
        }
    }

    /// `_scanPremiseExit(nowMs)` (§4.4).
    pub fn scan_premise_exit(&mut self, now_ms: f64) {
        if !self.premise_enabled || !self.premise_fail_exit_active {
            return;
        }
        let holdings = self.get_all_holdings();
        for holding in holdings {
            let token_address = holding.token_address.clone();
            if token_address.is_empty() {
                continue;
            }
            let p = match self.ports.fa.get_entry_premise(&token_address) {
                Some(p) if !p.confirmed => p,
                _ => continue,
            };
            let _ = p;
            if self.selling_tokens.contains(&token_address)
                || self.buying_tokens.contains(&token_address)
            {
                continue;
            }
            match self.get_token(&token_address) {
                Some(t) if t.status == "bought" => {}
                _ => continue,
            }
            let factors = match self.build_factors_jsval(&token_address, now_ms) {
                Some(f) => f,
                None => continue,
            };
            let verdict = self.premise_observe_for(&token_address, &factors, now_ms);
            match verdict {
                PremiseObserveVerdict::Due => {
                    let _ = self.evaluate_sell_path(&token_address, &factors, None);
                }
                PremiseObserveVerdict::Holds => {
                    let out = self.premise_confirm_gate_for(&token_address, &factors, now_ms);
                    if out == PremiseConfirmGateOutcome::Failed {
                        if let Some(f2) = self.build_factors_jsval(&token_address, now_ms) {
                            let _ = self.evaluate_sell_path(&token_address, &f2, None);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    /// `_checkWssDownGuard()` (§8.5).
    pub fn check_wss_down_guard(&mut self) {
        if self.status != super::lifecycle::EngineStatus::Running || self.is_stopped {
            return;
        }
        if self.collectors_rc.borrow().is_empty() {
            return;
        }
        let now = self.now_ms();
        let mut any_last = false;
        let mut any_anchor = false;
        let mut worst_silent = 0.0f64;
        let mut to_reconnect: Vec<usize> = Vec::new();
        {
            let collectors = self.collectors_rc.borrow();
            for (idx, c) in collectors.iter().enumerate() {
                // JS `const since = last || c.stats?.startTime || null`:
                // truthy check treats 0/NaN as falsy and falls back to startTime.
                let last = c.get_last_message_at();
                let last_truthy = last.filter(|t| *t != 0.0 && !t.is_nan());
                if last_truthy.is_some() {
                    any_last = true;
                }
                let since = match last_truthy
                    .or_else(|| c.get_start_time().filter(|t| *t != 0.0 && !t.is_nan()))
                {
                    Some(t) => t,
                    None => continue,
                };
                any_anchor = true;
                let silent = now - since;
                if silent > worst_silent {
                    worst_silent = silent;
                }
                if silent >= self.ws.wss_self_heal_ms {
                    to_reconnect.push(idx);
                }
            }
        }
        let tag = self.exp_tag();
        {
            let mut collectors = self.collectors_rc.borrow_mut();
            for idx in to_reconnect {
                if let Some(c) = collectors.get_mut(idx) {
                    if let Err(e) = c.force_reconnect() {
                        let msg = format!("强制重连失败: {e}");
                        self.log_error(&tag, &msg);
                    }
                }
            }
        }
        if !any_anchor {
            return;
        }
        if worst_silent >= self.ws.wss_down_threshold_ms {
            if !self.wss_down_flagged {
                self.wss_down_flagged = true;
                self.log_error(&tag, "WSS 断流（无消息心跳）超过阈值，实验状态置为 wss_down");
                self.update_experiment_status("wss_down");
            }
        } else if self.wss_down_flagged && any_last {
            self.wss_down_flagged = false;
            self.log_info(&tag, "WSS 已恢复收数，实验状态回写 running");
            self.update_experiment_status("running");
        }
    }

    /// `_captureMarketRegimeSnapshot()` (§8.5).
    pub fn capture_market_regime_snapshot(&mut self) {
        let now = self.now_ms();
        let snap = match self.ports.fa.compute_market_snapshot(now) {
            Some(s) => s,
            None => return,
        };
        let val = market_regime_snapshot_row(&self.experiment_id, &snap);
        let res = match self.ports.market_regime_repo.as_deref() {
            Some(repo) => repo.upsert_market_regime(&val).map_err(|e| e.to_string()),
            None => Err("MarketRegimeRepo 未注入".to_string()),
        };
        if let Err(e) = res {
            self.market_regime_write_fails += 1;
            let tag = self.exp_tag();
            let msg = format!(
                "快照落表失败（累计 {}）: {e}",
                self.market_regime_write_fails
            );
            self.log_error(&tag, &msg);
        }
    }

    /// `_evictStaleMonitoringTokens()` (§8.5).
    pub fn evict_stale_monitoring_tokens(&mut self) -> usize {
        let min_age_ms = match self.ws.token_pool_evict_min_age_ms {
            Some(v) if v > 0.0 => v,
            _ => return 0,
        };
        let now = self.now_ms();
        let mut protected: std::collections::HashSet<String> = std::collections::HashSet::new();
        for h in self.get_all_holdings() {
            protected.insert(h.token_address.to_lowercase());
        }
        for t in &self.buying_tokens {
            protected.insert(t.to_lowercase());
        }
        for t in &self.selling_tokens {
            protected.insert(t.to_lowercase());
        }
        for (t, _) in self.buy_debouncer.pending_snapshot() {
            protected.insert(t.to_lowercase());
        }
        for (t, _) in self.sell_confirm_debouncer.pending_snapshot() {
            protected.insert(t.to_lowercase());
        }
        for t in self.restore_anchors.keys() {
            protected.insert(t.to_lowercase());
        }
        let mut to_remove: Vec<(String, String, String, f64)> = Vec::new();
        for token in self.token_pool.get_all_tokens() {
            if token.status != "monitoring" {
                continue;
            }
            let age_ms = now - token.created_at * 1000.0;
            if !age_ms.is_finite() || age_ms < min_age_ms {
                continue;
            }
            let addr = token.token.to_lowercase();
            if protected.contains(&addr) {
                continue;
            }
            let symbol = token
                .symbol
                .clone()
                .or_else(|| {
                    self.get_token(&addr)
                        .and_then(|t| t.symbol.clone())
                })
                .unwrap_or_default();
            to_remove.push((token.token.clone(), token.chain.clone(), symbol, age_ms));
        }
        let mut evicted = 0usize;
        for (token_addr, chain, symbol, age_ms) in to_remove {
            if self
                .token_pool
                .remove_token(&token_addr, Some(&chain))
                .is_some()
            {
                evicted += 1;
                // Keep the collector bridge TokenPool mirror in sync (QA M5 N5).
                self.forget_collector_token_pool_token(&token_addr, &chain);
                let msg = format!(
                    "监控超时票淘汰 | {} {} age={}h",
                    symbol,
                    token_addr,
                    js_to_fixed(age_ms / 3600000.0, 1)
                );
                let tag = self.exp_tag();
                self.log_info(&tag, &msg);
            }
        }
        evicted
    }

    /// Prune interval body: FA stale prune + evict stale monitoring tokens.
    pub fn prune_interval_step(&mut self) {
        let held = super::lifecycle::current_holdings_lower(self);
        let now = self.now_ms();
        let pruned = self
            .ports
            .fa
            .prune_stale_tokens(self.ws.prune_max_age_ms, &held, now);
        if pruned > 0 {
            let tag = self.exp_tag();
            let msg = format!("FA pruneStaleTokens: 清理 {pruned} 个过期 token");
            self.log_info(&tag, &msg);
        }
        let _ = self.evict_stale_monitoring_tokens();
    }

    /// `_handleGraduation(info)` (§6.7).
    pub fn handle_graduation(&mut self, info: &GraduationInfo) {
        self.ports.fa.note_graduation(
            Some(&info.token),
            info.funds_bnb,
            info.quote_token.as_deref(),
        );
        let token = match self.get_token(&info.token).cloned() {
            Some(t) if t.status == "bought" => t,
            _ => return,
        };
        if self.is_live() {
            let qty = self
                .get_holding(&info.token)
                .map(|h| h.amount.to_number())
                .unwrap_or(0.0);
            let funds = info.funds_bnb.unwrap_or(0.0);
            let msg = format!(
                "{} 已毕业（内盘曲线终结，funds={} BNB）。live 持仓 {} 个代币已无法通过内盘卖出（TM2 毕业 revert，引擎不再收到该 token 的 tick）。请尽快到 PancakeSwap 手动处置: {}",
                token.symbol.clone().unwrap_or_default(),
                js_number_to_string(funds),
                js_number_to_string(qty),
                info.token
            );
            self.notify_live_alert("🎓 持仓代币毕业（需人工处置）", &msg);
            // DIV-M4-001 E5: degraded state must NOT skip managed takeover
            // (the hook is independent of `external_watcher` presence); only
            // explicit `enabled:false` / non-fourmeme-flap platforms skip.
            let supports_external = self
                .platforms
                .iter()
                .any(|p| p == "fourmeme" || p == "flap");
            if qty > 0.0 && !self.external_market_disabled && supports_external {
                // JS `armPlatform = token.platform || (info.quote !== undefined ? 'fourmeme' : null)`
                // Truthiness: any non-empty string is truthy (whitespace not trimmed).
                let tp = token.platform.as_str();
                let arm_platform: Option<String> = if !tp.is_empty() {
                    Some(tp.to_string())
                } else if info.quote_is_defined() {
                    Some("fourmeme".to_string())
                } else {
                    None
                };
                let quote = info
                    .quote_token
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .or_else(|| info.quote.as_deref().filter(|s| !s.is_empty()))
                    .map(|s| s.to_string());
                let dex_pool = info
                    .dex_pool
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                let _ = self.arm_external_market_watch(
                    &info.token,
                    quote.as_deref(),
                    dex_pool.as_deref(),
                    arm_platform.as_deref(),
                );
            }
        } else {
            let _ = self.emit_graduation_sell(&info.token, info.funds_bnb);
        }
    }

    pub fn notify_live_alert(&mut self, title: &str, message: &str) {
        let tag = self.exp_tag();
        let line = format!("{title} | {message}");
        self.log_error(&tag, &line);
        if let Some(sink) = self.ports.alert_sink.as_ref() {
            if !sink.send_message(title, message) {
                self.log_warn(&tag, "Telegram 告警发送失败");
            }
        }
    }

    /// `_handleNewToken(info, platform)` (§8.5 B7).
    pub fn handle_new_token(&mut self, info: &NewTokenInfo, platform: &str) {
        if platform == "gang" {
            let tag = self.exp_tag();
            self.log_error(&tag, "gang 平台不迁移，拒绝新代币回调");
            return;
        }
        let token_key = format!("{}-bsc", info.token);
        if self.seen_tokens.contains(&token_key) {
            return;
        }
        self.seen_tokens.insert(token_key);
        let record = build_token_record(&self.experiment_id, info, platform);
        let tag = self.exp_tag();
        if let Some(repo) = self.ports.token_repo.as_deref() {
            if let Err(e) = repo.save_token(&self.experiment_id, &record) {
                self.log_error(&tag, &format!("新代币落库失败: {e}"));
            }
        } else {
            self.log_error(&tag, "新代币落库失败: TokenRepo 未注入");
        }
        // 税率因子注入（全局 token_tax_profiles；查询失败只告警，因子保持缺省 undefined）
        let tax_res = match self.ports.token_repo.as_deref() {
            Some(repo) => repo.load_token_tax(&info.token),
            None => Ok(None),
        };
        match tax_res {
            Ok(Some(row)) => {
                if let Some(snap) = richer_fa::snapshot_from_tax_row(&row) {
                    self.ports.fa.set_token_tax_factors(&info.token, &snap);
                }
            }
            Ok(None) => {}
            Err(e) => {
                self.log_warn(&tag, &format!("新代币税率档案读取失败（税率因子不注入）: {e}"));
            }
        }
    }
}

fn build_token_record(experiment_id: &str, info: &NewTokenInfo, platform: &str) -> Value {
    let symbol = info.symbol.clone().unwrap_or_default();
    let name = info.name.clone().unwrap_or_default();
    let mut raw = Map::new();
    raw.insert("source".into(), Value::String("wss_token_create".into()));
    raw.insert("name".into(), Value::String(name.clone()));
    raw.insert("symbol".into(), Value::String(symbol.clone()));
    if platform == "flap" {
        raw.insert("totalSupply".into(), serde_json::json!(1e9));
        if let Some(c) = &info.creator {
            raw.insert("creator".into(), Value::String(c.clone()));
        }
        raw.insert(
            "nonce".into(),
            info.nonce.clone().unwrap_or(Value::Null),
        );
        raw.insert(
            "eventTs".into(),
            info.event_ts_sec
                .map(|v| serde_json::json!(v))
                .unwrap_or(Value::Null),
        );
        raw.insert(
            "meta".into(),
            info.meta.clone().map(Value::String).unwrap_or(Value::Null),
        );
        raw.insert(
            "taxToken".into(),
            info.tax_token.clone().unwrap_or(Value::Null),
        );
    } else {
        if let Some(ts) = info.total_supply {
            raw.insert("totalSupply".into(), serde_json::json!(ts));
        }
        if let Some(c) = &info.creator {
            raw.insert("creator".into(), Value::String(c.clone()));
        }
        if let Some(r) = &info.request_id {
            raw.insert("requestId".into(), Value::String(r.clone()));
        }
    }
    raw.insert(
        "blockNumber".into(),
        info.block_number.map(Value::from).unwrap_or(Value::Null),
    );
    raw.insert(
        "txHash".into(),
        info.tx_hash.clone().map(Value::String).unwrap_or(Value::Null),
    );
    let raw_val = Value::Object(raw);
    let mut insert = Map::new();
    insert.insert("experiment_id".into(), Value::String(experiment_id.to_string()));
    insert.insert("token_address".into(), Value::String(info.token.clone()));
    insert.insert("token_symbol".into(), Value::String(symbol));
    insert.insert("blockchain".into(), Value::String("bsc".into()));
    insert.insert("platform".into(), Value::String(platform.to_string()));
    insert.insert("data_source".into(), Value::String("wss".into()));
    let block_sec_ms = (info.block_time_ms / 1000.0).floor() * 1000.0;
    insert.insert(
        "discovered_at".into(),
        Value::String(format_iso(now_from_ms(block_sec_ms))),
    );
    insert.insert("status".into(), Value::String("monitoring".into()));
    insert.insert("raw_api_data".into(), raw_val.clone());
    if let Some(c) = &info.creator {
        insert.insert("creator_address".into(), Value::String(c.clone()));
    }
    if let Some(mid) = extract_narrative_material_id(&raw_val) {
        insert.insert("narrative_material_id".into(), Value::String(mid));
    }
    Value::Object(insert)
}

/// JS `JSON.stringify(number)` DB payload encoding: integer-valued numbers
/// (including 0.0) serialize as JSON integers so PostgREST BIGINT/INTEGER
/// columns accept them; non-finite values become null (JS JSON.stringify).
fn db_json_num(x: f64) -> Value {
    if x.is_finite() {
        richer_core::jsnum::encode_number(x)
    } else {
        Value::Null
    }
}

fn db_json_opt_num(v: Option<f64>) -> Value {
    match v {
        Some(x) if x.is_finite() => richer_core::jsnum::encode_number(x),
        _ => Value::Null,
    }
}

fn market_regime_snapshot_row(
    experiment_id: &str,
    snap: &richer_fa::market::MarketSnapshot,
) -> Value {
    let mut row = Map::new();
    let ts = format_iso(now_from_ms(snap.minute_key * 60000.0));
    row.insert("ts".into(), Value::String(ts));
    row.insert("newborn_count_1h".into(), db_json_num(snap.newborn1h));
    row.insert("rocket_rate_30m".into(), db_json_opt_num(snap.rocket_rate));
    row.insert(
        "young_mean_ret_30m".into(),
        db_json_opt_num(snap.young_mean_ret_pct),
    );
    row.insert("death_rate_30m".into(), db_json_opt_num(snap.death_rate));
    row.insert("flow_bs_ratio_10m".into(), db_json_opt_num(snap.flow_bs_ratio));
    row.insert("cohort_n".into(), db_json_num(snap.cohort_n));
    row.insert("flow_buy_bnb".into(), db_json_num(snap.flow_buy_bnb));
    row.insert("flow_sell_bnb".into(), db_json_num(snap.flow_sell_bnb));
    row.insert("fed_age_ms".into(), db_json_num(snap.fed_age_ms));
    row.insert("source".into(), Value::String(experiment_id.to_string()));
    Value::Object(row)
}

fn now_from_ms(ms: f64) -> f64 {
    ms
}

fn format_iso(ms: f64) -> String {
    crate::traits::iso_from_ms(ms)
}

#[allow(dead_code)]
fn _keep_imports() {
    let _ = is_stall_sell_leg(None);
    let _ = jsval_to_json(&richer_strategy::strategy::value::JsVal::Null);
}


#[cfg(test)]
mod db_json_num_tests {
    use super::*;

    fn snap() -> richer_fa::market::MarketSnapshot {
        richer_fa::market::MarketSnapshot {
            minute_key: 100.0,
            fed_age_ms: 0.0,
            newborn1h: 1.0,
            cohort_n: 0.0,
            rocket_rate: None,
            young_mean_ret_pct: None,
            death_rate: None,
            flow_buy_bnb: 0.0,
            flow_sell_bnb: 0.0,
            flow_bs_ratio: None,
            total_bnb: 0.0,
            trade_count: 0.0,
            active_wallets: 0.0,
            active_buyers: 0.0,
            active_sellers: 0.0,
            avg_trade_bnb: None,
            bnb_per_wallet: None,
        }
    }

    #[test]
    fn market_regime_row_encodes_integer_columns_without_decimal_point() {
        let row = market_regime_snapshot_row("exp-1", &snap());
        let text = row.to_string();
        assert!(text.contains("\"newborn_count_1h\":1"), "{text}");
        assert!(text.contains("\"cohort_n\":0"), "{text}");
        assert!(text.contains("\"fed_age_ms\":0"), "{text}");
        assert!(text.contains("\"flow_buy_bnb\":0"), "{text}");
        assert!(!text.contains(":0.0"), "no float-formatted integers: {text}");
        assert_eq!(row["source"], "exp-1");
        // Non-finite values serialize as JSON null (DB accepts; JS stringify parity).
        let mut s2 = snap();
        s2.fed_age_ms = f64::NAN;
        s2.flow_buy_bnb = f64::INFINITY;
        s2.rocket_rate = Some(f64::NAN);
        let row2 = market_regime_snapshot_row("exp-1", &s2);
        assert!(row2["fed_age_ms"].is_null());
        assert!(row2["flow_buy_bnb"].is_null());
        assert!(row2["rocket_rate_30m"].is_null());
    }
}
