//! External market watcher wiring & 25% trailing exit (only live, non-gang;
//! abstract-engine-mechanisms.md §6.8 + DIV-M4-001/002 fail-closed degraded
//! mode + 7 suppression points).

use richer_collector::external_trailing_exit::{
    evaluate_external_trailing_exit, DrawdownInput, PriceInput,
};
use richer_core::jsnum;
use richer_strategy::strategy::value::JsVal;
use serde_json::{Map, Value};

use crate::config::parse_external_market_config;
use crate::r#abstract::lifecycle::{jsval_to_json, AbstractEngine, EngineError, ExternalWatchInfo};
use crate::traits::{ExternalPriceEvent, WatchError};

const ZERO_ADDRESS: &str = "0x0000000000000000000000000000000000000000";

fn norm_non_native(q: Option<&str>) -> Option<String> {
    let lc = q?.trim().to_lowercase();
    if lc.is_empty() || lc == ZERO_ADDRESS {
        None
    } else {
        Some(lc)
    }
}

fn value_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

#[derive(Debug, Clone, Default)]
pub struct GraduatedInfo {
    pub graduated: bool,
    pub quote_token: Option<String>,
    pub dex_pool: Option<String>,
}

impl AbstractEngine {
    /// `_initExternalMarketWatcher()` (§6.8, DIV-M4-001/002).
    pub fn init_external_market_watcher(&mut self) -> Result<(), EngineError> {
        if !self.is_live() {
            return Ok(());
        }
        if !self
            .platforms
            .iter()
            .any(|p| p == "fourmeme" || p == "flap")
        {
            return Ok(());
        }
        let raw_cfg = self
            .ws_merged
            .get("externalMarket")
            .cloned()
            .unwrap_or(Value::Object(Map::new()));
        if matches!(
            raw_cfg.get("enabled"),
            Some(Value::Bool(false))
        ) {
            // explicit disabled: watcher not initialised and no managed takeover
            self.ports.external_watcher = None;
            self.external_market_enabled = false;
            self.external_market_degraded = false;
            self.external_market_disabled = true;
            return Ok(());
        }
        self.external_market_disabled = false;
        let cfg = parse_external_market_config(&self.ws_merged).map_err(EngineError::new)?;
        self.external_market_cfg = cfg;
        self.external_market_retry_ms = cfg.retry_interval_ms;
        let tag = self.exp_tag();
        if self.ports.external_watcher.is_none() {
            // DIV-M4-001: rebuild through factory when injected; otherwise degraded.
            let created = match self.ports.external_market_factory.as_mut() {
                Some(f) => f.create(&self.experiment_id, &raw_cfg),
                None => Err("ExternalMarketWatcher 未注入".to_string()),
            };
            match created {
                Ok(w) => {
                    self.ports.external_watcher = Some(w);
                }
                Err(e) => {
                    self.external_market_enabled = false;
                    self.external_market_degraded = true;
                    self.external_retry_attempts += 1;
                    self.external_retry_failures += 1;
                    self.external_last_error = Some(e.clone());
                    self.log_error(
                        &tag,
                        &format!("外盘 watcher 初始化失败（不自动降级卖腿，保持 ERROR 可见）: {e}"),
                    );
                    if !self.external_degraded_alerted {
                        self.external_degraded_alerted = true;
                        self.notify_live_alert(
                            "⚠️ 外盘行情 watcher 初始化失败",
                            &format!(
                                "{e}；毕业持仓保持外盘接管抑制（绝不回落旧内盘卖腿），待周期重试"
                            ),
                        );
                    }
                    return Ok(());
                }
            }
        }
        let start_res = match self.ports.external_watcher.as_mut() {
            Some(w) => w.start(),
            None => Err("ExternalMarketWatcher 未注入".to_string()),
        };
        match start_res {
            Ok(()) => {
                self.external_market_enabled = true;
                self.external_market_degraded = false;
                self.external_degraded_alerted = false;
                let msg = format!(
                    "🌐 外盘订阅=on 回撤线={}% 仅持仓毕业票（PCS V2 执行；WSS 断线自动重连/重锚）",
                    jsnum::number_to_string(cfg.drawdown_sell_pct)
                );
                self.log_info(&tag, &msg);
            }
            Err(e) => {
                self.external_market_enabled = false;
                self.external_market_degraded = true;
                self.external_retry_attempts += 1;
                self.external_retry_failures += 1;
                self.external_last_error = Some(e.clone());
                self.log_error(
                    &tag,
                    &format!("外盘 watcher 初始化失败（不自动降级卖腿，保持 ERROR 可见）: {e}"),
                );
                if !self.external_degraded_alerted {
                    self.external_degraded_alerted = true;
                    self.notify_live_alert(
                        "⚠️ 外盘行情 watcher 初始化失败",
                        &format!(
                            "{e}；毕业持仓保持外盘接管抑制（绝不回落旧内盘卖腿），待周期重试"
                        ),
                    );
                }
            }
        }
        Ok(())
    }

    /// `_armExternalMarketWatch(tokenAddress, {quoteToken, dexPool, platform})`.
    pub fn arm_external_market_watch(
        &mut self,
        token_address: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> bool {
        let t = token_address.to_lowercase();
        // Explicit disabled (or non-live) never takes over; only DIV-M4-001
        // degraded state pre-registers managed/待订阅.
        if !self.is_live() || self.external_market_disabled {
            return false;
        }
        self.external_managed_tokens.insert(t.clone());
        self.external_watch_info.insert(
            t.clone(),
            ExternalWatchInfo {
                quote_token: quote_token.map(|s| s.to_string()),
                dex_pool: dex_pool.map(|s| s.to_string()),
                platform: platform.map(|s| s.to_string()),
            },
        );
        if !self.external_trailing_states.contains_key(&t) {
            let mut st = Map::new();
            st.insert("peakPriceBnb".into(), Value::Null);
            st.insert("lastPriceBnb".into(), Value::Null);
            st.insert("drawdownPct".into(), Value::Null);
            self.external_trailing_states.insert(t.clone(), st);
        }
        let tag = self.exp_tag();
        if self.ports.external_watcher.is_none()
            || self.external_market_degraded
            || !self.external_market_enabled
        {
            // DIV-M4-001: keep managed suppression + pending retry set.
            self.external_watch_pending.insert(t);
            return false;
        }
        let already = match self.ports.external_watcher.as_ref() {
            Some(w) => w.is_watching(&t),
            None => false,
        };
        if already {
            self.external_watch_pending.shift_remove(&t);
            return true;
        }
        let result = match self.ports.external_watcher.as_mut() {
            Some(w) => w.watch_with_error(&t, quote_token, dex_pool, platform),
            None => Err(WatchError::message("ExternalMarketWatcher 未注入")),
        };
        let symbol = self
            .get_token(&t)
            .and_then(|tok| tok.symbol.clone())
            .filter(|s| !s.is_empty());
        let short = symbol
            .clone()
            .unwrap_or_else(|| t.chars().take(10).collect::<String>());
        match result {
            Ok(info) => {
                if let Some(st) = self.external_trailing_states.get_mut(&t) {
                    if let Some(p) = info.pair {
                        st.insert("pair".into(), Value::String(p));
                    }
                    if let Some(q) = info.quote {
                        st.insert("quoteToken".into(), Value::String(q));
                    }
                    let plat = info
                        .platform
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            platform
                                .map(|s| s.to_string())
                                .filter(|s| !s.is_empty())
                        });
                    st.insert(
                        "platform".into(),
                        plat.map(Value::String).unwrap_or(Value::Null),
                    );
                }
                self.external_alerted.shift_remove(&t);
                self.external_watch_pending.shift_remove(&t);
                let pair_desc = self
                    .external_trailing_states
                    .get(&t)
                    .and_then(|st| st.get("pair"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("null")
                    .to_string();
                let quote_desc = self
                    .external_trailing_states
                    .get(&t)
                    .and_then(|st| st.get("quoteToken"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("null")
                    .to_string();
                let msg = format!(
                    "🎓 外盘行情已接管 | {short} pair={pair_desc} quote={quote_desc}"
                );
                self.log_info(&tag, &msg);
                true
            }
            Err(err) => {
                let kind = err
                    .code
                    .clone()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "WATCH_FAILED".to_string());
                self.log_error(
                    &tag,
                    &format!("外盘订阅失败 | {short} {t}: {}", err.message),
                );
                if self.external_alerted.get(&t) != Some(&kind) {
                    self.external_alerted.insert(t.clone(), kind);
                    let sym_display = symbol.unwrap_or_else(|| t.clone());
                    let msg = format!(
                        "{sym_display} 已毕业出外盘，但外盘行情订阅失败: {}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: {t}",
                        err.message
                    );
                    self.notify_live_alert("⚠️ 外盘订阅失败（人工处置）", &msg);
                }
                false
            }
        }
    }

    /// `_disarmExternalMarketWatch(tokenAddress)`.
    pub fn disarm_external_market_watch(&mut self, token_address: &str) {
        let t = token_address.to_lowercase();
        let was_managed = self.external_managed_tokens.shift_remove(&t);
        self.external_trailing_states.shift_remove(&t);
        self.external_watch_info.shift_remove(&t);
        self.external_alerted.shift_remove(&t);
        if let Some(w) = self.ports.external_watcher.as_mut() {
            w.unwatch(&t);
        }
        if was_managed {
            let tag = self.exp_tag();
            self.log_info(&tag, &format!("外盘行情接管已解除 | {t}"));
        }
    }

    /// `_registerGraduatedHoldingsForExternalMarket()` (DIV-M4-001: never gated on watcher presence).
    pub fn register_graduated_holdings_for_external_market(&mut self) {
        if !self.is_live() {
            return;
        }
        let holdings = self.get_all_holdings();
        let mut armed = 0usize;
        for h in holdings {
            if h.amount.to_number() <= 0.0 {
                continue;
            }
            let t = h.token_address.clone();
            let gi = self.live_graduated_info(&t);
            if !gi.graduated {
                continue;
            }
            let platform = self.get_token(&t).map(|tok| tok.platform.clone());
            if self.arm_external_market_watch(
                &t,
                gi.quote_token.as_deref(),
                gi.dex_pool.as_deref(),
                platform.as_deref(),
            ) {
                armed += 1;
            }
        }
        if armed > 0 {
            let tag = self.exp_tag();
            let msg = format!("🎓 已毕业持仓外盘接管: {armed} 个");
            self.log_info(&tag, &msg);
        }
    }

    /// `_liveGraduatedInfo(tokenAddress)` (DIV-M4-002 extension protocol).
    pub fn live_graduated_info(&self, token_address: &str) -> GraduatedInfo {
        let snap = self.ports.fa.token_snapshot(token_address);
        if let Some(st) = &snap {
            if st.graduated {
                if let Some(q) = norm_non_native(st.quote_token.as_deref()) {
                    return GraduatedInfo {
                        graduated: true,
                        quote_token: Some(q),
                        dex_pool: None,
                    };
                }
                // st.graduated && quoteToken == null → DB backfill; graduated stays true.
                return match self.query_graduation_rows(token_address) {
                    Ok((grad, quote_row)) => {
                        let quote = grad
                            .as_ref()
                            .and_then(|r| payload_field(r, "quoteToken"))
                            .and_then(|v| norm_non_native(Some(&v)))
                            .or_else(|| {
                                grad.as_ref()
                                    .and_then(|r| payload_field(r, "quote"))
                                    .and_then(|v| norm_non_native(Some(&v)))
                            })
                            .or_else(|| {
                                quote_row
                                    .as_ref()
                                    .and_then(|r| payload_field(r, "quoteToken"))
                                    .and_then(|v| norm_non_native(Some(&v)))
                            })
                            .or_else(|| norm_non_native(st.quote_token.as_deref()));
                        let dex = grad
                            .as_ref()
                            .and_then(|r| payload_field(r, "dexPool"))
                            .and_then(|v| norm_non_native(Some(&v)));
                        GraduatedInfo {
                            graduated: true,
                            quote_token: quote,
                            dex_pool: dex,
                        }
                    }
                    Err(e) => {
                        let msg = format!(
                            "毕业持久回查失败（按未毕业处理=平台路径，失败可见）| {token_address}: {e}"
                        );
                        self.log_error("GraduatedPcs", &msg);
                        GraduatedInfo {
                            graduated: true,
                            quote_token: None,
                            dex_pool: None,
                        }
                    }
                };
            }
        }
        // FA not graduated / no state → DB recompute (st.graduated===false untrusted after restart).
        match self.query_graduation_rows(token_address) {
            Ok((grad, quote_row)) => {
                let graduated = grad.is_some();
                let quote = grad
                    .as_ref()
                    .and_then(|r| payload_field(r, "quoteToken"))
                    .and_then(|v| norm_non_native(Some(&v)))
                    .or_else(|| {
                        grad.as_ref()
                            .and_then(|r| payload_field(r, "quote"))
                            .and_then(|v| norm_non_native(Some(&v)))
                    })
                    .or_else(|| {
                        quote_row
                            .as_ref()
                            .and_then(|r| payload_field(r, "quoteToken"))
                            .and_then(|v| norm_non_native(Some(&v)))
                    });
                let dex = grad
                    .as_ref()
                    .and_then(|r| payload_field(r, "dexPool"))
                    .and_then(|v| norm_non_native(Some(&v)));
                GraduatedInfo {
                    graduated,
                    quote_token: quote,
                    dex_pool: dex,
                }
            }
            Err(e) => {
                let msg = format!(
                    "毕业持久回查失败（按未毕业处理=平台路径，失败可见）| {token_address}: {e}"
                );
                self.log_error("GraduatedPcs", &msg);
                GraduatedInfo {
                    graduated: false,
                    quote_token: None,
                    dex_pool: None,
                }
            }
        }
    }

    fn query_graduation_rows(
        &self,
        token_address: &str,
    ) -> Result<(Option<Value>, Option<Value>), String> {
        let repo = match self.ports.wss_event_repo.as_ref() {
            Some(r) => r,
            None => return Err("WssEventRepo 未注入".to_string()),
        };
        let rows = repo
            .find_events(
                token_address,
                &["graduation", "token_quote_set"],
                10,
            )
            .map_err(|e| e.to_string())?;
        let grad = rows.iter().find(|r| {
            matches!(
                r.get("kind").and_then(|v| v.as_str()),
                Some("graduation")
            )
        });
        let quote_row = rows.iter().find(|r| {
            matches!(
                r.get("kind").and_then(|v| v.as_str()),
                Some("token_quote_set")
            )
        });
        Ok((grad.cloned(), quote_row.cloned()))
    }

    /// `_onExternalMarketPrice(evt)` (§6.8).
    pub fn on_external_market_price(&mut self, evt: &ExternalPriceEvent) -> bool {
        if !self.external_market_enabled || !self.is_live() {
            return false;
        }
        let t = evt.token_address.to_lowercase();
        if !self.external_managed_tokens.contains(&t) {
            self.log_debug("ExternalMarket", &format!("未接管 token 外盘价忽略 | {t}"));
            return false;
        }
        let holding = self.get_holding(&t);
        let token = self.get_token(&t);
        match (&holding, &token) {
            (Some(h), Some(tok))
                if h.amount.to_number() > 0.0 && tok.status == "bought" => {}
            _ => {
                self.disarm_external_market_watch(&t);
                return false;
            }
        }
        let prev = self
            .external_trailing_states
            .get(&t)
            .cloned()
            .unwrap_or_default();
        let dd = self.external_market_cfg.drawdown_sell_pct;
        let now_ms = evt.event_ts_ms.unwrap_or_else(|| self.now_ms());
        let r = match evaluate_external_trailing_exit(
            Some(&prev),
            PriceInput::Str(&evt.price_bnb),
            DrawdownInput::Num(dd),
            Some(Value::Number(serde_json::Number::from_f64(now_ms).unwrap_or(0.into()))),
        ) {
            Ok(r) => r,
            Err(e) => {
                self.log_warn("ExternalMarket", &format!("外盘回撤评估失败: {e}"));
                return false;
            }
        };
        let mut st = r.state.clone();
        st.insert(
            "pair".into(),
            evt.pair
                .clone()
                .or_else(|| prev.get("pair").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        st.insert(
            "quoteToken".into(),
            evt.quote_token
                .clone()
                .or_else(|| {
                    prev.get("quoteToken")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                })
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        st.insert(
            "platform".into(),
            evt.platform
                .clone()
                .or_else(|| {
                    prev.get("platform")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                })
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        let mut last_evt = Map::new();
        last_evt.insert(
            "kind".into(),
            Value::String(evt.kind.clone().unwrap_or_else(|| "price".to_string())),
        );
        last_evt.insert(
            "txHash".into(),
            evt.tx_hash.clone().map(Value::String).unwrap_or(Value::Null),
        );
        last_evt.insert(
            "blockNumber".into(),
            evt.block_number.map(Value::from).unwrap_or(Value::Null),
        );
        last_evt.insert(
            "logIndex".into(),
            evt.log_index.map(Value::from).unwrap_or(Value::Null),
        );
        st.insert("lastEvent".into(), Value::Object(last_evt));
        self.external_trailing_states.insert(t.clone(), st.clone());
        if r.is_new_peak {
            self.log_debug("ExternalMarket", &format!("外盘新峰 | {t}"));
            return false;
        }
        if r.should_sell {
            return self.trigger_external_trailing_exit_sell(&t, evt, &st);
        }
        false
    }

    /// `_triggerExternalTrailingExitSell(tokenAddress, evt, state)` (§6.8).
    pub fn trigger_external_trailing_exit_sell(
        &mut self,
        token_address: &str,
        evt: &ExternalPriceEvent,
        state: &Map<String, Value>,
    ) -> bool {
        if !self.external_market_enabled
            || !self.is_live()
            || self.ports.external_watcher.is_none()
        {
            return false;
        }
        let t = token_address.to_lowercase();
        if self.selling_tokens.contains(&t) || self.buying_tokens.contains(&t) {
            return false;
        }
        let now = self.now_ms();
        if let Some(until) = self.sell_cooldown_until.get(&t).copied() {
            if now < until {
                return false;
            }
        }
        let holding = match self.get_holding(&t) {
            Some(h) if h.amount.to_number() > 0.0 => h,
            _ => {
                self.disarm_external_market_watch(&t);
                return false;
            }
        };
        let token = match self.get_token(&t).cloned() {
            Some(tok) if tok.status == "bought" => tok,
            _ => {
                self.disarm_external_market_watch(&t);
                return false;
            }
        };
        let bnb_usd = self.get_bnb_usd();
        let price_bnb_str = match state.get("lastPriceBnb") {
            Some(Value::String(s)) if !s.is_empty() => s.clone(),
            _ => evt.price_bnb.clone(),
        };
        let price_bnb = crate::config::to_js_number(&Value::String(price_bnb_str.clone()));
        let current_usd = if bnb_usd > 0.0 && price_bnb > 0.0 {
            price_bnb * bnb_usd
        } else {
            0.0
        };
        if !(current_usd > 0.0) {
            self.log_warn("ExternalMarket", "外盘触发价无 USD 锚，跳过");
            return false;
        }
        let fa_factors = self.build_factors_jsval(&t, now).unwrap_or_else(|| JsVal::object());
        let buy_price = token.buy_price.filter(|v| *v != 0.0 && !v.is_nan());
        let profit_percent = buy_price
            .filter(|bp| *bp > 0.0)
            .map(|bp| (current_usd - bp) / bp * 100.0);
        let hold_duration = token
            .buy_time
            .filter(|bt| *bt != 0.0 && !bt.is_nan())
            .map(|bt| (now - bt) / 1000.0);
        let mut entries = match &fa_factors {
            JsVal::Object(e) => e.as_ref().clone(),
            _ => Vec::new(),
        };
        set_jsval_number(&mut entries, "currentPrice", current_usd);
        match profit_percent {
            Some(p) => set_jsval_number(&mut entries, "profitPercent", p),
            None => set_jsval_null(&mut entries, "profitPercent"),
        }
        match hold_duration {
            Some(h) => set_jsval_number(&mut entries, "holdDuration", h),
            None => set_jsval_null(&mut entries, "holdDuration"),
        }
        let factors = JsVal::object_from(entries);
        let dd = self.external_market_cfg.drawdown_sell_pct;
        let quote_token = state
            .get("quoteToken")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| evt.quote_token.clone());
        let platform = state
            .get("platform")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| evt.platform.clone())
            .or_else(|| Some(token.platform.clone()));
        let tag = self.exp_tag();
        let msg = format!(
            "📉 外盘回撤触发卖出 | {} priceBnb={} drawdown={}% (线 {}%)",
            token.symbol.clone().unwrap_or_else(|| t.clone()),
            price_bnb_str,
            state
                .get("drawdownPct")
                .map(|v| crate::entities::js_to_string(v))
                .unwrap_or_else(|| "null".to_string()),
            jsnum::number_to_string(dd)
        );
        self.log_info("ExternalMarket", &msg);
        let outcome = self.emit_external_trailing_exit_sell(
            &t,
            &factors,
            evt,
            state,
            dd,
            quote_token.as_deref(),
            platform.as_deref(),
        );
        if outcome.success {
            self.disarm_external_market_watch(&t);
            self.log_info("ExternalMarket", "✅ 外盘回撤卖出成交/清仓");
            true
        } else {
            self.log_warn(
                "ExternalMarket",
                "外盘回撤卖单未成功（保留接管态，按冷却重试）",
            );
            let _ = (holding, tag);
            false
        }
    }

    /// `_retryExternalMarketWatcher()` (§6.8 / DIV-M4-001).
    pub fn retry_external_market_watcher(&mut self) {
        if !self.is_live() {
            return;
        }
        let tag = self.exp_tag();
        if self.external_market_degraded {
            self.external_retry_attempts += 1;
            if self.ports.external_watcher.is_none() {
                let raw_cfg = self
                    .ws_merged
                    .get("externalMarket")
                    .cloned()
                    .unwrap_or(Value::Object(Map::new()));
                let created = match self.ports.external_market_factory.as_mut() {
                    Some(f) => f.create(&self.experiment_id, &raw_cfg),
                    None => Err("ExternalMarketWatcher 未注入".to_string()),
                };
                match created {
                    Ok(w) => {
                        self.ports.external_watcher = Some(w);
                    }
                    Err(e) => {
                        self.external_retry_failures += 1;
                        self.external_last_error = Some(e.clone());
                        self.log_error(&tag, &format!("外盘 watcher 重建失败: {e}"));
                    }
                }
            }
            if self.ports.external_watcher.is_some() {
                let start_res = match self.ports.external_watcher.as_mut() {
                    Some(w) => w.start(),
                    None => Err("ExternalMarketWatcher 未注入".to_string()),
                };
                match start_res {
                    Ok(()) => {
                        self.external_market_degraded = false;
                        self.external_market_enabled = true;
                        self.external_degraded_alerted = false;
                        self.external_retry_attempts = 0;
                        self.external_retry_failures = 0;
                        self.external_last_error = None;
                        self.log_info(&tag, "外盘 watcher 重建成功（解除降级态）");
                    }
                    Err(e) => {
                        self.external_retry_failures += 1;
                        self.external_last_error = Some(e.clone());
                        self.log_error(&tag, &format!("外盘 watcher 重建失败: {e}"));
                    }
                }
            }
            let managed: Vec<String> = self.external_managed_tokens.iter().cloned().collect();
            for t in managed {
                let info = self.external_watch_info.get(&t).cloned();
                let (q, d, p) = match info {
                    Some(i) => (i.quote_token, i.dex_pool, i.platform),
                    None => (None, None, None),
                };
                let _ = self.arm_external_market_watch(&t, q.as_deref(), d.as_deref(), p.as_deref());
            }
            return;
        }
        let managed: Vec<String> = self.external_managed_tokens.iter().cloned().collect();
        let dd = self.external_market_cfg.drawdown_sell_pct;
        for t in managed {
            let has_holding = self
                .get_holding(&t)
                .map(|h| h.amount.to_number() > 0.0)
                .unwrap_or(false);
            if !has_holding {
                self.disarm_external_market_watch(&t);
                continue;
            }
            let watching = match self.ports.external_watcher.as_ref() {
                Some(w) => w.is_watching(&t),
                None => false,
            };
            if !watching {
                let info = self.external_watch_info.get(&t).cloned();
                let (q, d, p) = match info {
                    Some(i) => (i.quote_token, i.dex_pool, i.platform),
                    None => (None, None, None),
                };
                let _ = self.arm_external_market_watch(&t, q.as_deref(), d.as_deref(), p.as_deref());
            }
            let st = match self.external_trailing_states.get(&t).cloned() {
                Some(s) => s,
                None => continue,
            };
            let last = match st.get("lastPriceBnb").and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            if st.get("peakPriceBnb").and_then(|v| v.as_str()).is_none() {
                continue;
            }
            let now = self.now_ms();
            let r = match evaluate_external_trailing_exit(
                Some(&st),
                PriceInput::Str(&last),
                DrawdownInput::Num(dd),
                Some(Value::Number(serde_json::Number::from_f64(now).unwrap_or(0.into()))),
            ) {
                Ok(r) => r,
                Err(e) => {
                    self.log_warn("ExternalMarket", &format!("外盘重试评估失败: {e}"));
                    continue;
                }
            };
            if !r.should_sell {
                continue;
            }
            let evt = ExternalPriceEvent {
                token_address: t.clone(),
                price_bnb: last.clone(),
                pair: st
                    .get("pair")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                quote_token: st
                    .get("quoteToken")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                platform: st
                    .get("platform")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                event_ts_ms: None,
                kind: Some("retry".to_string()),
                tx_hash: None,
                block_number: None,
                log_index: None,
            };
            let st2 = r.state.clone();
            self.external_trailing_states.insert(t.clone(), st2.clone());
            let _ = self.trigger_external_trailing_exit_sell(&t, &evt, &st2);
        }
    }
}

fn payload_field(row: &Value, key: &str) -> Option<String> {
    row.get("payload")
        .and_then(|p| p.get(key))
        .and_then(value_str)
}

fn set_jsval_number(entries: &mut Vec<(String, JsVal)>, key: &str, value: f64) {
    if let Some(e) = entries.iter_mut().find(|(k, _)| k == key) {
        e.1 = JsVal::Number(value);
    } else {
        entries.push((key.to_string(), JsVal::Number(value)));
    }
}

fn set_jsval_null(entries: &mut Vec<(String, JsVal)>, key: &str) {
    if let Some(e) = entries.iter_mut().find(|(k, _)| k == key) {
        e.1 = JsVal::Null;
    } else {
        entries.push((key.to_string(), JsVal::Null));
    }
}

#[allow(dead_code)]
fn _keep_imports() {
    let _ = jsval_to_json(&JsVal::Null);
}
