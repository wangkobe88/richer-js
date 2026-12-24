//! T4b block-gap ring, tick-gap stats and substantial-tick watermark (spec §5.9).

use crate::state::TokenState;
use crate::util::{js_max2, js_max_i64, js_or_zero, round_fixed};

pub const LONG_TICK_GAP_RECORD_MIN_SEC: f64 = 300.0;
pub const TICK_GAP_AFTER_EARLY_TRADES: i64 = 20;
pub const BLOCK_GAP_RING_MAX: usize = 64;

/// processTick step 11 (JS L2505–2515): block gap ring + last block gap.
pub(crate) fn block_gap_ring_update(state: &mut TokenState, block_number: Option<i64>) {
    if let Some(bn) = block_number {
        if let Some(last) = state._block_gap_last {
            let gap = js_max_i64(0, bn - last);
            state._block_gap_ring.push(gap as f64);
            if state._block_gap_ring.len() > BLOCK_GAP_RING_MAX {
                state._block_gap_ring.remove(0);
            }
            state._last_tick_gap_blocks = Some(gap);
        }
        state._block_gap_last = Some(bn);
    }
}

/// processTick step 41 T4b part (JS L3178–3198): `lastTickAt` is already
/// updated with `Math.max`; `prev_tick_at` is the pre-update value.
pub(crate) fn update_tick_gaps(state: &mut TokenState, ts: i64, prev_tick_at: Option<i64>) {
    if let Some(prev) = prev_tick_at {
        if ts >= prev {
            state._last_tick_gap_sec = Some((ts - prev) as f64 / 1000.0);
        }
        if ts > prev {
            let gap_sec = (ts - prev) as f64 / 1000.0;
            if state._max_tick_gap_sec.map_or(true, |m| gap_sec > m) {
                state._max_tick_gap_sec = Some(gap_sec);
            }
            if (state.trade_count - 1) > TICK_GAP_AFTER_EARLY_TRADES
                && state
                    ._max_tick_gap_after20_trades_sec
                    .map_or(true, |m| gap_sec > m)
            {
                state._max_tick_gap_after20_trades_sec = Some(gap_sec);
            }
            if gap_sec >= LONG_TICK_GAP_RECORD_MIN_SEC {
                state._last_long_tick_gap_end_at = Some(ts);
            }
        }
    }
}

/// processTick step 42 (JS L3206–3220): substantial tick watermark.
pub(crate) fn update_substantial_watermark(
    state: &mut TokenState,
    ts: i64,
    bnb_amount: f64,
    threshold: Option<f64>,
) {
    let threshold = match threshold {
        Some(v) => v,
        None => return,
    };
    let start_ts = match state._recent_cum_start_ts {
        Some(Some(v)) => Some(v),
        _ => None,
    };
    if let Some(start) = start_ts {
        if (ts - start) as f64 > 55000.0 {
            state._recent_cum_bnb = Some(Some(0.0));
            state._recent_cum_start_ts = Some(Some(ts));
        }
    }
    let prev_cum = match state._recent_cum_bnb {
        Some(Some(v)) => js_or_zero(v),
        _ => 0.0,
    };
    let new_cum = prev_cum + bnb_amount;
    state._recent_cum_bnb = Some(Some(new_cum));
    if !matches!(state._recent_cum_start_ts, Some(Some(_))) {
        state._recent_cum_start_ts = Some(Some(ts));
    }
    if new_cum >= threshold {
        state.last_substantial_tick_at = match state.last_substantial_tick_at {
            None => Some(ts),
            Some(old) => Some(js_max_i64(old, ts)),
        };
        state._recent_cum_bnb = Some(Some(0.0));
        state._recent_cum_start_ts = Some(Some(ts));
    }
}

pub struct GapIdleFactors {
    pub idle_since_last_substantial: Option<f64>,
    pub idle_since_last_tick: Option<f64>,
    pub max_tick_gap_after20: Option<f64>,
    pub max_tick_gap: Option<f64>,
    pub prev_tick_gap_blocks: Option<i64>,
    pub prev_tick_gap_sec: Option<f64>,
    pub sec_since_last_long_tick_gap: Option<f64>,
}

pub fn gap_idle_factors(state: &TokenState, now_ms: i64) -> GapIdleFactors {
    let now = now_ms as f64;
    let idle_since_last_tick = state
        .last_tick_at
        .map(|t| js_max2((now - t as f64) / 1000.0, 0.0));
    let idle_since_last_substantial = state
        .last_substantial_tick_at
        .map(|t| js_max2((now - t as f64) / 1000.0, 0.0));
    let max_tick_gap = state
        ._max_tick_gap_sec
        .map(|x| round_fixed(x, 2));
    let max_tick_gap_after20 = state
        ._max_tick_gap_after20_trades_sec
        .map(|x| round_fixed(x, 2));
    let prev_tick_gap_sec = state._last_tick_gap_sec.map(|x| round_fixed(x, 2));
    let sec_since_last_long_tick_gap = state._last_long_tick_gap_end_at.map(|end| {
        let rounded = round_fixed((now - end as f64) / 1000.0, 2);
        js_max2(0.0, rounded)
    });
    GapIdleFactors {
        idle_since_last_substantial,
        idle_since_last_tick,
        max_tick_gap_after20,
        max_tick_gap,
        prev_tick_gap_blocks: state._last_tick_gap_blocks,
        prev_tick_gap_sec,
        sec_since_last_long_tick_gap,
    }
}

