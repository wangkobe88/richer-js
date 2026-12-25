//! T4e round-trip / same-block equal-BNB pair write points (spec §6.1/§6.2).

use richer_core::jsnum::{self, to_precision, JsValue};

use crate::state::TokenState;
use crate::types::{RtAmountBucket, RtContrib, RtSell, SbEqSell};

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
    match state._rt_wallet_buy_tok.get_mut(wallet_addr) {
        Some(v) => *v = nb,
        None => {
            state._rt_wallet_buy_tok.insert(wallet_addr.to_string(), nb);
        }
    }
    match state._rt_wallet_sell_tok.get_mut(wallet_addr) {
        Some(v) => *v = ns,
        None => {
            state._rt_wallet_sell_tok.insert(wallet_addr.to_string(), ns);
        }
    }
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
            match bk.buy_min.get_mut(wallet_addr) {
                Some(v) => *v = ord,
                None => {
                    bk.buy_min.insert(wallet_addr.to_string(), ord);
                }
            }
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
            // Incremental min1/w1/min2 update for an existing wallet whose ord
            // decreased; equivalent to the full insertion-order rescan, but O(1).
            if !ord.is_finite() || !bk.min1.is_finite() {
                rt_book_refresh_min(bk);
            } else {
                let old_min1 = bk.min1;
                let old_min2 = bk.min2;
                if bk.w1.as_deref() == Some(wallet_addr) {
                    bk.min1 = ord;
                } else if ord < old_min1 {
                    bk.min2 = old_min1;
                    bk.min1 = ord;
                    bk.w1 = Some(wallet_addr.to_string());
                } else if ord == old_min1 {
                    if old_min2 > old_min1 {
                        bk.min2 = old_min1;
                    }
                } else if ord < old_min2 {
                    bk.min2 = ord;
                }
            }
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
                    crate::position::note_post_fill_rt_wave(state, tick, wallet_addr, own_ord, ord, same);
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

#[cfg(test)]
mod round5_rt_min_tests {
    use super::*;
    use crate::state::TokenState;
    use crate::types::FaTick;
    use serde_json::json;

    fn buy_tick(block: i64, log_index: i64, token_amount: f64) -> FaTick {
        FaTick::from_json(&json!({
            "token_address": "0xtok",
            "trade_type": "buy",
            "trader_address": "0xtrader",
            "sender_address": "0xtrader",
            "price_bnb": 5e-9,
            "bnb_amount": 0.1,
            "token_amount": token_amount,
            "block_number": block,
            "timestamp": 1_700_000_000_000.0 + (block as f64) * 1000.0,
            "tx_hash": "0xtx",
            "log_index": log_index,
            "platform": "flap"
        }))
    }

    fn sell_tick(block: i64, log_index: i64, token_amount: f64) -> FaTick {
        FaTick::from_json(&json!({
            "token_address": "0xtok",
            "trade_type": "sell",
            "trader_address": "0xtrader",
            "sender_address": "0xtrader",
            "price_bnb": 5e-9,
            "bnb_amount": 0.1,
            "token_amount": token_amount,
            "block_number": block,
            "timestamp": 1_700_000_000_000.0 + (block as f64) * 1000.0,
            "tx_hash": "0xtx",
            "log_index": log_index,
            "platform": "flap"
        }))
    }

    fn assert_bucket_matches_rescan(state: &TokenState, key: &str, label: &str) -> RtAmountBucket {
        let Some(bk) = state._rt_amt_book.get(key) else {
            assert!(false, "{label}: bucket missing");
            return RtAmountBucket::new();
        };
        let mut rescan = bk.clone();
        rt_book_refresh_min(&mut rescan);
        assert_eq!(bk.min1.to_bits(), rescan.min1.to_bits(), "{label}: min1");
        assert_eq!(bk.min2.to_bits(), rescan.min2.to_bits(), "{label}: min2");
        let stored_c = rt_book_contribution(bk);
        assert_eq!(bk.c, stored_c, "{label}: stored contribution stale");
        assert_eq!(
            rt_book_contribution(&rescan),
            stored_c,
            "{label}: rescan contribution differs"
        );
        bk.clone()
    }

    /// QA round4 N4: committed regression for the out-of-order existing-wallet
    /// branch (`ord < old_min1`), which previously survived mutation because
    /// t4e_units/fixtures never exercised it.
    #[test]
    fn incremental_min_matches_rescan_when_existing_wallet_decreases_below_min1() {
        let mut state = TokenState::new("0xtok".to_string(), 1_700_000_000_000.0);
        let token_amount = 1000.0;
        let key = rt_amount_key(token_amount);
        // A@5, B@4, A@3: the third buy decreases an existing wallet below min1
        // (and below min2), exercising the incremental min1/min2/w1 update.
        round_trip_note_tick(&mut state, "A", true, token_amount, Some(1), &buy_tick(1, 5, token_amount));
        assert_bucket_matches_rescan(&state, &key, "after A@5");
        round_trip_note_tick(&mut state, "B", true, token_amount, Some(1), &buy_tick(1, 4, token_amount));
        assert_bucket_matches_rescan(&state, &key, "after B@4");
        round_trip_note_tick(&mut state, "A", true, token_amount, Some(1), &buy_tick(1, 3, token_amount));
        let bk = assert_bucket_matches_rescan(&state, &key, "after A@3");
        let ord_a: f64 = 1e7 + 3.0;
        let ord_b: f64 = 1e7 + 4.0;
        assert_eq!(bk.min1.to_bits(), ord_a.to_bits(), "min1 must move to A@3");
        assert_eq!(bk.min2.to_bits(), ord_b.to_bits(), "min2 must be old min1 B@4");
        assert_eq!(bk.w1.as_deref(), Some("A"));
        assert_eq!(
            bk.buy_min.get("A").copied().map(f64::to_bits),
            Some(ord_a.to_bits())
        );

        // Continue with sells and more out-of-order decreases; both the stored
        // counters and the rescan contribution must match at every step.
        // Sell at block 2 log 10 (ord 2e7+10): A (own ord 3) and B (other min2=4)
        // both precede -> same/cross/exact increment as rescan predicts.
        round_trip_note_tick(&mut state, "A", false, token_amount, Some(2), &sell_tick(2, 10, token_amount));
        assert_bucket_matches_rescan(&state, &key, "after sell A@2:10");
        // B decreases to 2 (below min1=1e7+3) -> B becomes w1.
        round_trip_note_tick(&mut state, "B", true, token_amount, Some(1), &buy_tick(1, 2, token_amount));
        let bk = assert_bucket_matches_rescan(&state, &key, "after B@2");
        assert_eq!(bk.min1.to_bits(), (1e7_f64 + 2.0).to_bits());
        assert_eq!(bk.min2.to_bits(), ord_a.to_bits());
        assert_eq!(bk.w1.as_deref(), Some("B"));
        // A decreases again to 2 (tie with B) -> min1 stays, min2 stays, w1 may
        // differ on ties; min1/min2 and contribution must still match rescan.
        round_trip_note_tick(&mut state, "A", true, token_amount, Some(1), &buy_tick(1, 2, token_amount));
        assert_bucket_matches_rescan(&state, &key, "after A@2 tie");
        // C appears at 1.5e7 (smaller than all) then sell C.
        round_trip_note_tick(&mut state, "C", true, token_amount, Some(1), &buy_tick(1, 1, token_amount));
        assert_bucket_matches_rescan(&state, &key, "after C@1");
        for (bn, li) in [(3, 1), (3, 2), (4, 0)] {
            round_trip_note_tick(
                &mut state,
                if li % 2 == 0 { "B" } else { "A" },
                false,
                token_amount,
                Some(bn),
                &sell_tick(bn, li, token_amount),
            );
            assert_bucket_matches_rescan(&state, &key, &format!("after sell b{bn} l{li}"));
        }
        let bk = assert_bucket_matches_rescan(&state, &key, "final");
        assert_eq!(bk.c, rt_book_contribution(&bk));
        assert_eq!(state._rt_total_sells, 4);
    }
}
