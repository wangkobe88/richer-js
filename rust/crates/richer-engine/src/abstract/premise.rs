//! Buy-premise confirmation engine glue (abstract-engine-mechanisms.md §4.4).
//!
//! Pure helpers (overdue / yields / arm / observe verdict) over the FA
//! `EntryPremise` state and `richer-strategy` registry `NormalizedPremise` data.
//! NOTE: the M1/M3 `entry-premise.js` runtime evaluator (`createPremiseEvaluator`)
//! has not landed in `richer-strategy`; the condition-evaluation step is injected
//! here as a boolean (`holds`) computed by the strategy engine, and
//! `premise_confirm_condition` resolves the effective condition text from the
//! registry (`richer_strategy::strategy::point_types`).

use richer_fa::types::{EntryPremise, EntryPremiseInput, PremiseArg};
use richer_strategy::condition_evaluator::ConditionEvaluator;
use richer_strategy::js_value::FactorResults;
use richer_strategy::strategy::point_types;
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{NormalizedPremise, PointTypeInfo, PremiseLegIds};

/// `premiseOverdue(premise, nowMs)`: strict `nowMs > sinceMs + timeoutMs`,
/// `confirmed` always false; non-finite now → false.
pub fn premise_overdue(premise: Option<&EntryPremise>, now_ms: f64) -> bool {
    match premise {
        Some(p) => {
            !p.confirmed
                && now_ms.is_finite()
                && now_ms > p.since_ms + p.timeout_ms
        }
        None => false,
    }
}

/// `_premiseObserve` verdict.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PremiseObserveVerdict {
    /// no premise / confirmed / already checking / checking lock lost
    None,
    /// confirm-gate must be evaluated asynchronously (`_premiseConfirmGate`)
    Holds,
    /// premise condition held and confirm gate is off / not unified → confirmed now
    Confirmed,
    /// failed flag or overdue → run premise fail-exit sell path
    Due,
    /// waiting for condition or timeout
    Wait,
}

/// Pure `_premiseObserve` decision:
/// - `!premise || confirmed || checking` → None
/// - `failed` → Due
/// - `holds` → Holds when `confirmGate !== false && unified`, else Confirmed
/// - otherwise `premiseOverdue ? Due : Wait`
pub fn premise_observe_verdict(
    premise: Option<&EntryPremise>,
    holds: bool,
    unified_gate_layer: bool,
    now_ms: f64,
) -> PremiseObserveVerdict {
    let p = match premise {
        Some(p) => p,
        None => return PremiseObserveVerdict::None,
    };
    if p.confirmed || p.checking {
        return PremiseObserveVerdict::None;
    }
    if p.failed {
        return PremiseObserveVerdict::Due;
    }
    if holds {
        if p.confirm_gate && unified_gate_layer {
            PremiseObserveVerdict::Holds
        } else {
            PremiseObserveVerdict::Confirmed
        }
    } else if premise_overdue(Some(p), now_ms) {
        PremiseObserveVerdict::Due
    } else {
        PremiseObserveVerdict::Wait
    }
}

/// `_premiseArmAtFill` decision.
#[derive(Debug, Clone, PartialEq)]
pub struct PremiseArmSpec {
    pub confirm_type_id: String,
    pub since_ms: f64,
    pub timeout_ms: f64,
    pub confirm_gate: bool,
    pub confirm_condition: Option<String>,
}

/// Resolve premise arm spec for a fill point type.
/// `None` → clear premise (`FA.setEntryPremise(addr, null)`); `Some` → arm.
pub fn premise_arm_spec(
    premise_by_type: &[(String, NormalizedPremise)],
    point_type_id: Option<&str>,
    fill_ms: f64,
) -> Option<PremiseArmSpec> {
    let id = point_type_id?;
    let (_, p) = premise_by_type.iter().find(|(k, _)| k == id)?;
    Some(PremiseArmSpec {
        confirm_type_id: p.confirm_type_id.clone(),
        since_ms: fill_ms,
        timeout_ms: p.timeout_ms,
        confirm_gate: p.confirm_gate,
        confirm_condition: p.confirm_condition.clone(),
    })
}

/// Reuse M3 `PremiseLegIds` as the single runtime leg-id truth source (B7).
pub type PremiseLegRuntime = PremiseLegIds;

pub fn premise_leg_is_premise_leg(runtime: &PremiseLegIds, leg_id: &str) -> bool {
    runtime.premise_leg_ids.iter().any(|id| id == leg_id)
}

/// `premiseLegYields(legId, ...)`: if `legId` is a premise leg and any of its
/// confirm legs has fired (`triggerCountOf(id) > 0`, gate-rejected counts too),
/// return that confirm leg id (premise leg yields: no emit/cooldown/trigger use).
pub fn premise_leg_yields(
    leg_id: &str,
    runtime: &PremiseLegIds,
    trigger_count_of: &dyn Fn(&str) -> u64,
) -> Option<String> {
    let type_id = runtime
        .leg_type_by_leg_id
        .iter()
        .find(|(leg, _)| leg == leg_id)
        .map(|(_, t)| t.clone())?;
    let confirm_legs = runtime
        .confirm_leg_ids_by_type
        .iter()
        .find(|(t, _)| *t == type_id)
        .map(|(_, ids)| ids.clone())?;
    for id in &confirm_legs {
        if trigger_count_of(id) > 0 {
            return Some(id.clone());
        }
    }
    None
}

/// `_premiseTypeOfConfirm(confirmTypeId)`: first premise type whose confirmType
/// matches, in insertion order.
pub fn premise_type_of_confirm(
    premise_by_type: &[(String, NormalizedPremise)],
    confirm_type_id: &str,
) -> Option<String> {
    premise_by_type
        .iter()
        .find(|(_, p)| p.confirm_type_id == confirm_type_id)
        .map(|(k, _)| k.clone())
}

/// Effective confirm condition text: `confirmCondition` override (non-empty
/// string) else registry point type condition; `None` if neither exists.
pub fn premise_confirm_condition(
    confirm_type_id: &str,
    confirm_condition: Option<&str>,
) -> Option<String> {
    if let Some(c) = confirm_condition {
        if !c.is_empty() {
            return Some(c.to_string());
        }
    }
    point_types()
        .iter()
        .find(|t| t.id == confirm_type_id)
        .and_then(|t| t.condition.clone())
        .filter(|c| !c.is_empty())
}

/// Confirm-gate post-evaluation outcome (`_premiseConfirmGate`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PremiseConfirmGateOutcome {
    /// `!_premiseEnabled || !p || p.confirmed || !p.checking` → `'none'`
    None,
    /// gate failed → `FA.markEntryPremiseFailed`; returns `'due'`
    Failed,
    /// gate passed → `FA.confirmEntryPremise`; returns `'confirmed'`
    Confirmed,
    /// evaluation exception → `'error'` (treated as unconfirmed)
    Error,
}

pub fn premise_confirm_gate_outcome(gate_pass: bool) -> PremiseConfirmGateOutcome {
    if gate_pass {
        PremiseConfirmGateOutcome::Confirmed
    } else {
        PremiseConfirmGateOutcome::Failed
    }
}

pub const PREMISE_CONFIRMED_LOG: &str = "前提已确认";
pub const PREMISE_CONFIRMED_GATE_LOG: &str = "前提已确认（确认帧补门通过）";
pub const PREMISE_FAIL_EXIT_LOG: &str =
    "前提不成立 → 置前提失效交因子卖腿离场（premiseFailExit）";
pub const PREMISE_EVAL_ERROR_LOG: &str =
    "前提确认补门评估异常（按未确认处理：时限到了照常离场）";


// ───────────────────────────── B7 frozen runtime interface ─────────────────────────────

pub const PREMISE_FAIL_FACTOR: &str = "entryPremiseFailed";

/// `isPremiseFailLeg(leg)`: condition / conditionText contains `entryPremiseFailed`.
pub fn is_premise_fail_leg(condition: Option<&str>, condition_text: Option<&str>) -> bool {
    let text = condition.filter(|s| !s.is_empty()).or(condition_text).unwrap_or("");
    text.contains(PREMISE_FAIL_FACTOR)
}

/// FA per-token premise state surface (implemented by `richer_fa::FactorAggregator`).
pub trait PremiseState {
    fn get_entry_premise(&self, token: &str) -> Option<EntryPremise>;
    fn set_entry_premise(&mut self, token: &str, arg: PremiseArg) -> bool;
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool;
    fn release_entry_premise_checking(&mut self, token: &str);
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool;
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool;
    fn revert_entry_anchors(&mut self, token: &str) -> bool;
}

impl PremiseState for richer_fa::FactorAggregator {
    fn get_entry_premise(&self, token: &str) -> Option<EntryPremise> {
        self.get_entry_premise(token)
    }
    fn set_entry_premise(&mut self, token: &str, arg: PremiseArg) -> bool {
        self.set_entry_premise(token, arg)
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        self.mark_entry_premise_checking(token)
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        self.release_entry_premise_checking(token)
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        self.confirm_entry_premise(token, at_ms)
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        self.mark_entry_premise_failed(token)
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.revert_entry_anchors(token)
    }
}

/// `createPremiseEvaluator(registry)` — condition evaluator cached by
/// `(confirmTypeId, override)`. NOTE (owner coordination B7): the JS owner is
/// `richer-strategy::entry_premise`; this engine wrapper delegates to
/// `richer_strategy::ConditionEvaluator` + registry condition text and is
/// registered for migration to `richer-strategy` (`createPremiseEvaluator`).
pub struct PremiseEvaluator {
    evaluator: ConditionEvaluator,
    registry_conditions: Vec<(String, String)>,
}

impl Default for PremiseEvaluator {
    fn default() -> Self {
        Self::new()
    }
}

impl PremiseEvaluator {
    pub fn new() -> Self {
        let registry_conditions = point_types()
            .iter()
            .filter_map(|t| t.condition.clone().map(|c| (t.id.clone(), c)))
            .collect();
        Self {
            evaluator: ConditionEvaluator::new(),
            registry_conditions,
        }
    }

    pub fn with_registry(registry: &[(String, String)]) -> Self {
        Self {
            evaluator: ConditionEvaluator::new(),
            registry_conditions: registry.to_vec(),
        }
    }

    /// `holds(confirmTypeId, factors, confirmCondition = null)`.
    pub fn holds(
        &self,
        confirm_type_id: &str,
        factors: Option<&FactorResults>,
        confirm_condition: Option<&str>,
    ) -> bool {
        let factors = match factors {
            Some(f) => match f {
                FactorResults::Null | FactorResults::Undefined => return false,
                other => other,
            },
            None => return false,
        };
        let override_cond = confirm_condition.filter(|s| !s.is_empty());
        let cond = match override_cond {
            Some(c) => c,
            None => match self
                .registry_conditions
                .iter()
                .find(|(id, _)| id == confirm_type_id)
                .map(|(_, c)| c.as_str())
            {
                Some(c) if !c.is_empty() => c,
                _ => return false,
            },
        };
        match self.evaluator.evaluate_str(cond, factors) {
            Ok(true) => true,
            _ => false,
        }
    }
}

/// `_premiseArmAtFill(tokenAddress, pointTypeId, fillMs)`.
pub fn premise_arm_at_fill(
    enabled: bool,
    premise_by_type: &[(String, NormalizedPremise)],
    point_type_id: Option<&str>,
    fill_ms: f64,
    state: &mut dyn PremiseState,
    token_address: &str,
) -> bool {
    if !enabled {
        return false;
    }
    let spec = premise_arm_spec(premise_by_type, point_type_id, fill_ms);
    match spec {
        None => {
            state.set_entry_premise(token_address, PremiseArg::Clear);
            false
        }
        Some(spec) => state.set_entry_premise(
            token_address,
            PremiseArg::Set(EntryPremiseInput {
                confirm_type_id: Some(spec.confirm_type_id),
                since_ms: Some(spec.since_ms),
                timeout_ms: Some(spec.timeout_ms),
                confirm_gate: Some(spec.confirm_gate),
                confirm_condition: spec.confirm_condition,
                confirm_condition_invalid: false,
            }),
        ),
    }
}

/// `_premiseObserve(tokenAddress, factors, nowMs)` with FA state writes:
/// `markEntryPremiseChecking` false → `None`; direct-confirm branch writes
/// `confirmEntryPremise(addr, nowMs)`.
pub fn premise_observe(
    enabled: bool,
    state: &mut dyn PremiseState,
    token_address: &str,
    holds: bool,
    unified_gate_layer: bool,
    now_ms: f64,
) -> PremiseObserveVerdict {
    if !enabled {
        return PremiseObserveVerdict::None;
    }
    let p = match state.get_entry_premise(token_address) {
        Some(p) => p,
        None => return PremiseObserveVerdict::None,
    };
    if p.confirmed || p.checking {
        return PremiseObserveVerdict::None;
    }
    if p.failed {
        return PremiseObserveVerdict::Due;
    }
    if holds {
        if p.confirm_gate && unified_gate_layer {
            if state.mark_entry_premise_checking(token_address) {
                PremiseObserveVerdict::Holds
            } else {
                PremiseObserveVerdict::None
            }
        } else {
            state.confirm_entry_premise(token_address, Some(now_ms));
            PremiseObserveVerdict::Confirmed
        }
    } else if premise_overdue(Some(&p), now_ms) {
        PremiseObserveVerdict::Due
    } else {
        PremiseObserveVerdict::Wait
    }
}

/// `_premiseThrottleUnanchor(strategy, tokenAddress, nowMs)`.
pub fn premise_throttle_unanchor(
    enabled: bool,
    premise_leg_ids: &PremiseLegIds,
    strategy_id: &str,
    token_address: &str,
    now_ms: f64,
    throttle: &mut richer_core::buy_signal_throttle::BuySignalThrottle,
) -> bool {
    if !enabled || !premise_leg_is_premise_leg(premise_leg_ids, strategy_id) {
        return false;
    }
    throttle.unanchor(token_address, now_ms)
}

/// `_revertPremiseRound(token, sellTimeMs)` — remove last completed pair and
/// revert FA entry anchors (7 keys) on success.
pub fn revert_premise_round(
    enabled: bool,
    pool: &mut crate::token_pool::TokenPool,
    state: &mut dyn PremiseState,
    token_address: &str,
    chain: Option<&str>,
    sell_time_ms: f64,
) -> bool {
    if !enabled {
        return false;
    }
    let ok = pool.remove_last_completed_pair(token_address, chain, sell_time_ms);
    if ok {
        state.revert_entry_anchors(token_address);
    }
    ok
}

/// `_premiseConfirmLegStrategy(typeId)` — first strategy whose id is in the
/// confirm leg id set; returns `{id, signalGate: leg.signalGate || null}` or
/// `{signalGate: null}`.
pub fn premise_confirm_leg_strategy(
    type_id: Option<&str>,
    runtime: &PremiseLegIds,
    strategies: &[(String, JsVal)],
) -> JsVal {
    let ids: Option<&Vec<String>> = type_id.and_then(|tid| {
        runtime
            .confirm_leg_ids_by_type
            .iter()
            .find(|(t, _)| t == tid)
            .map(|(_, ids)| ids)
    });
    if let Some(ids) = ids {
        for (sid, gate) in strategies {
            if ids.iter().any(|i| i == sid) {
                let signal_gate = if gate.js_truthy() {
                    gate.clone()
                } else {
                    JsVal::Null
                };
                return JsVal::object_pairs([
                    ("id", JsVal::String(sid.clone())),
                    ("signalGate", signal_gate),
                ]);
            }
        }
    }
    JsVal::object_pairs([("signalGate", JsVal::Null)])
}

/// Callback payload passed to `_gateLayerEvaluate` by `_premiseConfirmGate`
/// (proxy masks `_updateSignalMetadata` / `_updateSignalStatus` so no signal
/// row / trigger / cooldown / FP retry is written).
#[derive(Debug, Clone)]
pub struct PremiseConfirmGateCall {
    pub token_address: String,
    pub point_type_info: JsVal,
    pub point_type_policy: JsVal,
    pub anchor_ms: Option<f64>,
    pub fire_price_bnb: f64,
    pub strategy_name: &'static str,
    pub signal_created_at: f64,
    pub confirm_leg_strategy: JsVal,
}

pub const PREMISE_CONFIRM_GATE_STRATEGY_NAME: &str = "前提确认补门";

/// `_premiseConfirmGate(token, factors, nowMs)` full orchestration:
/// classify point type at confirm frame → `stripConfirmGateSkipArms` →
/// gate evaluate (sync callback) → fail `markEntryPremiseFailed`/'due' or
/// pass `confirmEntryPremise`/'confirmed'; exception → 'error'; `finally`
/// releases `checking`.
#[allow(clippy::too_many_arguments)]
pub fn premise_confirm_gate(
    enabled: bool,
    state: &mut dyn PremiseState,
    token_address: &str,
    factors: &FactorResults,
    fire_price_bnb: f64,
    now_ms: f64,
    anchor_ms: Option<f64>,
    premise_by_type: &[(String, NormalizedPremise)],
    runtime: &PremiseLegIds,
    strategies: &[(String, JsVal)],
    classify: &dyn Fn(&FactorResults) -> Option<PointTypeInfo>,
    gate_eval: &mut dyn FnMut(&PremiseConfirmGateCall) -> Result<bool, String>,
) -> PremiseConfirmGateOutcome {
    let p = match state.get_entry_premise(token_address) {
        Some(p) if enabled && !p.confirmed && p.checking => p,
        _ => return PremiseConfirmGateOutcome::None,
    };
    // try { ... } finally { FA.releaseEntryPremiseChecking(addr) }
    let pt_info = classify(factors);
    let stripped_policy: Option<JsVal> = match &pt_info {
        Some(info) => {
            let stripped = richer_analysis::factor_checks::registry::strip_confirm_gate_skip_arms(&info.policy);
            Some(match stripped {
                Some(new_policy) => new_policy,
                None => info.policy.clone(),
            })
        }
        None => None,
    };
    let pt_info_js = match &pt_info {
        Some(info) => info.to_js_val(),
        None => JsVal::object_pairs([
            ("type", JsVal::String(p.confirm_type_id.clone())),
            ("label", JsVal::String(p.confirm_type_id.clone())),
            (
                "policy",
                stripped_policy.clone().unwrap_or(JsVal::Null),
            ),
            ("version", JsVal::Null),
            ("snapshot", JsVal::object_pairs(Vec::<(String, JsVal)>::new())),
        ]),
    };
    let confirm_type_id = premise_type_of_confirm(premise_by_type, &p.confirm_type_id);
    let confirm_leg_strategy =
        premise_confirm_leg_strategy(confirm_type_id.as_deref(), runtime, strategies);
    let call = PremiseConfirmGateCall {
        token_address: token_address.to_string(),
        point_type_info: pt_info_js,
        point_type_policy: stripped_policy.unwrap_or(JsVal::Null),
        anchor_ms,
        fire_price_bnb,
        strategy_name: PREMISE_CONFIRM_GATE_STRATEGY_NAME,
        signal_created_at: now_ms,
        confirm_leg_strategy,
    };
    let eval_result = gate_eval(&call);
    // If premise was cleared during evaluation → 'none'.
    let still_present = state.get_entry_premise(token_address).is_some();
    let outcome = if !still_present {
        PremiseConfirmGateOutcome::None
    } else {
        match eval_result {
            Err(_) => PremiseConfirmGateOutcome::Error,
            Ok(true) => {
                state.confirm_entry_premise(token_address, Some(now_ms));
                PremiseConfirmGateOutcome::Confirmed
            }
            Ok(false) => {
                state.mark_entry_premise_failed(token_address);
                PremiseConfirmGateOutcome::Failed
            }
        }
    };
    state.release_entry_premise_checking(token_address);
    outcome
}

/// `_scanPremiseExit(nowMs)` orchestration over holdings.
#[derive(Debug, Clone)]
pub struct PremiseScanHolding {
    pub token_address: String,
    /// `token 须 bought` and not selling/buying (caller filters busy states).
    pub bought: bool,
    pub busy: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PremiseScanAction {
    Verdict(PremiseObserveVerdict),
    ConfirmGate(PremiseConfirmGateOutcome),
    SellEvaluated { token_address: String, refreshed_factors: bool },
}

#[allow(clippy::too_many_arguments)]
pub fn premise_scan_exit(
    enabled: bool,
    fail_exit_active: bool,
    state: &mut dyn PremiseState,
    evaluator: &PremiseEvaluator,
    unified_gate_layer: bool,
    holdings: &[PremiseScanHolding],
    now_ms: f64,
    premise_by_type: &[(String, NormalizedPremise)],
    runtime: &PremiseLegIds,
    strategies: &[(String, JsVal)],
    build_factors: &mut dyn FnMut(&str, f64) -> Option<FactorResults>,
    fire_price_of: &dyn Fn(&FactorResults) -> f64,
    anchor_ms: Option<f64>,
    classify: &dyn Fn(&FactorResults) -> Option<PointTypeInfo>,
    gate_eval: &mut dyn FnMut(&PremiseConfirmGateCall) -> Result<bool, String>,
    evaluate_sell_path: &mut dyn FnMut(&str, &FactorResults, f64),
) -> Vec<PremiseScanAction> {
    let mut actions = Vec::new();
    if !enabled || !fail_exit_active {
        return actions;
    }
    for h in holdings {
        if h.token_address.is_empty() {
            continue;
        }
        let p = match state.get_entry_premise(&h.token_address) {
            Some(p) if !p.confirmed => p,
            _ => continue,
        };
        if h.busy || !h.bought {
            continue;
        }
        let factors = match build_factors(&h.token_address, now_ms) {
            Some(f) => f,
            None => continue,
        };
        let holds = evaluator.holds(&p.confirm_type_id, Some(&factors), p.confirm_condition.as_deref());
        let verdict = premise_observe(
            enabled,
            state,
            &h.token_address,
            holds,
            unified_gate_layer,
            now_ms,
        );
        actions.push(PremiseScanAction::Verdict(verdict));
        match verdict {
            PremiseObserveVerdict::Due => {
                evaluate_sell_path(&h.token_address, &factors, now_ms);
                actions.push(PremiseScanAction::SellEvaluated {
                    token_address: h.token_address.clone(),
                    refreshed_factors: false,
                });
            }
            PremiseObserveVerdict::Holds => {
                let out = premise_confirm_gate(
                    enabled,
                    state,
                    &h.token_address,
                    &factors,
                    fire_price_of(&factors),
                    now_ms,
                    anchor_ms,
                    premise_by_type,
                    runtime,
                    strategies,
                    classify,
                    gate_eval,
                );
                actions.push(PremiseScanAction::ConfirmGate(out));
                if out == PremiseConfirmGateOutcome::Failed {
                    if let Some(f2) = build_factors(&h.token_address, now_ms) {
                        evaluate_sell_path(&h.token_address, &f2, now_ms);
                        actions.push(PremiseScanAction::SellEvaluated {
                            token_address: h.token_address.clone(),
                            refreshed_factors: true,
                        });
                    }
                }
            }
            _ => {}
        }
    }
    actions
}
