//! M1-T4g organic shape predicate + as-of latch (JS L1460–1487 / L6456–6465).

use richer_core::jsnum;

use crate::state::TokenState;
use crate::types::{FactorMap, FactorValue, TimeMs};

/// Single source of truth for the 12 organic dependency keys (also used by T4i).
pub const ORGANIC_SHAPE_DEPENDENCY_KEYS: [&str; 12] = [
    "tokenAgeSec",
    "actTotalBnb",
    "tradesPerSecSinceLaunch",
    "blockGapLe1Pct16",
    "bundle2WalletBnbSharePct",
    "firstBlockBuySupplyPct",
    "launchBundleClusterSharePct",
    "currentVsLaunchPct",
    "tradedBlkCount",
    "minMaxBlockSpan",
    "gmgnRouterBuySharePct",
    "riseSpeed",
];

fn finite_factor(factors: &FactorMap, key: &str) -> Option<f64> {
    match factors.get(key) {
        Some(FactorValue::Number(v)) if v.is_finite() => Some(*v),
        _ => None,
    }
}

fn ge(factors: &FactorMap, key: &str, line: f64) -> bool {
    match finite_factor(factors, key) {
        Some(v) => v >= line,
        None => false,
    }
}

fn le(factors: &FactorMap, key: &str, line: f64) -> bool {
    match finite_factor(factors, key) {
        Some(v) => v <= line,
        None => false,
    }
}

fn lt(factors: &FactorMap, key: &str, line: f64) -> bool {
    match finite_factor(factors, key) {
        Some(v) => v < line,
        None => false,
    }
}

/// JS `_isOrganicShapeMatched(factors)` (14 clauses / 12 unique keys).
pub fn is_organic_shape_matched(factors: Option<&FactorMap>) -> bool {
    let f = match factors {
        Some(f) => f,
        None => return false,
    };
    if !ge(f, "tokenAgeSec", 3.0) {
        return false;
    }
    if !ge(f, "actTotalBnb", 2.1) {
        return false;
    }
    if !ge(f, "tradesPerSecSinceLaunch", 1.5) {
        return false;
    }
    if !ge(f, "blockGapLe1Pct16", 80.0) {
        return false;
    }
    if !ge(f, "bundle2WalletBnbSharePct", 60.0) {
        return false;
    }
    if !lt(f, "firstBlockBuySupplyPct", 25.0) {
        return false;
    }
    if !le(f, "launchBundleClusterSharePct", 40.0) {
        return false;
    }
    if !ge(f, "currentVsLaunchPct", 80.0) || !le(f, "currentVsLaunchPct", 300.0) {
        return false;
    }
    if !ge(f, "tradedBlkCount", 5.0) || !le(f, "tradedBlkCount", 70.0) {
        return false;
    }
    if !ge(f, "minMaxBlockSpan", 5.0) {
        return false;
    }
    if !le(f, "gmgnRouterBuySharePct", 60.0) {
        return false;
    }
    if !ge(f, "riseSpeed", 450.0) {
        return false;
    }
    true
}

/// JS `_noteOrganicShapeState(state, now, factors)`. Returns seconds since
/// last organic match (`Math.round(((now - lastMs)/1000)*100)/100`) or None.
/// Non-finite now returns None without touching state. `now < lastEval` skips
/// advance but still reads the old latch.
pub fn note_organic_shape_state(
    state: &mut TokenState,
    now: TimeMs,
    factors: Option<&FactorMap>,
) -> Option<f64> {
    if !now.is_finite() {
        return None;
    }
    let advance = match state._organic_shape_last_eval_ms {
        None => true,
        Some(le) => now >= le,
    };
    if advance {
        if is_organic_shape_matched(factors) {
            state._organic_shape_last_ms = Some(now);
        }
        state._organic_shape_last_eval_ms = Some(now);
    }
    let last_ms = state._organic_shape_last_ms?;
    if !now.is_finite() || now < last_ms {
        return None;
    }
    Some(jsnum::round(((now - last_ms) / 1000.0) * 100.0) / 100.0)
}
