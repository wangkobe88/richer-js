//! `ObservationSignalService` (traders-live.md §4.10.6.1; abstract §3.6 E8 exception).
//!
//! Default-off (`observationSignals` absent or `enabled !== true` → never
//! constructed). When explicitly enabled it must NOT fail-fast at Gate 0:
//! config/init errors are caught by the engine, which sets `_observationService
//! = null` + error log `观察信号机制启用失败，本次不启用: <msg>` and continues.
//!
//! Pure core: config validation, `evaluateCore`, OBSERVE row shape (no
//! `execution_status`), paginated state rebuild via `ObservationRepo`.

use crate::entities::{parse_date_ms, prop, TradeSignal};
use crate::traits::{Clock, IdGenerator, ObservationRepo};
use serde_json::{Map, Value};

pub const DEFAULTS_MAX_PER_TOKEN: i64 = 3;
pub const DEFAULTS_INTERVAL_MS: i64 = 60000;
pub const DEFAULTS_MARKET_CAP_THRESHOLD: i64 = 16;

pub const RANGE_MAX_PER_TOKEN: (i64, i64) = (1, 10);
pub const RANGE_INTERVAL_MS: (i64, i64) = (5000, 3_600_000);
pub const RANGE_MARKET_CAP_THRESHOLD: (i64, i64) = (0, 1_000_000);

pub const INIT_ERROR_PREFIX: &str = "观察信号机制启用失败，本次不启用: ";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ObservationConfig {
    pub max_per_token: i64,
    pub interval_ms: i64,
    pub market_cap_threshold: i64,
}

impl Default for ObservationConfig {
    fn default() -> Self {
        Self {
            max_per_token: DEFAULTS_MAX_PER_TOKEN,
            interval_ms: DEFAULTS_INTERVAL_MS,
            market_cap_threshold: DEFAULTS_MARKET_CAP_THRESHOLD,
        }
    }
}

fn js_display(v: &Value) -> String {
    crate::entities::js_to_string(v)
}

fn validate_field(
    v: Option<&Value>,
    key: &str,
    range: (i64, i64),
    default: i64,
) -> Result<i64, String> {
    let raw = match v {
        None => return Ok(default),
        Some(x) => x,
    };
    // Number.isInteger(raw): JSON number with finite integral f64 (not strings/bools)
    let ok = match raw {
        Value::Number(n) => match n.as_f64() {
            Some(f) => f.is_finite() && f.fract() == 0.0,
            None => false,
        },
        _ => false,
    };
    let in_range = match raw {
        Value::Number(n) => n
            .as_f64()
            .map(|f| f >= range.0 as f64 && f <= range.1 as f64)
            .unwrap_or(false),
        _ => false,
    };
    if !ok || !in_range {
        return Err(format!(
            "observationSignals.{} 非法: {}（须整数 [{},{}]）",
            key,
            js_display(raw),
            range.0,
            range.1
        ));
    }
    Ok(match raw {
        Value::Number(n) => n.as_f64().map(|f| f as i64).unwrap_or(default),
        _ => default,
    })
}

impl ObservationConfig {
    /// Parse `wsMerged.observationSignals` (or the section object).
    /// Missing key → default; invalid → exact error message.
    pub fn from_ws_merged(ws_merged: &Value) -> Result<Self, String> {
        let sec = prop(ws_merged, "observationSignals").unwrap_or(&Value::Null);
        let obj = sec.as_object();
        let get = |k: &str| obj.and_then(|m| m.get(k));
        Ok(Self {
            max_per_token: validate_field(
                get("maxPerToken"),
                "maxPerToken",
                RANGE_MAX_PER_TOKEN,
                DEFAULTS_MAX_PER_TOKEN,
            )?,
            interval_ms: validate_field(
                get("intervalMs"),
                "intervalMs",
                RANGE_INTERVAL_MS,
                DEFAULTS_INTERVAL_MS,
            )?,
            market_cap_threshold: validate_field(
                get("marketCapThreshold"),
                "marketCapThreshold",
                RANGE_MARKET_CAP_THRESHOLD,
                DEFAULTS_MARKET_CAP_THRESHOLD,
            )?,
        })
    }
}

/// `wsMerged.observationSignals?.enabled === true`.
pub fn observation_enabled(ws_merged: &Value) -> bool {
    prop(ws_merged, "observationSignals")
        .and_then(|s| prop(s, "enabled"))
        .map(|v| matches!(v, Value::Bool(true)))
        .unwrap_or(false)
}

/// Error log emitted by the engine when construction/init fails (never fail-fast).
pub fn observation_init_error_log(message: &str) -> String {
    format!("{}{}", INIT_ERROR_PREFIX, message)
}

/// Success info log emitted when enabled.
pub fn observation_enabled_log(cfg: &ObservationConfig) -> String {
    format!(
        "👁 观察信号已启用 | maxPerToken={} intervalMs={} marketCapThreshold={}",
        cfg.max_per_token, cfg.interval_ms, cfg.market_cap_threshold
    )
}

#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Default)]
pub struct ObservationState {
    pub count: i64,
    pub last_at: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ObservationVerdict {
    Skip {
        reason: &'static str,
    },
    Record {
        trigger: &'static str,
        rating: Option<i64>,
        market_cap: Option<f64>,
        index: i64,
    },
}

impl ObservationVerdict {
    pub fn should_record(&self) -> bool {
        matches!(self, ObservationVerdict::Record { .. })
    }
}

fn factor_number(factors: &Value, key: &str) -> Option<f64> {
    match prop(factors, key) {
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    }
}

fn strict_num_eq(v: Option<&Value>, target: f64) -> bool {
    // JS `===`: only JS numbers equal (strings/bools/null false); JSON number compare.
    match v {
        Some(Value::Number(n)) => n.as_f64().map(|f| f == target).unwrap_or(false),
        _ => false,
    }
}

/// `ObservationSignalService.evaluateCore(...)`.
pub fn evaluate_core(
    factors: &Value,
    state: &ObservationState,
    cfg: &ObservationConfig,
    now_ms: f64,
    already_bought: bool,
) -> ObservationVerdict {
    if already_bought {
        return ObservationVerdict::Skip { reason: "bought" };
    }
    if state.count >= cfg.max_per_token {
        return ObservationVerdict::Skip { reason: "cap" };
    }
    let narrative_hit = strict_num_eq(prop(factors, "narrativeRating"), 2.0)
        || strict_num_eq(prop(factors, "narrativeRating"), 3.0);
    let market_cap = factor_number(factors, "marketCap");
    let market_cap_hit = match market_cap {
        Some(mc) => mc.is_finite() && mc > cfg.market_cap_threshold as f64,
        None => false,
    };
    if !narrative_hit && !market_cap_hit {
        return ObservationVerdict::Skip { reason: "conditions" };
    }
    if state.count > 0 && now_ms - state.last_at < cfg.interval_ms as f64 {
        return ObservationVerdict::Skip { reason: "interval" };
    }
    let trigger = if narrative_hit && market_cap_hit {
        "both"
    } else if narrative_hit {
        "narrative"
    } else {
        "marketcap"
    };
    let rating = if narrative_hit {
        match prop(factors, "narrativeRating") {
            Some(Value::Number(n)) => n.as_f64().map(|f| f as i64),
            _ => None,
        }
    } else {
        None
    };
    ObservationVerdict::Record {
        trigger,
        rating,
        market_cap,
        index: state.count + 1,
    }
}

#[derive(Debug, Clone)]
pub struct ObservationSignalService {
    experiment_id: String,
    cfg: ObservationConfig,
    states: indexmap::IndexMap<String, ObservationState>,
}

impl ObservationSignalService {
    pub fn new(experiment_id: &str, cfg: ObservationConfig) -> Self {
        Self {
            experiment_id: experiment_id.to_string(),
            cfg,
            states: indexmap::IndexMap::new(),
        }
    }

    pub fn cfg(&self) -> &ObservationConfig {
        &self.cfg
    }

    pub fn states(&self) -> &indexmap::IndexMap<String, ObservationState> {
        &self.states
    }

    /// `init()`: paginate 1000 rows/page via `ObservationRepo`, aggregate
    /// per-token `count` and `lastAt = max(created_at ms)`.
    pub fn init(&mut self, repo: &dyn ObservationRepo) -> Result<(), String> {
        const PAGE: usize = 1000;
        self.states.clear();
        let mut offset = 0usize;
        loop {
            let rows = repo
                .list_observe_signals(&self.experiment_id, offset, PAGE)
                .map_err(|e| format!("观察信号状态重建查询失败: {}", e))?;
            let len = rows.len();
            for row in &rows {
                let token = match prop(row, "token_address").and_then(|v| v.as_str()) {
                    Some(t) => t.to_string(),
                    None => match prop(row, "token_address") {
                        Some(v) => crate::entities::js_to_string(v),
                        None => "undefined".to_string(),
                    },
                };
                let created = prop(row, "created_at")
                    .and_then(parse_date_ms)
                    .unwrap_or(f64::NAN);
                let st = self.states.entry(token.clone()).or_insert(ObservationState {
                    count: 0,
                    last_at: 0.0,
                });
                st.count += 1;
                // Math.max(this._states.lastAt, new Date(created_at).getTime())
                st.last_at = if st.last_at.is_nan() || created.is_nan() {
                    f64::NAN
                } else if created > st.last_at {
                    created
                } else {
                    st.last_at
                };
            }
            offset += PAGE;
            if len != PAGE {
                break;
            }
        }
        Ok(())
    }

    /// `evaluate(token, factors, nowMs)`: mutates state first, returns the row
    /// to save (fire-and-forget in engine); write failures never roll back.
    pub fn evaluate(
        &mut self,
        token: &Value,
        factors: &Value,
        now_ms: f64,
        trend_factors: Value,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Option<TradeSignal> {
        let token_key = match prop(token, "token") {
            Some(v) => crate::entities::js_to_string(v),
            None => "undefined".to_string(),
        };
        let state = self.states.get(&token_key).copied().unwrap_or_default();
        let already_bought = matches!(prop(token, "status"), Some(Value::String(s)) if s == "bought");
        let verdict = evaluate_core(factors, &state, &self.cfg, now_ms, already_bought);
        let (trigger, rating, market_cap, index) = match verdict {
            ObservationVerdict::Skip { .. } => return None,
            ObservationVerdict::Record {
                trigger,
                rating,
                market_cap,
                index,
            } => (trigger, rating, market_cap, index),
        };
        self.states.insert(
            token_key,
            ObservationState {
                count: state.count + 1,
                last_at: now_ms,
            },
        );
        Some(self.build_row(token, verdict_fields(trigger, rating, market_cap, index), trend_factors, ids, clock))
    }

    fn build_row(
        &self,
        token: &Value,
        fields: VerdictFields,
        trend_factors: Value,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> TradeSignal {
        let mut parts: Vec<String> = Vec::new();
        if fields.trigger == "narrative" || fields.trigger == "both" {
            parts.push(format!(
                "叙事评级 {}",
                fields.rating.unwrap_or_default()
            ));
        }
        if fields.trigger == "marketcap" || fields.trigger == "both" {
            parts.push(format!("市值 > ${}", self.cfg.market_cap_threshold));
        }
        let reason = format!("观察信号·未交易代币（{}）", parts.join(" + "));
        let token_address_s = match prop(token, "token") {
            Some(v) => crate::entities::js_to_string(v),
            None => String::new(),
        };
        let token_symbol_s = match prop(token, "symbol") {
            Some(v) => crate::entities::js_to_string(v),
            None => String::new(),
        };
        let chain_s = match prop(token, "chain") {
            Some(v) if crate::entities::js_truthy(v) => crate::entities::js_to_string(v),
            _ => "bsc".to_string(),
        };
        let mut observation = Map::new();
        observation.insert("index".to_string(), Value::from(fields.index));
        observation.insert("maxPerToken".to_string(), Value::from(self.cfg.max_per_token));
        observation.insert("trigger".to_string(), Value::String(fields.trigger.to_string()));
        observation.insert(
            "rating".to_string(),
            fields.rating.map(|r| Value::from(r)).unwrap_or(Value::Null),
        );
        observation.insert(
            "marketCap".to_string(),
            match fields.market_cap {
                Some(mc) => Value::from(mc),
                None => Value::Null,
            },
        );
        observation.insert(
            "marketCapThreshold".to_string(),
            Value::from(self.cfg.market_cap_threshold),
        );
        let mut metadata = Map::new();
        metadata.insert("observation".to_string(), Value::Object(observation));
        metadata.insert("strategyId".to_string(), Value::Null);
        metadata.insert("strategyName".to_string(), Value::String("观察信号".to_string()));
        metadata.insert("trendFactors".to_string(), trend_factors);
        let id = ids.uuid_v4();
        let now_ms = clock.now_ms();
        TradeSignal::new_basic(
            id,
            &self.experiment_id,
            &token_address_s,
            &token_symbol_s,
            &chain_s,
            "OBSERVE",
            "hold",
            Value::Null,
            &reason,
            Value::Object(metadata),
            now_ms,
        )
    }
}

struct VerdictFields {
    trigger: &'static str,
    rating: Option<i64>,
    market_cap: Option<f64>,
    index: i64,
}

fn verdict_fields(
    trigger: &'static str,
    rating: Option<i64>,
    market_cap: Option<f64>,
    index: i64,
) -> VerdictFields {
    VerdictFields {
        trigger,
        rating,
        market_cap,
        index,
    }
}

/// TradeSignal.validate() equivalent for OBSERVE rows.
pub fn validate_observation_row(signal: &TradeSignal) -> Result<(), String> {
    let mut errors: Vec<&str> = Vec::new();
    if !crate::entities::js_truthy(&signal.experiment_id) {
        errors.push("experimentId is required");
    }
    if !crate::entities::js_truthy(&signal.token_address) {
        errors.push("tokenAddress is required");
    }
    if !crate::entities::js_truthy(&signal.token_symbol) {
        errors.push("tokenSymbol is required");
    }
    if !crate::entities::js_truthy(&signal.signal_type) {
        errors.push("signalType is required");
    }
    if !matches!(&signal.signal_type, Value::String(s) if matches!(s.as_str(), "BUY" | "SELL" | "OBSERVE")) {
        errors.push("signalType must be BUY, SELL, or OBSERVE");
    }
    if !crate::entities::js_truthy(&signal.action) {
        errors.push("action must be buy, sell, or hold");
    }
    if !matches!(&signal.action, Value::String(s) if matches!(s.as_str(), "buy" | "sell" | "hold")) {
        errors.push("action must be buy, sell, or hold");
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("观察信号行校验失败: {}", errors.join("; ")))
    }
}
