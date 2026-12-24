//! M1-T4g dip / shakeout state machine (JS `_updateDipState` + read points).

use crate::state::TokenState;
use crate::types::TimeMs;
use crate::util::{js_or_zero, round_fixed};

pub const DIP_WINDOW_MS: f64 = 15000.0;
pub const DIP_EPISODE_MS: f64 = 15000.0;
pub const DIP_COOLDOWN_MS: f64 = 60000.0;
pub const DIP_TRIGGER_DROP_PCT: f64 = -12.0;
pub const SHAKEOUT_RECLAIM_WINDOW_MS: f64 = 300000.0;
pub const SHAKEOUT_RECLAIM_HOLD_MS: f64 = 60000.0;

pub const DIP_FACTOR_KEYS: [&str; 5] = [
    "dipActive",
    "dipTriggerDropPct",
    "dipPreHighMcap",
    "dipReboundPct",
    "shakeoutReclaim",
];

#[derive(Debug, Clone, PartialEq)]
pub struct DipHighPoint {
    pub ts: TimeMs,
    pub price: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DipState {
    pub trig_ts: TimeMs,
    pub pre_high_price: f64,
    pub drop_pct: f64,
    pub trough_price: f64,
    pub rebound_pct: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShakeoutState {
    pub trig_ts: TimeMs,
    pub pre_high_price: f64,
    pub reclaimed_at: Option<f64>,
    pub hold_until: Option<f64>,
    pub last_price: f64,
}

/// JS `_updateDipState(state, ts, priceBnb)` (L6334–6380). Only called on
/// `priceReliable` ticks. All timestamps are f64 TimeMs.
pub fn update_dip_state(state: &mut TokenState, ts: TimeMs, price_bnb: f64) {
    let dq = &mut state._dip_high_deque;
    while matches!(dq.last(), Some(p) if p.price <= price_bnb) {
        dq.pop();
    }
    dq.push(DipHighPoint {
        ts,
        price: price_bnb,
    });
    while matches!(dq.first(), Some(p) if ts - p.ts > DIP_WINDOW_MS) {
        dq.remove(0);
    }
    let high15 = match dq.first() {
        Some(p) => p.price,
        None => f64::NAN,
    };

    if let Some(st) = state._dip_state.as_ref() {
        if ts - st.trig_ts > DIP_EPISODE_MS {
            state._dip_state = None;
        }
    }
    if state._dip_state.is_none() && high15 > 0.0 {
        let cooldown_ok = match state._dip_last_trigger_ts {
            None => true,
            Some(last) => ts - last > DIP_COOLDOWN_MS,
        };
        if cooldown_ok {
            let drop_pct = (price_bnb / high15 - 1.0) * 100.0;
            if drop_pct <= DIP_TRIGGER_DROP_PCT {
                state._dip_state = Some(DipState {
                    trig_ts: ts,
                    pre_high_price: high15,
                    drop_pct,
                    trough_price: price_bnb,
                    rebound_pct: 0.0,
                });
                state._dip_last_trigger_ts = Some(ts);
                state._shakeout_state = Some(ShakeoutState {
                    trig_ts: ts,
                    pre_high_price: high15,
                    reclaimed_at: None,
                    hold_until: None,
                    last_price: price_bnb,
                });
            }
        }
    }
    if let Some(st) = state._dip_state.as_mut() {
        if price_bnb < st.trough_price {
            st.trough_price = price_bnb;
        }
        st.rebound_pct = if st.trough_price > 0.0 {
            (price_bnb / st.trough_price - 1.0) * 100.0
        } else {
            0.0
        };
    }

    let mut clear_shakeout = false;
    if let Some(sh) = state._shakeout_state.as_mut() {
        if sh.reclaimed_at.is_none() {
            if ts - sh.trig_ts > SHAKEOUT_RECLAIM_WINDOW_MS {
                clear_shakeout = true;
            } else {
                sh.last_price = price_bnb;
                if price_bnb >= sh.pre_high_price {
                    sh.reclaimed_at = Some(ts);
                    sh.hold_until = Some(ts + SHAKEOUT_RECLAIM_HOLD_MS);
                }
            }
        } else {
            // JS `ts > sh.holdUntil` — null coerces to +0.
            let hold_until = sh.hold_until.unwrap_or(0.0);
            if ts > hold_until {
                clear_shakeout = true;
            } else {
                sh.last_price = price_bnb;
            }
        }
    }
    if clear_shakeout {
        state._shakeout_state = None;
    }
}

/// The five dip/shakeout read values (empty-state defaults: 0/null/0/0/0).
#[derive(Debug, Clone, PartialEq)]
pub struct DipFactors {
    pub active: f64,
    pub pre_high_mcap: Option<f64>,
    pub rebound_pct: f64,
    pub trigger_drop_pct: f64,
    pub shakeout_reclaim: f64,
}

impl DipFactors {
    pub fn defaults() -> Self {
        Self {
            active: 0.0,
            pre_high_mcap: None,
            rebound_pct: 0.0,
            trigger_drop_pct: 0.0,
            shakeout_reclaim: 0.0,
        }
    }
}

/// Read point `_buildFactorMap` L10595–10612 / subset L9252–9269. Does not
/// mutate state; `now` non-finite keeps the dip event alive (exact JS quirk).
pub fn dip_factors(state: &TokenState, now: TimeMs) -> DipFactors {
    let mut out = DipFactors::defaults();
    let finite_now = now.is_finite();
    let dip_st = match state._dip_state.as_ref() {
        Some(st) if !(finite_now && now - st.trig_ts > DIP_EPISODE_MS) => Some(st),
        _ => None,
    };
    if let Some(st) = dip_st {
        out.active = 1.0;
        out.trigger_drop_pct = round_fixed(st.drop_pct, 2);
        out.pre_high_mcap = if state.total_supply > 0.0 {
            Some(round_fixed(st.pre_high_price * state.total_supply, 4))
        } else {
            None
        };
        out.rebound_pct = round_fixed(js_or_zero(st.rebound_pct), 2);
    }
    if let Some(sh) = state._shakeout_state.as_ref() {
        if let Some(reclaimed) = sh.reclaimed_at {
            let hold = sh.hold_until.unwrap_or(0.0);
            if finite_now
                && now >= reclaimed
                && now <= hold
                && sh.last_price >= sh.pre_high_price
            {
                out.shakeout_reclaim = 1.0;
            }
        }
    }
    out
}
