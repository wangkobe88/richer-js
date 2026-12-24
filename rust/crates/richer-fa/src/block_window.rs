//! T4b block closing-price / rise-drop chain (spec §5.11, JS L3029–3087).

use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::state::TokenState;
use crate::types::TimeMs;
use crate::util::{round_fixed, value_to_number};

pub const BLOCK_RISE_RECENT_WINDOW_MS: f64 = 30000.0;
pub const BLOCK_CLOSE_RING_MAX: usize = 4;

/// Call only from the `priceReliable` branch; `block_number` is the local
/// `Number(tick.block_number)` (None for null/missing).
pub(crate) fn update_block_chain(
    state: &mut TokenState,
    ts: TimeMs,
    price_bnb: f64,
    block_number: Option<i64>,
) {
    let bn = match block_number {
        Some(b) => b,
        None => return,
    };
    let ts_f = ts;
    let opened = match state._cur_block {
        None => {
            state._cur_block = Some(bn);
            state._cur_block_close = None;
            state._cur_block_high = None;
            true
        }
        Some(cur) if bn > cur => {
            // Settle previous pair (drop + rise) when both closes exist.
            if let (Some(cur_close), Some(prev_close)) =
                (state._cur_block_close, state._prev_block_close)
            {
                if prev_close > 0.0 {
                    let block_drop = (prev_close - cur_close) / prev_close * 100.0;
                    if block_drop > 0.0
                        && state
                            ._max_block_drop_pct
                            .map_or(true, |m| block_drop > m)
                    {
                        state._max_block_drop_pct = Some(block_drop);
                    }
                    let block_rise = (cur_close - prev_close) / prev_close * 100.0;
                    if block_rise > 0.0 {
                        if state
                            ._max_block_rise_pct
                            .map_or(true, |m| block_rise > m)
                        {
                            state._max_block_rise_pct = Some(block_rise);
                        }
                        let mut entry = Map::new();
                        entry.insert("ts".to_string(), jsnum::encode_number(ts_f));
                        entry.insert("pct".to_string(), jsnum::encode_number(block_rise));
                        state._block_rise_ring.push(Value::Object(entry));
                    }
                }
            }
            let rise_cutoff = ts_f - BLOCK_RISE_RECENT_WINDOW_MS;
            while !state._block_rise_ring.is_empty() {
                let head_ts = match state._block_rise_ring[0].get("ts") {
                    Some(v) => value_to_number(v),
                    None => f64::NAN,
                };
                if head_ts < rise_cutoff {
                    state._block_rise_ring.remove(0);
                } else {
                    break;
                }
            }
            state._prev_block_close = state._cur_block_close;
            if let Some(close) = state._cur_block_close {
                state._block_close_ring.push(close);
                if state._block_close_ring.len() > BLOCK_CLOSE_RING_MAX {
                    state._block_close_ring.remove(0);
                }
            }
            state._cur_block = Some(bn);
            state._cur_block_close = None;
            state._cur_block_high = None;
            true
        }
        Some(cur) if bn == cur => true,
        Some(_) => false,
    };
    if !opened || state._cur_block != Some(bn) {
        return;
    }
    state._cur_block_close = Some(price_bnb);
    match state._cur_block_high {
        None => {
            state._cur_block_high = Some(price_bnb);
        }
        Some(high) if price_bnb > high => {
            state._cur_block_high = Some(price_bnb);
        }
        Some(high) => {
            if high > 0.0 {
                let intra_drop = (high - price_bnb) / high * 100.0;
                if state
                    ._max_block_drop_pct
                    .map_or(true, |m| intra_drop > m)
                {
                    state._max_block_drop_pct = Some(intra_drop);
                }
            }
        }
    }
}

/// `recentMaxBlockRisePct` (JS build L11447–11455): as-of `now - 30000`.
pub fn recent_max_block_rise_pct(state: &TokenState, now_ms: TimeMs) -> Option<f64> {
    let cut = now_ms - BLOCK_RISE_RECENT_WINDOW_MS;
    let mut best: Option<f64> = None;
    for e in &state._block_rise_ring {
        let ts = match e.get("ts") {
            Some(v) => value_to_number(v),
            None => f64::NAN,
        };
        let pct = match e.get("pct") {
            Some(v) => value_to_number(v),
            None => f64::NAN,
        };
        if ts >= cut && best.map_or(true, |m| pct > m) {
            best = Some(pct);
        }
    }
    best.map(|m| round_fixed(m, 2))
}

/// `recentBlockDropPct` (JS build L11480–11495).
pub fn recent_block_drop_pct(state: &TokenState) -> Option<f64> {
    let mut closes = state._block_close_ring.clone();
    if let Some(c) = state._cur_block_close {
        closes.push(c);
    }
    if closes.len() < 2 {
        return None;
    }
    let mut max_drop = 0.0f64;
    for w in 1..=3usize {
        for i in 0..closes.len() {
            if i + w < closes.len() && closes[i] > 0.0 {
                let drop = (closes[i] - closes[i + w]) / closes[i] * 100.0;
                if drop > max_drop {
                    max_drop = drop;
                }
            }
        }
    }
    if max_drop > 0.0 {
        Some(round_fixed(max_drop, 2))
    } else {
        Some(0.0)
    }
}

/// `maxBlockRisePct` output (toFixed(2) when present).
pub fn max_block_rise_pct(state: &TokenState) -> Option<f64> {
    state._max_block_rise_pct.map(|x| round_fixed(x, 2))
}
