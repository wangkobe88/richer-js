//! M1-T4g EPR (`early_pullback_hold_refined`) data plane, chain keys, pending
//! heap and 5-key read points (JS L1303–1312, L7025–7225).

use crate::state::TokenState;
use crate::types::{FaTick, TimeMs};
use crate::util::{js_max_zero, js_or_zero, round_fixed};

pub const EPR_DUST_BNB: f64 = 0.001;
pub const EPR_WAVE_WINDOW_MS: f64 = 180000.0;

pub const EARLY_PULLBACK_HOLD_FACTOR_KEYS: [&str; 5] = [
    "postPeakLowAgeSec",
    "reboundFromPostPeakLowPct",
    "maxDrawdownFromPeakPct",
    "upLegNetBnb",
    "waveBuyerStillLongPct",
];

#[derive(Debug, Clone, PartialEq)]
pub struct EprChainKey {
    pub bn: Option<f64>,
    pub li: Option<f64>,
    pub ts: TimeMs,
    pub seq: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EprDequePoint {
    pub ts: TimeMs,
    pub price: f64,
    pub seq: i64,
    pub cum_buy_before: f64,
    pub cum_sell_before: f64,
    pub key: EprChainKey,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EprHeapEntry {
    pub w: String,
    pub key: EprChainKey,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EarlyPullbackHoldFactors {
    pub post_peak_low_age_sec: Option<f64>,
    pub rebound_from_post_peak_low_pct: Option<f64>,
    pub max_drawdown_from_peak_pct: Option<f64>,
    pub up_leg_net_bnb: Option<f64>,
    pub wave_buyer_still_long_pct: Option<f64>,
}

impl EarlyPullbackHoldFactors {
    pub fn empty() -> Self {
        Self {
            post_peak_low_age_sec: None,
            rebound_from_post_peak_low_pct: None,
            max_drawdown_from_peak_pct: None,
            up_leg_net_bnb: None,
            wave_buyer_still_long_pct: None,
        }
    }
}

/// JS `_eprChainKey(tick, ts, seq)` (L7025–7030).
pub fn epr_chain_key(tick: &FaTick, ts: TimeMs, seq: i64) -> EprChainKey {
    let has_chain = tick.block_number.is_some() && tick.log_index.is_some();
    EprChainKey {
        bn: if has_chain {
            tick.block_number.map(|v| v as f64)
        } else {
            None
        },
        li: if has_chain {
            tick.log_index.map(|v| v as f64)
        } else {
            None
        },
        ts,
        seq,
    }
}

/// JS `_eprKeyCmp(a, b)` (L7033–7045). Returns `a - b` numeric compare result;
/// `<= 0` means `a` is not later than `b`.
pub fn epr_key_cmp(a: Option<&EprChainKey>, b: Option<&EprChainKey>) -> f64 {
    match (a, b) {
        (None, None) => 0.0,
        (None, Some(_)) => -1.0,
        (Some(_), None) => 1.0,
        (Some(a), Some(b)) => {
            let ac = a.bn.is_some() && a.li.is_some();
            let bc = b.bn.is_some() && b.li.is_some();
            if ac && bc {
                if a.bn != b.bn {
                    return match (a.bn, b.bn) {
                        (Some(x), Some(y)) => x - y,
                        _ => f64::NAN,
                    };
                }
                if a.li != b.li {
                    return match (a.li, b.li) {
                        (Some(x), Some(y)) => x - y,
                        _ => f64::NAN,
                    };
                }
                if a.ts != b.ts {
                    return a.ts - b.ts;
                }
                return a.seq as f64 - b.seq as f64;
            }
            if a.ts != b.ts {
                return a.ts - b.ts;
            }
            a.seq as f64 - b.seq as f64
        }
    }
}

/// JS `_eprTickKey(tick)` (L7097–7105).
pub fn epr_tick_key(tick: &FaTick) -> String {
    let tx = tick.tx_hash.clone().unwrap_or_default();
    let li = match tick.log_index {
        Some(v) => v.to_string(),
        None => String::new(),
    };
    let bn = match tick.block_number {
        Some(v) => v.to_string(),
        None => String::new(),
    };
    if !tx.is_empty() {
        return format!("t|{}|{}", tx, li);
    }
    if !bn.is_empty() && !li.is_empty() {
        return format!("b|{}|{}", bn, li);
    }
    use richer_core::jsnum;
    let ts_str = match tick.timestamp {
        Some(v) => jsnum::number_to_string(v),
        None => "undefined".to_string(),
    };
    let tt = match tick.trade_type.as_ref() {
        Some(v) if jsnum::truthy(v) => jsnum::to_string_value(v),
        _ => String::new(),
    };
    let bnb = js_or_zero(tick.bnb_amount);
    let tok = js_or_zero(tick.token_amount);
    format!(
        "f|{}|{}|{}|{}|{}|{}",
        bn,
        li,
        ts_str,
        tt,
        jsnum::number_to_string(bnb),
        jsnum::number_to_string(tok)
    )
}

fn heap_push(h: &mut Vec<EprHeapEntry>, entry: EprHeapEntry) {
    h.push(entry);
    let mut i = h.len() - 1;
    while i > 0 {
        let parent = (i - 1) >> 1;
        if epr_key_cmp(Some(&h[parent].key), Some(&h[i].key)) <= 0.0 {
            break;
        }
        h.swap(parent, i);
        i = parent;
    }
}

fn heap_pop(h: &mut Vec<EprHeapEntry>) -> Option<EprHeapEntry> {
    if h.is_empty() {
        return None;
    }
    let top = h[0].clone();
    if let Some(last) = h.pop() {
        if !h.is_empty() {
            h[0] = last;
            let mut i = 0usize;
            loop {
                let l = i * 2 + 1;
                let r = l + 1;
                let mut m = i;
                if l < h.len() && epr_key_cmp(Some(&h[l].key), Some(&h[m].key)) < 0.0 {
                    m = l;
                }
                if r < h.len() && epr_key_cmp(Some(&h[r].key), Some(&h[m].key)) < 0.0 {
                    m = r;
                }
                if m == i {
                    break;
                }
                h.swap(i, m);
                i = m;
            }
        }
    }
    Some(top)
}

/// JS `_eprSyncWaveMembers(state)` (L7081–7094).
pub fn epr_sync_wave_members(state: &mut TokenState) {
    let pk = match state._epr_peak_key.clone() {
        Some(pk) => pk,
        None => return,
    };
    while !state._epr_pending_heap.is_empty()
        && epr_key_cmp(Some(&state._epr_pending_heap[0].key), Some(&pk)) <= 0.0
    {
        let top = match heap_pop(&mut state._epr_pending_heap) {
            Some(e) => e,
            None => break,
        };
        let cur = state._epr_wallet_first_buy_key.get(&top.w);
        if cur != Some(&top.key) {
            continue;
        }
        if state._epr_wave_members.contains(&top.w) {
            continue;
        }
        state._epr_wave_members.insert(top.w.clone());
        state._epr_wave_buyer_count += 1;
        let net = state
            ._epr_wallet_net
            .get(&top.w)
            .copied()
            .map(js_or_zero)
            .unwrap_or(0.0);
        if net > 0.0 {
            state._epr_wave_still_long_count += 1;
        }
    }
}

/// JS `_eprOnPriceRow(state, tick, {isBuy, bnbAmount, ts, priceBnb, newReliable})`
/// (L7114–7154). Returns assigned data-plane row seq.
#[allow(clippy::too_many_arguments)]
pub fn epr_on_price_row(
    state: &mut TokenState,
    tick: &FaTick,
    is_buy: bool,
    bnb_amount: f64,
    ts: TimeMs,
    price_bnb: f64,
    new_reliable: bool,
) -> i64 {
    let seq = state._epr_row_seq;
    state._epr_row_seq += 1;
    let cum_buy_before = state._epr_cum_buy;
    let cum_sell_before = state._epr_cum_sell;
    if is_buy {
        state._epr_cum_buy += bnb_amount;
    } else {
        state._epr_cum_sell += bnb_amount;
    }
    let cum_buy_after = state._epr_cum_buy;
    let cum_sell_after = state._epr_cum_sell;
    if !new_reliable {
        return seq;
    }
    let key = epr_chain_key(tick, ts, seq);
    {
        let dq = &mut state._epr_rel_deque;
        while matches!(dq.last(), Some(p) if p.price >= price_bnb) {
            dq.pop();
        }
        dq.push(EprDequePoint {
            ts,
            price: price_bnb,
            seq,
            cum_buy_before,
            cum_sell_before,
            key: key.clone(),
        });
        let cutoff = ts - EPR_WAVE_WINDOW_MS;
        while matches!(dq.first(), Some(p) if p.ts < cutoff) {
            dq.remove(0);
        }
    }
    let (wb_cum_buy_before, wb_cum_sell_before) = match state._epr_rel_deque.first() {
        Some(p) => (p.cum_buy_before, p.cum_sell_before),
        None => (cum_buy_before, cum_sell_before),
    };
    let up_leg = round_fixed(
        (cum_buy_after - wb_cum_buy_before) - (cum_sell_after - wb_cum_sell_before),
        4,
    );
    if !state._epr_has_peak {
        state._epr_has_peak = true;
        state._epr_peak_price = price_bnb;
        state._epr_peak_at = ts;
        state._epr_peak_seq = seq;
        state._epr_peak_key = Some(key);
        state._epr_post_peak_low = price_bnb;
        state._epr_post_peak_low_at = ts;
        state._epr_up_leg_net_bnb = Some(up_leg);
        epr_sync_wave_members(state);
    } else if price_bnb > state._epr_peak_price {
        state._epr_peak_price = price_bnb;
        state._epr_peak_at = ts;
        state._epr_peak_seq = seq;
        state._epr_peak_key = Some(key);
        state._epr_post_peak_low = price_bnb;
        state._epr_post_peak_low_at = ts;
        state._epr_up_leg_net_bnb = Some(up_leg);
        epr_sync_wave_members(state);
    } else if price_bnb < state._epr_post_peak_low {
        state._epr_post_peak_low = price_bnb;
        state._epr_post_peak_low_at = ts;
    }
    seq
}

/// JS `_eprOnWalletRow(state, tick, vars)` (L7162–7194). `epr_row_seq` is the
/// row sequence allocated by the price-segment data-plane row.
pub fn epr_on_wallet_row(
    state: &mut TokenState,
    tick: &FaTick,
    is_buy: bool,
    token_amount: f64,
    epr_row_seq: i64,
) {
    let wallet_raw = crate::util::js_truthy_str(tick.sender_address.as_ref())
        .or_else(|| crate::util::js_truthy_str(tick.trader_address.as_ref()));
    let w = match wallet_raw {
        Some(s) => s.to_lowercase(),
        None => return,
    };
    let ts = tick.timestamp.unwrap_or(f64::NAN);
    let key = epr_chain_key(tick, ts, epr_row_seq);
    let net_before = state
        ._epr_wallet_net
        .get(&w)
        .copied()
        .map(js_or_zero)
        .unwrap_or(0.0);
    let was_member = state._epr_wave_members.contains(&w);
    let was_long = was_member && net_before > 0.0;
    if is_buy {
        let fk = state._epr_wallet_first_buy_key.get(&w).cloned();
        let update = match &fk {
            None => true,
            Some(f) => epr_key_cmp(Some(&key), Some(f)) < 0.0,
        };
        if update {
            state
                ._epr_wallet_first_buy_key
                .insert(w.clone(), key.clone());
            let pk = state._epr_peak_key.clone();
            let join_now = match &pk {
                Some(pk) => epr_key_cmp(Some(&key), Some(pk)) <= 0.0,
                None => false,
            };
            if !was_member && pk.is_some() && join_now {
                state._epr_wave_members.insert(w.clone());
                state._epr_wave_buyer_count += 1;
            } else if !was_member {
                heap_push(
                    &mut state._epr_pending_heap,
                    EprHeapEntry {
                        w: w.clone(),
                        key: key.clone(),
                    },
                );
            }
        }
    }
    if token_amount > 0.0 {
        let delta = if is_buy { token_amount } else { -token_amount };
        state._epr_wallet_net.insert(w.clone(), net_before + delta);
    }
    let now_net = state
        ._epr_wallet_net
        .get(&w)
        .copied()
        .map(js_or_zero)
        .unwrap_or(0.0);
    let now_member = state._epr_wave_members.contains(&w);
    let now_long = now_member && now_net > 0.0;
    if now_long != was_long {
        state._epr_wave_still_long_count += if now_long { 1 } else { -1 };
    }
}

/// JS `_earlyPullbackHoldFactors(state, now)` (L7202–7225).
pub fn early_pullback_hold_factors(state: &TokenState, now: TimeMs) -> EarlyPullbackHoldFactors {
    let mut out = EarlyPullbackHoldFactors::empty();
    if state._epr_has_peak {
        let peak = state._epr_peak_price;
        let low = state._epr_post_peak_low;
        out.post_peak_low_age_sec = Some(round_fixed(
            js_max_zero((now - state._epr_post_peak_low_at) / 1000.0),
            2,
        ));
        out.rebound_from_post_peak_low_pct = if low > 0.0 && state._rel_price_bnb > 0.0 {
            Some(round_fixed(
                (state._rel_price_bnb / low - 1.0) * 100.0,
                2,
            ))
        } else {
            None
        };
        out.max_drawdown_from_peak_pct = if peak > 0.0 {
            Some(round_fixed((peak - low) / peak * 100.0, 2))
        } else {
            None
        };
        out.up_leg_net_bnb = state._epr_up_leg_net_bnb;
    }
    if state._epr_pending_count == 0 && state._epr_wave_buyer_count > 0 {
        out.wave_buyer_still_long_pct = Some(round_fixed(
            100.0 * (state._epr_wave_still_long_count as f64)
                / (state._epr_wave_buyer_count as f64),
            1,
        ));
    }
    out
}
