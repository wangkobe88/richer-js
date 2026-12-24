//! T4b quiet/burst state machines, `_snapshotQuietExit`, quietExit reads
//! (spec §5.7/§5.8).

use indexmap::IndexMap;
use richer_core::jsnum;
use richer_core::launch_price::{floor_launch_price_bnb, resolve_launch_price_bnb};

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::QuietExitSnap;
use crate::util::{js_max2, js_or_zero, round_fixed, JsKey};

pub const BURST_STALL_GAP_MS: f64 = 30000.0;

/// JS `state._firstBigBuyer ? state._firstBigBuyer.wallet : null`.
fn latch_wallet_key(state: &TokenState) -> JsKey {
    match &state._first_big_buyer {
        None => JsKey::Null,
        Some(fb) => match &fb.wallet {
            Some(w) => JsKey::Str(w.clone()),
            None => JsKey::Null,
        },
    }
}

fn wallet_event_key(e: &crate::types::WalletEvent) -> JsKey {
    match &e.w {
        Some(w) => JsKey::Str(w.clone()),
        None => JsKey::Null,
    }
}

/// `_snapshotQuietExit(state, ts)` (JS L6988–7020), pure read.
/// Called from the price segment before `lastTickAt` is updated, with
/// `state.lastTickAt` still holding the previous tick's timestamp.
pub fn snapshot_quiet_exit(state: &TokenState, ts: i64, fp: &FactorParams) -> QuietExitSnap {
    let ts_f = ts as f64;
    let act_cut = ts_f - fp.quiet_exit_active_win_ms;
    let tail_cut = ts_f - fp.quiet_exit_tail_win_ms;
    let hi = state.last_tick_at.map(|v| v as f64);
    let latch_w = latch_wallet_key(state);
    let mut buy_by_w: IndexMap<JsKey, f64> = IndexMap::new();
    let mut tail_buy_ex = 0.0f64;
    let mut last_buy_ts: Option<f64> = None;
    let mut last_sell_ts: Option<f64> = None;
    for e in &state._wallet_events {
        if let Some(h) = hi {
            if e.ts > h {
                continue;
            }
        } else if e.ts > 0.0 {
            // JS `e.ts > null` -> `e.ts > 0`
            continue;
        }
        let w = wallet_event_key(e);
        if e.ts >= act_cut && e.buy {
            let prev = js_or_zero(buy_by_w.get(&w).copied().unwrap_or(0.0));
            buy_by_w.insert(w.clone(), prev + e.bnb);
        }
        if e.ts >= tail_cut && e.buy && w != latch_w {
            tail_buy_ex += e.bnb;
        }
        if e.buy {
            if last_buy_ts.map_or(true, |v| e.ts > v) {
                last_buy_ts = Some(e.ts);
            }
        } else if last_sell_ts.map_or(true, |v| e.ts > v) {
            last_sell_ts = Some(e.ts);
        }
    }
    let mut big = 0i64;
    let mut others_buy = 0.0f64;
    for (w, b) in buy_by_w.iter() {
        if *b >= fp.first_big_buyer_min_bnb {
            big += 1;
        }
        if *w != latch_w {
            others_buy += *b;
        }
    }
    let latch_hold = match &state._first_big_buyer {
        Some(fb) if fb.tokens > 0.0 => {
            let net = match &fb.wallet {
                Some(w) => state
                    ._wallet_net_tokens
                    .get(w)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0),
                None => 0.0,
            };
            let raw = (net / fb.tokens) * 10000.0;
            Some(jsnum::round(raw) / 100.0)
        }
        _ => None,
    };
    let end_sell = match (last_buy_ts, last_sell_ts) {
        (_, None) => 0,
        (None, Some(_)) => 1,
        (Some(b), Some(s)) => {
            if s > b {
                1
            } else {
                0
            }
        }
    };
    QuietExitSnap {
        big,
        tail_buy_ex: jsnum::round(tail_buy_ex * 10000.0) / 10000.0,
        end_sell,
        latch_hold,
        others_buy: jsnum::round(others_buy * 10000.0) / 10000.0,
    }
}

/// processTick step 39 quiet state machine (JS L3126–3153).
pub(crate) fn quiet_state_update(
    state: &mut TokenState,
    ts: i64,
    price_bnb: f64,
    price_reliable: bool,
    is_buy: bool,
    bnb_amount: f64,
    fp: &FactorParams,
) {
    if let Some(last) = state.last_tick_at {
        let gap = (ts - last) as f64;
        if gap >= fp.quiet_threshold_ms {
            state._quiet_span_ms = gap;
            state._quiet_surge_start_ts = Some(ts);
            state._quiet_surge_buy_bnb = 0.0;
            state._quiet_surge_sell_bnb = 0.0;
            state._quiet_exit_price_bnb = if price_reliable && price_bnb > 0.0 {
                Some(price_bnb)
            } else {
                None
            };
            let snap = snapshot_quiet_exit(state, ts, fp);
            state._quiet_exit_snap = Some(snap);
        }
    }
    if let Some(start) = state._quiet_surge_start_ts {
        if ts >= start {
            if is_buy {
                state._quiet_surge_buy_bnb += bnb_amount;
            } else {
                state._quiet_surge_sell_bnb += bnb_amount;
            }
        }
    }
}

/// processTick step 40 burst state machine (JS L3155–3174).
pub(crate) fn burst_state_update(
    state: &mut TokenState,
    ts: i64,
    is_buy: bool,
    bnb_amount: f64,
) {
    if let Some(last) = state.last_tick_at {
        let gap = (ts - last) as f64;
        if gap >= BURST_STALL_GAP_MS {
            state._burst_stall_ms = gap;
            state._burst_wave_start_ts = Some(ts);
            state._burst_wave_buy_bnb = 0.0;
            state._burst_wave_sell_bnb = 0.0;
            state._burst_wave_buy_n = 0;
        }
    }
    if let Some(start) = state._burst_wave_start_ts {
        if ts >= start {
            if is_buy {
                state._burst_wave_buy_bnb += bnb_amount;
                state._burst_wave_buy_n += 1;
            } else {
                state._burst_wave_sell_bnb += bnb_amount;
            }
        }
    }
}

pub struct QuietBurstFactors {
    pub quiet_exit_big_buyers: Option<f64>,
    pub quiet_exit_end_with_sell: Option<f64>,
    pub quiet_exit_latch_hold_pct: Option<f64>,
    pub quiet_exit_others_buy_bnb: Option<f64>,
    pub quiet_exit_tail_buy_bnb_ex: Option<f64>,
    pub quiet_exit_vs_launch_pct: Option<f64>,
    pub quiet_span_ms: f64,
    pub quiet_surge_buy_bnb: f64,
    pub quiet_surge_sec: Option<f64>,
    pub quiet_surge_sell_bnb: f64,
    pub burst_stall_ms: f64,
    pub burst_wave_buy_bnb: f64,
    pub burst_wave_buy_n: i64,
    pub burst_wave_sec: Option<f64>,
    pub burst_wave_sell_bnb: f64,
}

fn per_token_launch(state: &TokenState, ignore_launch_price_bnb: bool) -> Option<f64> {
    if ignore_launch_price_bnb {
        return resolve_launch_price_bnb(
            state.platform.as_deref(),
            state.quote_token.as_deref(),
        );
    }
    if state.launch_price_bnb > 0.0 {
        return Some(state.launch_price_bnb);
    }
    resolve_launch_price_bnb(state.platform.as_deref(), state.quote_token.as_deref())
}

pub fn quiet_exit_vs_launch_pct(
    state: &TokenState,
    ignore_launch_price_bnb: bool,
) -> Option<f64> {
    let exit_price = state._quiet_exit_price_bnb?;
    if !(exit_price > 0.0) {
        return None;
    }
    let launch = per_token_launch(state, ignore_launch_price_bnb);
    let floor = floor_launch_price_bnb(launch, Some(state._first_buy_price_bnb));
    match floor {
        Some(f) if f > 0.0 => Some(round_fixed(100.0 * (exit_price / f - 1.0), 2)),
        _ => None,
    }
}

pub fn quiet_burst_factors(
    state: &TokenState,
    now_ms: i64,
    ignore_launch_price_bnb: bool,
) -> QuietBurstFactors {
    let now = now_ms as f64;
    let (big, end_sell, latch_hold, others_buy, tail_buy_ex) = match &state._quiet_exit_snap {
        Some(s) => (
            Some(s.big as f64),
            Some(s.end_sell as f64),
            s.latch_hold,
            Some(s.others_buy),
            Some(s.tail_buy_ex),
        ),
        None => (None, None, None, None, None),
    };
    QuietBurstFactors {
        quiet_exit_big_buyers: big,
        quiet_exit_end_with_sell: end_sell,
        quiet_exit_latch_hold_pct: latch_hold,
        quiet_exit_others_buy_bnb: others_buy,
        quiet_exit_tail_buy_bnb_ex: tail_buy_ex,
        quiet_exit_vs_launch_pct: quiet_exit_vs_launch_pct(state, ignore_launch_price_bnb),
        quiet_span_ms: state._quiet_span_ms,
        quiet_surge_buy_bnb: state._quiet_surge_buy_bnb,
        quiet_surge_sec: state
            ._quiet_surge_start_ts
            .map(|s| js_max2((now - s as f64) / 1000.0, 0.0)),
        quiet_surge_sell_bnb: state._quiet_surge_sell_bnb,
        burst_stall_ms: state._burst_stall_ms,
        burst_wave_buy_bnb: state._burst_wave_buy_bnb,
        burst_wave_buy_n: state._burst_wave_buy_n,
        burst_wave_sec: state
            ._burst_wave_start_ts
            .map(|s| js_max2((now - s as f64) / 1000.0, 0.0)),
        burst_wave_sell_bnb: state._burst_wave_sell_bnb,
    }
}

