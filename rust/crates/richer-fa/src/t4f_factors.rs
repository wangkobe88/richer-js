//! M1-T4f 36-key factor emission (`_buildFactorMap` position / latch keys).

use indexmap::IndexMap;

use crate::position::{position_factors, position_factors_default};
use crate::state::TokenState;
use crate::types::{FactorValue, PositionFactors, TimeMs, T4F_KEYS};
use crate::util::{js_max_zero, round_fixed};

fn as_number(v: Option<&FactorValue>) -> FactorValue {
    match v {
        Some(x) => x.clone(),
        None => FactorValue::Undefined,
    }
}

fn coalesce_null(v: FactorValue) -> FactorValue {
    match v {
        FactorValue::Undefined => FactorValue::Null,
        other => other,
    }
}

fn coalesce_zero(v: FactorValue) -> FactorValue {
    match v {
        FactorValue::Undefined | FactorValue::Null => FactorValue::Number(0.0),
        other => other,
    }
}

fn state_number(v: Option<f64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x),
        None => FactorValue::Null,
    }
}

fn state_i64(v: Option<i64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x as f64),
        None => FactorValue::Null,
    }
}

fn state_string(v: &Option<String>) -> FactorValue {
    match v {
        Some(s) => FactorValue::StrOwned(s.clone()),
        None => FactorValue::Null,
    }
}

/// Build the 36 T4f keys (all own-properties, insertion order = JS mapping
/// order; object key order is irrelevant for fixture comparison).
pub fn build_t4f_factors(state: &TokenState, now_ms: TimeMs) -> IndexMap<String, FactorValue> {
    let selected = match state._last_position_key.as_deref() {
        Some(k) if !k.is_empty() => state._positions.get(k),
        _ => None,
    };
    let pf: PositionFactors = match selected {
        Some(pos) => position_factors(state, pos, now_ms),
        None => position_factors_default(),
    };
    let p = |key: &str| as_number(pf.get(key));

    let entry_premise_failed = match &state._entry_premise {
        Some(ep) => {
            !ep.confirmed
                && (ep.failed
                    || (now_ms.is_finite() && now_ms > ep.since_ms + ep.timeout_ms))
        }
        None => false,
    };
    let sec_since_last_exit = match state._last_exit_at {
        Some(at) if now_ms.is_finite() => Some(js_max_zero(round_fixed(
            (now_ms - at) / 1000.0,
            2,
        ))),
        _ => None,
    };

    let mut out: IndexMap<String, FactorValue> = IndexMap::new();
    out.insert("buyPrice".to_string(), p("buyPrice"));
    out.insert("buyPriceBnb".to_string(), p("buyPriceBnb"));
    out.insert("buySignalAt".to_string(), p("buySignalAt"));
    out.insert("buyExecutedAt".to_string(), p("buyExecutedAt"));
    out.insert(
        "buyExecutedPriceBnb".to_string(),
        p("buyExecutedPriceBnb"),
    );
    out.insert("holdDuration".to_string(), p("holdDuration"));
    out.insert("realHoldDuration".to_string(), p("realHoldDuration"));
    out.insert("profitPercent".to_string(), p("profitPercent"));
    out.insert(
        "highestPriceSinceLastBuy".to_string(),
        p("highestPriceSinceLastBuy"),
    );
    out.insert(
        "drawdownFromHighestSinceLastBuy".to_string(),
        p("drawdownFromHighestSinceLastBuy"),
    );
    out.insert(
        "peakMarketCapSinceLastBuy".to_string(),
        p("peakMarketCapSinceLastBuy"),
    );
    out.insert(
        "entryMarketCap".to_string(),
        coalesce_null(p("entryMarketCap")),
    );
    out.insert(
        "highestHolderCountSinceLastBuy".to_string(),
        p("highestHolderCountSinceLastBuy"),
    );
    out.insert(
        "holderDrawdownFromHighestSinceLastBuy".to_string(),
        p("holderDrawdownFromHighestSinceLastBuy"),
    );
    out.insert("peakProfitPct".to_string(), p("peakProfitPct"));
    out.insert("secSincePeak".to_string(), coalesce_null(p("secSincePeak")));
    out.insert("mcapPeakBnb".to_string(), coalesce_null(p("mcapPeakBnb")));
    out.insert(
        "secSinceMcapPeak".to_string(),
        coalesce_null(p("secSinceMcapPeak")),
    );
    out.insert(
        "mcapRiseHalfSec".to_string(),
        coalesce_null(p("mcapRiseHalfSec")),
    );
    out.insert(
        "tokenAgeAtMcap40Sec".to_string(),
        coalesce_null(p("tokenAgeAtMcap40Sec")),
    );
    out.insert(
        "sinceEntryEqualBundleWallets".to_string(),
        coalesce_null(p("sinceEntryEqualBundleWallets")),
    );
    out.insert(
        "sinceEntryFamousLaunchZoneBuyBnb".to_string(),
        coalesce_null(p("sinceEntryFamousLaunchZoneBuyBnb")),
    );
    out.insert(
        "sinceEntryFamousLaunchZoneNetBnb".to_string(),
        coalesce_null(p("sinceEntryFamousLaunchZoneNetBnb")),
    );
    out.insert(
        "sinceEntryFamousLaunchZoneSellBnb".to_string(),
        coalesce_null(p("sinceEntryFamousLaunchZoneSellBnb")),
    );
    out.insert(
        "sinceEntryFamousNearLaunchBuyBnb".to_string(),
        coalesce_null(p("sinceEntryFamousNearLaunchBuyBnb")),
    );
    out.insert(
        "sinceEntryFamousNearLaunchBuys".to_string(),
        coalesce_null(p("sinceEntryFamousNearLaunchBuys")),
    );
    out.insert(
        "secSinceEntrySmallSellBundle".to_string(),
        coalesce_null(p("secSinceEntrySmallSellBundle")),
    );
    out.insert(
        "entrySmallSellBundleWallets".to_string(),
        coalesce_zero(p("entrySmallSellBundleWallets")),
    );
    out.insert(
        "entryActTotalBnb30s".to_string(),
        state_number(state._entry_act_total_bnb30s),
    );
    out.insert(
        "entryWeakZhuangShape".to_string(),
        state_i64(state._entry_weak_zhuang_shape),
    );
    out.insert(
        "entryPremiseFailed".to_string(),
        FactorValue::Number(if entry_premise_failed { 1.0 } else { 0.0 }),
    );
    out.insert(
        "boughtByPointType".to_string(),
        state_string(&state._bought_by_point_type),
    );
    out.insert(
        "lastExitKind".to_string(),
        state_string(&state._last_exit_kind),
    );
    out.insert(
        "secSinceLastExit".to_string(),
        state_number(sec_since_last_exit),
    );
    out.insert(
        "lastExitWeakZhuang".to_string(),
        state_i64(state._last_exit_weak_zhuang),
    );
    out.insert("rebought".to_string(), state_i64(state._rebought));
    debug_assert_eq!(out.len(), T4F_KEYS.len());
    out
}
