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

/// T4g `_updateDipState` hook slot (step 34.1b). No-op for T4b.
pub(crate) fn update_dip_state_hook(_state: &mut TokenState, _ts: TimeMs, _price_bnb: f64) {}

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

/// `_chgOfWindow(arr, winSec)` (JS L362–374).
pub fn chg_of_window(arr: &[Value], win_sec: f64) -> Option<f64> {
    let last = arr.last()?;
    let last_price = prop_price(last);
    if !(last_price > 0.0) {
        return None;
    }
    let cutoff = prop_ts(last) - win_sec * 1000.0;
    let mut prev: Option<f64> = None;
    for p in arr {
        if prop_ts(p) <= cutoff {
            prev = Some(prop_price(p));
        }
    }
    let prev = match prev {
        Some(v) => v,
        None => prop_price(&arr[0]),
    };
    if !(prev > 0.0) {
        return None;
    }
    Some(round_fixed((last_price / prev - 1.0) * 100.0, 2))
}

/// `_reboundFromWindowLow(arr, winSec)` (JS L386–398).
pub fn rebound_from_window_low(arr: &[Value], win_sec: f64) -> Option<f64> {
    let last = arr.last()?;
    let last_price = prop_price(last);
    if !(last_price > 0.0) {
        return None;
    }
    let cutoff = prop_ts(last) - win_sec * 1000.0;
    let mut min_price = f64::INFINITY;
    for i in (0..arr.len()).rev() {
        let p = &arr[i];
        if prop_ts(p) < cutoff {
            break;
        }
        let pp = prop_price(p);
        if pp > 0.0 && pp < min_price {
            min_price = pp;
        }
    }
    if !(min_price > 0.0) || !min_price.is_finite() {
        return None;
    }
    Some(round_fixed((last_price / min_price - 1.0) * 100.0, 2))
}

/// `_priceMaSlopeOf(arr)` (JS L643–657).
pub fn price_ma_slope_of(arr: &[Value]) -> Option<f64> {
    let last = arr.last()?;
    let last_price = prop_price(last);
    if !(last_price > 0.0) {
        return None;
    }
    let t = prop_ts(last);
    let mut sum_now = 0.0f64;
    let mut n_now = 0i64;
    let mut sum_prev = 0.0f64;
    let mut n_prev = 0i64;
    for p in arr {
        let pts = prop_ts(p);
        let pp = prop_price(p);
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
    let mut cs_wh = 0.0f64;
    let mut cs_wh_t = 0.0f64;
    let mut rise_trough = f64::INFINITY;
    let mut rise_trough_ts = 0.0f64;
    let mut rise_rn = 0i64;
    for tk in &state._recent_ticks {
        let price_reliable = crate::util::prop_truthy(tk, "priceReliable");
        let tk_ts = match tk.get("ts") {
            Some(v) => value_to_number(v),
            None => f64::NAN,
        };
        let price_num = match tk.get("priceBnb") {
            Some(v) => value_to_number(v),
            None => f64::NAN,
        };
        if price_reliable && price_num > 0.0 {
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
    reliable.sort_by(|a, b| match a.t.partial_cmp(&b.t) {
        Some(o) => o,
        None => Ordering::Equal,
    });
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
