//! Signal status / metadata / experiment status / notification payload
//! semantics (abstract-engine-mechanisms.md §5.6, §5.7, §8.5).
//!
//! Pure builders mirroring AbstractTradingEngine L864-1084/1321-1677. The async
//! orchestration (insert wait tables, metadata write chains, DB calls) is
//! injected via `SignalRepo`/clock by the engine layer; these functions define
//! the exact payload shapes, key order and filter rules.

use std::collections::{HashMap, HashSet};

use crate::traits::Clock;
use serde_json::{Map, Value};

pub const SIGNAL_ROW_CACHE_CAPACITY: usize = 1024;
pub const NORMAL_DROP_EXECUTION_REASON: &str = "未归入任何点位类型（丢弃不交易）";
pub const SIGNAL_INSERT_RETRY_MS: f64 = 150.0;

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn prop<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|m| m.get(key))
}

// ───────────────────────────── eventRecording config ─────────────────────────────

/// `_eventRecordingConfig` (read ONLY from constructor engine config — quirk
/// parity: experiment config `eventRecording` is never re-read).
#[derive(Debug, Clone, PartialEq)]
pub struct EventRecordingConfig {
    pub enabled: bool,
    pub buy_signal_indices: HashSet<i64>,
    pub sell_signals_none: bool,
    pub only_executed: bool,
}

impl Default for EventRecordingConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            buy_signal_indices: default_signal_indices(),
            sell_signals_none: false,
            only_executed: false,
        }
    }
}

/// `_parseSignalIndices(v)`: non-string/empty → Set([1,3]); split '/', parseInt
/// base-10 trim, keep `!isNaN && >0`; empty result → Set([1,3]).
pub fn parse_signal_indices(v: Option<&Value>) -> HashSet<i64> {
    let s = match v {
        Some(Value::String(s)) if !s.is_empty() => s,
        _ => return default_signal_indices(),
    };
    let mut out = HashSet::new();
    for part in s.split('/') {
        let trimmed = part.trim();
        let parsed = parse_js_int_prefix(trimmed);
        if let Some(n) = parsed {
            if n > 0 {
                out.insert(n);
            }
        }
    }
    if out.is_empty() {
        default_signal_indices()
    } else {
        out
    }
}

pub fn default_signal_indices() -> HashSet<i64> {
    let mut s = HashSet::new();
    s.insert(1);
    s.insert(3);
    s
}

/// JS `parseInt(str, 10)` prefix semantics.
fn parse_js_int_prefix(s: &str) -> Option<i64> {
    let s = s.trim_start();
    let (sign, rest) = match s.as_bytes().first() {
        Some(b'+') => (1i64, &s[1..]),
        Some(b'-') => (-1i64, &s[1..]),
        _ => (1i64, s),
    };
    let mut digits = String::new();
    for ch in rest.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else {
            break;
        }
    }
    if digits.is_empty() {
        return None;
    }
    digits.parse::<i64>().ok().map(|n| sign * n)
}

/// `_eventRecordingConfig` from constructor config (`config.strategiesConfig.eventRecording`).
pub fn event_recording_config(engine_config: Option<&Value>) -> EventRecordingConfig {
    let er = engine_config
        .and_then(|c| prop(c, "strategiesConfig"))
        .and_then(|s| prop(s, "eventRecording"));
    let er_obj = er.filter(|v| v.is_object());
    EventRecordingConfig {
        enabled: !matches!(er_obj.and_then(|o| prop(o, "enabled")), Some(Value::Bool(false))),
        buy_signal_indices: parse_signal_indices(er_obj.and_then(|o| prop(o, "buySignalIndices"))),
        sell_signals_none: matches!(
            er_obj.and_then(|o| prop(o, "sellSignals")),
            Some(Value::String(s)) if s == "none"
        ),
        only_executed: matches!(
            er_obj.and_then(|o| prop(o, "onlyExecuted")),
            Some(Value::Bool(true))
        ),
    }
}

// ───────────────────────────── signal row cache ─────────────────────────────

/// FIFO-bounded signal row cache (`_signalRowCache`, capacity 1024).
#[derive(Debug, Default, Clone)]
pub struct SignalRowCache {
    rows: indexmap::IndexMap<String, Value>,
}

impl SignalRowCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// `_registerSignalRow`: non-object row / empty id → no-op; evict oldest at cap.
    pub fn register(&mut self, signal_id: &str, row: Option<&Value>) {
        if signal_id.is_empty() {
            return;
        }
        let row = match row {
            Some(r) if r.is_object() => r.clone(),
            _ => return,
        };
        if self.rows.len() >= SIGNAL_ROW_CACHE_CAPACITY {
            self.rows.shift_remove_index(0);
        }
        self.rows.insert(signal_id.to_string(), row);
    }

    pub fn get(&self, signal_id: &str) -> Option<&Value> {
        self.rows.get(signal_id)
    }

    pub fn delete(&mut self, signal_id: &str) -> Option<Value> {
        self.rows.shift_remove(signal_id)
    }

    /// Commit metadata after successful UPDATE (`cachedRow.metadata = newMetadata`).
    pub fn commit_metadata(
        &mut self,
        signal_id: &str,
        new_metadata: &Value,
        direct_fields: &[(String, Value)],
    ) {
        if let Some(row) = self.rows.get_mut(signal_id) {
            if let Some(obj) = row.as_object_mut() {
                obj.insert("metadata".to_string(), new_metadata.clone());
                for (k, v) in direct_fields {
                    obj.insert(k.clone(), v.clone());
                }
            }
        }
    }
}

// ───────────────────────────── metadata merge / update payloads ─────────────────────────────

/// Shallow spread of two metadata objects (`{...current, ...additional}`),
/// preserving current key order; new keys append; overwritten keys keep slot.
pub fn merge_metadata(current: Option<&Value>, additional: &Value) -> Value {
    let mut out = match current {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };
    if let Some(add) = additional.as_object() {
        for (k, v) in add {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

/// `_updateSignalMetadata` UPDATE payload builder.
/// `additional` must be an object; `direct_fields` accepts only
/// `gmgn_security_raw_data` / `gmgn_token_info_raw_data` when defined.
pub fn build_metadata_update(
    current_metadata: Option<&Value>,
    additional: &Value,
    direct_fields: Option<&Value>,
) -> Result<Value, &'static str> {
    if !additional.is_object() {
        return Err("无效的元数据对象");
    }
    let new_metadata = merge_metadata(current_metadata, additional);
    let mut update = Map::new();
    update.insert("metadata".to_string(), new_metadata);
    if let Some(df) = direct_fields.and_then(|d| d.as_object()) {
        for key in ["gmgn_security_raw_data", "gmgn_token_info_raw_data"] {
            if let Some(v) = df.get(key) {
                // `!== undefined`: JSON has no undefined; null is defined and copied.
                update.insert(key.to_string(), v.clone());
            }
        }
    }
    Ok(Value::Object(update))
}

/// `_updateSignalStatus` payload (`executed` + merged metadata).
#[derive(Debug, Clone, PartialEq)]
pub struct StatusUpdate {
    pub executed: bool,
    pub metadata: Value,
    pub update_data: Value,
}

fn or_default_num_or_str(v: Option<&Value>, default: Value) -> Value {
    match v {
        Some(v) if truthy(Some(v)) => v.clone(),
        _ => default,
    }
}

fn coerce_result(value: Option<&Value>) -> Value {
    match value {
        Some(v) if v.is_object() || v.is_array() => v.clone(),
        _ => {
            let mut m = Map::new();
            m.insert("success".to_string(), Value::Bool(false));
            m.insert(
                "message".to_string(),
                Value::String("Invalid result object".to_string()),
            );
            Value::Object(m)
        }
    }
}

/// `_updateSignalStatus` pure payload builder (clock supplies `executed_at`).
pub fn build_status_update(
    current_metadata: Option<&Value>,
    status: &str,
    result: Option<&Value>,
    clock: &dyn Clock,
) -> StatusUpdate {
    let result_v = coerce_result(result);
    let result_obj = result_v.as_object();

    let mut new_metadata = match current_metadata {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };

    if let Some(msg) = result_obj.and_then(|r| r.get("message")) {
        if truthy(Some(msg)) {
            new_metadata.insert("execution_reason".to_string(), msg.clone());
        }
    }
    if let Some(reason) = result_obj.and_then(|r| r.get("reason")) {
        if truthy(Some(reason)) {
            new_metadata.insert("execution_reason".to_string(), reason.clone());
        }
    }
    if let Some(err) = result_obj.and_then(|r| r.get("error")) {
        if truthy(Some(err)) {
            new_metadata.insert("execution_error".to_string(), err.clone());
        }
    }
    // `newMetadata.executed_at = new Date().toISOString();`
    new_metadata.insert(
        "executed_at".to_string(),
        Value::String(clock.now_iso()),
    );
    new_metadata.insert(
        "execution_status".to_string(),
        Value::String(status.to_string()),
    );

    let has_trade_or_success = match result_obj {
        Some(r) => {
            truthy(r.get("trade"))
                || r.contains_key("success")
        }
        None => false,
    };
    if has_trade_or_success {
        let r = result_obj;
        let success = match r.and_then(|o| o.get("success")) {
            Some(Value::Null) | None => Value::Bool(false),
            Some(v) => v.clone(),
        };
        let trade = match r.and_then(|o| o.get("trade")) {
            Some(Value::Object(t)) => {
                let mut tm = Map::new();
                tm.insert(
                    "id".to_string(),
                    or_default_num_or_str(t.get("id"), Value::Null),
                );
                tm.insert(
                    "tokenSymbol".to_string(),
                    or_default_num_or_str(t.get("tokenSymbol"), Value::String("UNKNOWN".into())),
                );
                tm.insert(
                    "tradeDirection".to_string(),
                    or_default_num_or_str(t.get("tradeDirection"), Value::String("unknown".into())),
                );
                tm.insert(
                    "inputAmount".to_string(),
                    or_default_num_or_str(t.get("inputAmount"), Value::String("0".into())),
                );
                tm.insert(
                    "outputAmount".to_string(),
                    or_default_num_or_str(t.get("outputAmount"), Value::String("0".into())),
                );
                tm.insert(
                    "unitPrice".to_string(),
                    or_default_num_or_str(t.get("unitPrice"), Value::String("0".into())),
                );
                let tsucc = match t.get("success") {
                    Some(Value::Null) | None => Value::Bool(false),
                    Some(v) => v.clone(),
                };
                tm.insert("success".to_string(), tsucc);
                Value::Object(tm)
            }
            Some(Value::Array(_)) => {
                // JS arrays are objects: their named props are undefined.
                let mut tm = Map::new();
                tm.insert("id".to_string(), Value::Null);
                tm.insert("tokenSymbol".to_string(), Value::String("UNKNOWN".into()));
                tm.insert("tradeDirection".to_string(), Value::String("unknown".into()));
                tm.insert("inputAmount".to_string(), Value::String("0".into()));
                tm.insert("outputAmount".to_string(), Value::String("0".into()));
                tm.insert("unitPrice".to_string(), Value::String("0".into()));
                tm.insert("success".to_string(), Value::Bool(false));
                Value::Object(tm)
            }
            _ => Value::Null,
        };
        let mut trade_result = Map::new();
        trade_result.insert("success".to_string(), success);
        trade_result.insert(
            "tradeId".to_string(),
            or_default_num_or_str(r.and_then(|o| o.get("tradeId")), Value::Null),
        );
        trade_result.insert(
            "reason".to_string(),
            or_default_num_or_str(r.and_then(|o| o.get("reason")), Value::Null),
        );
        trade_result.insert("trade".to_string(), trade);
        new_metadata.insert("tradeResult".to_string(), Value::Object(trade_result));
    }

    let executed = status == "executed";
    let mut update = Map::new();
    update.insert("executed".to_string(), Value::Bool(executed));
    update.insert("metadata".to_string(), Value::Object(new_metadata.clone()));
    StatusUpdate {
        executed,
        metadata: Value::Object(new_metadata),
        update_data: Value::Object(update),
    }
}

/// Compose full signal row for notifications (`{...baseRow, metadata, executed}`).
pub fn compose_signal_row(base_row: Option<&Value>, new_metadata: &Value, executed: bool) -> Option<Value> {
    let base = base_row?.as_object()?;
    let mut out = base.clone();
    out.insert("metadata".to_string(), new_metadata.clone());
    out.insert("executed".to_string(), Value::Bool(executed));
    Some(Value::Object(out))
}

/// `normal` point-type drop metadata patch (signal row stays, no
/// `_updateSignalStatus` call; `executed` stays false).
pub fn normal_blocked_metadata() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(
        "execution_status".to_string(),
        Value::String("blocked".to_string()),
    );
    m.insert(
        "execution_reason".to_string(),
        Value::String(NORMAL_DROP_EXECUTION_REASON.to_string()),
    );
    m
}

// ───────────────────────────── notification filter ─────────────────────────────

#[derive(Debug, Clone, Default, PartialEq)]
pub struct BuyNotificationState {
    pub buy_signal_count: i64,
}

/// `_shouldSendBuyNotification`: token lowered; empty → false; cap 50; count
/// incremented BEFORE membership test (`state.buySignalCount >= 50` returns
/// false without incrementing).
pub fn should_send_buy_notification(
    states: &mut HashMap<String, BuyNotificationState>,
    token_address: &str,
    cfg: &EventRecordingConfig,
) -> bool {
    if token_address.is_empty() {
        return false;
    }
    let key = token_address.to_lowercase();
    let state = states.entry(key).or_default();
    if state.buy_signal_count >= 50 {
        return false;
    }
    state.buy_signal_count += 1;
    cfg.buy_signal_indices.contains(&state.buy_signal_count)
}

/// `_sendSignalNotificationWithFilter` decision (backtest returns false).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotificationDecision {
    Send,
    SkipBacktest,
    SkipDisabled,
    SkipOnlyExecuted,
    SkipBuyFilter,
    SkipSellNone,
    SkipEmptyToken,
}

pub fn signal_notification_decision(
    mode: &str,
    cfg: &EventRecordingConfig,
    signal: &Value,
    buy_states: &mut HashMap<String, BuyNotificationState>,
) -> NotificationDecision {
    if mode == "backtest" {
        return NotificationDecision::SkipBacktest;
    }
    if !cfg.enabled {
        return NotificationDecision::SkipDisabled;
    }
    let is_executed = matches!(prop(signal, "executed"), Some(Value::Bool(true)));
    if cfg.only_executed && !is_executed {
        return NotificationDecision::SkipOnlyExecuted;
    }
    match prop(signal, "action").and_then(|v| v.as_str()) {
        Some("buy") => {
            let token = prop(signal, "token_address")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if token.is_empty() {
                return NotificationDecision::SkipEmptyToken;
            }
            if should_send_buy_notification(buy_states, token, cfg) {
                NotificationDecision::Send
            } else {
                NotificationDecision::SkipBuyFilter
            }
        }
        Some("sell") => {
            if cfg.sell_signals_none {
                NotificationDecision::SkipSellNone
            } else {
                NotificationDecision::Send
            }
        }
        _ => NotificationDecision::Send,
    }
}

/// `experimentInfo` for `createEvent`.
pub fn build_experiment_info(
    experiment_id: Option<&str>,
    mode: &str,
    blockchain: Option<&str>,
    experiment: Option<&Value>,
) -> Value {
    let name = experiment
        .and_then(|e| prop(e, "experimentName"))
        .filter(|v| truthy(Some(v)))
        .or_else(|| {
            experiment
                .and_then(|e| prop(e, "config"))
                .and_then(|c| prop(c, "name"))
                .filter(|v| truthy(Some(v)))
        })
        .cloned()
        .unwrap_or(Value::Null);
    let exp_bc = experiment.and_then(|e| prop(e, "blockchain"));
    let bc = if blockchain == Some("all") {
        Value::String("bsc".to_string())
    } else if let Some(b) = blockchain.filter(|b| !b.is_empty()) {
        Value::String(b.to_string())
    } else if let Some(b) = exp_bc.filter(|v| truthy(Some(v))) {
        b.clone()
    } else {
        Value::String("bsc".to_string())
    };
    let mut m = Map::new();
    m.insert(
        "id".to_string(),
        experiment_id.map(|s| Value::String(s.to_string())).unwrap_or(Value::Null),
    );
    m.insert("mode".to_string(), Value::String(mode.to_string()));
    m.insert("name".to_string(), name);
    m.insert("blockchain".to_string(), bc);
    Value::Object(m)
}

// ───────────────────────────── experiment status / snapshots / stats ─────────────────────────────

/// `_updateExperimentStatus` update patch. Calls `clock.now_iso()` in JS call
/// order (updated_at → started_at → stopped_at).
pub fn build_experiment_status_patch(status: &str, clock: &dyn Clock) -> Value {
    let mut update = Map::new();
    update.insert("status".to_string(), Value::String(status.to_string()));
    update.insert(
        "updated_at".to_string(),
        Value::String(clock.now_iso()),
    );
    if status == "running" {
        update.insert(
            "started_at".to_string(),
            Value::String(clock.now_iso()),
        );
        update.insert("stopped_at".to_string(), Value::Null);
    }
    if matches!(status, "stopped" | "completed" | "error") {
        update.insert(
            "stopped_at".to_string(),
            Value::String(clock.now_iso()),
        );
    }
    Value::Object(update)
}

/// `ExperimentFactory.updateStatus(id, 'failed')` startup-failure patch:
/// `{status:'failed', stopped_at: ISO}` with NO `updated_at`; `new Date()` is
/// evaluated twice and the second value wins.
pub fn build_startup_failed_patch(clock: &dyn Clock) -> Value {
    let _first = clock.now_iso();
    let second = clock.now_iso();
    let mut update = Map::new();
    update.insert("status".to_string(), Value::String("failed".to_string()));
    update.insert("stopped_at".to_string(), Value::String(second));
    Value::Object(update)
}

/// `_createPortfolioSnapshot` row (clock called twice: snapshot_time, then metadata.timestamp).
pub fn build_portfolio_snapshot_row(
    experiment_id: &str,
    portfolio: &Value,
    positions_count: usize,
    loop_count: i64,
    clock: &dyn Clock,
) -> Value {
    let snapshot_time = clock.now_iso();
    let total_value = prop(portfolio, "totalValue").cloned().unwrap_or(Value::Null);
    let cash = prop(portfolio, "cashBalance")
        .filter(|v| truthy(Some(v)))
        .or_else(|| prop(portfolio, "availableBalance"))
        .cloned()
        .unwrap_or(Value::Null);
    let total_value_s = js_string_or_zero(&total_value);
    let cash_s = js_string_or_zero(&cash);
    let available = prop(portfolio, "availableBalance").cloned().unwrap_or(Value::Null);
    let total_invested = prop(portfolio, "totalInvested").cloned().unwrap_or(Value::Null);
    let total_pnl = prop(portfolio, "totalPnL").cloned().unwrap_or(Value::Null);
    let metadata_ts = clock.now_iso();
    let mut meta = Map::new();
    meta.insert("loop_count".to_string(), Value::from(loop_count));
    meta.insert(
        "availableBalance".to_string(),
        Value::String(js_string_or_zero(&available)),
    );
    meta.insert(
        "totalInvested".to_string(),
        Value::String(js_string_or_zero(&total_invested)),
    );
    meta.insert(
        "totalPnL".to_string(),
        Value::String(js_string_or_zero(&total_pnl)),
    );
    meta.insert("timestamp".to_string(), Value::String(metadata_ts));
    let metadata_str = serde_json::to_string(&Value::Object(meta)).unwrap_or_else(|_| "{}".to_string());

    let mut row = Map::new();
    row.insert("experiment_id".to_string(), Value::String(experiment_id.to_string()));
    row.insert("snapshot_time".to_string(), Value::String(snapshot_time));
    row.insert("total_value".to_string(), Value::String(total_value_s.clone()));
    row.insert("total_value_change".to_string(), Value::String("0".to_string()));
    row.insert(
        "total_value_change_percent".to_string(),
        Value::String("0".to_string()),
    );
    row.insert("cash_balance".to_string(), Value::String(cash_s.clone()));
    row.insert("cash_native_balance".to_string(), Value::String(cash_s));
    row.insert(
        "total_portfolio_value_native".to_string(),
        Value::String(total_value_s),
    );
    row.insert("token_positions".to_string(), Value::String("[]".to_string()));
    row.insert(
        "positions_count".to_string(),
        Value::Number((positions_count as i64).into()),
    );
    row.insert("metadata".to_string(), Value::String(metadata_str));
    Value::Object(row)
}

/// JS `String(x || 0)` for portfolio Decimal-ish values (Decimal toString / number).
fn js_string_or_zero(v: &Value) -> String {
    if !truthy(Some(v)) {
        return "0".to_string();
    }
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => serde_json::to_string(other).unwrap_or_else(|_| "0".to_string()),
    }
}

/// `_checkAndCalculateStats` gate: returns true when due (`!last || now - last >= interval`).
pub fn stats_check_due(stats_enabled: bool, interval: f64, last_stats_time: Option<f64>, now: f64) -> bool {
    if !stats_enabled || interval == 0.0 || !interval.is_finite() {
        return false;
    }
    match last_stats_time {
        None => true,
        Some(last) => now - last >= interval,
    }
}
