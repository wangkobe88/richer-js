//! M1-T4g classifier tracks (`_maintainCls`, OPB-only non-factor state;
//! JS L2971–2984, L3109–3117, L8744–8756). T4c owns `_relHighestPriceBnb` /
//! `_relHighestAt` peak writes; this module only reads them.

use richer_core::jsnum::{self, JsValue};

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::{FaTick, TimeMs};
use crate::util::js_or_zero;

#[derive(Debug, Clone, PartialEq)]
pub struct ClsTick {
    pub ts: TimeMs,
    pub is_buy: bool,
    pub bnb_amount: f64,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub block_number: Option<i64>,
    pub price_reliable: bool,
}

/// JS `if (this._maintainCls && priceBnb > state._relHighestPriceBnb)` (L2971).
pub fn note_rel_highest_price_usd(
    state: &mut TokenState,
    maintain_cls: bool,
    price_bnb: f64,
    price_usd: Option<f64>,
) {
    if !maintain_cls {
        return;
    }
    if price_bnb > state._rel_highest_price_bnb {
        state._rel_highest_price_usd = match price_usd {
            Some(v) if v > 0.0 => v,
            _ => 0.0,
        };
    }
}

/// JS afterFirst9s family (L2977–2984).
pub fn note_after_first9s(
    state: &mut TokenState,
    maintain_cls: bool,
    ts: TimeMs,
    price_bnb: f64,
    fp: &FactorParams,
) {
    if !maintain_cls {
        return;
    }
    let first_tick_at = match state.first_tick_at {
        Some(v) => v,
        None => return,
    };
    if ts - first_tick_at >= fp.cls_first_window_ms {
        state._after_first9s_reliable_count += 1;
        if price_bnb < state._running_min_after_first9s_bnb {
            state._running_min_after_first9s_bnb = price_bnb;
        }
        if price_bnb > state._after_first9s_peak_price_bnb {
            state._after_first9s_peak_price_bnb = price_bnb;
            state._before_first9s_peak_min_bnb = state._running_min_after_first9s_bnb;
        }
    }
}

/// JS processTick L3109–3117 (push + `_lastBigTickAt` + prune).
#[allow(clippy::too_many_arguments)]
pub fn note_cls_tick(
    state: &mut TokenState,
    maintain_cls: bool,
    tick: &FaTick,
    ts: TimeMs,
    is_buy: bool,
    bnb_amount: f64,
    price_bnb: f64,
    block_number: Option<i64>,
    price_reliable: bool,
    fp: &FactorParams,
) {
    if !maintain_cls {
        return;
    }
    let price_usd = match tick.price_usd {
        Some(v) if v > 0.0 => Some(v),
        _ => None,
    };
    state._cls_ticks.push(ClsTick {
        ts,
        is_buy,
        bnb_amount,
        price_bnb,
        price_usd,
        block_number,
        price_reliable,
    });
    if bnb_amount >= fp.cls_big_tick_bnb {
        state._last_big_tick_at = Some(ts);
    }
    prune_cls_ticks(state, ts, fp);
}

/// JS `_pruneClsTicks(state, now)` (L8744–8756): peakCutoff reads T4c
/// `_relHighestAt`; only trims from the front; > max keeps tail slice.
pub fn prune_cls_ticks(state: &mut TokenState, now: TimeMs, fp: &FactorParams) {
    let ticks = &mut state._cls_ticks;
    if ticks.is_empty() {
        return;
    }
    let min_cutoff = now - fp.cls_ticks_window_ms;
    let peak_cutoff = js_or_zero(state._rel_highest_at);
    let cutoff = if peak_cutoff != 0.0 && !peak_cutoff.is_nan() {
        crate::util::js_min2(min_cutoff, peak_cutoff)
    } else {
        min_cutoff
    };
    let mut drop_n = 0usize;
    while drop_n < ticks.len() && ticks[drop_n].ts < cutoff {
        drop_n += 1;
    }
    if drop_n > 0 {
        ticks.drain(0..drop_n);
    }
    let max_n = fp.cls_ticks_max_per_token;
    if (ticks.len() as f64) > max_n {
        let n_int = match jsnum::to_integer_or_infinity(&JsValue::Number(max_n)) {
            Ok(x) => x,
            Err(_) => f64::NAN,
        };
        let start_arg = -n_int;
        let len = ticks.len() as f64;
        let start = if start_arg < 0.0 {
            crate::util::js_max2(len + start_arg, 0.0)
        } else if start_arg > len {
            len
        } else {
            start_arg
        };
        let start_idx = if start.is_finite() && start > 0.0 {
            let i = start as usize;
            if i > ticks.len() {
                ticks.len()
            } else {
                i
            }
        } else {
            0
        };
        *ticks = ticks[start_idx..].to_vec();
    }
}
