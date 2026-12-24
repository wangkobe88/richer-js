//! M1-T4g 31-key emission orchestration: group-level all-or-nothing slow-path
//! semantics + full-path state advancement at the tail (JS L10593–10615,
//! L10715–10719, L10781–10786, L11302–11310, L11624–11639, L12070–12086).

use indexmap::IndexSet;

use crate::config::FactorParams;
use crate::dip::{self, DipFactors};
use crate::epr::{self, EarlyPullbackHoldFactors};
use crate::market::{self, MarketSnapshot};
use crate::mm_shape;
use crate::organic;
use crate::post_peak::{self, PostPeakScalars};
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{FactorMap, FactorValue, TimeMs};

fn need(key: &str, needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => set.contains(key),
    }
}

fn need_any(keys: &[&str], needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => keys.iter().any(|k| set.contains(*k)),
    }
}

fn opt_num(v: Option<f64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x),
        None => FactorValue::Null,
    }
}

fn mkt_num<F: Fn(&MarketSnapshot) -> f64>(mkt: &Option<MarketSnapshot>, sel: F) -> FactorValue {
    match mkt {
        Some(m) => FactorValue::Number(sel(m)),
        None => FactorValue::Null,
    }
}

fn mkt_opt<F: Fn(&MarketSnapshot) -> Option<f64>>(
    mkt: &Option<MarketSnapshot>,
    sel: F,
) -> FactorValue {
    match mkt {
        Some(m) => opt_num(sel(m)),
        None => FactorValue::Null,
    }
}

/// Insert the T4g keys into `factors` and run the T4g tail state advancement.
///
/// `needed` is the *effective* needed key set (raw neededKeys ∪ 12 organic
/// deps when `secSinceOrganicShape` was requested); `None` = full build.
/// Emission order: EPR 5 → dip 5 → postPeak 4 → market 14 → (T4h injection
/// slot reserved here) → mmShape loose/strict → secSinceOrganicShape.
pub(crate) fn build_t4g_factors(
    state: &mut TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    shared: &mut SharedFaState,
    factors: &mut FactorMap,
    needed: Option<&IndexSet<String>>,
) {
    // `_mkt` is resolved before the literal in JS (memo side effect on call).
    let mkt: Option<MarketSnapshot> = if need_any(&market::MARKET_SNAPSHOT_FACTOR_KEYS, needed) {
        market::get_market_snapshot(shared, now_ms, fp)
    } else {
        None
    };

    let dip_vals: DipFactors = if need_any(&dip::DIP_FACTOR_KEYS, needed) {
        dip::dip_factors(state, now_ms)
    } else {
        DipFactors::defaults()
    };

    let epr_vals: EarlyPullbackHoldFactors =
        if need_any(&epr::EARLY_PULLBACK_HOLD_FACTOR_KEYS, needed) {
            epr::early_pullback_hold_factors(state, now_ms)
        } else {
            EarlyPullbackHoldFactors::empty()
        };

    let post_liq: Option<f64> = if need("postPeakLiqPct", needed) {
        post_peak::post_peak_liq_pct_of(Some(&state._sec_vol))
    } else {
        None
    };
    let post_scalars: PostPeakScalars = post_peak::post_peak_scalars(state);

    // EPR 5 keys (group-level all-or-nothing).
    factors
        .fields
        .insert("postPeakLowAgeSec".to_string(), opt_num(epr_vals.post_peak_low_age_sec));
    factors.fields.insert(
        "reboundFromPostPeakLowPct".to_string(),
        opt_num(epr_vals.rebound_from_post_peak_low_pct),
    );
    factors.fields.insert(
        "maxDrawdownFromPeakPct".to_string(),
        opt_num(epr_vals.max_drawdown_from_peak_pct),
    );
    factors
        .fields
        .insert("upLegNetBnb".to_string(), opt_num(epr_vals.up_leg_net_bnb));
    factors.fields.insert(
        "waveBuyerStillLongPct".to_string(),
        opt_num(epr_vals.wave_buyer_still_long_pct),
    );

    // dip/shakeout 5 keys (group-level all-or-nothing).
    factors
        .fields
        .insert("dipActive".to_string(), FactorValue::Number(dip_vals.active));
    factors.fields.insert(
        "dipTriggerDropPct".to_string(),
        FactorValue::Number(dip_vals.trigger_drop_pct),
    );
    factors.fields.insert(
        "dipPreHighMcap".to_string(),
        opt_num(dip_vals.pre_high_mcap),
    );
    factors
        .fields
        .insert("dipReboundPct".to_string(), FactorValue::Number(dip_vals.rebound_pct));
    factors.fields.insert(
        "shakeoutReclaim".to_string(),
        FactorValue::Number(dip_vals.shakeout_reclaim),
    );

    // postPeak keys: postPeakLiqPct single-key gate; buy/share keys unconditional.
    factors
        .fields
        .insert("postPeakLiqPct".to_string(), opt_num(post_liq));
    factors.fields.insert(
        "postPeakBuyBnb".to_string(),
        FactorValue::Number(post_scalars.buy_bnb),
    );
    factors.fields.insert(
        "postPeakSmallBuyShareBnbPct".to_string(),
        opt_num(post_scalars.small_bnb_pct),
    );
    factors.fields.insert(
        "postPeakSmallBuyShareCntPct".to_string(),
        opt_num(post_scalars.small_cnt_pct),
    );

    // market 14 keys (group-level all-or-nothing; raw f64, no rounding).
    factors.fields.insert(
        "marketNewbornCount1h".to_string(),
        mkt_num(&mkt, |m| m.newborn1h),
    );
    factors.fields.insert(
        "marketRocketRate30m".to_string(),
        mkt_opt(&mkt, |m| m.rocket_rate),
    );
    factors.fields.insert(
        "marketYoungMeanRet30m".to_string(),
        mkt_opt(&mkt, |m| m.young_mean_ret_pct),
    );
    factors.fields.insert(
        "marketDeathRate30m".to_string(),
        mkt_opt(&mkt, |m| m.death_rate),
    );
    factors.fields.insert(
        "marketFlowBsRatio10m".to_string(),
        mkt_opt(&mkt, |m| m.flow_bs_ratio),
    );
    factors.fields.insert(
        "marketBuyBnb10m".to_string(),
        mkt_num(&mkt, |m| m.flow_buy_bnb),
    );
    factors.fields.insert(
        "marketSellBnb10m".to_string(),
        mkt_num(&mkt, |m| m.flow_sell_bnb),
    );
    factors.fields.insert(
        "marketTotalBnb10m".to_string(),
        mkt_num(&mkt, |m| m.total_bnb),
    );
    factors.fields.insert(
        "marketTradeCount10m".to_string(),
        mkt_num(&mkt, |m| m.trade_count),
    );
    factors.fields.insert(
        "marketActiveWallets10m".to_string(),
        mkt_num(&mkt, |m| m.active_wallets),
    );
    factors.fields.insert(
        "marketActiveBuyers10m".to_string(),
        mkt_num(&mkt, |m| m.active_buyers),
    );
    factors.fields.insert(
        "marketActiveSellers10m".to_string(),
        mkt_num(&mkt, |m| m.active_sellers),
    );
    factors.fields.insert(
        "marketAvgTradeBnb10m".to_string(),
        mkt_opt(&mkt, |m| m.avg_trade_bnb),
    );
    factors.fields.insert(
        "marketBnbPerWallet10m".to_string(),
        mkt_opt(&mkt, |m| m.bnb_per_wallet),
    );

    // ── T4h injection projection slot: executes here, before the T4g tail
    //    three keys (spec §4.1/§4.8). Unconditional (ignores neededKeys). ──
    crate::injections::project_injections(factors, state, now_ms, shared);

    // mmShape tail: full path advances state; neededKeys slow path read-only.
    if needed.is_none() {
        mm_shape::note_mm_shape_state(state, false, now_ms, Some(factors));
    }
    let broken_sec = mm_shape::mm_shape_broken_sec_at(state, false, now_ms);
    factors
        .fields
        .insert("mmShapeBrokenSec".to_string(), FactorValue::Number(broken_sec));

    if needed.is_none() {
        mm_shape::note_mm_shape_state(state, true, now_ms, Some(factors));
    }
    let broken_strict_sec = mm_shape::mm_shape_broken_sec_at(state, true, now_ms);
    factors.fields.insert(
        "mmShapeBrokenStrictSec".to_string(),
        FactorValue::Number(broken_strict_sec),
    );

    // organic latch: full path always advances; slow path only when requested.
    let need_organic_shape = match needed {
        None => true,
        Some(set) => set.contains("secSinceOrganicShape"),
    };
    if need_organic_shape {
        let sec = organic::note_organic_shape_state(state, now_ms, Some(factors));
        factors
            .fields
            .insert("secSinceOrganicShape".to_string(), opt_num(sec));
    }
}

/// Placeholder for the T4i subset fast path: T4g contributes these 25 fast
/// keys; the 6 non-fast keys (mmShape 2 + postPeak buy/liq/shares 3) go via
/// the slow `neededKeys` path. Full subset scheduling is owned by M1-T4i.
pub fn subset_fast_keys() -> &'static [&'static str; 25] {
    &crate::types::SUBSET_FAST_T4G_KEYS
}
