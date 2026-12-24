//! T4e round-trip / same-block equal-BNB pair write points (spec §6.1/§6.2).

use indexmap::IndexMap;
use richer_core::jsnum::{self, to_precision, JsValue};
use serde_json::{Map, Value};

use crate::state::TokenState;
use crate::types::{PositionSeed, RtAmountBucket, RtContrib, RtSell, SbEqSell};
use crate::util::{decode_map_entries, value_strict_number_opt};

pub const RT_WALLET_MATCH_REL_TOL: f64 = 1e-9;
pub const RT_AMOUNT_KEY_PRECISION: i32 = 10;
pub const SB_EQ_BNB_PAIR_BAND_LN: f64 = 1e-6;
pub const SB_EQ_BNB_PAIR_KEEP_BLOCKS: i64 = 16;
pub const POST_FILL_RT_WAVE_WINDOW_MS: f64 = 10000.0;

/// JS `rtApproxEq(a, b)`.
pub fn rt_approx_eq(a: f64, b: f64) -> bool {
    a > 0.0
        && b > 0.0
        && jsnum::abs(a - b)
            <= crate::util::js_max2(a, b) * RT_WALLET_MATCH_REL_TOL
}

/// JS `rtAmountKey(tokenAmount)` = `tokenAmount.toPrecision(10)`.
pub fn rt_amount_key(token_amount: f64) -> String {
    let p = JsValue::Number(RT_AMOUNT_KEY_PRECISION as f64);
    match to_precision(token_amount, Some(&p)) {
        Ok(s) => s,
        Err(_) => jsnum::number_to_string(token_amount),
    }
}

/// `_rtBookRefreshMin(bk)`: rescan buyMin insertion order for min1/w1/min2.
pub fn rt_book_refresh_min(bk: &mut RtAmountBucket) {
    let mut min1 = f64::INFINITY;
    let mut w1: Option<String> = None;
    let mut min2 = f64::INFINITY;
    for (w, ord) in bk.buy_min.iter() {
        if *ord < min1 {
            min2 = min1;
            min1 = *ord;
            w1 = Some(w.clone());
        } else if *ord < min2 {
            min2 = *ord;
        }
    }
    bk.min1 = min1;
    bk.min2 = min2;
    bk.w1 = w1;
}

/// `rtBookContribution(bk)`.
pub fn rt_book_contribution(bk: &RtAmountBucket) -> RtContrib {
    if bk.buy_min.is_empty() || bk.sells.is_empty() {
        return RtContrib {
            same: 0,
            cross: 0,
            exact: 0,
        };
    }
    let mut min1 = f64::INFINITY;
    let mut w1: Option<&str> = None;
    let mut min2 = f64::INFINITY;
    for (w, ord) in bk.buy_min.iter() {
        if *ord < min1 {
            min2 = min1;
            min1 = *ord;
            w1 = Some(w.as_str());
        } else if *ord < min2 {
            min2 = *ord;
        }
    }
    let mut same = 0i64;
    let mut cross = 0i64;
    let mut exact = 0i64;
    for sl in bk.sells.iter() {
        let own = match bk.buy_min.get(&sl.w) {
            Some(ord) => *ord < sl.ord,
            None => false,
        };
        let other_ord = if w1 != Some(sl.w.as_str()) {
            min1
        } else {
            min2
        };
        let oth = other_ord < sl.ord;
        if own {
            same += 1;
        }
        if oth {
            cross += 1;
        }
        if own || oth {
            exact += 1;
        }
    }
    RtContrib { same, cross, exact }
}

fn get_wave_groups(pos: &PositionSeed) -> Option<IndexMap<String, i64>> {
    let v = pos.fields.get("_pwRtWaveGroups")?;
    if !crate::util::value_truthy(v) {
        return None;
    }
    let mut out = IndexMap::new();
    if let Some(entries) = decode_map_entries(v) {
        for (k, val) in entries {
            let key = match k {
                Value::String(s) => s,
                other => jsnum::to_string_value(&jsnum::decode_value(&other)),
            };
            let n = value_strict_number_opt(Some(&val)).unwrap_or(0.0) as i64;
            out.insert(key, n);
        }
    }
    Some(out)
}

fn encode_wave_groups(groups: &IndexMap<String, i64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            groups
                .iter()
                .map(|(k, v)| {
                    Value::Array(vec![
                        Value::String(k.clone()),
                        jsnum::encode_number(*v as f64),
                    ])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

/// T4f `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` reference.
/// Mutates only `_pwRtWaveGroups` / `_pwRtWaveMax` on each position; preserves all
/// other patched fields (including the inert sentinel 4 keys) verbatim.
pub fn note_post_fill_rt_wave(
    state: &mut TokenState,
    tick: &crate::types::FaTick,
    wallet_addr: &str,
    own_ord: f64,
    ord: f64,
    same: i64,
) {
    if !(same > 0) || state._positions.is_empty() {
        return;
    }
    if !(own_ord >= 1e7 && ord >= 1e7) {
        return;
    }
    let ev_ts = match tick.vt.filter(|x| x.is_finite()) {
        Some(v) => Some(v),
        None => tick.timestamp.filter(|x| x.is_finite()),
    };
    let ev_ts = match ev_ts {
        Some(v) => v,
        None => return,
    };
    let wk = format!(
        "{}|{}",
        jsnum::number_to_string(jsnum::floor(own_ord / 1e7)),
        jsnum::number_to_string(jsnum::floor(ord / 1e7))
    );
    let _ = wallet_addr;
    for pos in state._positions.values_mut() {
        let mut groups = match get_wave_groups(pos) {
            Some(g) => g,
            None => continue,
        };
        let buy_time = match pos.buy_time {
            Some(v) => v,
            None => continue,
        };
        let elapsed = ev_ts - buy_time;
        if !(elapsed >= 0.0 && elapsed <= POST_FILL_RT_WAVE_WINDOW_MS) {
            continue;
        }
        let wc = groups.get(&wk).copied().unwrap_or(0) + 1;
        groups.insert(wk.clone(), wc);
        let prev_max = match pos.fields.get("_pwRtWaveMax") {
            Some(v) => {
                let x = value_strict_number_opt(Some(v)).unwrap_or(0.0);
                if x != 0.0 && !x.is_nan() {
                    x as i64
                } else {
                    0
                }
            }
            None => 0,
        };
        let new_max = if wc > prev_max { wc } else { prev_max };
        pos.fields
            .insert("_pwRtWaveGroups".to_string(), encode_wave_groups(&groups));
        pos.fields.insert(
            "_pwRtWaveMax".to_string(),
            jsnum::encode_number(new_max as f64),
        );
    }
}

/// JS `_roundTripNoteTick(state, walletAddr, isBuy, tokenAmount, blockNumber, tick)`.
pub fn round_trip_note_tick(
    state: &mut TokenState,
    wallet_addr: &str,
    is_buy: bool,
    token_amount: f64,
    block_number: Option<i64>,
    tick: &crate::types::FaTick,
) {
    // ① wallet-level exact round trip
    let prev_b = state
        ._rt_wallet_buy_tok
        .get(wallet_addr)
        .copied()
        .map(crate::util::js_or_zero)
        .unwrap_or(0.0);
    let prev_s = state
        ._rt_wallet_sell_tok
        .get(wallet_addr)
        .copied()
        .map(crate::util::js_or_zero)
        .unwrap_or(0.0);
    let was_exact = rt_approx_eq(prev_b, prev_s);
    let nb = if is_buy { prev_b + token_amount } else { prev_b };
    let ns = if is_buy { prev_s } else { prev_s + token_amount };
    state
        ._rt_wallet_buy_tok
        .insert(wallet_addr.to_string(), nb);
    state
        ._rt_wallet_sell_tok
        .insert(wallet_addr.to_string(), ns);
    let is_exact = rt_approx_eq(nb, ns);
    if was_exact != is_exact {
        state._rt_wallet_exact_count += if is_exact { 1 } else { -1 };
    }

    // ② tick-level amount bucket
    let key = rt_amount_key(token_amount);
    if !state._rt_amt_book.contains_key(&key) {
        state._rt_amt_book.insert(key.clone(), RtAmountBucket::new());
    }
    let ord = match block_number {
        Some(bn) => {
            (bn as f64) * 1e7 + tick.log_index.map(|li| li as f64).unwrap_or(0.0)
        }
        None => {
            let cur = match state._rt_arrival_seq {
                Some(Some(v)) if v != 0 => v,
                _ => 0,
            };
            let next = cur + 1;
            state._rt_arrival_seq = Some(Some(next));
            next as f64
        }
    };
    if is_buy {
        let (prev_ord, sells_may_change) = {
            let bk = match state._rt_amt_book.get_mut(&key) {
                Some(b) => b,
                None => return,
            };
            let prev_ord = bk.buy_min.get(wallet_addr).copied();
            if prev_ord.map_or(false, |po| !(ord < po)) {
                return;
            }
            let sells_may_change = !bk.sells.is_empty() && ord <= bk.max_sell_ord;
            bk.buy_min.insert(wallet_addr.to_string(), ord);
            (prev_ord, sells_may_change)
        };
        if sells_may_change {
            let (c, old_exact, old_cross) = {
                let bk = match state._rt_amt_book.get(&key) {
                    Some(b) => b,
                    None => return,
                };
                (rt_book_contribution(bk), bk.c.exact, bk.c.cross)
            };
            if c.exact != old_exact {
                state._rt_exact_sell_count += c.exact - old_exact;
            }
            if c.cross != old_cross {
                state._rt_cross_exact_sell_count += c.cross - old_cross;
            }
            if let Some(bk) = state._rt_amt_book.get_mut(&key) {
                bk.c = c;
                rt_book_refresh_min(bk);
            }
        } else if prev_ord.is_none() {
            if let Some(bk) = state._rt_amt_book.get_mut(&key) {
                if ord < bk.min1 {
                    bk.min2 = bk.min1;
                    bk.min1 = ord;
                    bk.w1 = Some(wallet_addr.to_string());
                } else if ord < bk.min2 {
                    bk.min2 = ord;
                }
            }
        } else if let Some(bk) = state._rt_amt_book.get_mut(&key) {
            rt_book_refresh_min(bk);
        }
    } else {
        let (same, cross, exact, own_ord_wave) = {
            let bk = match state._rt_amt_book.get_mut(&key) {
                Some(b) => b,
                None => return,
            };
            bk.sells.push(RtSell {
                w: wallet_addr.to_string(),
                ord,
            });
            state._rt_total_sells += 1;
            if ord > bk.max_sell_ord {
                bk.max_sell_ord = ord;
            }
            let mut same = 0i64;
            let mut cross = 0i64;
            let mut exact = 0i64;
            if !bk.buy_min.is_empty() {
                let own_ord = bk.buy_min.get(wallet_addr).copied();
                let own = own_ord.map_or(false, |o| o < ord);
                let other_ord = if bk.w1.as_deref() != Some(wallet_addr) {
                    bk.min1
                } else {
                    bk.min2
                };
                let oth = other_ord < ord;
                if own {
                    same += 1;
                }
                if oth {
                    cross += 1;
                }
                if own || oth {
                    exact += 1;
                }
            }
            bk.c.same += same;
            bk.c.cross += cross;
            bk.c.exact += exact;
            (same, cross, exact, bk.buy_min.get(wallet_addr).copied())
        };
        if cross != 0 {
            state._rt_cross_exact_sell_count += cross;
        }
        if exact != 0 {
            state._rt_exact_sell_count += exact;
        }
        let _ = exact;
        if same > 0 && !state._positions.is_empty() {
            if let Some(own_ord) = own_ord_wave {
                if own_ord >= 1e7 && ord >= 1e7 {
                    note_post_fill_rt_wave(state, tick, wallet_addr, own_ord, ord, same);
                }
            }
        }
    }
}

/// JS `_noteSameBlockEqBnbPair(state, tick, isBuy, bnbAmount, blockNumber)`.
pub fn note_same_block_eq_bnb_pair(
    state: &mut TokenState,
    tick: &crate::types::FaTick,
    is_buy: bool,
    bnb_amount: f64,
    block_number: Option<i64>,
) {
    let bn = match block_number {
        Some(b) => b,
        None => return,
    };
    if !(bnb_amount > 0.0) {
        return;
    }
    let li = match tick.log_index {
        Some(x) => x as f64,
        None => {
            let cur = if state._sb_eq_bnb_arrival_seq != 0 {
                state._sb_eq_bnb_arrival_seq
            } else {
                0
            };
            let next = cur + 1;
            state._sb_eq_bnb_arrival_seq = next;
            1e12 + next as f64
        }
    };
    let is_new = !state._sb_eq_bnb_block_sells.contains_key(&bn);
    if is_new {
        state._sb_eq_bnb_block_sells.insert(bn, Vec::new());
        if (state._sb_eq_bnb_block_sells.len() as i64) > SB_EQ_BNB_PAIR_KEEP_BLOCKS {
            let min_keep = bn - SB_EQ_BNB_PAIR_KEEP_BLOCKS;
            let keys: Vec<i64> = state._sb_eq_bnb_block_sells.keys().cloned().collect();
            for k in keys {
                if k < min_keep {
                    state._sb_eq_bnb_block_sells.shift_remove(&k);
                }
            }
        }
    }
    if is_buy {
        let arr = match state._sb_eq_bnb_block_sells.get_mut(&bn) {
            Some(a) => a,
            None => return,
        };
        let mut best: Option<usize> = None;
        for (i, s) in arr.iter().enumerate() {
            if s.used {
                continue;
            }
            if !(s.li < li) {
                continue;
            }
            let band = jsnum::abs(jsnum::log(bnb_amount / s.bnb));
            if band > SB_EQ_BNB_PAIR_BAND_LN {
                continue;
            }
            match best {
                None => best = Some(i),
                Some(bi) => {
                    if s.li < arr[bi].li {
                        best = Some(i);
                    }
                }
            }
        }
        if let Some(bi) = best {
            arr[bi].used = true;
            let cur = state._sb_eq_bnb_pair_count;
            state._sb_eq_bnb_pair_count = cur + 1;
        }
        return;
    }
    state._sb_eq_bnb_sell_count += 1;
    if let Some(arr) = state._sb_eq_bnb_block_sells.get_mut(&bn) {
        arr.push(SbEqSell {
            li,
            bnb: bnb_amount,
            used: false,
        });
    }
}
