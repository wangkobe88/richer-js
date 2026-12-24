//! `factor-pre-buy-check.js` arm predicates (119 gates / 117 explicit arms,
//! regular arms, snapshot statistics, famous danger).
//!
//! Every predicate mirrors the JS expression operator-for-operator. Two guard
//! classes are kept distinct:
//!   * finite arms: `typeof v === 'number' && Number.isFinite(v)`
//!   * legacy no-finite arms: only `typeof v === 'number'` (NaN/±Infinity flow
//!     through IEEE-754 comparisons exactly like JS).
//!
//! Zero DB / network / clock.

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::factor_checks::registry::is_activation_only;
use crate::jsutil::{prop, spread_js_obj};

// ── shared JS helpers ────────────────────────────────────────────────

pub fn fin(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

pub fn typeof_num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) => Some(*n),
        _ => None,
    }
}

pub fn nv(v: Option<f64>) -> JsVal {
    match v {
        Some(n) => JsVal::Number(n),
        None => JsVal::Null,
    }
}

pub fn num_field(f: &JsVal, k: &str) -> JsVal {
    match fin(&f.prop(k)) {
        Some(n) => JsVal::Number(n),
        None => JsVal::Null,
    }
}

pub fn tnum_field(f: &JsVal, k: &str) -> JsVal {
    match typeof_num(&f.prop(k)) {
        Some(n) => JsVal::Number(n),
        None => JsVal::Null,
    }
}

pub fn prop_or_null(v: &JsVal, k: &str) -> JsVal {
    match v.prop(k) {
        JsVal::Undefined => JsVal::Null,
        other => other,
    }
}

pub fn fprop(tf: &JsVal, k: &str) -> JsVal {
    if tf.js_truthy() {
        tf.prop(k)
    } else {
        JsVal::Undefined
    }
}

pub fn opt_js_num_field(f: &JsVal, k: &str) -> JsVal {
    // `x ?? null` for arm fields: preserve non-nullish raw values.
    match f.prop(k) {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => other,
    }
}

pub fn hit_obj(hit: bool, entries: Vec<(&str, JsVal)>) -> JsVal {
    let mut out: Vec<(String, JsVal)> = vec![("hit".to_string(), JsVal::Bool(hit))];
    for (k, v) in entries {
        out.push((k.to_string(), v));
    }
    JsVal::object_from(out)
}

pub fn skip_arm() -> JsVal {
    JsVal::object_pairs([
        ("hit", JsVal::Bool(false)),
        ("skipped", JsVal::Bool(true)),
    ])
}

pub fn is_skip_arm(v: &JsVal) -> bool {
    matches!(v.prop("skipped"), JsVal::Bool(true))
}

// ── constants (exported in JS module.exports) ────────────────────────

pub const WASH_CLUSTER_MIN_BUY_RATIO_PCT: f64 = 80.0;
pub const WASH_CLUSTER_MIN_WALLETS: f64 = 6.0;
pub const SPLIT_BUY_MIN_N: f64 = 3.0;
pub const SPLIT_BUY_MIN_BNB: f64 = 0.3;
pub const SPLIT_BUY_MAX_BNB: f64 = 1.0;
pub const SPLIT_BUY_SHARE_MIN_PCT: f64 = 15.0;
pub const SPLIT_BUY_SHARE_MAX_PCT: f64 = 30.0;
pub const GAP_SPLIT_MIN_SEC: f64 = 95.0;
pub const GAP_SPLIT_MIN_RATIO_PCT: f64 = 90.0;
pub const GAP_SPLIT_MAX_PRE_POST_RATIO_PCT: f64 = 400.0;
pub const LATE_REHEAT_MIN_AGE_SEC: f64 = 300.0;
pub const LATE_REHEAT_MIN_ACT30_BNB: f64 = 0.3;
pub const HOLDER_TREND_SLOPE_MAX: f64 = -0.05;
pub const HOLDER_TREND_GR_MIN: f64 = -25.0;
pub const CROWD_BUY_IN_MIN_WALLETS: f64 = 12.0;
pub const SPIKE_END_ENTRY_MIN_SHARE_PCT: f64 = 50.0;
pub const RISE_LEG_TOO_SHORT_SEC: f64 = 30.0;
pub const RISE_LEG_START_HIGH_PCT: f64 = 30.0;
pub const LAUNCH_BUNDLE_DOM_MIN_PCT: f64 = 30.0;
pub const DEV_UNWOUND_MIN_SELFBUY_PCT: f64 = 7.5;
pub const DEV_UNWOUND_RETAIN_HIGH_PCT: f64 = 50.0;
pub const DEV_UNWOUND_RETAIN_DUST_PCT: f64 = 1.0;
pub const MM_SELL_PRESSURE_BLK_NET_MAX_PCT: f64 = 0.0;
pub const MM_SELL_PRESSURE_EXEMPT_CV_PCT: f64 = 110.0;
pub const MM_NOTORIOUS_MIN_CIRC_PCT: f64 = 10.0;
pub const MM_NOTORIOUS_MIN_SUPPLY_PCT: f64 = 10.0;
pub const MM_GIANT_BUY_BLOCK_MIN_BNB: f64 = 3.2;
pub const MM_DOUBLE_GIANT_BLOCK_MIN_BNB: f64 = 2.6;
pub const MM_THIN_MAIN_BLOCKS_MIN_WAVES: f64 = 2.0;
pub const MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS: f64 = 8.0;
pub const MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB: f64 = 0.17;
pub const MM_TAIL_QUIET_MAX_TAIL_BUY_BNB: f64 = 0.99;
pub const MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS: f64 = 5.0;
pub const MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB: f64 = 0.22;
pub const MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT: f64 = 73.9;
pub const MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS: f64 = 8.0;
pub const MM_MICRO_BUNDLE_MIN_STREAK: f64 = 3.0;
pub const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS: f64 = 4.0;
pub const MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB: f64 = 0.17;
pub const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB: f64 = 0.49;
pub const MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO: f64 = 2.2;
pub const MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT: f64 = 10.0;
pub const MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT: f64 = 7.5;
pub const MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT: f64 = 6.0;
pub const MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT: f64 = 50.0;
pub const MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT: f64 = 75.0;
pub const MM_DEV_PARTIAL_SELL_EPS_PCT: f64 = 1e-6;
pub const MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB: f64 = 1.47;
pub const MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB: f64 = 0.21;
pub const MM_RECENT_BLOCK_RISE_WINDOW_SEC: f64 = 30.0;
pub const MM_RECENT_BLOCK_RISE_MIN_PCT: f64 = 40.0;
pub const MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT: f64 = 16.0;
pub const MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT: f64 = 5.0;
pub const MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC: f64 = 20.0;
pub const MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC: f64 = 11.0;
pub const MM_HOLDER_RECENT4_NO_GROWTH_MAX_NET_CHANGE: f64 = 0.0;
pub const MM_HOLDER_FAST_DRAWDOWN_MIN_ABS: f64 = 3.0;
pub const MM_HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS: f64 = 3.0;
pub const MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS: f64 = 4.0;
pub const MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS: f64 = 2000.0;
pub const MM_HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP: f64 = 5.0;
pub const MM_BIG_BUYER_DUMP_MIN_BNB: f64 = 1.5;
pub const MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC: f64 = 10.0;
pub const PRIOR_BUYERS_GONE_DECENT_BNB: f64 = 0.03;
pub const PRIOR_BUYERS_GONE_MIN_WALLETS: f64 = 5.0;
pub const PRIOR_BUYERS_GONE_MAX_HOLD_PCT: f64 = 25.0;
pub const PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC: f64 = 3.0;
pub const PRIOR_BUYERS_GONE_DUST_BNB: f64 = 0.001;
pub const MM_PURE_PAIR_MIN_SHARE_PCT: f64 = 92.0;
pub const MM_FAST_BLOCK_PULL_MIN_CHG_PCT: f64 = 50.0;
pub const MM_PULSE_LEG_MIN_CONC_PCT: f64 = 98.0;
pub const MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB: f64 = 1.41;
pub const MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT: f64 = 15.0;
pub const MM_HOLDER_RECENT4_WEAK_MIN_RISES: f64 = 2.0;
pub const MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT: f64 = 12.0;
pub const MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB: f64 = 1.0;
pub const MM_MACHINE_NET_BUY_HEAVY_MIN_BNB: f64 = 0.45;
pub const MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT: f64 = 60.0;
pub const MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB: f64 = 0.14;
pub const MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT: f64 = 85.0;
pub const MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS: f64 = 2.0;
pub const MM_BIG_BLOCK_BUY_MIN_BNB: f64 = 2.6;
pub const HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT: f64 = 8.0;
pub const HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT: f64 = 100.0;
pub const HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S: f64 = 15.0;
pub const HIGH_HOLD_LONG_GAP_MIN_SEC: f64 = 300.0;
pub const HIGH_HOLD_LONG_GAP_RECOVERY_SEC: f64 = 600.0;
pub const HIGH_HOLD_GAP90_MIN_SEC: f64 = 90.0;
pub const HIGH_HOLD_GAP90_EARLY_TRADES: f64 = 20.0;
pub const HIGH_HOLD_GAP90_FAMOUS_MIN: f64 = 1.0;
pub const HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB: f64 = 25.0;
pub const HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT: f64 = 0.0;
pub const HIGH_HOLD_CHG60_MIN_PCT: f64 = -10.0;
pub const HIGH_HOLD_CHG60_MAX_PCT: f64 = 45.0;
pub const HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT: f64 = 25.0;
pub const MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT: f64 = 50.0;
pub const MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT: f64 = 25.0;
pub const MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT: f64 = 12.0;
pub const HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB: f64 = 0.149;
pub const HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT: f64 = 60.0;
pub const HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS: f64 = 2.0;
pub const HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO: f64 = 0.1;
pub const HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB: f64 = 12.0;
pub const HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO: f64 = 0.03;
pub const HIGH_HOLD_MA60_DEEP_FALL_PCT: f64 = -15.0;
pub const HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB: f64 = 25.0;
pub const HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT: f64 = 20.0;
pub const HIGH_HOLD_HOLDER_SHRINK_DUST_BNB: f64 = 0.001;
pub const HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA: f64 = -5.0;
pub const HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT: f64 = -10.0;
pub const MM_EARLY_HIGH_ATH_MIN_PCT: f64 = 200.0;
pub const MM_EARLY_LOW_EXACT_SELL_MAX_PCT: f64 = 20.0;
pub const MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT: f64 = 60.0;
pub const MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS: f64 = 0.0;
pub const MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB: f64 = 2.42;
pub const MM_EARLY_HUGE_BLOCK_BUY_EXEMPT_MIN_MED: f64 = 0.83;
pub const MM_EARLY_HUGE_BLOCK_BUY_EXEMPT_MAX_CV: f64 = 0.72;
pub const MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT: f64 = 60.0;
pub const MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB: f64 = 0.5;
pub const MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT: f64 = 20.0;
pub const MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT: f64 = 27.0;
pub const MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT: f64 = 20.0;
pub const MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT: f64 = 70.0;
pub const EPR_GMGN_CROWD_HIGH_THRESHOLD: f64 = 75.0;
pub const EPR_LAUNCH_BELOW_140_THRESHOLD: f64 = 140.0;
pub const EPR_LAUNCH_ABOVE_240_THRESHOLD: f64 = 240.0;
pub const EPR_LIFETIME_VOLUME_HIGH_THRESHOLD: f64 = 30.0;
pub const EPR_FIRST_BLOCK_PUMP_MIN_PCT: f64 = 150.0;
pub const HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT: f64 = 50.1;
pub const HMCT_SYBIL_CLUSTER_THIN_MAX_PCT: f64 = 0.0;
pub const HMCT_CHG30_OVEREXTENDED_THRESHOLD: f64 = 211.5;
pub const ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT: f64 = 7.5;
pub const ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX: f64 = 4.0;
pub const QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS: f64 = 0.33;
pub const QUIET_HOLD_MCAP_LOW_MAX_BNB: f64 = 15.0;
pub const QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT: f64 = 20.0;
pub const HHR_WEAK_REBOUND_LOW_MAX_PCT: f64 = 7.0;
pub const CONFIRM_AGE_STALE_MIN_SEC: f64 = 8.0;
pub const EP_REBOUND_CHASE_5S_HIGH_MIN_PCT: f64 = 20.0;
pub const MM_LATE_SHAPE_BROKEN_MIN_SEC: f64 = 5.0;
pub const MM_LATE_NO_PIT_DROP_MAX_PCT: f64 = 5.0;
pub const HMCT_HOLDERS_EX_DUST_LOW_MAX: f64 = 21.0;
pub const HHR_PRICE_VS_MEAN180_LOW_MAX_PCT: f64 = 1.56;
pub const EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX: f64 = 5.0;
pub const EPR_ABS_FALL_LEG_STALE_MIN_SEC: f64 = 9.0;
pub const EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT: f64 = 40.0;
pub const MM_EARLY_FALL_LEG_STALE_MIN_SEC: f64 = 0.55;
pub const MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH: f64 = 0.795;
pub const MM_EARLY_REAL_HOLDERS_THIN_MAX: f64 = 2.0;
pub const MARKET_NEWBORN_HOT_MIN_COUNT: f64 = 98.0;
pub const TINY_BUY_CROWD_MIN_BUYS: f64 = 5.0;
pub const TINY_BUY_CROWD_MIN_SHARE_PCT: f64 = 75.0;
pub const TINY_BUY_CROWD_WIN_SEC: f64 = 60.0;
pub const TINY_BUY_CROWD_TINY_BNB: f64 = 0.049;
pub const TINY_BUY_CROWD_DUST_BNB: f64 = 0.0029;
pub const HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT: f64 = 56.71;
pub const HIGH_HOLD_ACT90_HEAVY_MIN_BNB: f64 = 6.7491026058394485;
pub const MM_REG_BLK_NET_BUY_WEAK_MAX_PCT: f64 = 45.0;
pub const MM_REG_ACT15S_OVERHEATED_MIN_BNB: f64 = 8.0;
pub const MM_REG_POST_GAP_BUY_THIN_MAX_BNB: f64 = 0.594;
pub const MM_EMAIL_NEVER: f64 = 0.0;
pub const MM_EARLY_WAVE_CROWD_MIN_WALLETS: f64 = 20.0;
pub const MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT: f64 = 71.84;
pub const MM_EARLY_WEAK_MOMENTUM_MAX_PCT: f64 = 32.45;
pub const MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT: f64 = 59.83;
pub const MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT: f64 = 15.56;
pub const MM_EARLY_HOLDERS_CROWDED_MIN: f64 = 24.0;
pub const HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB: f64 = 0.2943118412427969;
pub const MM_LATE_WEAK_REBOUND_PIT_MAX_PCT: f64 = 14.58;
pub const HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT: f64 = 15.0;
pub const MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT: f64 = 56.8;
pub const MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK: f64 = 1.0;
pub const MM_REG_EFFECTIVE_BUYERS_THIN_MAX: f64 = 14.0;
pub const MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S: f64 = 1.0;
pub const MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV: f64 = 0.423;
pub const MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT: f64 = 37.62;
pub const HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT: f64 = 40.0;
pub const HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB: f64 = 0.1988;
pub const HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB: f64 = 3.02;
pub const MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC: f64 = 3.8;
pub const MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT: f64 = 25.2;
pub const HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB: f64 = 1.01;

pub const FAM_HOLDING_SOLD_RATIO: f64 = 0.70;
pub const FAM_THIN_TOTAL_BUY_BNB: f64 = 2.0;
pub const FAM_THIN_FOLLOW_EXEMPT_MIN_BNB: f64 = 0.05;
pub const FAM_THIN_FOLLOW_EXEMPT_MAX_BNB: f64 = 0.2;
pub const FAM_DUMPING_CHG30_PCT: f64 = -15.0;

pub const BURST_CONTEXT_PRESEG_MIN_BNB: f64 = 0.5;
pub const BURST_CONTEXT_PRESEG_MIN_TICKS: f64 = 6.0;

// ── simple threshold descriptor table ─────────────────────────────────

#[derive(Clone, Copy)]
enum Op {
    Ge,
    Le,
    Gt,
    Lt,
    Eq,
}

struct SimpleSpec {
    code: &'static str,
    key: &'static str,
    out: &'static str,
    op: Op,
    thr: f64,
    finite: bool,
}

const SIMPLE_ARMS: &[SimpleSpec] = &[
    SimpleSpec { code: "quiet_hold_post_bigbuy_churn_high", key: "tradesPerSecSinceFirstBigBuy05", out: "tradesPerSecSinceFirstBigBuy05", op: Op::Ge, thr: QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS, finite: true },
    SimpleSpec { code: "quiet_hold_mcap_low", key: "marketCap", out: "marketCap", op: Op::Le, thr: QUIET_HOLD_MCAP_LOW_MAX_BNB, finite: true },
    SimpleSpec { code: "quiet_hold_top2_concentrated", key: "top2HolderCircPct", out: "top2HolderCircPct", op: Op::Ge, thr: QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, finite: true },
    SimpleSpec { code: "hhr_weak_rebound_low", key: "reboundFromLow5sPct", out: "reboundFromLow5sPct", op: Op::Le, thr: HHR_WEAK_REBOUND_LOW_MAX_PCT, finite: true },
    SimpleSpec { code: "organic_max_block_buy_wallets_low", key: "maxBlockBuyWallets", out: "maxBlockBuyWallets", op: Op::Le, thr: ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX, finite: true },
    SimpleSpec { code: "hhr_price_vs_mean180_low", key: "priceVsMean180Pct", out: "priceVsMean180Pct", op: Op::Le, thr: HHR_PRICE_VS_MEAN180_LOW_MAX_PCT, finite: true },
    SimpleSpec { code: "hmct_holders_ex_dust_low", key: "holdersExDust", out: "holdersExDust", op: Op::Le, thr: HMCT_HOLDERS_EX_DUST_LOW_MAX, finite: true },
    SimpleSpec { code: "organic_dev_selfbuy_high", key: "devSelfBuySupplyPct", out: "devSelfBuySupplyPct", op: Op::Ge, thr: ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT, finite: true },
    SimpleSpec { code: "confirm_age_stale", key: "tokenAgeSec", out: "tokenAgeSec", op: Op::Ge, thr: CONFIRM_AGE_STALE_MIN_SEC, finite: true },
    SimpleSpec { code: "epr_rebound_chase_5s_high", key: "chg5Pct", out: "chg5Pct", op: Op::Ge, thr: EP_REBOUND_CHASE_5S_HIGH_MIN_PCT, finite: true },
    SimpleSpec { code: "mm_late_shape_broken", key: "mmShapeBrokenStrictSec", out: "mmShapeBrokenStrictSec", op: Op::Ge, thr: MM_LATE_SHAPE_BROKEN_MIN_SEC, finite: true },
    SimpleSpec { code: "mm_late_no_pit_drop", key: "maxBlockDropPct", out: "maxBlockDropPct", op: Op::Le, thr: MM_LATE_NO_PIT_DROP_MAX_PCT, finite: true },
    SimpleSpec { code: "epr_abs_max_block_buy_wallets_low", key: "maxBlockBuyWallets", out: "maxBlockBuyWallets", op: Op::Le, thr: EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX, finite: true },
    SimpleSpec { code: "epr_abs_mcap_from_peak_high", key: "mcapFromPeakPct", out: "mcapFromPeakPct", op: Op::Ge, thr: EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, finite: true },
    SimpleSpec { code: "epr_abs_fall_stale", key: "fallLegSec", out: "fallLegSec", op: Op::Ge, thr: EPR_ABS_FALL_LEG_STALE_MIN_SEC, finite: true },
    SimpleSpec { code: "mm_early_fall_leg_stale", key: "fallLegSec", out: "fallLegSec", op: Op::Ge, thr: MM_EARLY_FALL_LEG_STALE_MIN_SEC, finite: true },
    SimpleSpec { code: "mm_early_sellpoint_famous_sell_high", key: "recentFamousSellBnb", out: "recentFamousSellBnb", op: Op::Gt, thr: MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH, finite: true },
    SimpleSpec { code: "crowd_buy_in", key: "crowdWallets30s", out: "wallets", op: Op::Ge, thr: CROWD_BUY_IN_MIN_WALLETS, finite: true },
    SimpleSpec { code: "rise_leg_too_short", key: "riseLegSec", out: "riseLegSec", op: Op::Lt, thr: RISE_LEG_TOO_SHORT_SEC, finite: true },
    SimpleSpec { code: "rise_leg_start_high", key: "riseLegStartVsFirstPct", out: "startVsFirstPct", op: Op::Gt, thr: RISE_LEG_START_HIGH_PCT, finite: true },
    SimpleSpec { code: "spike_end_entry", key: "riseLegTailJumpSharePct", out: "tailSharePct", op: Op::Ge, thr: SPIKE_END_ENTRY_MIN_SHARE_PCT, finite: true },
    SimpleSpec { code: "mm_giant_buy_block", key: "maxBlockBuyBnb", out: "maxBlockBuyBnb", op: Op::Ge, thr: MM_GIANT_BUY_BLOCK_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_double_giant_block", key: "top2BlockBuyBnb", out: "top2BlockBuyBnb", op: Op::Ge, thr: MM_DOUBLE_GIANT_BLOCK_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_fast_block_pull", key: "tradedBlkChg10Pct", out: "chg10Pct", op: Op::Ge, thr: MM_FAST_BLOCK_PULL_MIN_CHG_PCT, finite: true },
    SimpleSpec { code: "mm_pulse_leg", key: "riseConcentrationPct", out: "concPct", op: Op::Ge, thr: MM_PULSE_LEG_MIN_CONC_PCT, finite: true },
    SimpleSpec { code: "mm_holder_stall", key: "holderTrendMedianUp", out: "medianUp", op: Op::Eq, thr: 0.0, finite: true },
    SimpleSpec { code: "mm_big_block_buy", key: "maxBlockBuyBnb", out: "maxBlockBuyBnb", op: Op::Ge, thr: MM_BIG_BLOCK_BUY_MIN_BNB, finite: true },
    SimpleSpec { code: "high_hold_mean180_premium", key: "priceVsMean180Pct", out: "priceVsMean180Pct", op: Op::Gt, thr: HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT, finite: true },
    SimpleSpec { code: "mm_famous_heavy", key: "famousBuySharePct", out: "sharePct", op: Op::Ge, thr: MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT, finite: true },
    SimpleSpec { code: "high_hold_machine_net_buy", key: "machineNetBuy180", out: "machineNetBuy180", op: Op::Ge, thr: HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_early_high_ath", key: "athVsFloorPct", out: "athVsFloorPct", op: Op::Ge, thr: MM_EARLY_HIGH_ATH_MIN_PCT, finite: true },
    SimpleSpec { code: "mm_early_low_exact_sell", key: "exactRoundTripSellSharePct", out: "sellSharePct", op: Op::Lt, thr: MM_EARLY_LOW_EXACT_SELL_MAX_PCT, finite: true },
    SimpleSpec { code: "market_newborn_hot", key: "marketNewbornCount1h", out: "marketNewbornCount1h", op: Op::Ge, thr: MARKET_NEWBORN_HOT_MIN_COUNT, finite: true },
    SimpleSpec { code: "high_hold_ma60_deep_fall", key: "priceMa60SlopePct", out: "priceMa60SlopePct", op: Op::Lt, thr: HIGH_HOLD_MA60_DEEP_FALL_PCT, finite: true },
    SimpleSpec { code: "mm_micro_bundle_streak", key: "microBundleBlockStreak", out: "streak", op: Op::Ge, thr: MM_MICRO_BUNDLE_MIN_STREAK, finite: true },
    SimpleSpec { code: "mm_post_peak_dry", key: "postPeakLiqPct", out: "postPeakLiqPct", op: Op::Lt, thr: MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, finite: true },
    SimpleSpec { code: "mm_first_big_buy_stale", key: "tokenAgeSecSinceFirstBigBuy08", out: "tokenAgeSecSinceFirstBigBuy08", op: Op::Gt, thr: MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC, finite: true },
    SimpleSpec { code: "mm_holder_recent4_no_growth", key: "holderRecent4BlockNetChange", out: "holderRecent4BlockNetChange", op: Op::Le, thr: MM_HOLDER_RECENT4_NO_GROWTH_MAX_NET_CHANGE, finite: true },
    SimpleSpec { code: "mm_holder_recent4_weak", key: "holderTrendRecent4RiseCount", out: "holderTrendRecent4RiseCount", op: Op::Lt, thr: MM_HOLDER_RECENT4_WEAK_MIN_RISES, finite: true },
    SimpleSpec { code: "mm_machine_net_buy_heavy", key: "machineNetBuy180", out: "machineNetBuy180", op: Op::Ge, thr: MM_MACHINE_NET_BUY_HEAVY_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_early_real_holders_thin", key: "holdersExSybil", out: "holdersExSybil", op: Op::Le, thr: MM_EARLY_REAL_HOLDERS_THIN_MAX, finite: true },
    SimpleSpec { code: "high_hold_sell_tick_heavy", key: "buyCountRatioPct", out: "buyCountRatioPct", op: Op::Le, thr: HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT, finite: true },
    SimpleSpec { code: "high_hold_act90_heavy", key: "actTotalBnb90s", out: "actTotalBnb90s", op: Op::Ge, thr: HIGH_HOLD_ACT90_HEAVY_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_reg_blk_net_buy_weak", key: "blkNetBuyRatioPct", out: "blkNetBuyRatioPct", op: Op::Le, thr: MM_REG_BLK_NET_BUY_WEAK_MAX_PCT, finite: true },
    SimpleSpec { code: "mm_reg_act15s_overheated", key: "actTotalBnb15s", out: "actTotalBnb15s", op: Op::Ge, thr: MM_REG_ACT15S_OVERHEATED_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_early_wave_crowd", key: "launchFirstWaveWallets", out: "launchFirstWaveWallets", op: Op::Ge, thr: MM_EARLY_WAVE_CROWD_MIN_WALLETS, finite: true },
    SimpleSpec { code: "mm_early_first_block_pump", key: "firstBlockRiseFromLaunchPct", out: "firstBlockRiseFromLaunchPct", op: Op::Ge, thr: MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT, finite: true },
    SimpleSpec { code: "mm_early_weak_momentum", key: "earlyReturn", out: "earlyReturn", op: Op::Le, thr: MM_EARLY_WEAK_MOMENTUM_MAX_PCT, finite: true },
    SimpleSpec { code: "mm_early_never_dipped_floor", key: "launchMinVsFloorPct", out: "launchMinVsFloorPct", op: Op::Ge, thr: MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT, finite: true },
    SimpleSpec { code: "mm_early_low_block_net_buy", key: "blkNetBuyRatioPct", out: "blkNetBuyRatioPct", op: Op::Le, thr: MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT, finite: true },
    SimpleSpec { code: "mm_early_holders_crowded", key: "holdersExDust", out: "holdersExDust", op: Op::Ge, thr: MM_EARLY_HOLDERS_CROWDED_MIN, finite: true },
    SimpleSpec { code: "high_hold_anchor_whale_buy", key: "anchor15sMaxBuyBnb", out: "anchor15sMaxBuyBnb", op: Op::Ge, thr: HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_late_weak_rebound_pit", key: "reboundFromLow5sPct", out: "reboundFromLow5sPct", op: Op::Le, thr: MM_LATE_WEAK_REBOUND_PIT_MAX_PCT, finite: true },
    SimpleSpec { code: "high_hold_net_buy_negative", key: "tradesNetBuyRatioLongWin", out: "tradesNetBuyRatioLongWin", op: Op::Le, thr: HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, finite: true },
    SimpleSpec { code: "mm_early_post_peak_liq_high", key: "postPeakLiqPct", out: "postPeakLiqPct", op: Op::Ge, thr: MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT, finite: true },
    SimpleSpec { code: "mm_early_micro_bundle_single", key: "microBundleBlockStreak", out: "microBundleBlockStreak", op: Op::Ge, thr: MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK, finite: true },
    SimpleSpec { code: "mm_early_block_liq_uniform", key: "blockLiquidityCv", out: "blockLiquidityCv", op: Op::Le, thr: MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV, finite: true },
    SimpleSpec { code: "mm_early_first_block_share_high", key: "firstBlockBuyAmountSharePct", out: "firstBlockBuyAmountSharePct", op: Op::Ge, thr: MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT, finite: true },
    SimpleSpec { code: "high_hold_sybil_cluster_overhang", key: "sybilClusterHolderCircPct", out: "sybilClusterHolderCircPct", op: Op::Ge, thr: HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT, finite: true },
    SimpleSpec { code: "high_hold_block_liquidity_heavy", key: "blockLiquidityMedBnb", out: "blockLiquidityMedBnb", op: Op::Ge, thr: HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB, finite: true },
    SimpleSpec { code: "high_hold_burst_wave_sell_heavy", key: "burstWaveSellBnb", out: "burstWaveSellBnb", op: Op::Ge, thr: HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB, finite: true },
    SimpleSpec { code: "mm_early_age_since_first_big_buy_recent", key: "tokenAgeSecSinceFirstBigBuy05", out: "tokenAgeSecSinceFirstBigBuy05", op: Op::Le, thr: MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC, finite: true },
    SimpleSpec { code: "epr_gmgn_crowd_high", key: "gmgnUserPct", out: "gmgnUserPct", op: Op::Ge, thr: EPR_GMGN_CROWD_HIGH_THRESHOLD, finite: true },
    SimpleSpec { code: "epr_launch_below_140", key: "currentVsLaunchPct", out: "currentVsLaunchPct", op: Op::Lt, thr: EPR_LAUNCH_BELOW_140_THRESHOLD, finite: true },
    SimpleSpec { code: "epr_launch_above_240", key: "currentVsLaunchPct", out: "currentVsLaunchPct", op: Op::Gt, thr: EPR_LAUNCH_ABOVE_240_THRESHOLD, finite: true },
    SimpleSpec { code: "epr_lifetime_volume_high", key: "lifetimeTradeVolumeBnb", out: "lifetimeTradeVolumeBnb", op: Op::Ge, thr: EPR_LIFETIME_VOLUME_HIGH_THRESHOLD, finite: true },
    SimpleSpec { code: "epr_first_block_pump", key: "firstBlockRiseFromLaunchPct", out: "firstBlockRiseFromLaunchPct", op: Op::Ge, thr: EPR_FIRST_BLOCK_PUMP_MIN_PCT, finite: true },
    SimpleSpec { code: "mm_reg_launch_bundle_cluster_dom", key: "launchBundleClusterSharePct", out: "launchBundleClusterSharePct", op: Op::Ge, thr: MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, finite: true },
    SimpleSpec { code: "high_hold_launch_big_buy_thin", key: "launchBigBuyBnb", out: "launchBigBuyBnb", op: Op::Le, thr: HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB, finite: true },
    SimpleSpec { code: "high_hold_rise_concentration_low", key: "riseConcentrationEndPct", out: "riseConcentrationEndPct", op: Op::Le, thr: HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT, finite: true },
    SimpleSpec { code: "hmct_chg30_overextended", key: "chg30Pct", out: "chg30Pct", op: Op::Ge, thr: HMCT_CHG30_OVEREXTENDED_THRESHOLD, finite: true },
    // legacy no-finite arms
    SimpleSpec { code: "split_buy_mid", key: "splitBuyBnb90", out: "bnb", op: Op::Ge, thr: SPLIT_BUY_MIN_BNB, finite: false },
    // holder_trend_loss handled separately (regular arm)
];

fn eval_simple(spec: &SimpleSpec, tf: &JsVal) -> JsVal {
    let raw = fprop(tf, spec.key);
    let n = if spec.finite {
        fin(&raw)
    } else {
        typeof_num(&raw)
    };
    let hit = match n {
        Some(v) => match spec.op {
            Op::Ge => v >= spec.thr,
            Op::Le => v <= spec.thr,
            Op::Gt => v > spec.thr,
            Op::Lt => v < spec.thr,
            Op::Eq => v == spec.thr,
        },
        None => false,
    };
    if spec.code == "split_buy_mid" {
        // split_buy_mid has an upper bound (<1) and extra diagnostic fields.
        let hit = match n {
            Some(v) => v >= SPLIT_BUY_MIN_BNB && v < SPLIT_BUY_MAX_BNB,
            None => false,
        };
        let share = match typeof_num(&fprop(tf, "splitBuySharePct90")) {
            Some(v) => JsVal::Number(v),
            None => JsVal::Null,
        };
        let wallets = match typeof_num(&fprop(tf, "splitBuyWallets90")) {
            Some(v) => JsVal::Number(v),
            None => JsVal::Null,
        };
        let bnb = match typeof_num(&fprop(tf, "splitBuyBnb90")) {
            Some(v) => JsVal::Number(v),
            None => JsVal::Null,
        };
        return hit_obj(
            hit,
            vec![("sharePct", share), ("wallets", wallets), ("bnb", bnb)],
        );
    }
    let out_val = match n {
        Some(v) => JsVal::Number(v),
        None => JsVal::Null,
    };
    hit_obj(hit, vec![(spec.out, out_val)])
}

// ── special arm functions ────────────────────────────────────────────

pub fn arm_wash_wallet_cluster(tf: &JsVal) -> JsVal {
    let ratio = fprop(tf, "buyCountRatioPct");
    let wash = fprop(tf, "washWalletCount");
    let r = typeof_num(&ratio);
    let w = typeof_num(&wash);
    let hit = match (r, w) {
        (Some(rv), Some(wv)) => rv > WASH_CLUSTER_MIN_BUY_RATIO_PCT && wv >= WASH_CLUSTER_MIN_WALLETS,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("ratioPct", match r { Some(v) => JsVal::Number(v), None => JsVal::Null }),
            ("washWallets", match w { Some(v) => JsVal::Number(v), None => JsVal::Null }),
        ],
    )
}

pub fn arm_gap_split_shape(tf: &JsVal) -> JsVal {
    let sec = typeof_num(&fprop(tf, "legMaxGapSec"));
    let ratio = typeof_num(&fprop(tf, "legGapRatioPct"));
    let rr = typeof_num(&fprop(tf, "legPrePostBuyRatioPct"));
    let hit = match (sec, ratio, rr) {
        (Some(s), Some(r), Some(x)) => {
            s >= GAP_SPLIT_MIN_SEC && r >= GAP_SPLIT_MIN_RATIO_PCT && x > GAP_SPLIT_MAX_PRE_POST_RATIO_PCT
        }
        _ => false,
    };
    let of = |k: &str| match typeof_num(&fprop(tf, k)) {
        Some(v) => JsVal::Number(v),
        None => JsVal::Null,
    };
    hit_obj(
        hit,
        vec![
            ("maxGapSec", of("legMaxGapSec")),
            ("gapRatioPct", of("legGapRatioPct")),
            ("prePostRatioPct", of("legPrePostBuyRatioPct")),
            ("preBuyBnb", of("legPreGapBuyBnb")),
            ("postBuyBnb", of("legPostGapBuyBnb")),
        ],
    )
}

pub fn arm_late_reheat(tf: &JsVal) -> JsVal {
    let age = typeof_num(&fprop(tf, "tokenAgeSec"));
    let act30 = typeof_num(&fprop(tf, "actTotalBnb30s"));
    let hit = match (age, act30) {
        (Some(a), Some(b)) => a >= LATE_REHEAT_MIN_AGE_SEC && b >= LATE_REHEAT_MIN_ACT30_BNB,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("ageSec", match age { Some(v) => JsVal::Number(v), None => JsVal::Null }),
            ("act30Bnb", match act30 { Some(v) => JsVal::Number(v), None => JsVal::Null }),
        ],
    )
}

pub fn arm_holder_trend_loss(tf: &JsVal) -> JsVal {
    let slope = typeof_num(&fprop(tf, "holderTrendSlope"));
    let gr = typeof_num(&fprop(tf, "holderTrendGrowthRatio"));
    let hit = match (slope, gr) {
        (Some(s), Some(g)) => s <= HOLDER_TREND_SLOPE_MAX && g <= HOLDER_TREND_GR_MIN,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("slope", match slope { Some(v) => JsVal::Number(v), None => JsVal::Null }),
            ("growthRatio", match gr { Some(v) => JsVal::Number(v), None => JsVal::Null }),
        ],
    )
}

pub fn arm_rise_leg_absent(tf: &JsVal) -> JsVal {
    let rl = fprop(tf, "riseLegSec");
    let fl = fprop(tf, "fallLegSec");
    match fin(&rl) {
        None => hit_obj(
            false,
            vec![("riseLegSec", JsVal::Null), ("fallLegSec", JsVal::Null)],
        ),
        Some(rv) => {
            let hit = rv == 0.0 && fin(&fl).map(|x| x > 0.0).unwrap_or(false);
            hit_obj(
                hit,
                vec![
                    ("riseLegSec", JsVal::Number(rv)),
                    ("fallLegSec", opt_js_num_field(tf, "fallLegSec")),
                ],
            )
        }
    }
}

pub fn arm_tiny_buy_crowd(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    match fin(&fprop(&f, "buyCount60s")) {
        None => hit_obj(
            false,
            vec![("buyCount", JsVal::Null), ("tinySharePct", JsVal::Null)],
        ),
        Some(n) => {
            let share = fin(&fprop(&f, "tinyBuySharePct60s"));
            let hit = n >= TINY_BUY_CROWD_MIN_BUYS
                && share.map(|s| s >= TINY_BUY_CROWD_MIN_SHARE_PCT).unwrap_or(false);
            hit_obj(
                hit,
                vec![
                    ("buyCount", JsVal::Number(n)),
                    ("tinySharePct", nv(share)),
                ],
            )
        }
    }
}

pub fn arm_launch_bundle_dom(snapshot: &JsVal) -> JsVal {
    // NOTE: no finite guard (one of the six no-finite arms); typeof number only.
    let ls = if snapshot.js_truthy() {
        let bd = snapshot.prop("buyDerived");
        if bd.js_truthy() {
            bd.prop("launchSquad")
        } else {
            JsVal::Undefined
        }
    } else {
        JsVal::Undefined
    };
    if !ls.js_truthy() {
        return hit_obj(false, vec![("domPct", JsVal::Null)]);
    }
    match typeof_num(&ls.prop("domPct")) {
        Some(v) => hit_obj(v >= LAUNCH_BUNDLE_DOM_MIN_PCT, vec![("domPct", JsVal::Number(v))]),
        None => hit_obj(false, vec![("domPct", JsVal::Null)]),
    }
}

pub fn arm_dev_unwound(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let self_buy = fin(&fprop(&f, "devSelfBuySupplyPct"));
    let Some(sb) = self_buy else {
        return hit_obj(
            false,
            vec![
                ("selfBuyPct", JsVal::Null),
                ("holdPct", JsVal::Null),
                ("retainedPct", JsVal::Null),
            ],
        );
    };
    let hold = fin(&fprop(&f, "devHoldSupplyPct"));
    let retained = match hold {
        Some(h) if sb > 0.0 => JsVal::Number((h / sb) * 100.0),
        _ => JsVal::Null,
    };
    let hit = match hold {
        Some(h) => {
            sb >= DEV_UNWOUND_MIN_SELFBUY_PCT
                && (h >= sb * (DEV_UNWOUND_RETAIN_HIGH_PCT / 100.0)
                    || h <= DEV_UNWOUND_RETAIN_DUST_PCT)
        }
        None => false,
    };
    hit_obj(
        hit,
        vec![
            ("selfBuyPct", JsVal::Number(sb)),
            ("holdPct", nv(hold)),
            ("retainedPct", retained),
        ],
    )
}

pub fn arm_mm_heavy_sell_pressure(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let blk = fin(&fprop(&f, "blkNetBuyRatioPct"));
    let cv = fin(&fprop(&f, "currentVsLaunchPct"));
    let hit = match (blk, cv) {
        (Some(b), Some(c)) => b < MM_SELL_PRESSURE_BLK_NET_MAX_PCT && c > MM_SELL_PRESSURE_EXEMPT_CV_PCT,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("blkNetBuyRatioPct", nv(blk)),
            ("cvPct", nv(cv)),
        ],
    )
}

pub fn arm_mm_notorious_holder(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let nc = fin(&fprop(&f, "notoriousWalletCircPct"));
    let ns = fin(&fprop(&f, "notoriousWalletSupplyPct"));
    let hit = match (nc, ns) {
        (Some(c), Some(s)) => c >= MM_NOTORIOUS_MIN_CIRC_PCT && s >= MM_NOTORIOUS_MIN_SUPPLY_PCT,
        _ => false,
    };
    hit_obj(
        hit,
        vec![("circPct", nv(nc)), ("supplyPct", nv(ns))],
    )
}

pub fn arm_mm_thin_main_blocks(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let waves = fin(&fprop(&f, "launchBuyBundleWaves"));
    let wmw = fin(&fprop(&f, "launchBundleWaveMinWallets"));
    let wmax = fin(&fprop(&f, "launchBundleWaveMaxWalletBnb"));
    let hit = match (waves, wmw, wmax) {
        (Some(w), Some(m), Some(x)) => {
            w >= MM_THIN_MAIN_BLOCKS_MIN_WAVES
                && m >= MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS
                && x <= MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("waves", nv(waves)),
            ("waveMinWallets", nv(wmw)),
            ("waveMaxWalletBnb", nv(wmax)),
        ],
    )
}

pub fn arm_mm_tail_quiet(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let t6 = fin(&fprop(&f, "tailBuyBnb6s"));
    let t4 = fin(&fprop(&f, "tailBuyBnb4s"));
    let gb = fin(&fprop(&f, "prevTickGapBlocks"));
    let gs = fin(&fprop(&f, "prevTickGapSec"));
    let hit = match (t6, gb) {
        (Some(t), Some(g)) => {
            t <= MM_TAIL_QUIET_MAX_TAIL_BUY_BNB && g >= MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("tailBuyBnb6s", nv(t6)),
            ("tailBuyBnb4s", nv(t4)),
            ("prevTickGapBlocks", nv(gb)),
            ("prevTickGapSec", nv(gs)),
        ],
    )
}

pub fn arm_mm_low_block_liquidity(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let med = fin(&fprop(&f, "blockLiquidityMedBnb"));
    let bcr = fin(&fprop(&f, "buyCountRatioPct"));
    let big = fin(&fprop(&f, "bigBuyersCount"));
    let raw = med.map(|m| m <= MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB).unwrap_or(false);
    let exempt = raw
        && match (bcr, big) {
            (Some(b), Some(g)) => {
                b >= MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT
                    && g >= MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS
            }
            _ => false,
        };
    hit_obj(
        raw && !exempt,
        vec![
            ("blockLiquidityMedBnb", nv(med)),
            ("buyCountRatioPct", nv(bcr)),
            ("bigBuyersCount", nv(big)),
            ("exempt", JsVal::Bool(exempt)),
            ("exemptBy", if exempt { JsVal::str("active_buy_big_buyer") } else { JsVal::Null }),
        ],
    )
}

pub fn arm_mm_first_block_small_bundle(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let n = fin(&fprop(&f, "launchFirstBlockWallets"));
    let max_w = fin(&fprop(&f, "firstBlockBuyMaxWalletBnb"));
    let total = fin(&fprop(&f, "firstBlockBuyTotalBnb"));
    let hit = match (n, max_w, total) {
        (Some(a), Some(b), Some(c)) => {
            a >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS
                && b <= MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB
                && c >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("launchFirstBlockWallets", nv(n)),
            ("firstBlockBuyMaxWalletBnb", nv(max_w)),
            ("firstBlockBuyTotalBnb", nv(total)),
        ],
    )
}

pub fn arm_mm_uniform_buy_amount(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let r = fin(&fprop(&f, "buyAmountCoreRatio"));
    let c = fin(&fprop(&f, "buyAmountCoreCount"));
    let hit = match (r, c) {
        (Some(rv), Some(cv)) => {
            rv <= MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO && cv >= MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![("coreRatio", nv(r)), ("coreCount", nv(c))],
    )
}

pub fn arm_mm_dev_partial_sell(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let sb = fin(&fprop(&f, "devSelfBuySupplyPct"));
    let h = fin(&fprop(&f, "devHoldSupplyPct"));
    let retain = match (sb, h) {
        (Some(a), Some(b)) if a > 0.0 => {
            let s = jsnum::to_fixed((b / a) * 100.0, Some(&jsnum::JsValue::Number(2.0)))
                .unwrap_or_else(|_| "NaN".to_string());
            JsVal::Number(jsnum::parse_float(&s))
        }
        _ => JsVal::Null,
    };
    let hit = match (sb, h) {
        (Some(a), Some(b)) => {
            a >= MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT
                && b >= MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT
                && b > a * (MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT / 100.0)
                && b <= a * (MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT / 100.0) + MM_DEV_PARTIAL_SELL_EPS_PCT
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("selfBuyPct", nv(sb)),
            ("holdPct", nv(h)),
            ("retainPct", retain),
        ],
    )
}

pub fn arm_mm_no_buyer_after_first_wave(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let a = fin(&fprop(&f, "launchFirstSecondBuyBnb"));
    let b = fin(&fprop(&f, "launchPostFirstSecondMaxWalletBuyBnb"));
    let hit = match (a, b) {
        (Some(x), Some(y)) => {
            x >= MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB
                && y < MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("firstSecondBuyBnb", nv(a)),
            ("postFirstSecondMaxWalletBuyBnb", nv(b)),
        ],
    )
}

pub fn arm_mm_recent_block_rise(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let r = fin(&fprop(&f, "recentMaxBlockRisePct"));
    let a = fin(&fprop(&f, "maxBlockRisePct"));
    hit_obj(
        r.map(|v| v >= MM_RECENT_BLOCK_RISE_MIN_PCT).unwrap_or(false),
        vec![
            ("recentMaxBlockRisePct", nv(r)),
            ("maxBlockRisePct", nv(a)),
        ],
    )
}

pub fn arm_mm_first_big_buy_blocks(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let n05 = fin(&fprop(&f, "tradedBlkCountSinceFirstBigBuy05"));
    let n08 = fin(&fprop(&f, "tradedBlkCountSinceFirstBigBuy08"));
    let hit = n05.map(|v| v < MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT).unwrap_or(false)
        || n08.map(|v| v < MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT).unwrap_or(false);
    hit_obj(
        hit,
        vec![
            ("tradedBlkCountSinceFirstBigBuy05", nv(n05)),
            ("tradedBlkCountSinceFirstBigBuy08", nv(n08)),
        ],
    )
}

pub fn arm_mm_launch_break_big_age(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let m = fin(&fprop(&f, "minVsFirstPricePct"));
    let age = fin(&fprop(&f, "tokenAgeSecSinceFirstBigBuy08"));
    let hit = match (m, age) {
        (Some(mv), Some(av)) => mv < 0.0 && av > MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("minVsFirstPricePct", nv(m)),
            ("tokenAgeSecSinceFirstBigBuy08", nv(age)),
        ],
    )
}

pub fn arm_mm_holder_fast_drawdown_rebound(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let hit_v = fin(&fprop(&f, "holderFastDrawdownHit"));
    let abs = fin(&fprop(&f, "holderFastDrawdownAbs"));
    let drop_blocks = fin(&fprop(&f, "holderFastDrawdownDropBlocks"));
    let rec_blocks = fin(&fprop(&f, "holderFastDrawdownRecoveryBlocks"));
    let rec_ms = fin(&fprop(&f, "holderFastDrawdownRecoveryMs"));
    let jump = fin(&fprop(&f, "holderFastDrawdownReboundJump"));
    let metrics_ok = abs.map(|v| v >= MM_HOLDER_FAST_DRAWDOWN_MIN_ABS).unwrap_or(false)
        && drop_blocks.map(|v| v <= MM_HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS).unwrap_or(false)
        && rec_blocks.map(|v| v <= MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS).unwrap_or(false)
        && rec_ms.map(|v| v <= MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS).unwrap_or(false)
        && jump.map(|v| v >= MM_HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP).unwrap_or(false);
    let hit = hit_v.map(|v| v == 1.0).unwrap_or(false) && metrics_ok;
    hit_obj(
        hit,
        vec![
            ("holderFastDrawdownHit", nv(hit_v)),
            ("holderFastDrawdownAbs", nv(abs)),
            ("holderFastDrawdownDropBlocks", nv(drop_blocks)),
            ("holderFastDrawdownRecoveryBlocks", nv(rec_blocks)),
            ("holderFastDrawdownRecoveryMs", nv(rec_ms)),
            ("holderFastDrawdownReboundJump", nv(jump)),
        ],
    )
}

pub fn arm_mm_big_buyer_dumping(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let mb_raw = fprop(&f, "dumpingBuyerMaxBuyBnb");
    let ls = fprop(&f, "dumpingBuyerLastSellSec");
    let mb = fin(&mb_raw);
    let ls_out = if ls.is_nullish() { JsVal::Null } else { ls.clone() };
    let Some(mbv) = mb.filter(|v| *v > 0.0) else {
        return hit_obj(
            false,
            vec![("maxBuyBnb", JsVal::Null), ("lastSellSec", ls_out)],
        );
    };
    let fresh = fin(&ls).map(|v| v <= MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC).unwrap_or(false);
    hit_obj(
        mbv >= MM_BIG_BUYER_DUMP_MIN_BNB && fresh,
        vec![
            ("maxBuyBnb", JsVal::Number(mbv)),
            ("lastSellSec", ls_out),
        ],
    )
}

// ── mm_pure_pair_share exemptions ────────────────────────────────────

pub fn is_mm_pure_pair_exempt(f: &JsVal) -> bool {
    let gap = fin(&fprop(f, "blockGapLe1Pct16"));
    let max_blk = fin(&fprop(f, "maxBlockBuyBnb"));
    let cv = fin(&fprop(f, "blockLiquidityCv"));
    let med = fin(&fprop(f, "blockLiquidityMedBnb"));
    let big = fin(&fprop(f, "bigBuyersCount"));
    match (gap, max_blk, cv, med, big) {
        (Some(g), Some(mb), Some(c), Some(md), Some(b)) => {
            g >= 90.0
                && mb >= 0.55
                && mb <= 0.8
                && c <= 0.65
                && md >= 0.4
                && b >= 4.0
        }
        _ => false,
    }
}

pub fn is_mm_pure_pair_solo_sell_exempt(f: &JsVal) -> bool {
    let solo = fin(&fprop(f, "singleSellerBlockSellBnb"));
    let net_long = fin(&fprop(f, "tradesNetBuyRatioLongWin"));
    let speed = fin(&fprop(f, "riseSpeed"));
    let leg_sec = fin(&fprop(f, "riseLegSec"));
    match (solo, net_long, speed, leg_sec) {
        (Some(s), Some(n), Some(sp), Some(l)) => s >= 0.8 && n >= 62.0 && sp <= 1000.0 && l >= 2.0,
        _ => false,
    }
}

pub fn mm_pure_pair_exempt_reason(f: &JsVal) -> Option<&'static str> {
    if is_mm_pure_pair_exempt(f) {
        Some("typical_mm")
    } else if is_mm_pure_pair_solo_sell_exempt(f) {
        Some("solo_sell")
    } else {
        None
    }
}

pub fn arm_mm_pure_pair_share(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let sp = fin(&fprop(&f, "bundle2WalletBnbSharePct"));
    let Some(spv) = sp else {
        return hit_obj(
            false,
            vec![
                ("sharePct", JsVal::Null),
                ("exempt", JsVal::Bool(false)),
                ("exemptBy", JsVal::Null),
            ],
        );
    };
    if spv < MM_PURE_PAIR_MIN_SHARE_PCT {
        return hit_obj(
            false,
            vec![
                ("sharePct", JsVal::Number(spv)),
                ("exempt", JsVal::Bool(false)),
                ("exemptBy", JsVal::Null),
            ],
        );
    }
    let by = mm_pure_pair_exempt_reason(&f);
    hit_obj(
        by.is_none(),
        vec![
            ("sharePct", JsVal::Number(spv)),
            ("exempt", JsVal::Bool(by.is_some())),
            ("exemptBy", by.map(JsVal::str).unwrap_or(JsVal::Null)),
        ],
    )
}

pub fn arm_mm_burst_then_dry(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let mb = fin(&fprop(&f, "maxBlockBuyBnb"));
    let pl = fin(&fprop(&f, "postPeakLiqPct"));
    let hit = match (mb, pl) {
        (Some(m), Some(p)) => {
            m >= MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB
                && p < MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![("maxBlockBuyBnb", nv(mb)), ("postPeakLiqPct", nv(pl))],
    )
}

pub fn arm_mm_top2_bundle_hold_low(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let v = fin(&fprop(&f, "top2BundleClusterHoldCircPct"));
    let fv = fin(&fprop(&f, "famousLifetimeBuyBnb"));
    let hit = match (v, fv) {
        (Some(a), Some(b)) => {
            a <= MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT && b < MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("top2BundleClusterHoldCircPct", nv(v)),
            ("famousLifetimeBuyBnb", nv(fv)),
        ],
    )
}

pub fn arm_mm_multi_wallet_bundle(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let v = fin(&fprop(&f, "bundle4WalletBuyerSharePct"));
    let Some(vv) = v else {
        return hit_obj(
            false,
            vec![("sharePct", JsVal::Null), ("perWalletMedianBnb", JsVal::Null)],
        );
    };
    let med = fin(&fprop(&f, "bundle4WalletPerWalletMedianBnb"));
    let Some(mv) = med else {
        return hit_obj(
            false,
            vec![
                ("sharePct", JsVal::Number(vv)),
                ("perWalletMedianBnb", JsVal::Null),
            ],
        );
    };
    hit_obj(
        vv >= MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT
            && mv < MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB,
        vec![
            ("sharePct", JsVal::Number(vv)),
            ("perWalletMedianBnb", JsVal::Number(mv)),
        ],
    )
}

pub fn arm_mm_exact_roundtrip(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let share = fin(&fprop(&f, "exactRoundTripSellSharePct"));
    let cross = fin(&fprop(&f, "crossWalletExactSellCount"));
    let wallet_share = fin(&fprop(&f, "exactRoundTripWalletSharePct"));
    let hit = match (share, cross) {
        (Some(s), Some(c)) => {
            s >= MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT && c >= MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("sellSharePct", nv(share)),
            ("crossSellCount", nv(cross)),
            ("walletSharePct", nv(wallet_share)),
        ],
    )
}

pub fn arm_high_hold_peak_dry(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let ppl = fin(&fprop(&f, "postPeakLiqPct"));
    let ath = fin(&fprop(&f, "athVsLaunchPct"));
    let n60 = fin(&fprop(&f, "relTrades60s"));
    let hit = match (ppl, ath, n60) {
        (Some(p), Some(a), Some(n)) => {
            p <= HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT
                && a >= HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT
                && n <= HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("postPeakLiqPct", nv(ppl)),
            ("athVsLaunchPct", nv(ath)),
            ("relTrades60s", nv(n60)),
        ],
    )
}

pub fn arm_high_hold_long_gap(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let g = fin(&fprop(&f, "maxTickGapSec"));
    let rec = fin(&fprop(&f, "secSinceLastLongTickGap"));
    let hit = match (g, rec) {
        (Some(gv), Some(rv)) => {
            gv >= HIGH_HOLD_LONG_GAP_MIN_SEC && rv < HIGH_HOLD_LONG_GAP_RECOVERY_SEC
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("maxTickGapSec", nv(g)),
            ("secSinceLastLongTickGap", nv(rec)),
        ],
    )
}

pub fn arm_high_hold_chg60_band(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let v = fin(&fprop(&f, "chg60Pct"));
    let hit = v
        .map(|x| x < HIGH_HOLD_CHG60_MIN_PCT || x > HIGH_HOLD_CHG60_MAX_PCT)
        .unwrap_or(false);
    hit_obj(hit, vec![("chg60Pct", nv(v))])
}

pub fn arm_mm_first_block_pump_fade(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let rise = fin(&fprop(&f, "firstBlockRiseFromLaunchPct"));
    let share = fin(&fprop(&f, "firstBlockBuyAmountSharePct"));
    let hit = match (rise, share) {
        (Some(r), Some(s)) => {
            r >= MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT
                && s >= MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("firstBlockRiseFromLaunchPct", nv(rise)),
            ("firstBlockBuyAmountSharePct", nv(share)),
        ],
    )
}

pub fn arm_high_hold_thin_roundtrip(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let share = fin(&fprop(&f, "exactRoundTripSellSharePct"));
    let cross = fin(&fprop(&f, "crossWalletExactSellCount"));
    let avg = fin(&fprop(&f, "actAvgTradeBnb"));
    let mkt_avg = fin(&fprop(&f, "marketAvgTradeBnb10m")).filter(|v| *v > 0.0);
    let ratio = match (avg, mkt_avg) {
        (Some(a), Some(m)) => Some(a / m),
        _ => None,
    };
    let hit = match (share, cross, ratio) {
        (Some(s), Some(c), Some(r)) => {
            s >= HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT
                && c >= HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS
                && r <= HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("sellSharePct", nv(share)),
            ("crossSellCount", nv(cross)),
            ("avgTradeRatio", nv(ratio)),
        ],
    )
}

pub fn arm_high_hold_thin_turnover(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let mc = fin(&fprop(&f, "marketCap"));
    let vol60 = fin(&fprop(&f, "actTotalBnb60s"));
    let ratio = match (mc, vol60) {
        (Some(m), Some(v)) if m > 0.0 => Some(v / m),
        _ => None,
    };
    let hit = match (mc, vol60, ratio) {
        (Some(m), Some(_), Some(r)) => m >= HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB && r < HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("marketCap", nv(mc)),
            ("actTotalBnb60s", nv(vol60)),
            ("turnover60Ratio", nv(ratio)),
        ],
    )
}

pub fn arm_high_hold_near_peak_high_cap(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let mc = fin(&fprop(&f, "marketCap"));
    let po = fin(&fprop(&f, "mcapFromPeakPct"));
    let hit = match (mc, po) {
        (Some(m), Some(p)) => {
            m >= HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB
                && p <= HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![("marketCap", nv(mc)), ("mcapFromPeakPct", nv(po))],
    )
}

pub fn arm_high_hold_gap90(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let g = fin(&fprop(&f, "maxTickGapAfter20TradesSec"));
    let fam = fin(&fprop(&f, "famousLifetimeBuyBnb"));
    let hit = match (g, fam) {
        (Some(gv), Some(fv)) => gv > HIGH_HOLD_GAP90_MIN_SEC && fv < HIGH_HOLD_GAP90_FAMOUS_MIN,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("maxTickGapAfter20TradesSec", nv(g)),
            ("famousLifetimeBuyBnb", nv(fam)),
        ],
    )
}

pub fn arm_high_hold_launch_mcap_dump(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let mc = fin(&fprop(&f, "marketCap")).filter(|v| *v > 0.0);
    let fp = fin(&fprop(&f, "firstPrice")).filter(|v| *v > 0.0);
    let cp = fin(&fprop(&f, "currentPrice")).filter(|v| *v > 0.0);
    let er = fin(&fprop(&f, "earlyReturn"));
    let launch_mcap = match (mc, fp, cp) {
        (Some(m), Some(a), Some(b)) => Some(m * a / b),
        _ => None,
    };
    let hit = launch_mcap.map(|v| v > HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB).unwrap_or(false)
        && er.map(|v| v < HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT).unwrap_or(false);
    hit_obj(
        hit,
        vec![
            ("launchMarketCapBnb", nv(launch_mcap)),
            ("earlyReturn", nv(er)),
        ],
    )
}

pub fn arm_mm_reg_post_gap_buy_thin(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let v = fin(&fprop(&f, "legPostGapBuyBnb"));
    let gap = fin(&fprop(&f, "legMaxGapSec")).filter(|g| *g > 0.0);
    let hit = match (v, gap) {
        (Some(vv), Some(_)) => vv <= MM_REG_POST_GAP_BUY_THIN_MAX_BNB,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("legPostGapBuyBnb", nv(v)),
            ("legMaxGapSec", nv(gap)),
        ],
    )
}

pub fn arm_mm_reg_effective_buyers_thin(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let eff = fin(&fprop(&f, "bundledEffBuyers300"));
    let bc = fin(&fprop(&f, "buyCount60s"));
    let hit = match (eff, bc) {
        (Some(e), Some(b)) => {
            e <= MM_REG_EFFECTIVE_BUYERS_THIN_MAX
                && b >= MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("bundledEffBuyers300", nv(eff)),
            ("buyCount60s", nv(bc)),
        ],
    )
}

pub fn arm_mm_early_same_wallet_roundtrip(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let share = fin(&fprop(&f, "exactRoundTripSellSharePct"));
    let cross = fin(&fprop(&f, "crossWalletExactSellCount"));
    let hit = match (share, cross) {
        (Some(s), Some(c)) => {
            s >= MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT
                && c >= 0.0
                && c <= MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![("sellSharePct", nv(share)), ("crossSellCount", nv(cross))],
    )
}

pub fn arm_mm_early_huge_block_buy(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let mb = fin(&fprop(&f, "maxBlockBuyBnb"));
    let Some(mbv) = mb else {
        return hit_obj(
            false,
            vec![
                ("maxBlockBuyBnb", JsVal::Null),
                ("exempt", JsVal::Bool(false)),
                ("exemptBy", JsVal::Null),
                ("blockLiquidityMedBnb", JsVal::Null),
                ("blockLiquidityCv", JsVal::Null),
            ],
        );
    };
    let med = fin(&fprop(&f, "blockLiquidityMedBnb"));
    let cv = fin(&fprop(&f, "blockLiquidityCv"));
    let huge = mbv >= MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB;
    let exempt = huge
        && match (med, cv) {
            (Some(m), Some(c)) => {
                m >= MM_EARLY_HUGE_BLOCK_BUY_EXEMPT_MIN_MED
                    && c <= MM_EARLY_HUGE_BLOCK_BUY_EXEMPT_MAX_CV
            }
            _ => false,
        };
    hit_obj(
        huge && !exempt,
        vec![
            ("maxBlockBuyBnb", JsVal::Number(mbv)),
            ("exempt", JsVal::Bool(exempt)),
            ("exemptBy", if exempt { JsVal::str("uniform_large_blocks") } else { JsVal::Null }),
            ("blockLiquidityMedBnb", nv(med)),
            ("blockLiquidityCv", nv(cv)),
        ],
    )
}

pub fn arm_mm_small_bundle_share_high(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let share = fin(&fprop(&f, "smallBundle5WalletBuyerSharePct"));
    let Some(sv) = share else {
        return hit_obj(
            false,
            vec![
                ("sharePct", JsVal::Null),
                ("maxSingleBuyBnb", JsVal::Null),
                ("top1HolderCircPct", JsVal::Null),
                ("exempt", JsVal::Bool(false)),
            ],
        );
    };
    let single = fin(&fprop(&f, "maxSingleBuyTickBnb"));
    let top1 = fin(&fprop(&f, "top1HolderCircPct"));
    let exempt = match (single, top1) {
        (Some(s), Some(t)) => {
            s >= MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB
                && t <= MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT
        }
        _ => false,
    };
    hit_obj(
        sv > MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT && !exempt,
        vec![
            ("sharePct", JsVal::Number(sv)),
            ("maxSingleBuyBnb", nv(single)),
            ("top1HolderCircPct", nv(top1)),
            ("exempt", JsVal::Bool(exempt)),
        ],
    )
}

pub fn arm_mm_post_peak_small_buy_dominant(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let pl = fin(&fprop(&f, "postPeakLiqPct"));
    let sb = fin(&fprop(&f, "postPeakSmallBuyShareBnbPct"));
    let sc = fin(&fprop(&f, "postPeakSmallBuyShareCntPct"));
    let pb = fin(&fprop(&f, "postPeakBuyBnb"));
    let hit = match (pl, sb, sc) {
        (Some(p), Some(b), Some(c)) => {
            p < MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT
                && b >= MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT
                && c >= MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT
        }
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("postPeakLiqPct", nv(pl)),
            ("smallBuyShareBnbPct", nv(sb)),
            ("smallBuyShareCntPct", nv(sc)),
            ("postPeakBuyBnb", nv(pb)),
        ],
    )
}

pub fn arm_hmct_sybil_cluster_thin(tf: &JsVal) -> JsVal {
    let f = if tf.js_truthy() { tf.clone() } else { JsVal::object() };
    let sy = fin(&fprop(&f, "sybilClusterHolderCircPct"));
    let hes = fin(&fprop(&f, "holdersExSybil"));
    let h = fin(&fprop(&f, "holders"));
    let bv = fin(&fprop(&f, "buyVolumeBnbExSybil"));
    let cluster_evidence = match (hes, h) {
        (Some(e), Some(hh)) => e < hh,
        _ => false,
    } || bv.map(|v| v > 0.0).unwrap_or(false);
    let hit = match (sy, hes, h) {
        (Some(s), Some(_), Some(_)) => s <= HMCT_SYBIL_CLUSTER_THIN_MAX_PCT && cluster_evidence,
        _ => false,
    };
    hit_obj(
        hit,
        vec![
            ("sybilClusterHolderCircPct", nv(sy)),
            ("holdersExSybil", nv(hes)),
            ("holders", nv(h)),
        ],
    )
}

// ── snapshot statistics arms ─────────────────────────────────────────

fn empty_prior(reason: &str) -> JsVal {
    JsVal::object_pairs([
        ("decent", JsVal::Null),
        ("held", JsVal::Null),
        ("holdPct", JsVal::Null),
        ("buyers", JsVal::Null),
        ("buyBnb", JsVal::Null),
        ("sellBnb", JsVal::Null),
        ("reason", JsVal::str(reason)),
    ])
}

pub fn prior_buyers_stats(snapshot: &JsVal) -> JsVal {
    let ticks: Vec<JsVal> = if snapshot.js_truthy() {
        match snapshot.prop("ticks") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };
    if snapshot.js_truthy() && matches!(snapshot.prop("capped"), JsVal::Bool(true)) {
        return empty_prior("capped");
    }
    if ticks.is_empty() {
        return empty_prior("no_ticks");
    }
    let mut t_end: Option<f64> = None;
    for t in &ticks {
        if !t.js_truthy() {
            continue;
        }
        if let Some(dt) = fin(&t.prop("dt")) {
            t_end = Some(match t_end {
                Some(e) if !(dt > e) => e,
                _ => dt,
            });
        }
    }
    let Some(t_end) = t_end else {
        return empty_prior("anchor_missing");
    };
    let cut = t_end - PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC;
    // Map preserves insertion order (only iteration order affects nothing; counts
    // are order-independent).
    let mut net: std::collections::HashMap<String, (f64, f64)> = std::collections::HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut buy_bnb = 0.0f64;
    let mut sell_bnb = 0.0f64;
    for t in &ticks {
        if !t.js_truthy() {
            continue;
        }
        let Some(dt) = fin(&t.prop("dt")) else { continue };
        if dt > cut {
            continue;
        }
        let b = t.prop("bnb").js_to_number();
        if !b.is_finite() || b <= 0.0 {
            continue;
        }
        if b < PRIOR_BUYERS_GONE_DUST_BNB {
            continue;
        }
        let tk = t.prop("tok").js_to_number();
        if !(tk > 0.0) {
            return empty_prior("tok_missing");
        }
        let se = t.prop("se");
        let w_val = if se.js_truthy() { se } else { t.prop("tr") };
        if !w_val.js_truthy() {
            continue;
        }
        let w = w_val.js_to_string();
        let entry = match net.get(&w) {
            Some(e) => *e,
            None => {
                order.push(w.clone());
                (0.0, 0.0)
            }
        };
        let mut new_entry = entry;
        if matches!(t.prop("side"), JsVal::String(ref s) if s == "BUY") {
            new_entry.0 += tk;
            new_entry.1 += b;
            buy_bnb += b;
        } else {
            new_entry.0 -= tk;
            sell_bnb += b;
        }
        net.insert(w, new_entry);
    }
    let mut buyers = 0usize;
    let mut decent = 0usize;
    let mut held = 0usize;
    for w in order.iter() {
        let Some(&(tok, buy)) = net.get(w) else { continue };
        if !(buy > 0.0) {
            continue;
        }
        buyers += 1;
        if buy >= PRIOR_BUYERS_GONE_DECENT_BNB {
            decent += 1;
            if tok > 0.0 {
                held += 1;
            }
        }
    }
    let hold_pct = if decent > 0 {
        let raw = ((held as f64) / (decent as f64)) * 100.0;
        let s = jsnum::to_fixed(raw, Some(&jsnum::JsValue::Number(2.0)))
            .unwrap_or_else(|_| "NaN".to_string());
        JsVal::Number(jsnum::parse_float(&s))
    } else {
        JsVal::Null
    };
    let buy_out = {
        let s = jsnum::to_fixed(buy_bnb, Some(&jsnum::JsValue::Number(4.0)))
            .unwrap_or_else(|_| "NaN".to_string());
        JsVal::Number(jsnum::parse_float(&s))
    };
    let sell_out = {
        let s = jsnum::to_fixed(sell_bnb, Some(&jsnum::JsValue::Number(4.0)))
            .unwrap_or_else(|_| "NaN".to_string());
        JsVal::Number(jsnum::parse_float(&s))
    };
    JsVal::object_pairs([
        ("decent", JsVal::Number(decent as f64)),
        ("held", JsVal::Number(held as f64)),
        ("holdPct", hold_pct),
        ("buyers", JsVal::Number(buyers as f64)),
        ("buyBnb", buy_out),
        ("sellBnb", sell_out),
        ("reason", JsVal::Null),
    ])
}

pub fn arm_prior_buyers_gone(snapshot: &JsVal) -> JsVal {
    let st = prior_buyers_stats(snapshot);
    let reason_is_null = matches!(st.prop("reason"), JsVal::Null);
    let decent = fin(&st.prop("decent"));
    let hold_pct = fin(&st.prop("holdPct"));
    let hit = reason_is_null
        && decent.map(|d| d >= PRIOR_BUYERS_GONE_MIN_WALLETS).unwrap_or(false)
        && hold_pct
            .map(|p| p < PRIOR_BUYERS_GONE_MAX_HOLD_PCT)
            .unwrap_or(false);
    let mut entries: Vec<(String, JsVal)> = vec![("hit".to_string(), JsVal::Bool(hit))];
    spread_js_obj(&mut entries, &st);
    JsVal::object_from(entries)
}

pub fn last_min_buy_stats_all(snapshot: &JsVal) -> JsVal {
    let ticks: Vec<JsVal> = if snapshot.js_truthy() {
        match snapshot.prop("ticks") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };
    let mut t_end: Option<f64> = None;
    for t in &ticks {
        if !t.js_truthy() {
            continue;
        }
        let dt = t.prop("dt");
        if matches!(dt, JsVal::Null | JsVal::Undefined) {
            continue;
        }
        let dn = dt.js_to_number();
        t_end = Some(match t_end {
            None => dn,
            Some(e) => {
                if dn > e {
                    dn
                } else {
                    e
                }
            }
        });
    }
    let Some(t_end) = t_end else {
        return JsVal::Null;
    };
    let mut n = 0usize;
    let mut tiny_n = 0usize;
    let mut dust_n = 0usize;
    for t in &ticks {
        if !t.js_truthy() {
            continue;
        }
        let dt = t.prop("dt");
        if matches!(dt, JsVal::Null | JsVal::Undefined) {
            continue;
        }
        let dn = dt.js_to_number();
        let in_win = dn > t_end - TINY_BUY_CROWD_WIN_SEC && dn <= t_end;
        if !in_win {
            continue;
        }
        if !matches!(t.prop("side"), JsVal::String(ref s) if s == "BUY") {
            continue;
        }
        let b = t.prop("bnb").js_to_number();
        if !b.is_finite() || b <= 0.0 {
            continue;
        }
        n += 1;
        if b < TINY_BUY_CROWD_TINY_BNB {
            tiny_n += 1;
        }
        if b < TINY_BUY_CROWD_DUST_BNB {
            dust_n += 1;
        }
    }
    let tiny_share = if n > 0 {
        let raw = (tiny_n as f64) / (n as f64) * 100.0;
        let s = jsnum::to_fixed(raw, Some(&jsnum::JsValue::Number(2.0)))
            .unwrap_or_else(|_| "NaN".to_string());
        JsVal::Number(jsnum::parse_float(&s))
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("n", JsVal::Number(n as f64)),
        ("tinyN", JsVal::Number(tiny_n as f64)),
        ("tinySharePct", tiny_share),
        ("dustN", JsVal::Number(dust_n as f64)),
    ])
}

pub fn arm_dust_padded_crowd(tf: &JsVal, snapshot: &JsVal) -> JsVal {
    let base = arm_tiny_buy_crowd(tf);
    let st = last_min_buy_stats_all(snapshot);
    let st_present = st.js_truthy();
    let all_hit = st_present
        && fin(&st.prop("n")).map(|n| n >= TINY_BUY_CROWD_MIN_BUYS).unwrap_or(false)
        && fin(&st.prop("tinySharePct"))
            .map(|s| s >= TINY_BUY_CROWD_MIN_SHARE_PCT)
            .unwrap_or(false);
    let base_hit = matches!(base.prop("hit"), JsVal::Bool(true));
    let p = |k: &str| if st_present { st.prop(k) } else { JsVal::Null };
    let base_p = |k: &str| prop(&base, k);
    hit_obj(
        all_hit && !base_hit,
        vec![
            ("baseHit", JsVal::Bool(base_hit)),
            ("allN", p("n")),
            ("tinyAllN", p("tinyN")),
            ("tinyShareAllPct", p("tinySharePct")),
            ("dustN", p("dustN")),
            ("baseBuyCount", base_p("buyCount")),
            ("baseTinySharePct", base_p("tinySharePct")),
        ],
    )
}

fn empty_shrink(reason: &str) -> JsVal {
    JsVal::object_pairs([
        ("holdersAtHigh", JsVal::Null),
        ("holdersNow", JsVal::Null),
        ("delta", JsVal::Null),
        ("growthPct", JsVal::Null),
        ("peakDt", JsVal::Null),
        ("reason", JsVal::str(reason)),
    ])
}

pub fn holder_shrink_stats(snapshot: &JsVal) -> JsVal {
    if !snapshot.js_truthy() || !matches!(snapshot.prop("ticks"), JsVal::Array(_)) {
        return empty_shrink("no_ticks");
    }
    if matches!(snapshot.prop("capped"), JsVal::Bool(true)) {
        return empty_shrink("capped");
    }
    let ticks = match snapshot.prop("ticks") {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    if ticks.is_empty() {
        return empty_shrink("no_ticks");
    }
    let dust = HIGH_HOLD_HOLDER_SHRINK_DUST_BNB;
    let mut max_price = 0.0f64;
    let mut peak_dt: Option<f64> = None;
    for t in &ticks {
        if !t.js_truthy() {
            continue;
        }
        let bnb = t.prop("bnb").js_to_number();
        if !(bnb.is_finite() && bnb >= dust) {
            continue;
        }
        let Some(dt) = fin(&t.prop("dt")) else {
            return empty_shrink("dt_missing");
        };
        let p = t.prop("priceBnb").js_to_number();
        if matches!(t.prop("outlier"), JsVal::Bool(true)) || !(p.is_finite() && p > 0.0) {
            continue;
        }
        if p > max_price {
            max_price = p;
            peak_dt = Some(dt);
        }
    }
    let Some(peak_dt) = peak_dt else {
        return empty_shrink("no_price");
    };
    let mut net: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    let mut count: i64 = 0;
    let mut holders_at_high: Option<i64> = None;
    for t in &ticks {
        if !t.js_truthy() {
            continue;
        }
        let bnb = t.prop("bnb").js_to_number();
        if !(bnb.is_finite() && bnb > 0.0) {
            continue;
        }
        if bnb < dust {
            continue;
        }
        let tk = t.prop("tok").js_to_number();
        if !(tk.is_finite() && tk > 0.0) {
            return empty_shrink("tok_missing");
        }
        let wallet_raw = t.prop("wallet");
        let w_val = if wallet_raw.js_truthy() {
            wallet_raw
        } else {
            let se = t.prop("se");
            if se.js_truthy() {
                se
            } else {
                t.prop("tr")
            }
        };
        if !w_val.js_truthy() {
            return empty_shrink("wallet_missing");
        }
        let w = w_val.js_to_string().to_lowercase();
        let prev = *net.get(&w).unwrap_or(&0.0);
        let cur = prev
            + if matches!(t.prop("side"), JsVal::String(ref s) if s == "BUY") {
                tk
            } else {
                -tk
            };
        net.insert(w, cur);
        if prev <= 0.0 && cur > 0.0 {
            count += 1;
        } else if prev > 0.0 && cur <= 0.0 {
            count -= 1;
        }
        let dt = t.prop("dt").js_to_number();
        if dt <= peak_dt {
            holders_at_high = Some(count);
        }
    }
    let holders_now = count;
    let holders_at_high_v = holders_at_high.unwrap_or(0);
    let delta = holders_now - holders_at_high_v;
    let growth = if holders_at_high_v > 0 {
        let raw = (delta as f64) / (holders_at_high_v as f64) * 100.0;
        let s = jsnum::to_fixed(raw, Some(&jsnum::JsValue::Number(2.0)))
            .unwrap_or_else(|_| "NaN".to_string());
        JsVal::Number(jsnum::parse_float(&s))
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("holdersAtHigh", JsVal::Number(holders_at_high_v as f64)),
        ("holdersNow", JsVal::Number(holders_now as f64)),
        ("delta", JsVal::Number(delta as f64)),
        ("growthPct", growth),
        ("peakDt", JsVal::Number(peak_dt)),
        ("reason", JsVal::Null),
    ])
}

pub fn arm_high_hold_holder_shrink(snapshot: &JsVal) -> JsVal {
    let st = holder_shrink_stats(snapshot);
    let reason_null = matches!(st.prop("reason"), JsVal::Null);
    let delta = fin(&st.prop("delta"));
    let growth = fin(&st.prop("growthPct"));
    let hit = reason_null
        && (delta.map(|d| d <= HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA).unwrap_or(false)
            || growth
                .map(|g| g <= HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT)
                .unwrap_or(false));
    let mut entries: Vec<(String, JsVal)> = vec![("hit".to_string(), JsVal::Bool(hit))];
    spread_js_obj(&mut entries, &st);
    JsVal::object_from(entries)
}

// ── famous danger ────────────────────────────────────────────────────

fn type_error_read(recv: &JsVal, key: &str) -> JsThrowError {
    let label = match recv {
        JsVal::Null => "null",
        JsVal::Undefined => "undefined",
        _ => "",
    };
    JsThrowError::type_error(format!(
        "Cannot read properties of {} (reading '{}')",
        label, key
    ))
}

pub fn judge_famous_danger(snapshot: &JsVal) -> Result<JsVal, JsThrowError> {
    if matches!(snapshot, JsVal::Null | JsVal::Undefined) {
        return Err(type_error_read(snapshot, "buyDerived"));
    }
    let bd = snapshot.prop("buyDerived");
    let bd = if bd.js_truthy() { bd } else { JsVal::object() };
    let cd = snapshot.prop("cheatDerived");
    let cd = if cd.js_truthy() { cd } else { JsVal::object() };
    let ft = bd.prop("famousTraces");
    let wallets_len = match ft.prop("wallets") {
        JsVal::Array(a) => a.len(),
        _ => 0,
    };
    if !ft.js_truthy() || wallets_len == 0 {
        let branch = if ft.js_truthy() { "no_famous" } else { "roster_missing" };
        let group_buy_pct = {
            let p = ft.prop("groupBuyPct");
            if ft.js_truthy() && !matches!(p, JsVal::Undefined) {
                p
            } else {
                JsVal::Null
            }
        };
        return Ok(JsVal::object_pairs([
            ("hit", JsVal::Number(0.0)),
            ("branch", JsVal::str(branch)),
            ("reason", JsVal::Null),
            (
                "trace",
                JsVal::object_pairs([("groupBuyPct", group_buy_pct)]),
            ),
        ]));
    }
    let group_buy = match ft.prop("groupBuyBnb") {
        JsVal::Number(n) => n,
        _ => 0.0,
    };
    let group_sell = match ft.prop("groupSellBnb") {
        JsVal::Number(n) => n,
        _ => 0.0,
    };
    let sold_ratio = if group_buy > 0.0 {
        Some(group_sell / group_buy)
    } else {
        None
    };
    let sold_ratio_v = match sold_ratio {
        Some(r) => JsVal::Number(jsnum::to_fixed_to_f64(r, Some(&jsnum::JsValue::Number(3.0))).unwrap_or(f64::NAN)),
        None => JsVal::Null,
    };
    let tb = ft.prop("groupBuyPct");
    let group_buy_pct = match tb {
        JsVal::Number(n) => JsVal::Number(n),
        _ => JsVal::Null,
    };
    let cd_tb = cd.prop("totalBuyBnb");
    let total_buy = match cd_tb {
        JsVal::Number(n) => JsVal::Number(n),
        _ => JsVal::Null,
    };
    let bd_chg = bd.prop("chg30Pct");
    let chg30 = match bd_chg {
        JsVal::Number(n) => JsVal::Number(n),
        _ => JsVal::Null,
    };
    let pres = ft.prop("presenceNetBnb");
    let presence = match pres {
        JsVal::Number(n) => JsVal::Number(n),
        _ => JsVal::Null,
    };
    let trace = JsVal::object_pairs([
        ("groupBuyPct", group_buy_pct),
        ("soldRatio", sold_ratio_v),
        ("totalBuyBnb", total_buy),
        ("chg30Pct", chg30),
        ("presenceNetBnb", presence),
        ("wallets", JsVal::Number(wallets_len as f64)),
    ]);
    if let Some(sr) = sold_ratio {
        if sr < FAM_HOLDING_SOLD_RATIO {
            if let JsVal::Number(tb) = trace.prop("totalBuyBnb") {
                if tb < FAM_THIN_TOTAL_BUY_BNB {
                    let fb = match ft.prop("famousFollowBnb") {
                        JsVal::Number(n) => Some(n),
                        _ => None,
                    };
                    let fb_val = nv(fb);
                    let follow_exempt = fb
                        .map(|v| v >= FAM_THIN_FOLLOW_EXEMPT_MIN_BNB && v < FAM_THIN_FOLLOW_EXEMPT_MAX_BNB)
                        .unwrap_or(false);
                    let mut entries = trace.own_entries();
                    entries.push(("famousFollowBnb".to_string(), fb_val));
                    entries.push(("followExempt".to_string(), JsVal::Bool(follow_exempt)));
                    let trace2 = JsVal::object_from(entries);
                    if !follow_exempt {
                        return Ok(JsVal::object_pairs([
                            ("hit", JsVal::Number(1.0)),
                            ("branch", JsVal::str("fam_holding_thin")),
                            ("reason", JsVal::str("fam_holding_thin")),
                            ("trace", trace2),
                        ]));
                    }
                    return Ok(JsVal::object_pairs([
                        ("hit", JsVal::Number(0.0)),
                        ("branch", JsVal::str("fam_holding_thin_exempt_follow")),
                        ("reason", JsVal::Null),
                        ("trace", trace2),
                    ]));
                }
            }
            if let JsVal::Number(c30) = trace.prop("chg30Pct") {
                if c30 < FAM_DUMPING_CHG30_PCT {
                    return Ok(JsVal::object_pairs([
                        ("hit", JsVal::Number(1.0)),
                        ("branch", JsVal::str("fam_holding_dumping")),
                        ("reason", JsVal::str("fam_holding_dumping")),
                        ("trace", trace.clone()),
                    ]));
                }
            }
        }
    }
    Ok(JsVal::object_pairs([
        ("hit", JsVal::Number(0.0)),
        ("branch", JsVal::str("fam_clear")),
        ("reason", JsVal::Null),
        ("trace", trace),
    ]))
}

// ── burst context ────────────────────────────────────────────────────

pub fn burst_context_background_cold(cd: &JsVal) -> Result<bool, JsThrowError> {
    if matches!(cd, JsVal::Null | JsVal::Undefined) {
        return Err(type_error_read(cd, "burstPreSegBnbPerMin"));
    }
    let a = cd.prop("burstPreSegBnbPerMin");
    let b = cd.prop("burstPreSegTicksPerMin");
    if !matches!(a, JsVal::Number(_)) || !matches!(b, JsVal::Number(_)) {
        return Ok(false);
    }
    let an = a.as_f64().unwrap_or(f64::NAN);
    let bn = b.as_f64().unwrap_or(f64::NAN);
    Ok(an < BURST_CONTEXT_PRESEG_MIN_BNB && bn < BURST_CONTEXT_PRESEG_MIN_TICKS)
}

// ── dispatcher for explicit arms ─────────────────────────────────────

/// Evaluate one explicit activation-class arm by code (assumes the caller has
/// already applied the `needExplicit` gate). Never throws for missing fields:
/// every arm fail-opens.
pub fn eval_explicit_arm(code: &str, tf: &JsVal, snapshot: &JsVal) -> JsVal {
    if let Some(spec) = SIMPLE_ARMS.iter().find(|s| s.code == code) {
        return eval_simple(spec, tf);
    }
    match code {
        "wash_wallet_cluster" => arm_wash_wallet_cluster(tf),
        "gap_split_shape" => arm_gap_split_shape(tf),
        "late_reheat" => arm_late_reheat(tf),
        "rise_leg_absent" => arm_rise_leg_absent(tf),
        "tiny_buy_crowd" => arm_tiny_buy_crowd(tf),
        "dust_padded_crowd" => arm_dust_padded_crowd(tf, snapshot),
        "launch_bundle_dom" => arm_launch_bundle_dom(snapshot),
        "dev_unwound" => arm_dev_unwound(tf),
        "mm_heavy_sell_pressure" => arm_mm_heavy_sell_pressure(tf),
        "mm_notorious_holder" => arm_mm_notorious_holder(tf),
        "mm_big_buyer_dumping" => arm_mm_big_buyer_dumping(tf),
        "prior_buyers_gone" => arm_prior_buyers_gone(snapshot),
        "mm_pure_pair_share" => arm_mm_pure_pair_share(tf),
        "mm_burst_then_dry" => arm_mm_burst_then_dry(tf),
        "high_hold_peak_dry" => arm_high_hold_peak_dry(tf),
        "high_hold_long_gap" => arm_high_hold_long_gap(tf),
        "mm_multi_wallet_bundle" => arm_mm_multi_wallet_bundle(tf),
        "high_hold_60s_band" => arm_high_hold_chg60_band(tf),
        "mm_exact_roundtrip" => arm_mm_exact_roundtrip(tf),
        "mm_thin_main_blocks" => arm_mm_thin_main_blocks(tf),
        "mm_tail_quiet" => arm_mm_tail_quiet(tf),
        "mm_low_block_liquidity" => arm_mm_low_block_liquidity(tf),
        "mm_first_block_small_bundle" => arm_mm_first_block_small_bundle(tf),
        "mm_uniform_buy_amount" => arm_mm_uniform_buy_amount(tf),
        "mm_dev_partial_sell" => arm_mm_dev_partial_sell(tf),
        "mm_no_buyer_after_first_wave" => arm_mm_no_buyer_after_first_wave(tf),
        "mm_recent_block_rise" => arm_mm_recent_block_rise(tf),
        "mm_first_big_buy_blocks" => arm_mm_first_big_buy_blocks(tf),
        "mm_launch_break_big_age" => arm_mm_launch_break_big_age(tf),
        "mm_holder_fast_drawdown_rebound" => arm_mm_holder_fast_drawdown_rebound(tf),
        "high_hold_gap90" => arm_high_hold_gap90(tf),
        "high_hold_launch_mcap_dump" => arm_high_hold_launch_mcap_dump(tf),
        "mm_top2_bundle_hold_low" => arm_mm_top2_bundle_hold_low(tf),
        "high_hold_thin_roundtrip" => arm_high_hold_thin_roundtrip(tf),
        "high_hold_thin_turnover" => arm_high_hold_thin_turnover(tf),
        "high_hold_near_peak_high_cap" => arm_high_hold_near_peak_high_cap(tf),
        "high_hold_holder_shrink" => arm_high_hold_holder_shrink(snapshot),
        "mm_reg_post_gap_buy_thin" => arm_mm_reg_post_gap_buy_thin(tf),
        "mm_reg_effective_buyers_thin" => arm_mm_reg_effective_buyers_thin(tf),
        "mm_early_same_wallet_roundtrip" => arm_mm_early_same_wallet_roundtrip(tf),
        "mm_early_huge_block_buy" => arm_mm_early_huge_block_buy(tf),
        "mm_small_bundle_share_high" => arm_mm_small_bundle_share_high(tf),
        "mm_post_peak_small_buy_dominant" => arm_mm_post_peak_small_buy_dominant(tf),
        "mm_first_block_pump_fade" => arm_mm_first_block_pump_fade(tf),
        "hmct_sybil_cluster_thin" => arm_hmct_sybil_cluster_thin(tf),
        _ => skip_arm(),
    }
}

/// Evaluate the regular-arm-chain `holder_trend_loss` arm.
pub fn eval_regular_arm(code: &str, tf: &JsVal) -> JsVal {
    if code == "holder_trend_loss" {
        arm_holder_trend_loss(tf)
    } else {
        skip_arm()
    }
}

/// True if the arm code is an explicit (activation-only) arm implemented here.
pub fn is_explicit_code(code: &str) -> bool {
    is_activation_only(code)
}
