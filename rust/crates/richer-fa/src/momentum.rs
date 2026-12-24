//! T4b reliable-price momentum helpers (spec §5.6/§5.14, JS L362–657, L6467–6534).

use std::cmp::Ordering;

use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::TimeMs;
use crate::util::{js_max2, js_or_zero, round_fixed, value_to_number};

pub const MAX_DROP_WINDOW_MS: f64 = 10000.0;
pub const CHG_LONG_TREND_WINDOW_MS: f64 = 300000.0;
pub const RATE_WINDOW_MS: f64 = 300000.0;
pub const REL_PRICE_TREND_PRUNE_THRESHOLD: usize = 64;

fn prop_num(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(x) => value_to_number(x),
        None => f64::NAN,
    }
}

fn prop_price(v: &Value) -> f64 {
    prop_num(v, "price")
}

fn prop_ts(v: &Value) -> f64 {
    prop_num(v, "ts")
}

/// processTick step 34.1a: `state._relPriceTrend.push({ts, price, blk})`.
pub(crate) fn push_rel_price_trend(
    state: &mut TokenState,
    ts: TimeMs,
    price_bnb: f64,
    block_number: Option<i64>,
) {
    let mut entry = Map::new();
    entry.insert("ts".to_string(), jsnum::encode_number(ts));
    entry.insert("price".to_string(), jsnum::encode_number(price_bnb));
    entry.insert(
        "blk".to_string(),
        match block_number {
            Some(b) => Value::Number(b.into()),
            None => Value::Null,
        },
    );
    state._rel_price_trend.push(Value::Object(entry));
}

/// `_max5sRiseOfLast(arr, curMax)` (JS L602–618).
pub fn max5s_rise_of_last(arr: &[Value], cur_max: f64) -> f64 {
    let mut best = js_or_zero(cur_max);
    let last = match arr.last() {
        Some(p) => p,
        None => return best,
    };
    let last_price = prop_price(last);
    if !(last_price > 0.0) {
        return best;
    }
    let last_ts = prop_ts(last);
    let mut min_price = last_price;
    if arr.len() >= 2 {
        for i in (0..arr.len() - 1).rev() {
            let p = &arr[i];
            if last_ts - prop_ts(p) > 5000.0 {
                break;
            }
            let pp = prop_price(p);
            if pp < min_price {
                min_price = pp;
            }
        }
    }
    if min_price > 0.0 {
        let rise = last_price / min_price - 1.0;
        if rise > best {
            best = rise;
        }
    }
    best
}

/// `_max10sDropOf(arr, curMax)` (JS L629–641).
pub fn max10s_drop_of(arr: &[Value], cur_max: f64) -> f64 {
    let best = js_or_zero(cur_max);
    let last = match arr.last() {
        Some(p) => p,
        None => return best,
    };
    let last_price = prop_price(last);
    if !(last_price > 0.0) {
        return best;
    }
    let last_ts = prop_ts(last);
    let mut hi = last_price;
    if arr.len() >= 2 {
        for i in (0..arr.len() - 1).rev() {
            let p = &arr[i];
            if last_ts - prop_ts(p) > MAX_DROP_WINDOW_MS {
                break;
            }
            let pp = prop_price(p);
            if pp > hi {
                hi = pp;
            }
        }
    }
    let drop = (1.0 - last_price / hi) * 100.0;
    if drop > best {
        drop
    } else {
        best
    }
}

/// Extract `(ts, price)` pairs once for repeated reliable-trend scans.
/// Parsed `_relPriceTrend` cache (ts/price pairs plus optional block keys for
/// flex fall-leg same-block merge). Built once per build and shared across T4c
/// consumers that would otherwise rescan the same JSON array.
pub(crate) struct RelCache {
    pub pairs: Vec<(f64, f64)>,
    pub blks: Vec<Option<jsnum::JsValue>>,
}

pub(crate) fn parse_rel_cache(arr: &[Value], with_blk: bool) -> RelCache {
    let mut pairs = Vec::with_capacity(arr.len());
    let mut blks = if with_blk {
        Vec::with_capacity(arr.len())
    } else {
        Vec::new()
    };
    for v in arr {
        let mut ts = f64::NAN;
        let mut price = f64::NAN;
        let mut blk: Option<jsnum::JsValue> = None;
        if let Value::Object(m) = v {
            let mut got_ts = false;
            let mut got_price = false;
            let mut got_blk = !with_blk;
            for (k, val) in m {
                match k.as_str() {
                    "ts" => {
                        ts = value_to_number(val);
                        got_ts = true;
                    }
                    "price" => {
                        price = value_to_number(val);
                        got_price = true;
                    }
                    "blk" if with_blk => {
                        let jv = jsnum::decode_value(val);
                        if !jv.is_nullish() {
                            blk = Some(jv);
                        }
                        got_blk = true;
                    }
                    _ => {}
                }
                if got_ts && got_price && got_blk {
                    break;
                }
            }
        }
        pairs.push((ts, price));
        if with_blk {
            blks.push(blk);
        }
    }
    RelCache { pairs, blks }
}

pub(crate) fn extract_rel_pairs(arr: &[Value]) -> Vec<(f64, f64)> {
    let mut out = Vec::with_capacity(arr.len());
    for p in arr {
        let mut ts = f64::NAN;
        let mut price = f64::NAN;
        if let Value::Object(m) = p {
            for (k, v) in m {
                match k.as_str() {
                    "ts" => ts = value_to_number(v),
                    "price" => price = value_to_number(v),
                    _ => {}
                }
            }
        }
        out.push((ts, price));
    }
    out
}

/// `_chgOfWindow` over pre-extracted `(ts, price)` pairs.
pub(crate) fn chg_of_window_pairs(pairs: &[(f64, f64)], win_sec: f64) -> Option<f64> {
    let last = pairs.last()?;
    let last_price = last.1;
    if !(last_price > 0.0) {
        return None;
    }
    let cutoff = last.0 - win_sec * 1000.0;
    let mut prev: Option<f64> = None;
    for &(ts, price) in pairs {
        if ts <= cutoff {
            prev = Some(price);
        }
    }
    let prev = match prev {
        Some(v) => v,
        None => pairs[0].1,
    };
    if !(prev > 0.0) {
        return None;
    }
    Some(round_fixed((last_price / prev - 1.0) * 100.0, 2))
}

fn rel_ts_price_of(v: &Value) -> (f64, f64) {
    let mut ts = f64::NAN;
    let mut price = f64::NAN;
    if let Value::Object(m) = v {
        let mut got_ts = false;
        let mut got_price = false;
        for (k, val) in m {
            match k.as_str() {
                "ts" => {
                    ts = value_to_number(val);
                    got_ts = true;
                }
                "price" => {
                    price = value_to_number(val);
                    got_price = true;
                }
                _ => {}
            }
            if got_ts && got_price {
                break;
            }
        }
    }
    (ts, price)
}

/// Direct `_chgOfWindow` for several windows over raw `_relPriceTrend`,
/// scanning backward for each window's last matching point (identical to the
/// forward-overwrite semantics of `chg_of_window_pairs`).
pub(crate) fn chg_of_windows_raw(arr: &[Value], wins: &[f64]) -> Vec<Option<f64>> {
    let mut out = vec![None; wins.len()];
    if arr.is_empty() || wins.is_empty() {
        return out;
    }
    let (last_ts, last_price) = rel_ts_price_of(&arr[arr.len() - 1]);
    if !(last_price > 0.0) {
        return out;
    }
    let cutoffs: Vec<f64> = wins.iter().map(|w| last_ts - w * 1000.0).collect();
    let mut filled = vec![false; wins.len()];
    let mut prevs = vec![0.0f64; wins.len()];
    let mut remaining = wins.len();
    for i in (0..arr.len()).rev() {
        if remaining == 0 {
            break;
        }
        let (ts, price) = rel_ts_price_of(&arr[i]);
        let mut used = false;
        for j in 0..wins.len() {
            if !filled[j] && ts <= cutoffs[j] {
                if !used {
                    // price already parsed together with ts
                    used = true;
                }
                prevs[j] = price;
                filled[j] = true;
                remaining -= 1;
            }
        }
        let _ = used;
    }
    let first_price = if remaining > 0 {
        rel_ts_price_of(&arr[0]).1
    } else {
        0.0
    };
    for j in 0..wins.len() {
        let prev = if filled[j] { prevs[j] } else { first_price };
        if !(prev > 0.0) {
            out[j] = None;
        } else {
            out[j] = Some(round_fixed((last_price / prev - 1.0) * 100.0, 2));
        }
    }
    out
}

/// `_chgOfWindow(arr, winSec)` (JS L362–374).
pub fn chg_of_window(arr: &[Value], win_sec: f64) -> Option<f64> {
    let pairs = extract_rel_pairs(arr);
    chg_of_window_pairs(&pairs, win_sec)
}

/// `_reboundFromWindowLow` over pre-extracted pairs.
pub(crate) fn rebound_from_window_low_pairs(pairs: &[(f64, f64)], win_sec: f64) -> Option<f64> {
    let last = pairs.last()?;
    let last_price = last.1;
    if !(last_price > 0.0) {
        return None;
    }
    let cutoff = last.0 - win_sec * 1000.0;
    let mut min_price = f64::INFINITY;
    for i in (0..pairs.len()).rev() {
        let (ts, price) = pairs[i];
        if ts < cutoff {
            break;
        }
        if price > 0.0 && price < min_price {
            min_price = price;
        }
    }
    if !(min_price > 0.0) || !min_price.is_finite() {
        return None;
    }
    Some(round_fixed((last_price / min_price - 1.0) * 100.0, 2))
}

/// `_reboundFromWindowLow(arr, winSec)` (JS L386–398).
pub fn rebound_from_window_low(arr: &[Value], win_sec: f64) -> Option<f64> {
    let pairs = extract_rel_pairs(arr);
    rebound_from_window_low_pairs(&pairs, win_sec)
}

/// `_priceMaSlopeOf` over pre-extracted pairs.
pub(crate) fn price_ma_slope_of_pairs(pairs: &[(f64, f64)]) -> Option<f64> {
    let last = pairs.last()?;
    let last_price = last.1;
    if !(last_price > 0.0) {
        return None;
    }
    let t = last.0;
    let mut sum_now = 0.0f64;
    let mut n_now = 0i64;
    let mut sum_prev = 0.0f64;
    let mut n_prev = 0i64;
    for &(pts, pp) in pairs {
        if pts > t - 60000.0 {
            sum_now += pp;
            n_now += 1;
        }
        if pts > t - 120000.0 && pts <= t - 60000.0 {
            sum_prev += pp;
            n_prev += 1;
        }
    }
    if !(n_now > 0) || !(n_prev > 0) {
        return None;
    }
    let ma_now = sum_now / (n_now as f64);
    let ma_prev = sum_prev / (n_prev as f64);
    if !(ma_prev > 0.0) {
        return None;
    }
    Some(round_fixed((ma_now / ma_prev - 1.0) * 100.0, 2))
}

/// `_priceMaSlopeOf(arr)` (JS L643–657).
pub fn price_ma_slope_of(arr: &[Value]) -> Option<f64> {
    let pairs = extract_rel_pairs(arr);
    price_ma_slope_of_pairs(&pairs)
}

/// `_pruneRelPriceTrend(state, now)` (JS L6467–6484): 600s retention.
pub fn prune_rel_price_trend_at(state: &mut TokenState, now_ms: TimeMs) {
    if state._rel_price_trend.len() <= REL_PRICE_TREND_PRUNE_THRESHOLD {
        return;
    }
    let cutoff = now_ms - 2.0 * CHG_LONG_TREND_WINDOW_MS;
    let mut i = 0usize;
    while i < state._rel_price_trend.len() && prop_ts(&state._rel_price_trend[i]) < cutoff {
        i += 1;
    }
    if i > 0 {
        let last_cut = state._rel_price_trend[i - 1].clone();
        let price = prop_price(&last_cut);
        if price > 0.0 {
            let mut out = Map::new();
            if let Some(ts_v) = last_cut.get("ts") {
                out.insert("ts".to_string(), ts_v.clone());
            }
            if let Some(price_v) = last_cut.get("price") {
                out.insert("price".to_string(), price_v.clone());
            }
            state._rel_price_trend_last_pruned = Some(Value::Object(out));
        }
        state._rel_price_trend.drain(0..i);
    }
}

#[derive(Debug, Clone, Default)]
pub struct ReliablePoint {
    pub t: f64,
    pub p: f64,
}

#[derive(Debug, Clone)]
pub struct ScanRecentResult {
    pub reliable: Vec<ReliablePoint>,
    pub cs_wh: f64,
    pub cs_wh_t: f64,
    pub rise_trough: f64,
    pub rise_trough_ts: f64,
    pub rise_rn: i64,
}


/// `_scanRecentTicks(state, now, buyTs)` (JS L6504–6534).
fn scan_recent_ticks_with_fp(
    state: &TokenState,
    now_ms: TimeMs,
    buy_ts: f64,
    fp: &FactorParams,
    rate_cut: f64,
) -> ScanRecentResult {
    let now = now_ms;
    let cs_cut = now - fp.crash_speed_window_ms;
    let rs_cut = if buy_ts > 0.0 {
        js_max2(rate_cut, buy_ts)
    } else {
        f64::INFINITY
    };
    let mut reliable: Vec<ReliablePoint> = Vec::new();
    let mut reliable_sorted = true;
    let mut last_reliable_ts = f64::NEG_INFINITY;
    let mut cs_wh = 0.0f64;
    let mut cs_wh_t = 0.0f64;
    let mut rise_trough = f64::INFINITY;
    let mut rise_trough_ts = 0.0f64;
    let mut rise_rn = 0i64;
    for tk in &state._recent_ticks {
        let mut price_reliable = false;
        let mut tk_ts = f64::NAN;
        let mut price_num = f64::NAN;
        if let Value::Object(m) = tk {
            let mut got_reliable = false;
            let mut got_ts = false;
            let mut got_price = false;
            for (k, v) in m {
                match k.as_str() {
                    "priceReliable" => {
                        price_reliable = crate::util::value_truthy(v);
                        got_reliable = true;
                    }
                    "ts" => {
                        tk_ts = value_to_number(v);
                        got_ts = true;
                    }
                    "priceBnb" => {
                        price_num = value_to_number(v);
                        got_price = true;
                    }
                    _ => {}
                }
                if got_reliable && got_ts && got_price {
                    break;
                }
            }
        }
        if price_reliable && price_num > 0.0 {
            if tk_ts < last_reliable_ts {
                reliable_sorted = false;
            }
            last_reliable_ts = tk_ts;
            reliable.push(ReliablePoint {
                t: tk_ts,
                p: price_num,
            });
        }
        if price_reliable && tk_ts >= cs_cut {
            if price_num > cs_wh {
                cs_wh = price_num;
                cs_wh_t = tk_ts;
            }
        }
        if tk_ts >= rs_cut && price_reliable && price_num > 0.0 {
            rise_rn += 1;
            if price_num <= rise_trough {
                rise_trough = price_num;
                rise_trough_ts = tk_ts;
            }
        }
    }
    if !reliable_sorted {
        reliable.sort_by(|a, b| match a.t.partial_cmp(&b.t) {
            Some(o) => o,
            None => Ordering::Equal,
        });
    }
    ScanRecentResult {
        reliable,
        cs_wh,
        cs_wh_t,
        rise_trough,
        rise_trough_ts,
        rise_rn,
    }
}

/// `_scanRecentTicks` with fp.
pub fn scan_recent_ticks_with_params(
    state: &TokenState,
    now_ms: TimeMs,
    buy_ts: f64,
    fp: &FactorParams,
) -> ScanRecentResult {
    let rate_cut = now_ms - RATE_WINDOW_MS;
    scan_recent_ticks_with_fp(state, now_ms, buy_ts, fp, rate_cut)
}

/// `_rsBuyTs = Number(_positions.get(_lastPositionKey)?.buyTime) || 0`.
pub fn recent_ticks_buy_ts(state: &TokenState) -> f64 {
    let key = match &state._last_position_key {
        Some(k) if !k.is_empty() => k,
        _ => return 0.0,
    };
    match state._positions.get(key) {
        Some(seed) => seed.buy_time_number(),
        None => 0.0,
    }
}

pub struct CrashRiseFactors {
    pub crash_speed_pct_per_sec: f64,
    pub rise_pct_5m: Option<f64>,
    pub rise_vel_5m: Option<f64>,
}

pub fn crash_rise_factors(
    state: &TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    scan: Option<&ScanRecentResult>,
    buy_ts: f64,
) -> CrashRiseFactors {
    let now = now_ms;
    let mut crash_speed = 0.0f64;
    if let Some(s) = scan {
        let wh = s.cs_wh;
        let wh_t = s.cs_wh_t;
        if wh > 0.0 && wh_t > 0.0 && now > wh_t {
            let dd_w = (state._rel_price_bnb - wh) / wh * 100.0;
            if dd_w < 0.0 {
                let denom = js_max2(
                    (now - wh_t) / 1000.0,
                    fp.crash_speed_min_dt_ms / 1000.0,
                );
                crash_speed = dd_w / denom;
            }
        }
    }
    let mut rise_pct_5m: Option<f64> = None;
    let mut rise_vel_5m: Option<f64> = None;
    if let Some(s) = scan {
        if buy_ts > 0.0 {
            let trough = s.rise_trough;
            let trough_ts = s.rise_trough_ts;
            let rn = s.rise_rn as f64;
            if rn >= fp.rise_min_ticks
                && trough > 0.0
                && trough_ts > 0.0
                && state._rel_price_bnb > 0.0
            {
                let pct = (state._rel_price_bnb / trough - 1.0) * 100.0;
                rise_pct_5m = Some(pct);
                let elapsed = js_max2(
                    (now - trough_ts) / 60000.0,
                    fp.rise_min_elapsed_min,
                );
                rise_vel_5m = Some(pct / elapsed);
            }
        }
    }
    CrashRiseFactors {
        crash_speed_pct_per_sec: crash_speed,
        rise_pct_5m,
        rise_vel_5m,
    }
}
