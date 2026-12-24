//! RSI write points (priceReliable block: second / 5m bar close buckets) and
//! Wilder RSI read helpers (`_rsi`, JS L8780–8799, L2988–3010).

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::{Bar5mCurrent, SecCurrent};

/// JS array indexing `arr[i]` for a numeric index: non-integer/out-of-range -> undefined -> NaN.
fn js_arr_index(arr: &[f64], i: f64) -> f64 {
    if i.is_finite() && i >= 0.0 && i.fract() == 0.0 && i <= (usize::MAX as f64) {
        let idx = i as usize;
        if idx < arr.len() {
            return arr[idx];
        }
    }
    f64::NAN
}

/// `_rsi(closes, period)` — Wilder RSI, no rounding; `n <= period -> null`;
/// `avgL === 0 -> 100`; `100 - 100/(1 + avgG/avgL)` otherwise.
pub fn rsi(closes: &[f64], period: f64) -> Option<f64> {
    let n = closes.len() as f64;
    if n <= period {
        return None;
    }
    let mut ag = 0.0f64;
    let mut al = 0.0f64;
    let mut i = 1.0f64;
    while i <= period {
        let d = js_arr_index(closes, i) - js_arr_index(closes, i - 1.0);
        if d > 0.0 {
            ag += d;
        } else {
            al -= d;
        }
        i += 1.0;
    }
    let mut avg_g = ag / period;
    let mut avg_l = al / period;
    let mut j = period + 1.0;
    while j < n {
        let d = js_arr_index(closes, j) - js_arr_index(closes, j - 1.0);
        let g = if d > 0.0 { d } else { 0.0 };
        let l = if d < 0.0 { -d } else { 0.0 };
        avg_g = (avg_g * (period - 1.0) + g) / period;
        avg_l = (avg_l * (period - 1.0) + l) / period;
        j += 1.0;
    }
    if avg_l == 0.0 {
        return Some(100.0);
    }
    Some(100.0 - 100.0 / (1.0 + avg_g / avg_l))
}

/// priceReliable RSI buckets (JS L2988–3010): second close bucket + 5m bar bucket.
/// Empty seconds/bars do not close a bucket; same second/bar overwrites; a
/// backward second is ignored (all three branches skipped).
pub fn update_rsi_buckets(
    state: &mut TokenState,
    ts: crate::types::TimeMs,
    price_bnb: f64,
    fp: &FactorParams,
) {
    let sec = (ts / 1000.0).floor();
    let mut new_sec_cur: Option<SecCurrent> = None;
    let mut push_sec_close: Option<f64> = None;
    let mut same_sec = false;
    match state._sec_current {
        None => {
            new_sec_cur = Some(SecCurrent {
                sec,
                close: price_bnb,
            });
        }
        Some(cur) => {
            if sec > cur.sec {
                push_sec_close = Some(cur.close);
            } else if sec == cur.sec {
                same_sec = true;
            }
        }
    }
    if same_sec {
        if let Some(cur) = state._sec_current.as_mut() {
            cur.close = price_bnb;
        }
    }
    if let Some(close) = push_sec_close {
        state._sec_closes.push(close);
        if (state._sec_closes.len() as f64) > fp.sec_rsi_max_bars {
            state._sec_closes.remove(0);
        }
        new_sec_cur = Some(SecCurrent {
            sec,
            close: price_bnb,
        });
    }
    if let Some(nc) = new_sec_cur {
        state._sec_current = Some(nc);
    }

    let bar = (sec / 300.0).floor();
    let mut new_bar_cur: Option<Bar5mCurrent> = None;
    let mut push_bar_close: Option<f64> = None;
    let mut same_bar = false;
    match state._bar5m_current {
        None => {
            new_bar_cur = Some(Bar5mCurrent {
                bar,
                close: price_bnb,
            });
        }
        Some(cur) => {
            if bar > cur.bar {
                push_bar_close = Some(cur.close);
            } else if bar == cur.bar {
                same_bar = true;
            }
        }
    }
    if same_bar {
        if let Some(cur) = state._bar5m_current.as_mut() {
            cur.close = price_bnb;
        }
    }
    if let Some(close) = push_bar_close {
        state._bar5m_closes.push(close);
        if (state._bar5m_closes.len() as f64) > fp.bar5m_rsi_max_bars {
            state._bar5m_closes.remove(0);
        }
        new_bar_cur = Some(Bar5mCurrent {
            bar,
            close: price_bnb,
        });
    }
    if let Some(nc) = new_bar_cur {
        state._bar5m_current = Some(nc);
    }
}

/// `rsi14Sec` read: `_need('rsi14Sec') && _secCloses.length >= 2 ? _rsi(closes, 14) : null`.
pub fn rsi14_sec(state: &TokenState) -> Option<f64> {
    if state._sec_closes.len() >= 2 {
        rsi(&state._sec_closes, 14.0)
    } else {
        None
    }
}

/// `rsi9Bar5mRt` read: closed bars concat current bar close, period 9.
pub fn rsi9_bar5m_rt(state: &TokenState) -> Option<f64> {
    if state._bar5m_closes.len() >= 2 {
        if let Some(cur) = state._bar5m_current {
            let mut closes = state._bar5m_closes.clone();
            closes.push(cur.close);
            return rsi(&closes, 9.0);
        }
    }
    None
}
