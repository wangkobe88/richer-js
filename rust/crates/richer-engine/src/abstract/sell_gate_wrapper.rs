//! Sell-side gate wrapper: `_initFactorSellFilter` / `_factorSellFilterEvaluate` /
//! `_persistFactorSellFilterSignal` / `_sellDebounceTypeKey`
//! (abstract-engine-mechanisms.md §6.1).
//!
//! Thin engine-side adapter over `richer_analysis::engine_contract` (M3 single
//! implementation) + `sell_point_classifier`; owns only the per-engine state
//! (normalized cfg + per token|leg log/persist dedupe map).

use indexmap::IndexMap;
use richer_analysis::engine_contract::{
    build_blocked_signal_shape, engine_factor_sell_filter_evaluate, engine_init_factor_sell_filter,
    BlockedSignalShape, EngineEvalOutcome, JsThrowError,
};
use richer_analysis::sell_point_classifier::classify_sell_point_type_core;
use richer_strategy::JsVal;

/// Per-engine sell-gate wrapper state.
#[derive(Debug, Clone)]
pub struct SellGateWrapper {
    /// Normalized `factorSellFilter` config (`Null` when absent/off).
    cfg: JsVal,
    cfg_present: bool,
    /// `_factorSellFilterLogSeen`: `${token}|${legId}` → rule.
    log_seen: IndexMap<String, String>,
}

impl Default for SellGateWrapper {
    fn default() -> Self {
        Self {
            cfg: JsVal::Null,
            cfg_present: false,
            log_seen: IndexMap::new(),
        }
    }
}

impl SellGateWrapper {
    pub fn new() -> Self {
        Self::default()
    }

    /// `_initFactorSellFilter(rawCfg)`. Returns logs to emit at startup.
    /// `rawCfg` `null`/`undefined` → absent (early return, no logs).
    pub fn init(
        &mut self,
        raw_cfg: Option<&JsVal>,
        experiment_id: &str,
        policy_by_id: &JsVal,
    ) -> Result<Vec<String>, JsThrowError> {
        let outcome = engine_init_factor_sell_filter(raw_cfg, experiment_id, policy_by_id)?;
        self.cfg = outcome.cfg;
        self.cfg_present = !matches!(
            self.cfg,
            JsVal::Null | JsVal::Undefined
        );
        self.log_seen.clear();
        Ok(outcome.logs)
    }

    /// Whether a factor-sell-filter config is active.
    pub fn cfg_present(&self) -> bool {
        self.cfg_present
    }

    pub fn cfg(&self) -> &JsVal {
        &self.cfg
    }

    pub fn log_seen(&self) -> &IndexMap<String, String> {
        &self.log_seen
    }

    /// `_factorSellFilterEvaluate(token, strategy, factors, nowTs)`.
    ///
    /// Detection legs always pass the filter (T298 fix). Allow path: zero logs,
    /// zero persisted info. Blocked path: dedupe by `token|legId` + same rule.
    pub fn evaluate(
        &mut self,
        active_by_id: Option<&JsVal>,
        policy_by_id: Option<&JsVal>,
        token: &JsVal,
        strategy: &JsVal,
        factors: &JsVal,
        now_ts: f64,
        experiment_id: &str,
    ) -> EngineEvalOutcome {
        engine_factor_sell_filter_evaluate(
            Some(&self.cfg),
            active_by_id,
            policy_by_id,
            token,
            strategy,
            factors,
            now_ts,
            experiment_id,
            &mut self.log_seen,
        )
    }

    /// `_persistFactorSellFilterSignal` pure signal shape builder.
    /// `fallback_now_ms` is `Date.now()` fallback when `now_ts` is non-finite.
    pub fn blocked_signal_shape(
        experiment_id: &JsVal,
        token: &JsVal,
        strategy: &JsVal,
        factors: &JsVal,
        res: &JsVal,
        now_ts: &JsVal,
        fallback_now_ms: f64,
    ) -> BlockedSignalShape {
        build_blocked_signal_shape(
            experiment_id,
            token,
            strategy,
            factors,
            res,
            now_ts,
            fallback_now_ms,
        )
    }
}

/// `_sellDebounceTypeKey(factors, fsf, strategy)`:
/// - no strategy / no `sellDebounceByType` (falsy) → `None`
/// - `fsf.pointType.type` string → that type
/// - else classify sell point type at current factors (`activeById`) → type
pub fn sell_debounce_type_key(
    factors: Option<&JsVal>,
    fsf: Option<&JsVal>,
    strategy: Option<&JsVal>,
    active_by_id: Option<&JsVal>,
) -> Option<String> {
    let strategy = strategy?;
    if !strategy.prop("sellDebounceByType").js_truthy() {
        return None;
    }
    if let Some(fsf_v) = fsf {
        let pt = fsf_v.prop("pointType");
        if pt.is_plain_object() {
            if let JsVal::String(t) = pt.prop("type") {
                return Some(t);
            }
        }
    }
    let factors_v = factors?;
    let active = match active_by_id {
        Some(a) if a.js_truthy() => a.clone(),
        _ => JsVal::Null,
    };
    let pt = classify_sell_point_type_core(factors_v, &active, &JsVal::Null);
    if pt.is_plain_object() {
        if let JsVal::String(t) = pt.prop("type") {
            return Some(t);
        }
    }
    None
}
