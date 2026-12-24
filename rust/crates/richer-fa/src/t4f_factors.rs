//! M1-T4f 36-key factor emission (`_buildFactorMap` position / latch keys).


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
pub fn build_t4f_factors(state: &TokenState, now_ms: TimeMs, out: &mut crate::types::FactorFields) {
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

    let start_len = out.len();
    out.insert("buyPrice".into(), p("buyPrice"));
    out.insert("buyPriceBnb".into(), p("buyPriceBnb"));
    out.insert("buySignalAt".into(), p("buySignalAt"));
    out.insert("buyExecutedAt".into(), p("buyExecutedAt"));
    out.insert(
        "buyExecutedPriceBnb".into(),
        p("buyExecutedPriceBnb"),
    );
    out.insert("holdDuration".into(), p("holdDuration"));
    out.insert("realHoldDuration".into(), p("realHoldDuration"));
    out.insert("profitPercent".into(), p("profitPercent"));
    out.insert(
        "highestPriceSinceLastBuy".into(),
        p("highestPriceSinceLastBuy"),
    );
    out.insert(
        "drawdownFromHighestSinceLastBuy".into(),
        p("drawdownFromHighestSinceLastBuy"),
    );
    out.insert(
        "peakMarketCapSinceLastBuy".into(),
        p("peakMarketCapSinceLastBuy"),
    );
    out.insert(
        "entryMarketCap".into(),
        coalesce_null(p("entryMarketCap")),
    );
    out.insert(
        "highestHolderCountSinceLastBuy".into(),
        p("highestHolderCountSinceLastBuy"),
    );
    out.insert(
        "holderDrawdownFromHighestSinceLastBuy".into(),
        p("holderDrawdownFromHighestSinceLastBuy"),
    );
    out.insert("peakProfitPct".into(), p("peakProfitPct"));
    out.insert("secSincePeak".into(), coalesce_null(p("secSincePeak")));
    out.insert("mcapPeakBnb".into(), coalesce_null(p("mcapPeakBnb")));
    out.insert(
        "secSinceMcapPeak".into(),
        coalesce_null(p("secSinceMcapPeak")),
    );
    out.insert(
        "mcapRiseHalfSec".into(),
        coalesce_null(p("mcapRiseHalfSec")),
    );
    out.insert(
        "tokenAgeAtMcap40Sec".into(),
        coalesce_null(p("tokenAgeAtMcap40Sec")),
    );
    out.insert(
        "sinceEntryEqualBundleWallets".into(),
        coalesce_null(p("sinceEntryEqualBundleWallets")),
    );
    out.insert(
        "sinceEntryFamousLaunchZoneBuyBnb".into(),
        coalesce_null(p("sinceEntryFamousLaunchZoneBuyBnb")),
    );
    out.insert(
        "sinceEntryFamousLaunchZoneNetBnb".into(),
        coalesce_null(p("sinceEntryFamousLaunchZoneNetBnb")),
    );
    out.insert(
        "sinceEntryFamousLaunchZoneSellBnb".into(),
        coalesce_null(p("sinceEntryFamousLaunchZoneSellBnb")),
    );
    out.insert(
        "sinceEntryFamousNearLaunchBuyBnb".into(),
        coalesce_null(p("sinceEntryFamousNearLaunchBuyBnb")),
    );
    out.insert(
        "sinceEntryFamousNearLaunchBuys".into(),
        coalesce_null(p("sinceEntryFamousNearLaunchBuys")),
    );
    out.insert(
        "secSinceEntrySmallSellBundle".into(),
        coalesce_null(p("secSinceEntrySmallSellBundle")),
    );
    out.insert(
        "entrySmallSellBundleWallets".into(),
        coalesce_zero(p("entrySmallSellBundleWallets")),
    );
    out.insert(
        "entryActTotalBnb30s".into(),
        state_number(state._entry_act_total_bnb30s),
    );
    out.insert(
        "entryWeakZhuangShape".into(),
        state_i64(state._entry_weak_zhuang_shape),
    );
    out.insert(
        "entryPremiseFailed".into(),
        FactorValue::Number(if entry_premise_failed { 1.0 } else { 0.0 }),
    );
    out.insert(
        "boughtByPointType".into(),
        state_string(&state._bought_by_point_type),
    );
    out.insert(
        "lastExitKind".into(),
        state_string(&state._last_exit_kind),
    );
    out.insert(
        "secSinceLastExit".into(),
        state_number(sec_since_last_exit),
    );
    out.insert(
        "lastExitWeakZhuang".into(),
        state_i64(state._last_exit_weak_zhuang),
    );
    out.insert("rebought".into(), state_i64(state._rebought));
    debug_assert_eq!(out.len() - start_len, T4F_KEYS.len());
}
