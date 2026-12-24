//! M1-T4g mmShape monitors (`mm-shape-monitor.js` two pure predicates + the
//! loose/strict broken-duration state machines; JS L6392–6440).

use crate::state::TokenState;
use crate::types::{FactorMap, FactorValue, TimeMs};
use crate::util::round_fixed;

pub const MM_SHAPE_LOOSE_KEYS: [&str; 6] = [
    "blockGapLe1Pct16",
    "tradesPerSecSinceLaunch",
    "actTotalBnb",
    "bundle2WalletBnbSharePct",
    "bundle2WalletBnbShareWinPct",
    "currentVsLaunchPct",
];

pub const MM_SHAPE_STRICT_KEYS: [&str; 6] = MM_SHAPE_LOOSE_KEYS;

pub const MM_SHAPE_LOOSE_LINES: [(&str, f64); 5] = [
    ("blockGapLe1Pct16", 60.0),
    ("tradesPerSecSinceLaunch", 1.0),
    ("actTotalBnb", 0.29),
    ("bundle2WalletBnbSharePct", 40.0),
    ("bundle2WalletBnbShareWinPct", 40.0),
];
pub const MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT: f64 = 70.0;

pub const MM_SHAPE_STRICT_LINES: [(&str, f64); 5] = [
    ("blockGapLe1Pct16", 75.0),
    ("tradesPerSecSinceLaunch", 1.25),
    ("actTotalBnb", 1.0),
    ("bundle2WalletBnbSharePct", 50.0),
    ("bundle2WalletBnbShareWinPct", 50.0),
];
pub const MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT: f64 = 75.0;

fn finite_factor(factors: &FactorMap, key: &str) -> Option<f64> {
    match factors.get(key) {
        Some(FactorValue::Number(v)) if v.is_finite() => Some(*v),
        _ => None,
    }
}

fn is_alive(
    factors: Option<&FactorMap>,
    keys: &[&str; 6],
    lines: &[(&str, f64); 5],
    floor_pct: f64,
) -> Option<bool> {
    let factors = factors?;
    for k in keys {
        if finite_factor(factors, k).is_none() {
            return None;
        }
    }
    for (k, line) in lines {
        let v = finite_factor(factors, k)?;
        if v < *line {
            return Some(false);
        }
    }
    let cur_vs = finite_factor(factors, "currentVsLaunchPct")?;
    if cur_vs < floor_pct {
        return Some(false);
    }
    Some(true)
}

/// JS `isMmShapeAliveLoose(factors)`: Some(true)=alive, Some(false)=broken,
/// None=insufficient evidence (missing/non-finite/non-number/None).
pub fn is_mm_shape_alive_loose(factors: Option<&FactorMap>) -> Option<bool> {
    is_alive(
        factors,
        &MM_SHAPE_LOOSE_KEYS,
        &MM_SHAPE_LOOSE_LINES,
        MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
    )
}

/// JS `isMmShapeAliveStrict(factors)`.
pub fn is_mm_shape_alive_strict(factors: Option<&FactorMap>) -> Option<bool> {
    is_alive(
        factors,
        &MM_SHAPE_STRICT_KEYS,
        &MM_SHAPE_STRICT_LINES,
        MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
    )
}

/// JS `_noteMmShapeState` / `_noteMmShapeStrictState` (strict selects the
/// independent field pair). Non-finite `now` returns without touching state;
/// `now < lastEval` is skipped; equal `now` re-evaluates (last wins).
pub fn note_mm_shape_state(
    state: &mut TokenState,
    strict: bool,
    now: TimeMs,
    factors: Option<&FactorMap>,
) {
    if !now.is_finite() {
        return;
    }
    let last_eval = if strict {
        state._mm_shape_strict_last_eval_ms
    } else {
        state._mm_shape_last_eval_ms
    };
    if let Some(le) = last_eval {
        if now < le {
            return;
        }
    }
    let alive = if strict {
        is_mm_shape_alive_strict(factors)
    } else {
        is_mm_shape_alive_loose(factors)
    };
    if strict {
        match alive {
            Some(true) => state._mm_shape_strict_broken_since_ms = None,
            Some(false) => {
                if state._mm_shape_strict_broken_since_ms.is_none() {
                    state._mm_shape_strict_broken_since_ms = Some(now);
                }
            }
            None => state._mm_shape_strict_broken_since_ms = None,
        }
        state._mm_shape_strict_last_eval_ms = Some(now);
    } else {
        match alive {
            Some(true) => state._mm_shape_broken_since_ms = None,
            Some(false) => {
                if state._mm_shape_broken_since_ms.is_none() {
                    state._mm_shape_broken_since_ms = Some(now);
                }
            }
            None => state._mm_shape_broken_since_ms = None,
        }
        state._mm_shape_last_eval_ms = Some(now);
    }
}

/// JS `_mmShapeBrokenSecAt` / `_mmShapeBrokenStrictSecAt`.
pub fn mm_shape_broken_sec_at(state: &TokenState, strict: bool, now: TimeMs) -> f64 {
    let since = if strict {
        state._mm_shape_strict_broken_since_ms
    } else {
        state._mm_shape_broken_since_ms
    };
    let since = match since {
        Some(s) => s,
        None => return 0.0,
    };
    if !now.is_finite() || now < since {
        return 0.0;
    }
    round_fixed((now - since) / 1000.0, 1)
}
