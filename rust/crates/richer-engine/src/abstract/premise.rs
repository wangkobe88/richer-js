//! Buy-premise confirmation engine glue (abstract-engine-mechanisms.md §4.4).
//!
//! Pure helpers (overdue / yields / arm / observe verdict) over the FA
//! `EntryPremise` state and `richer-strategy` registry `NormalizedPremise` data.
//! NOTE: the M1/M3 `entry-premise.js` runtime evaluator (`createPremiseEvaluator`)
//! has not landed in `richer-strategy`; the condition-evaluation step is injected
//! here as a boolean (`holds`) computed by the strategy engine, and
//! `premise_confirm_condition` resolves the effective condition text from the
//! registry (`richer_strategy::strategy::point_types`).

use richer_fa::types::EntryPremise;
use richer_strategy::strategy::point_types;
use richer_strategy::strategy::NormalizedPremise;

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

/// Runtime premise leg maps (built from `PremiseLegIds` + `premise_by_type`).
#[derive(Debug, Clone, Default)]
pub struct PremiseLegRuntime {
    pub premise_leg_ids: Vec<String>,
    pub leg_type_by_leg_id: Vec<(String, String)>,
    pub confirm_leg_ids_by_type: Vec<(String, Vec<String>)>,
}

impl PremiseLegRuntime {
    pub fn is_premise_leg(&self, leg_id: &str) -> bool {
        self.premise_leg_ids.iter().any(|id| id == leg_id)
    }
}

/// `premiseLegYields(legId, ...)`: if `legId` is a premise leg and any of its
/// confirm legs has fired (`triggerCountOf(id) > 0`, gate-rejected counts too),
/// return that confirm leg id (premise leg yields: no emit/cooldown/trigger use).
pub fn premise_leg_yields(
    leg_id: &str,
    runtime: &PremiseLegRuntime,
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
    /// gate failed → `FA.markEntryPremiseFailed`; returns `'due'`
    Failed,
    /// gate passed → `FA.confirmEntryPremise`; returns `'confirmed'`
    Confirmed,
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
