//! T4b `priceBackToAlmostLaunch` anchor API + pure helper (spec §5.15).
//!
//! JS baseline:
//! - module-level `_cheatGatePriceAnchor: Map<lowercased token, {minVsLaunch: number|null}> | null`
//! - static `markCheatGateEvaluated` / `getCheatGatePriceAnchor` / `clearCheatGatePriceAnchor`
//! - build block L12037–12052 (raw `state.tokenAddress` lookup; `currentVsLaunchPct`
//!   supplied by T4c upstream factors; T4b passes `None` → output null unless the
//!   anchor already carries a finite min).

use indexmap::IndexMap;

use crate::types::{CheatGatePriceAnchor, FactorValue};
use crate::util::js_math_min_values;

pub const ALMOST_LAUNCH_PCT: f64 = 10.0;

/// Pure helper mirroring JS build lines L12037–12052.
///
/// - `token` is the raw `state.tokenAddress` (NOT lowercased; a lowercase key
///   written by `markCheatGateEvaluated` never matches an uppercase token).
/// - `anchors` is the module-level anchor map (`None` = JS `null`).
/// - Mutates `anchor.minVsLaunch` monotonically when `vs_launch` is `Some`
///   (JS `_vsL != null`; `Some(NaN)` propagates through `Math.min` as JS does).
/// - Returns the key domain `Option<i64>`: `Some(1)` when `min <= 10`,
///   `Some(0)` otherwise (including NaN), `None` when no anchor / min is null.
pub fn compute_price_back_to_almost_launch(
    vs_launch: Option<f64>,
    token: &str,
    anchors: &mut Option<IndexMap<String, CheatGatePriceAnchor>>,
) -> Option<i64> {
    if token.is_empty() {
        return None;
    }
    let map = anchors.as_mut()?;
    let anchor = map.get_mut(token)?;
    if let Some(vs) = vs_launch {
        anchor.min_vs_launch = match anchor.min_vs_launch {
            None => Some(vs),
            Some(cur) => Some(js_math_min_values(&[cur, vs])),
        };
    }
    match anchor.min_vs_launch {
        None => None,
        Some(m) => Some(if m <= ALMOST_LAUNCH_PCT { 1 } else { 0 }),
    }
}

pub fn price_back_factor_value(v: Option<i64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x as f64),
        None => FactorValue::Null,
    }
}
