//! M1-T4c factor orchestration (57 literal + 23 progressive keys) and
//! priceReliable/priceAccepted write points owned by T4c.

use indexmap::IndexSet;
use richer_core::launch_price::{floor_launch_price_bnb, resolve_launch_price_bnb};

use crate::config::FactorParams;
use crate::holder_trend::holder_trend_factors;
use crate::holder_trend_detector::HolderTrendDetector;
use crate::holder_history::holder_history_factors;
use crate::rsi::{rsi14_sec, rsi9_bar5m_rt};
use crate::state::TokenState;
use crate::trend_cognition::{
    block_rise_leg_factors, traded_block_chg_factors, BlockRiseLegFactors,
    TrendCognitionFactors,
};
use crate::trend_detector::TrendDetector;
use crate::types::{
    FactorValue, PriceSeriesPoint, TimeMs, T4C_FLEX_FALL_FACTOR_KEYS, T4C_HOLDER_HISTORY_FACTOR_KEYS,
    T4C_HOLDER_TREND_FACTOR_KEYS, T4C_TREND_COG_FACTOR_KEYS, T4C_TREND_FACTOR_KEYS,
    T4C_WINDOW_FLOOR_FACTOR_KEYS,
};
use crate::util::{js_or, js_or_zero, round_fixed};

const SERIES_BUCKET_SEC: f64 = 10.0;
const SERIES_MAX_POINTS: usize = 8;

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

fn round2(x: f64) -> f64 {
    round_fixed(x, 2)
}

/// priceAccepted branch: `_pushPriceSeriesPoint(state, ts)` (JS L5941–5951).
pub fn push_price_series_point(state: &mut TokenState, ts: TimeMs) {
    let bucket_f = (ts / 1000.0 / SERIES_BUCKET_SEC).floor();
    let bucket = bucket_f as i64;
    let price = state.current_price_bnb;
    if let Some(last) = state._price_series.last_mut() {
        if last.bucket == bucket {
            last.price = price;
            return;
        }
    }
    state._price_series.push(PriceSeriesPoint { bucket, price });
    if state._price_series.len() > SERIES_MAX_POINTS {
        state._price_series.remove(0);
    }
}

/// priceReliable branch: reliable-price peak chain + `_postPeak*` reset signal
/// (JS L3014–3023). Returns `_postPeakReset` for the T4g post-peak accumulators.
pub fn update_rel_highest_peak(
    state: &mut TokenState,
    ts: TimeMs,
    price_bnb: f64,
) -> bool {
    if price_bnb > state._rel_highest_price_bnb {
        state._rel_highest_price_bnb = price_bnb;
        state._rel_highest_at = ts;
        state._post_peak_buy_bnb = 0.0;
        state._post_peak_buy_cnt = 0.0;
        state._post_peak_small_buy_bnb08 = 0.0;
        state._post_peak_small_buy_cnt10 = 0.0;
        true
    } else {
        false
    }
}

pub(crate) fn per_token_launch(state: &TokenState, ignore_launch_price_bnb: bool) -> Option<f64> {
    if ignore_launch_price_bnb {
        return resolve_launch_price_bnb(state.platform.as_deref(), state.quote_token.as_deref());
    }
    if state.launch_price_bnb > 0.0 {
        return Some(state.launch_price_bnb);
    }
    resolve_launch_price_bnb(state.platform.as_deref(), state.quote_token.as_deref())
}

/// Full or neededKeys-gated T4c emission (spec §6.12 semantics).
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_t4c_factors(
    state: &mut TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    ignore_launch_price_bnb: bool,
    trend_detector: &TrendDetector,
    holder_trend_detector: &HolderTrendDetector,
    needed: Option<&IndexSet<String>>,
    out: &mut crate::types::FactorFields,
) {
    let now = now_ms;
    let total_supply = state.total_supply;
    let current_price_bnb = js_or_zero(state.current_price_bnb);
    let highest_price_bnb = state.highest_price_bnb;
    let rel_highest = state._rel_highest_price_bnb;
    let rel_first = state._rel_first_price_bnb;
    let rel_price = state._rel_price_bnb;
    let min_rel = state._min_rel_price_bnb;
    let first_buy = state._first_buy_price_bnb;

    let per_launch = per_token_launch(state, ignore_launch_price_bnb);
    let min_arg = js_or(min_rel, first_buy);
    let floor_with_min = floor_launch_price_bnb(per_launch, Some(min_arg));
    let launch_anchor = match floor_with_min {
        Some(v) => v,
        None => rel_first,
    };
    let floor_with_first_buy = floor_launch_price_bnb(per_launch, Some(first_buy));


    // ── Anchors (#1–#8; invariant in JS literal, no _need gate) ──
    let ath_vs_floor = if !(rel_highest > 0.0) {
        None
    } else if launch_anchor > 0.0 {
        Some(round2(100.0 * (rel_highest / launch_anchor - 1.0)))
    } else {
        None
    };
    out.insert("athVsFloorPct".into(), opt_num(ath_vs_floor));
    let ath_vs_launch = if rel_highest > 0.0 && rel_first > 0.0 {
        Some(round2((rel_highest / rel_first - 1.0) * 100.0))
    } else {
        None
    };
    out.insert("athVsLaunchPct".into(), opt_num(ath_vs_launch));
    let current_vs_launch = if !(rel_price > 0.0) {
        None
    } else if launch_anchor > 0.0 {
        Some(round2(100.0 * (rel_price / launch_anchor - 1.0)))
    } else {
        None
    };
    out.insert(
        "currentVsLaunchPct".into(),
        opt_num(current_vs_launch),
    );
    let launch_const_vs = if !(rel_price > 0.0) {
        None
    } else {
        let c = resolve_launch_price_bnb(state.platform.as_deref(), state.quote_token.as_deref());
        match c {
            Some(v) if v > 0.0 => Some(round2(100.0 * (rel_price / v - 1.0))),
            _ => None,
        }
    };
    out.insert("launchConstVsPct".into(), opt_num(launch_const_vs));
    let launch_min_vs_floor = if !(min_rel > 0.0) {
        None
    } else {
        match floor_with_first_buy {
            Some(f) if f > 0.0 => Some(round2(100.0 * (min_rel / f - 1.0))),
            _ => None,
        }
    };
    out.insert(
        "launchMinVsFloorPct".into(),
        opt_num(launch_min_vs_floor),
    );
    let current_vs_floor = if !(rel_price > 0.0) {
        None
    } else {
        match floor_with_first_buy {
            Some(f) if f > 0.0 => Some(round2(100.0 * (rel_price / f - 1.0))),
            _ => None,
        }
    };
    out.insert(
        "currentVsFloorPct".into(),
        opt_num(current_vs_floor),
    );
    let min_vs_first = if min_rel > 0.0 && state.first_price_bnb > 0.0 {
        Some(round2(100.0 * (min_rel / state.first_price_bnb - 1.0)))
    } else {
        None
    };
    out.insert("minVsFirstPricePct".into(), opt_num(min_vs_first));
    let mcap_from_peak = if total_supply > 0.0 && current_price_bnb > 0.0 && highest_price_bnb > 0.0 {
        Some(round2(100.0 * (1.0 - current_price_bnb / highest_price_bnb)))
    } else {
        None
    };
    out.insert("mcapFromPeakPct".into(), opt_num(mcap_from_peak));

    // ── Window floor (#11–#17) ──
    let need_wf = need_any(&T4C_WINDOW_FLOOR_FACTOR_KEYS, needed);
    let need_tcog = need_any(&T4C_TREND_COG_FACTOR_KEYS, needed);
    let need_flex = need_any(&T4C_FLEX_FALL_FACTOR_KEYS, needed);
    let rel_cache = if need_wf || need_tcog || need_flex {
        crate::momentum::parse_rel_cache(&state._rel_price_trend, need_flex)
    } else {
        crate::momentum::RelCache {
            pairs: Vec::new(),
            blks: Vec::new(),
        }
    };
    let wf_launch = match floor_with_min {
        Some(v) => v,
        None => rel_first,
    };
    let wf = if need_wf {
        let lp_pair = state
            ._rel_price_trend_last_pruned
            .as_ref()
            .map(crate::window_floor::obj_ts_price);
        crate::window_floor::dual_window_floor_stats_core(&rel_cache.pairs, lp_pair, now)
    } else {
        crate::window_floor::DualWindowFloorStats::default()
    };
    let min_mcap_180s = match wf.min180 {
        Some(m) if total_supply > 0.0 => Some(m * total_supply),
        _ => None,
    };
    out.insert("minMcap180s".into(), opt_num(min_mcap_180s));
    let min_cur_180 = match wf.min180 {
        Some(m) if wf_launch > 0.0 => Some(round2(100.0 * (m / wf_launch - 1.0))),
        _ => None,
    };
    out.insert("minCurVs180sPct".into(), opt_num(min_cur_180));
    out.insert(
        "relTrades180s".into(),
        FactorValue::Number(wf.cnt180 as f64),
    );
    let min_mcap_300s = match wf.min300 {
        Some(m) if total_supply > 0.0 => Some(m * total_supply),
        _ => None,
    };
    out.insert("minMcap300s".into(), opt_num(min_mcap_300s));
    let min_cur_300 = match wf.min300 {
        Some(m) if wf_launch > 0.0 => Some(round2(100.0 * (m / wf_launch - 1.0))),
        _ => None,
    };
    out.insert("minCurVs300sPct".into(), opt_num(min_cur_300));
    out.insert(
        "relTrades60s".into(),
        FactorValue::Number(wf.cnt60 as f64),
    );
    let price_vs_mean = if need("priceVsMean180Pct", needed) {
        match wf.mean180 {
            Some(m) if m > 0.0 && current_price_bnb > 0.0 => {
                Some(round2((current_price_bnb / m - 1.0) * 100.0))
            }
            _ => None,
        }
    } else {
        None
    };
    out.insert("priceVsMean180Pct".into(), opt_num(price_vs_mean));

    // ── Trend (#18–#29) ──
    let need_trend = need_any(&T4C_TREND_FACTOR_KEYS, needed);
    let prices: Vec<f64> = if need_trend {
        state._price_series.iter().map(|p| p.price).collect()
    } else {
        Vec::new()
    };
    out.insert(
        "trendDataPoints".into(),
        FactorValue::Number(prices.len() as f64),
    );
    if need_trend && prices.len() >= 2 {
        let first = prices[0];
        let last = prices[prices.len() - 1];
        let total_return = if first > 0.0 {
            ((last - first) / first) * 100.0
        } else {
            0.0
        };
        out.insert(
            "trendTotalReturn".into(),
            FactorValue::Number(total_return),
        );
        let mut rise_count = 0usize;
        for i in 1..prices.len() {
            if prices[i] >= prices[i - 1] {
                rise_count += 1;
            }
        }
        let denom = if prices.len() >= 2 {
            (prices.len() - 1) as f64
        } else {
            1.0
        };
        out.insert(
            "trendRiseRatio".into(),
            FactorValue::Number(rise_count as f64 / denom),
        );
        out.insert(
            "trendCV".into(),
            FactorValue::Number(trend_detector.calculate_cv(&prices)),
        );
        let check_size = if prices.len() < 5 { prices.len() } else { 5 };
        let recent = &prices[prices.len() - check_size..];
        let mut down_count = 0usize;
        for i in 1..recent.len() {
            if recent[i] < recent[i - 1] {
                down_count += 1;
            }
        }
        out.insert(
            "trendRecentDownCount".into(),
            FactorValue::Number(down_count as f64),
        );
        let recent_denom = if recent.len() >= 2 {
            (recent.len() - 1) as f64
        } else {
            1.0
        };
        out.insert(
            "trendRecentDownRatio".into(),
            FactorValue::Number(down_count as f64 / recent_denom),
        );
        let mut consecutive_downs = 0usize;
        let mut i = prices.len() - 1;
        while i > 0 {
            if prices[i] < prices[i - 1] {
                consecutive_downs += 1;
                i -= 1;
            } else {
                break;
            }
        }
        out.insert(
            "trendConsecutiveDowns".into(),
            FactorValue::Number(consecutive_downs as f64),
        );
        let window_max = crate::util::js_math_max_values(&prices);
        let dd = if window_max > 0.0 {
            ((last - window_max) / window_max) * 100.0
        } else {
            0.0
        };
        out.insert(
            "trendDrawdownFromWindowHigh".into(),
            FactorValue::Number(dd),
        );
        if prices.len() >= 4 {
            let direction = trend_detector.confirm_direction(&prices);
            out.insert(
                "trendPriceUp".into(),
                FactorValue::Number(direction.up),
            );
            out.insert(
                "trendMedianUp".into(),
                FactorValue::Number(direction.median_up),
            );
            out.insert(
                "trendSlope".into(),
                FactorValue::Number(js_or_zero(direction.relative_slope)),
            );
            out.insert(
                "trendStrengthScore".into(),
                FactorValue::Number(trend_detector.calculate_trend_strength(&prices).score),
            );
        }
    }

    // ── holderTrend (#30–#43) ──
    if need_any(&T4C_HOLDER_TREND_FACTOR_KEYS, needed) {
        let ht = holder_trend_factors(state, holder_trend_detector);
        for (k, v) in ht {
            out.insert(k.into(), v);
        }
    }

    // ── holderHistory (#44–#50) ──
    if need_any(&T4C_HOLDER_HISTORY_FACTOR_KEYS, needed) {
        let hh = holder_history_factors(state, needed);
        for (k, v) in hh {
            out.insert(k.into(), v);
        }
    }

    // ── RSI (#51–#52) ──
    let rsi14 = if need("rsi14Sec", needed) && state._sec_closes.len() >= 2 {
        rsi14_sec(state)
    } else {
        None
    };
    out.insert("rsi14Sec".into(), opt_num(rsi14));
    let rsi9 = if need("rsi9Bar5mRt", needed)
        && state._bar5m_closes.len() >= 2
        && state._bar5m_current.is_some()
    {
        rsi9_bar5m_rt(state)
    } else {
        None
    };
    out.insert("rsi9Bar5mRt".into(), opt_num(rsi9));

    // ── trendCog (#53–#63, #66–#70, #71–#80 partly) ──
    let trend_cog = if need_tcog {
        crate::trend_cognition::trend_cognition_factors_cached(
            state,
            now_ms,
            needed,
            &rel_cache.pairs,
        )
    } else {
        TrendCognitionFactors::default_block()
    };
    for k in crate::types::T4C_TREND_COG_FACTOR_KEYS {
        if let Some(v) = trend_cog.value_for_key(k) {
            out.insert(k.into(), v);
        }
    }

    // ── flex fall leg (#64/#65/#69/#70) ──
    let flex = if need_flex {
        crate::trend_cognition::flex_fall_leg_factors_cached(
            state,
            now_ms,
            fp,
            &rel_cache.pairs,
            &rel_cache.blks,
        )
    } else {
        crate::trend_cognition::FlexFallFactors::default()
    };
    for (k, v) in flex.to_index_map() {
        out.insert(k.into(), v);
    }

    // ── minMaxBlockSpan (#80) ──
    let block_rise = if need("minMaxBlockSpan", needed) {
        block_rise_leg_factors(state)
    } else {
        BlockRiseLegFactors {
            min_max_block_span: None,
        }
    };
    out.insert(
        "minMaxBlockSpan".into(),
        opt_num(block_rise.min_max_block_span),
    );

    // ── tradedBlkChg* / tradedBlkCount (#76–#79) ──
    let blk_chg = if need_any(
        &[
            "tradedBlkChg5Pct",
            "tradedBlkChg10Pct",
            "tradedBlkChg20Pct",
            "tradedBlkCount",
        ],
        needed,
    ) {
        traded_block_chg_factors(state)
    } else {
        crate::trend_cognition::TradedBlockChgFactors {
            chg5: None,
            chg10: None,
            chg20: None,
            count: 0,
        }
    };
    out.insert("tradedBlkChg5Pct".into(), opt_num(blk_chg.chg5));
    out.insert("tradedBlkChg10Pct".into(), opt_num(blk_chg.chg10));
    out.insert("tradedBlkChg20Pct".into(), opt_num(blk_chg.chg20));
    out.insert(
        "tradedBlkCount".into(),
        FactorValue::Number(blk_chg.count as f64),
    );
}
