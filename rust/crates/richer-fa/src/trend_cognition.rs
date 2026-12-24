//! Trend/fall-leg cognition factors (JS L7433–8056):
//! `_trendCognitionFactors`, `_flexFallLegFactors`, `_blockRiseLegFactors`,
//! `_tradedBlockChgFactors`, plus the priceReliable callback accumulators.

use std::cmp::Ordering;
use std::collections::VecDeque;

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::swings::{detect_swings_on_pairs, FaSwings};
use crate::types::FactorValue;
use crate::util::{js_max2, js_min2, js_or_zero, round_fixed};

pub const TREND_CONC_BUCKET_SEC: f64 = 10.0;
pub const TREND_CONC_MIN_LEG_RISE_PCT: f64 = 5.0;
pub const RISE_LEG_TAIL_WINDOW_MS: f64 = 3000.0;
pub const TREND_SWITCH_WIN_SEC: f64 = 300.0;
pub const FALL_DUMP_WINDOW_MS: f64 = 3000.0;
pub const FLEX_FALL_SWING_PCT_DEFAULT: f64 = 8.0;

// ───────────────────────── trendRunMax callback family ─────────────────────────

/// priceReliable callback family (JS L2894–2902): 5% drawdown pullback counter
/// with `Math.round(dd * 100) / 100` via jsnum::round.
pub fn update_trend_pullback_callbacks(state: &mut TokenState, price_bnb: f64) {
    if state._trend_run_max_price > 0.0 && price_bnb < state._trend_run_max_price {
        let dd = ((state._trend_run_max_price - price_bnb) / state._trend_run_max_price) * 100.0;
        if dd >= 5.0 {
            state._trend_pullback_n += 1;
            if dd > state._trend_max_pullback_pct {
                state._trend_max_pullback_pct = jsnum::round(dd * 100.0) / 100.0;
            }
            state._trend_run_max_price = price_bnb;
        }
    }
    if price_bnb > state._trend_run_max_price {
        state._trend_run_max_price = price_bnb;
    }
}

// ───────────────────────── AfterEntry helpers ─────────────────────────

fn resolve_position_anchor(state: &TokenState) -> (Option<f64>, Option<f64>) {
    let key = match state._last_position_key.as_deref() {
        Some(k) if !k.is_empty() => k,
        _ => return (None, None),
    };
    match state._positions.get(key) {
        Some(pos) => (pos.buy_at_nullish(), pos.buy_price_bnb_strict()),
        None => (None, None),
    }
}

fn apply_fall_after_entry(
    leg_sec: f64,
    leg_depth: Option<f64>,
    now: f64,
    buy_at: Option<f64>,
    buy_px: Option<f64>,
    last_price: f64,
) -> (Option<f64>, Option<f64>) {
    let buy_at = match buy_at {
        Some(v) => v,
        None => return (None, None),
    };
    if !now.is_finite() || now < buy_at {
        return (None, None);
    }
    let hold_sec = js_max2(0.0, round_fixed((now - buy_at) / 1000.0, 2));
    let is_new_leg = leg_sec <= hold_sec;
    let sec_after = round_fixed(js_min2(leg_sec, hold_sec), 2);
    let mut depth_after: Option<f64> = None;
    if let Some(depth) = leg_depth {
        if depth.is_finite() {
            if is_new_leg {
                depth_after = Some(depth);
            } else if let Some(px) = buy_px {
                if depth < 100.0 && last_price > 0.0 {
                    let fall_start_price = last_price / (1.0 - depth / 100.0);
                    if fall_start_price > 0.0 {
                        let depth_at_buy = (1.0 - px / fall_start_price) * 100.0;
                        depth_after = Some(round_fixed(depth - depth_at_buy, 2));
                    }
                }
            }
        }
    }
    (Some(sec_after), depth_after)
}

// ───────────────────────── flex fall leg ─────────────────────────

#[derive(Debug, Clone, Default, PartialEq)]
pub struct FlexFallFactors {
    pub fall_leg_sec_flex: Option<f64>,
    pub fall_leg_depth_pct_flex: Option<f64>,
    pub fall_leg_sec_flex_after_entry: Option<f64>,
    pub fall_leg_depth_pct_flex_after_entry: Option<f64>,
}

impl FlexFallFactors {
    pub fn to_index_map(&self) -> IndexMap<String, FactorValue> {
        let mut out = IndexMap::new();
        let opt = |v: Option<f64>| match v {
            Some(x) => FactorValue::Number(x),
            None => FactorValue::Null,
        };
        out.insert("fallLegSecFlex".to_string(), opt(self.fall_leg_sec_flex));
        out.insert(
            "fallLegDepthPctFlex".to_string(),
            opt(self.fall_leg_depth_pct_flex),
        );
        out.insert(
            "fallLegSecFlexAfterEntry".to_string(),
            opt(self.fall_leg_sec_flex_after_entry),
        );
        out.insert(
            "fallLegDepthPctFlexAfterEntry".to_string(),
            opt(self.fall_leg_depth_pct_flex_after_entry),
        );
        out
    }

    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        for (k, v) in self.to_index_map() {
            m.insert(k, factor_value_to_json(&v));
        }
        Value::Object(m)
    }
}

/// `_flexFallLegFactors(state, now)` (JS L7537–7606).
pub fn flex_fall_leg_factors(
    state: &TokenState,
    now_ms: crate::types::TimeMs,
    fp: &FactorParams,
) -> FlexFallFactors {
    if state._rel_price_trend.len() < 2 {
        return FlexFallFactors::default();
    }
    let cache = crate::momentum::parse_rel_cache(&state._rel_price_trend, true);
    flex_fall_leg_factors_cached(state, now_ms, fp, &cache.pairs, &cache.blks)
}

pub(crate) fn flex_fall_leg_factors_cached(
    state: &TokenState,
    now_ms: crate::types::TimeMs,
    fp: &FactorParams,
    pairs_all: &[(f64, f64)],
    blks: &[Option<jsnum::JsValue>],
) -> FlexFallFactors {
    let mut out = FlexFallFactors::default();
    if pairs_all.len() < 2 || blks.len() != pairs_all.len() {
        return out;
    }
    let now = now_ms;
    // Same-block merge: `p.blk != null && last.blk === p.blk` replaces the last
    // point; consecutive null-blk points are NOT merged (each kept).
    let mut blk_idx: Vec<usize> = Vec::new();
    for i in 0..pairs_all.len() {
        let p_blk = &blks[i];
        let mut merged = false;
        if let (Some(last_i), Some(pb)) = (blk_idx.last().copied(), p_blk.as_ref()) {
            if let Some(lb) = blks[last_i].as_ref() {
                if jsnum::strict_equal(lb, pb) {
                    if let Some(last) = blk_idx.last_mut() {
                        *last = i;
                    }
                    merged = true;
                }
            }
        }
        if !merged {
            blk_idx.push(i);
        }
    }
    if blk_idx.len() < 2 {
        return out;
    }
    let swing_pct = if fp.flex_fall_swing_pct.is_finite() && fp.flex_fall_swing_pct > 0.0 {
        fp.flex_fall_swing_pct
    } else {
        FLEX_FALL_SWING_PCT_DEFAULT
    };
    let pairs: Vec<(f64, f64)> = blk_idx.iter().map(|&i| pairs_all[i]).collect();
    let sw = detect_swings_on_pairs(&pairs, swing_pct);
    let last_dir = match sw.last_dir {
        Some(d) => d,
        None => return out,
    };
    let last_i = match blk_idx.last() {
        Some(v) => *v,
        None => return out,
    };
    let last_price = pairs_all[last_i].1;
    if last_dir == -1 {
        if let Some(hp) = sw.points.last() {
            out.fall_leg_sec_flex = Some(js_max2(0.0, round_fixed((now - hp.dt) / 1000.0, 2)));
            if hp.price > 0.0 && last_price < hp.price {
                out.fall_leg_depth_pct_flex =
                    Some(round_fixed((1.0 - last_price / hp.price) * 100.0, 2));
            }
        }
    } else if last_dir == 0 {
        let first_price = pairs_all[blk_idx[0]].1;
        if last_price > first_price {
            out.fall_leg_sec_flex = Some(0.0);
        } else {
            let mut max_ts = pairs_all[blk_idx[0]].0;
            let mut max_price = first_price;
            for &i in &blk_idx {
                let (p_ts, pp) = pairs_all[i];
                if pp > max_price {
                    max_price = pp;
                    max_ts = p_ts;
                }
            }
            out.fall_leg_sec_flex = Some(js_max2(0.0, round_fixed((now - max_ts) / 1000.0, 2)));
            if max_price > 0.0 && last_price < max_price {
                out.fall_leg_depth_pct_flex =
                    Some(round_fixed((1.0 - last_price / max_price) * 100.0, 2));
            }
        }
    } else {
        out.fall_leg_sec_flex = Some(0.0);
    }
    let (buy_at, buy_px) = resolve_position_anchor(state);
    if let Some(sec) = out.fall_leg_sec_flex {
        if buy_at.is_some() && now.is_finite() {
            let (sec_ae, depth_ae) = apply_fall_after_entry(
                sec,
                out.fall_leg_depth_pct_flex,
                now,
                buy_at,
                buy_px,
                last_price,
            );
            out.fall_leg_sec_flex_after_entry = sec_ae;
            out.fall_leg_depth_pct_flex_after_entry = depth_ae;
        }
    }
    out
}

// ───────────────────────── trend cognition ─────────────────────────

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TrendCognitionFactors {
    pub rise_leg_sec: Option<f64>,
    pub surge_start_sec: Option<f64>,
    pub rise_leg_ampl_pct: Option<f64>,
    pub rise_concentration_pct: Option<f64>,
    pub rise_concentration_end_pct: Option<f64>,
    pub launch_pullback_n: Option<f64>,
    pub launch_max_pullback_pct: Option<f64>,
    pub rise_leg_start_vs_first_pct: Option<f64>,
    pub rise_leg_tail_jump_share_pct: Option<f64>,
    pub swing_dir_switch_n: Option<f64>,
    pub traded_blk_conc_pct: Option<f64>,
    pub fall_leg_sec: Option<f64>,
    pub fall_leg_depth_pct: Option<f64>,
    pub fall_leg_sec_after_entry: Option<f64>,
    pub fall_leg_depth_pct_after_entry: Option<f64>,
    pub fall_leg_max_drop3s_pct: Option<f64>,
    pub leg_max_gap_sec: Option<f64>,
    pub leg_gap_ratio_pct: Option<f64>,
    pub leg_pre_gap_buy_bnb: Option<f64>,
    pub leg_post_gap_buy_bnb: Option<f64>,
    pub leg_pre_post_buy_ratio_pct: Option<f64>,
}

impl TrendCognitionFactors {
    /// JS `out` literal initial values (`legPreGapBuyBnb/legPostGapBuyBnb = 0`).
    pub fn initial() -> Self {
        Self {
            leg_pre_gap_buy_bnb: Some(0.0),
            leg_post_gap_buy_bnb: Some(0.0),
            ..Self::default()
        }
    }

    /// Build default (whole group not requested by neededKeys; pullback = null).
    pub fn default_block() -> Self {
        Self {
            leg_pre_gap_buy_bnb: Some(0.0),
            leg_post_gap_buy_bnb: Some(0.0),
            ..Self::default()
        }
    }

    pub fn to_index_map(&self) -> IndexMap<String, FactorValue> {
        let opt = |v: Option<f64>| match v {
            Some(x) => FactorValue::Number(x),
            None => FactorValue::Null,
        };
        let mut out = IndexMap::new();
        out.insert("riseLegSec".to_string(), opt(self.rise_leg_sec));
        out.insert("surgeStartSec".to_string(), opt(self.surge_start_sec));
        out.insert("riseLegAmplPct".to_string(), opt(self.rise_leg_ampl_pct));
        out.insert(
            "riseConcentrationPct".to_string(),
            opt(self.rise_concentration_pct),
        );
        out.insert(
            "riseConcentrationEndPct".to_string(),
            opt(self.rise_concentration_end_pct),
        );
        out.insert("launchPullbackN".to_string(), opt(self.launch_pullback_n));
        out.insert(
            "launchMaxPullbackPct".to_string(),
            opt(self.launch_max_pullback_pct),
        );
        out.insert(
            "riseLegStartVsFirstPct".to_string(),
            opt(self.rise_leg_start_vs_first_pct),
        );
        out.insert(
            "riseLegTailJumpSharePct".to_string(),
            opt(self.rise_leg_tail_jump_share_pct),
        );
        out.insert("swingDirSwitchN".to_string(), opt(self.swing_dir_switch_n));
        out.insert("tradedBlkConcPct".to_string(), opt(self.traded_blk_conc_pct));
        out.insert("fallLegSec".to_string(), opt(self.fall_leg_sec));
        out.insert("fallLegDepthPct".to_string(), opt(self.fall_leg_depth_pct));
        out.insert(
            "fallLegSecAfterEntry".to_string(),
            opt(self.fall_leg_sec_after_entry),
        );
        out.insert(
            "fallLegDepthPctAfterEntry".to_string(),
            opt(self.fall_leg_depth_pct_after_entry),
        );
        out.insert(
            "fallLegMaxDrop3sPct".to_string(),
            opt(self.fall_leg_max_drop3s_pct),
        );
        out.insert("legMaxGapSec".to_string(), opt(self.leg_max_gap_sec));
        out.insert("legGapRatioPct".to_string(), opt(self.leg_gap_ratio_pct));
        out.insert("legPreGapBuyBnb".to_string(), opt(self.leg_pre_gap_buy_bnb));
        out.insert(
            "legPostGapBuyBnb".to_string(),
            opt(self.leg_post_gap_buy_bnb),
        );
        out.insert(
            "legPrePostBuyRatioPct".to_string(),
            opt(self.leg_pre_post_buy_ratio_pct),
        );
        out
    }

    pub fn value_for_key(&self, key: &str) -> Option<FactorValue> {
        let opt = |v: Option<f64>| match v {
            Some(x) => FactorValue::Number(x),
            None => FactorValue::Null,
        };
        Some(match key {
            "riseLegSec" => opt(self.rise_leg_sec),
            "surgeStartSec" => opt(self.surge_start_sec),
            "riseLegAmplPct" => opt(self.rise_leg_ampl_pct),
            "riseConcentrationPct" => opt(self.rise_concentration_pct),
            "riseConcentrationEndPct" => opt(self.rise_concentration_end_pct),
            "launchPullbackN" => opt(self.launch_pullback_n),
            "launchMaxPullbackPct" => opt(self.launch_max_pullback_pct),
            "riseLegStartVsFirstPct" => opt(self.rise_leg_start_vs_first_pct),
            "riseLegTailJumpSharePct" => opt(self.rise_leg_tail_jump_share_pct),
            "swingDirSwitchN" => opt(self.swing_dir_switch_n),
            "tradedBlkConcPct" => opt(self.traded_blk_conc_pct),
            "fallLegSec" => opt(self.fall_leg_sec),
            "fallLegDepthPct" => opt(self.fall_leg_depth_pct),
            "fallLegSecAfterEntry" => opt(self.fall_leg_sec_after_entry),
            "fallLegDepthPctAfterEntry" => opt(self.fall_leg_depth_pct_after_entry),
            "fallLegMaxDrop3sPct" => opt(self.fall_leg_max_drop3s_pct),
            "legMaxGapSec" => opt(self.leg_max_gap_sec),
            "legGapRatioPct" => opt(self.leg_gap_ratio_pct),
            "legPreGapBuyBnb" => opt(self.leg_pre_gap_buy_bnb),
            "legPostGapBuyBnb" => opt(self.leg_post_gap_buy_bnb),
            "legPrePostBuyRatioPct" => opt(self.leg_pre_post_buy_ratio_pct),
            _ => return None,
        })
    }

    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        for (k, v) in self.to_index_map() {
            m.insert(k, factor_value_to_json(&v));
        }
        Value::Object(m)
    }
}

pub fn factor_value_to_json(v: &FactorValue) -> Value {
    match v {
        FactorValue::Number(x) => jsnum::encode_number(*x),
        FactorValue::Bool(b) => Value::Bool(*b),
        FactorValue::Str(s) => Value::String((*s).to_string()),
        FactorValue::StrOwned(s) => Value::String(s.clone()),
        FactorValue::Null => Value::Null,
        FactorValue::Undefined => jsnum::encode_value(&richer_core::jsnum::JsValue::Undefined),
    }
}

/// `fallMaxDropWithin(startTs)` (JS L7615–7637): maximum drawdown within any
/// ≤3000ms window (endpoints inclusive) inside the leg; monotonic deque.
pub fn fall_max_drop_within(arr: &[Value], start_ts: f64) -> Option<f64> {
    let pts = crate::momentum::extract_rel_pairs(arr);
    fall_max_drop_within_pairs(&pts, start_ts)
}

fn fall_max_drop_within_pairs(pts: &[(f64, f64)], start_ts: f64) -> Option<f64> {
    let mut lo = pts.len();
    while lo > 0 && pts[lo - 1].0 >= start_ts {
        lo -= 1;
    }
    let n = pts.len() - lo;
    if n == 0 {
        return None;
    }
    let mut dq: VecDeque<usize> = VecDeque::new();
    let mut max_drop = 0.0f64;
    let mut i = n;
    while i > 0 {
        i -= 1;
        let (pi_ts, pi_price) = pts[lo + i];
        while let Some(front) = dq.front().copied() {
            if pts[lo + front].0 - pi_ts > FALL_DUMP_WINDOW_MS {
                dq.pop_front();
            } else {
                break;
            }
        }
        let min_p = match dq.front().copied() {
            Some(front) => pts[lo + front].1,
            None => pi_price,
        };
        if pi_price > 0.0 {
            let d = (1.0 - min_p / pi_price) * 100.0;
            if d > max_drop {
                max_drop = d;
            }
        }
        while let Some(back) = dq.back().copied() {
            if pts[lo + back].1 >= pi_price {
                dq.pop_back();
            } else {
                break;
            }
        }
        dq.push_back(i);
    }
    Some(round_fixed(max_drop, 2))
}

fn rise_concentration_start(
    pts: &[(f64, f64)],
    leg_start_ts: f64,
    leg_start_price: f64,
    last_ts: f64,
    ampl: f64,
) -> Option<f64> {
    let w = TREND_CONC_BUCKET_SEC * 1000.0;
    let k_f = if last_ts > leg_start_ts {
        jsnum::ceil((last_ts - leg_start_ts) / w)
    } else {
        0.0
    };
    let mut max_bucket_rise: Option<f64> = None;
    if pts.len() > 64 && k_f > 1.0 && k_f.is_finite() {
        let k_len = k_f as usize;
        let mut end_idx: Vec<i64> = vec![-1; k_len];
        let mut end_px: Vec<f64> = vec![0.0; k_len];
        let mut base_idx: Vec<i64> = vec![-1; k_len];
        let mut base_px: Vec<f64> = vec![0.0; k_len];
        for i in 0..pts.len() {
            let rel = pts[i].0 - leg_start_ts;
            let raw_base = jsnum::ceil(rel / w);
            let k_base = if raw_base < 0.0 { 0.0 } else { raw_base };
            let raw_end = k_base - 1.0;
            let k_end = if raw_end < 0.0 { 0.0 } else { raw_end };
            let kf = k_len as f64;
            if k_base < kf {
                let idx = k_base as usize;
                base_idx[idx] = i as i64;
                base_px[idx] = pts[i].1;
            }
            if k_end < kf {
                let idx = k_end as usize;
                end_idx[idx] = i as i64;
                end_px[idx] = pts[i].1;
            }
        }
        let mut b_i: i64 = -1;
        let mut b_p = 0.0f64;
        let mut e_i: i64 = -1;
        let mut e_p = 0.0f64;
        for k in 0..k_len {
            if base_idx[k] > b_i {
                b_i = base_idx[k];
                b_p = base_px[k];
            }
            if end_idx[k] > e_i {
                e_i = end_idx[k];
                e_p = end_px[k];
            }
            let base = if b_i >= 0 { b_p } else { leg_start_price };
            let end = if e_i >= 0 { Some(e_p) } else { None };
            let end_val = match end {
                Some(v) => v,
                None => break,
            };
            if base > 0.0 {
                let rise = round_fixed((end_val / base - 1.0) * 100.0, 2);
                let take = match max_bucket_rise {
                    None => true,
                    Some(m) => rise > m,
                };
                if take {
                    max_bucket_rise = Some(rise);
                }
            }
        }
    } else {
        let mut k = 0.0f64;
        loop {
            let lo = leg_start_ts + k * TREND_CONC_BUCKET_SEC * 1000.0;
            let hi = lo + TREND_CONC_BUCKET_SEC * 1000.0;
            if last_ts <= lo {
                break;
            }
            let mut base = leg_start_price;
            let mut end: Option<f64> = None;
            for &(p_ts, p_price) in pts {
                if p_ts <= lo {
                    base = p_price;
                }
                if p_ts <= hi {
                    end = Some(p_price);
                }
            }
            let end_val = match end {
                Some(v) => v,
                None => break,
            };
            if base > 0.0 {
                let rise = round_fixed((end_val / base - 1.0) * 100.0, 2);
                let take = match max_bucket_rise {
                    None => true,
                    Some(m) => rise > m,
                };
                if take {
                    max_bucket_rise = Some(rise);
                }
            }
            if hi >= last_ts {
                break;
            }
            k += 1.0;
        }
    }
    match max_bucket_rise {
        Some(m) if ampl > 0.0 => Some(round_fixed(m / ampl * 100.0, 2)),
        _ => None,
    }
}

fn rise_concentration_end(
    pts: &[(f64, f64)],
    leg_start_ts: f64,
    last_ts: f64,
    ampl: f64,
) -> Option<f64> {
    let w = TREND_CONC_BUCKET_SEC * 1000.0;
    let mut nodes: Vec<f64> = Vec::new();
    let mut t = last_ts;
    while t > leg_start_ts {
        nodes.push(t);
        t -= w;
    }
    nodes.push(leg_start_ts);
    let price_at_node = |t: f64| -> Option<f64> {
        let mut lo: i64 = 0;
        let mut hi: i64 = pts.len() as i64 - 1;
        let mut ans: i64 = -1;
        while lo <= hi {
            let mid = (lo + hi) / 2;
            if pts[mid as usize].0 <= t {
                ans = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        if ans >= 0 {
            Some(pts[ans as usize].1)
        } else {
            None
        }
    };
    let mut max_bucket_rise: Option<f64> = None;
    let mut k = 0usize;
    while k + 1 < nodes.len() {
        let end = price_at_node(nodes[k]);
        let base = price_at_node(nodes[k + 1]);
        if let (Some(e), Some(b)) = (end, base) {
            if e > 0.0 && b > 0.0 {
                let rise = round_fixed((e / b - 1.0) * 100.0, 2);
                let take = match max_bucket_rise {
                    None => true,
                    Some(m) => rise > m,
                };
                if take {
                    max_bucket_rise = Some(rise);
                }
            }
        }
        k += 1;
    }
    match max_bucket_rise {
        Some(m) if ampl > 0.0 => Some(round_fixed(m / ampl * 100.0, 2)),
        _ => None,
    }
}


/// `_trendCognitionFactors(state, now, neededKeys = null)` (JS L7608–8025).
pub fn trend_cognition_factors(
    state: &TokenState,
    now_ms: crate::types::TimeMs,
    needed_keys: Option<&IndexSet<String>>,
) -> TrendCognitionFactors {
    let pts = crate::momentum::extract_rel_pairs(&state._rel_price_trend);
    trend_cognition_factors_cached(state, now_ms, needed_keys, &pts)
}

pub(crate) fn trend_cognition_factors_cached<S: crate::keys::KeyLookup>(
    state: &TokenState,
    now_ms: crate::types::TimeMs,
    needed_keys: Option<&S>,
    pts: &[(f64, f64)],
) -> TrendCognitionFactors {
    let need = |k: &str| match needed_keys {
        None => true,
        Some(set) => set.has_key(k),
    };
    let now = now_ms;
    let sw: FaSwings = crate::swings::detect_swings_on_pairs(pts, crate::swings::TREND_SWING_PCT);
    let mut out = TrendCognitionFactors::initial();
    if pts.len() < 2 || sw.last_dir.is_none() {
        out.launch_pullback_n = Some(state._trend_pullback_n as f64);
        out.launch_max_pullback_pct = Some(state._trend_max_pullback_pct);
        return out;
    }
    let last = match pts.last() {
        Some(v) => *v,
        None => return out,
    };
    let last_ts = last.0;
    let last_price = last.1;
    let (buy_at, buy_px) = resolve_position_anchor(state);
    let last_dir = match sw.last_dir {
        Some(d) => d,
        None => return out,
    };
    // dir==0 and not rising: early-down branch.
    if last_dir == 0 && !(last_price > pts[0].1) {
        out.launch_pullback_n = Some(state._trend_pullback_n as f64);
        out.launch_max_pullback_pct = Some(state._trend_max_pullback_pct);
        let mut max_ts = pts[0].0;
        let mut max_price = pts[0].1;
        for &(p_ts, pp) in pts.iter() {
            if pp > max_price {
                max_price = pp;
                max_ts = p_ts;
            }
        }
        out.fall_leg_sec = Some(js_max2(0.0, round_fixed((now - max_ts) / 1000.0, 2)));
        if max_price > 0.0 && last_price < max_price {
            out.fall_leg_depth_pct = Some(round_fixed((1.0 - last_price / max_price) * 100.0, 2));
        }
        if need("fallLegMaxDrop3sPct") {
            out.fall_leg_max_drop3s_pct = fall_max_drop_within_pairs(pts, max_ts);
        }
        if need("fallLegSecAfterEntry") || need("fallLegDepthPctAfterEntry") {
            if let Some(sec) = out.fall_leg_sec {
                let (sa, da) = apply_fall_after_entry(
                    sec,
                    out.fall_leg_depth_pct,
                    now,
                    buy_at,
                    buy_px,
                    last_price,
                );
                out.fall_leg_sec_after_entry = sa;
                out.fall_leg_depth_pct_after_entry = da;
            }
        }
        return out;
    }
    let mut leg_start: Option<(f64, f64)> = None;
    if last_dir == 1 {
        if let Some(lp) = sw.points.last() {
            leg_start = Some((lp.dt, lp.price));
        }
    } else if last_dir == 0 {
        let mut min_ts = pts[0].0;
        let mut min_price = pts[0].1;
        for &(p_ts, pp) in pts.iter() {
            if pp < min_price {
                min_price = pp;
                min_ts = p_ts;
            }
        }
        leg_start = Some((min_ts, min_price));
    } else {
        out.rise_leg_sec = Some(0.0);
    }
    if let Some((ls_ts, ls_price)) = leg_start {
        out.rise_leg_sec = Some(js_max2(0.0, round_fixed((now - ls_ts) / 1000.0, 2)));
        if ls_price > 0.0 {
            out.rise_leg_ampl_pct = Some(round_fixed((last_price / ls_price - 1.0) * 100.0, 2));
            if state._rel_first_price_bnb > 0.0 {
                out.rise_leg_start_vs_first_pct = Some(round_fixed(
                    (ls_price / state._rel_first_price_bnb - 1.0) * 100.0,
                    2,
                ));
            }
        }
        if let Some(ampl) = out.rise_leg_ampl_pct {
            if ampl >= TREND_CONC_MIN_LEG_RISE_PCT {
                if need("riseConcentrationPct") {
                    out.rise_concentration_pct =
                        rise_concentration_start(pts, ls_ts, ls_price, last_ts, ampl);
                }
                if need("riseConcentrationEndPct") {
                    out.rise_concentration_end_pct =
                        rise_concentration_end(pts, ls_ts, last_ts, ampl);
                }
            }
        }
        if need("riseLegTailJumpSharePct") && last_price > ls_price {
            let win_start = last_ts - RISE_LEG_TAIL_WINDOW_MS;
            let mut min_tail = f64::INFINITY;
            for &(p_ts, pp) in pts.iter() {
                if p_ts < win_start {
                    continue;
                }
                if p_ts > last_ts {
                    break;
                }
                if pp > 0.0 && pp < min_tail {
                    min_tail = pp;
                }
            }
            if min_tail != f64::INFINITY {
                let raw = (last_price - min_tail) / (last_price - ls_price) * 100.0;
                let clamped = js_max2(0.0, js_min2(100.0, raw));
                out.rise_leg_tail_jump_share_pct = Some(round_fixed(clamped, 2));
            }
        }
    }
    // Fall leg block.
    let mut fall_start: Option<(f64, f64)> = None;
    if last_dir == -1 {
        if let Some(hp) = sw.points.last() {
            fall_start = Some((hp.dt, hp.price));
        }
    } else if last_dir == 1 {
        out.fall_leg_sec = Some(0.0);
    }
    if let Some((fs_ts, fs_price)) = fall_start {
        out.fall_leg_sec = Some(js_max2(0.0, round_fixed((now - fs_ts) / 1000.0, 2)));
        if fs_price > 0.0 && last_price < fs_price {
            out.fall_leg_depth_pct = Some(round_fixed((1.0 - last_price / fs_price) * 100.0, 2));
        }
        if need("fallLegMaxDrop3sPct") {
            out.fall_leg_max_drop3s_pct = fall_max_drop_within_pairs(pts, fs_ts);
        }
        if need("fallLegSecAfterEntry") || need("fallLegDepthPctAfterEntry") {
            if let Some(sec) = out.fall_leg_sec {
                let (sa, da) = apply_fall_after_entry(
                    sec,
                    out.fall_leg_depth_pct,
                    now,
                    buy_at,
                    buy_px,
                    last_price,
                );
                out.fall_leg_sec_after_entry = sa;
                out.fall_leg_depth_pct_after_entry = da;
            }
        }
    } else if matches!(out.fall_leg_sec, Some(v) if v == 0.0) {
        if need("fallLegSecAfterEntry") || need("fallLegDepthPctAfterEntry") {
            if let Some(sec) = out.fall_leg_sec {
                let (sa, da) = apply_fall_after_entry(
                    sec,
                    out.fall_leg_depth_pct,
                    now,
                    buy_at,
                    buy_px,
                    last_price,
                );
                out.fall_leg_sec_after_entry = sa;
                out.fall_leg_depth_pct_after_entry = da;
            }
        }
    }
    // surgeStartSec
    if need("surgeStartSec") {
        let mut wake_ts: Option<f64> = None;
        for i in 1..pts.len() {
            let p_ts = pts[i].0;
            let pp = pts[i].1;
            let gap = p_ts - pts[i - 1].0;
            if gap >= 30000.0
                && pp > 0.0
                && last_price > 0.0
                && ((last_price / pp - 1.0) * 100.0) >= 8.0
            {
                wake_ts = Some(p_ts);
            }
        }
        let mut low_ts: Option<f64> = None;
        let hi_bound = match wake_ts {
            Some(v) => v,
            None => last_ts,
        };
        let mut after_min = last_price;
        let mut i = pts.len() - 1;
        while i > 0 {
            i -= 1;
            let p_ts = pts[i].0;
            let pp = pts[i].1;
            if p_ts >= hi_bound {
                if pp < after_min {
                    after_min = pp;
                }
                continue;
            }
            let is_valley = i == 0 || pts[i - 1].1 > pp;
            if is_valley
                && pp <= after_min
                && pp > 0.0
                && last_price > 0.0
                && ((last_price / pp - 1.0) * 100.0) >= 8.0
            {
                low_ts = Some(p_ts);
                break;
            }
            if pp < after_min {
                after_min = pp;
            }
        }
        let start_ts = match (wake_ts, low_ts) {
            (Some(w), Some(l)) => {
                if w > l {
                    Some(w)
                } else {
                    Some(l)
                }
            }
            (Some(w), None) => Some(w),
            (None, l) => l,
        };
        if let Some(s) = start_ts {
            out.surge_start_sec = Some(js_max2(0.0, round_fixed((now - s) / 1000.0, 2)));
        }
    }
    // launch pullback counter family (non-gated state read).
    out.launch_pullback_n = Some(state._trend_pullback_n as f64);
    out.launch_max_pullback_pct = Some(state._trend_max_pullback_pct);
    if need("swingDirSwitchN") {
        let mut switch_n = 0i64;
        for leg in &sw.legs {
            if leg.from_dt >= now - TREND_SWITCH_WIN_SEC * 1000.0 {
                switch_n += 1;
            }
        }
        out.swing_dir_switch_n = Some(switch_n as f64);
    }
    if need("tradedBlkConcPct") {
        if let Some((ls_ts, ls_price)) = leg_start {
            let mut max_blk_rise: Option<f64> = None;
            let ampl_opt = out.rise_leg_ampl_pct;
            let ampl_ok = matches!(ampl_opt, Some(a) if a > 0.0);
            let mut seg: Vec<(f64, f64)> = Vec::new();
            for b in &state._traded_block_prices {
                if b.ts >= ls_ts {
                    seg.push((b.ts, b.price));
                }
            }
            if !seg.is_empty() && ampl_ok {
                let mut prev = ls_price;
                for (_, price) in seg.iter() {
                    if prev > 0.0 && *price > 0.0 {
                        let r = round_fixed((*price / prev - 1.0) * 100.0, 2);
                        let take = match max_blk_rise {
                            None => true,
                            Some(m) => r > m,
                        };
                        if take {
                            max_blk_rise = Some(r);
                        }
                    }
                    prev = *price;
                }
                if let Some(m) = max_blk_rise {
                    if let Some(a) = ampl_opt {
                        out.traded_blk_conc_pct = Some(round_fixed(m / a * 100.0, 2));
                    }
                }
            }
        }
    }
    if (need("legMaxGapSec")
        || need("legGapRatioPct")
        || need("legPreGapBuyBnb")
        || need("legPostGapBuyBnb")
        || need("legPrePostBuyRatioPct"))
        && leg_start.is_some()
    {
        if let Some((ls_ts, _ls_price)) = leg_start {
            let mut blk_arr: Vec<(f64, f64)> = Vec::new();
            for (_, bb) in state._block_buy_agg.iter() {
                let t = bb.t;
                if t >= ls_ts - 1.0 && t <= now {
                    blk_arr.push((t, js_or_zero(bb.bnb_b)));
                }
            }
            blk_arr.sort_by(|a, b| match a.0.partial_cmp(&b.0) {
                Some(o) => o,
                None => Ordering::Equal,
            });
            if blk_arr.len() >= 2 {
                let mut max_gap = 0.0f64;
                let mut gap_idx: i64 = -1;
                for i in 1..blk_arr.len() {
                    let g = blk_arr[i].0 - blk_arr[i - 1].0;
                    if g > max_gap {
                        max_gap = g;
                        gap_idx = i as i64;
                    }
                }
                let leg_dur = now - ls_ts;
                if leg_dur > 0.0 {
                    out.leg_max_gap_sec = Some(round_fixed(max_gap / 1000.0, 2));
                    out.leg_gap_ratio_pct = Some(round_fixed(max_gap / leg_dur * 100.0, 2));
                    if gap_idx >= 1 {
                        let gap_start = blk_arr[(gap_idx - 1) as usize].0;
                        let mut pre = 0.0f64;
                        let mut post = 0.0f64;
                        for b in &blk_arr {
                            if b.0 <= gap_start {
                                pre += b.1;
                            } else {
                                post += b.1;
                            }
                        }
                        out.leg_pre_gap_buy_bnb = Some(round_fixed(pre, 4));
                        out.leg_post_gap_buy_bnb = Some(round_fixed(post, 4));
                        out.leg_pre_post_buy_ratio_pct = if post > 0.0 {
                            Some(round_fixed(pre / post * 100.0, 2))
                        } else {
                            None
                        };
                    }
                }
            }
        }
    }
    out
}

// ───────────────────────── block rise / traded block chg ─────────────────────────

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct BlockRiseLegFactors {
    pub min_max_block_span: Option<f64>,
}

impl BlockRiseLegFactors {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert(
            "minMaxBlockSpan".to_string(),
            match self.min_max_block_span {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        Value::Object(m)
    }
}

/// `_blockRiseLegFactors(state)` (JS L7433–7444).
pub fn block_rise_leg_factors(state: &TokenState) -> BlockRiseLegFactors {
    let chain = &state._traded_block_prices;
    let mut out = BlockRiseLegFactors {
        min_max_block_span: None,
    };
    if chain.len() < 2 {
        return out;
    }
    let mut min_idx = 0usize;
    let mut max_idx = 0usize;
    for i in 1..chain.len() {
        if chain[i].price < chain[min_idx].price {
            min_idx = i;
        }
        if chain[i].price > chain[max_idx].price {
            max_idx = i;
        }
    }
    let diff = if max_idx >= min_idx {
        (max_idx - min_idx) as f64
    } else {
        (min_idx - max_idx) as f64
    };
    out.min_max_block_span = Some(diff + 1.0);
    out
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct TradedBlockChgFactors {
    pub chg5: Option<f64>,
    pub chg10: Option<f64>,
    pub chg20: Option<f64>,
    pub count: i64,
}

impl TradedBlockChgFactors {
    pub fn to_json(&self) -> Value {
        let opt = |v: Option<f64>| match v {
            Some(x) => jsnum::encode_number(x),
            None => Value::Null,
        };
        let mut m = Map::new();
        m.insert("tradedBlkChg5Pct".to_string(), opt(self.chg5));
        m.insert("tradedBlkChg10Pct".to_string(), opt(self.chg10));
        m.insert("tradedBlkChg20Pct".to_string(), opt(self.chg20));
        m.insert("tradedBlkCount".to_string(), Value::Number(self.count.into()));
        Value::Object(m)
    }
}

/// `_tradedBlockChgFactors(state)` (JS L8036–8056).
pub fn traded_block_chg_factors(state: &TokenState) -> TradedBlockChgFactors {
    let chain = &state._traded_block_prices;
    let mut out = TradedBlockChgFactors {
        chg5: None,
        chg10: None,
        chg20: None,
        count: state._traded_block_count,
    };
    if chain.is_empty() {
        return out;
    }
    let last = chain[chain.len() - 1].price;
    let chg_of = |n: usize| -> Option<f64> {
        if chain.len() < n + 1 {
            return None;
        }
        let base = chain[chain.len() - 1 - n].price;
        if !(base > 0.0) || !(last > 0.0) {
            return None;
        }
        Some(round_fixed((last / base - 1.0) * 100.0, 2))
    };
    out.chg5 = chg_of(5);
    out.chg10 = chg_of(10);
    out.chg20 = chg_of(20);
    out
}
