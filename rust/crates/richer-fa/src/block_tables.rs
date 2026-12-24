//! T4e block tables and bundle write points (spec §6.3–§6.6, §6.10, §6.12 call).

use std::cell::RefCell;
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{self, JsValue};
use richer_core::fa_shared_constants::has_aggregator_router_raw;

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::{
    BlockBuyAgg, BundleBlockEntry, BuyBlockEntry, PendingBundleBlock, TimeMs,
};
use crate::util::js_or_zero;

pub const BUNDLE_PUMP_MIN_TOTAL_BNB: f64 = 0.2;
pub const BUNDLE_PUMP_BLOCK_KEEP: usize = 256;
pub const BUNDLE_PUMP_CLUSTER_TS_KEEP: usize = 64;
pub const EQUAL_BUNDLE_WALLET_DUST_BNB: f64 = 0.01;
pub const BUY_BLOCK_WIN_N: usize = 32;
pub const SMALL_BUNDLE_BLOCK_MIN_WALLETS: usize = 5;
pub const SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB: f64 = 0.2;
pub const BUNDLE4_WALLET_MIN: usize = 4;

// ── price-segment block writes ──

/// Price-segment `_blockLiqMap` write point (JS L2644–2647).
pub(crate) fn block_liq_add(state: &mut TokenState, block_number: Option<i64>, bnb_amount: f64) {
    if let Some(bn) = block_number {
        if bnb_amount > 0.0 {
            let map = state._block_liq_map.get_or_insert_with(IndexMap::new);
            let e = map.entry(bn).or_insert(0.0);
            *e += bnb_amount;
        }
    }
}

/// Price-segment `_blockFirstTsAll` / `_blockTickCountAll` (JS L2653–2658).
pub(crate) fn block_first_ts_and_count(state: &mut TokenState, block_number: Option<i64>, ts: TimeMs) {
    if let Some(bn) = block_number {
        let prev = state._block_first_ts_all.get(&bn).copied();
        if prev.map_or(true, |p| ts < p) {
            state._block_first_ts_all.insert(bn, ts);
        }
        let e = state._block_tick_count_all.entry(bn).or_insert(0);
        *e += 1;
    }
}

/// Price-segment `_bundleTrackBlock(state, bn, ts)` (JS L3402–3414).
pub(crate) fn bundle_track_block(
    state: &mut TokenState,
    bn: i64,
    ts: TimeMs,
    fp: &FactorParams,
) {
    if state._bundle_blocks.is_none() {
        state._bundle_blocks = Some(IndexMap::new());
    }
    {
        let blocks = match state._bundle_blocks.as_mut() {
            Some(b) => b,
            None => return,
        };
        if !blocks.contains_key(&bn) {
            blocks.insert(
                bn,
                BundleBlockEntry {
                    first_ts: ts,
                    wallets: IndexSet::new(),
                    total: 0.0,
                    counted: false,
                },
            );
        }
    }
    let advance = state
        ._bundle_max_buy_block
        .map_or(true, |max| bn > max);
    if advance {
        let prev = state._bundle_max_buy_block;
        state._bundle_max_buy_block = Some(bn);
        if let Some(p) = prev {
            bundle_eval_block(state, p, fp);
        }
    }
    let excess = state
        ._bundle_blocks
        .as_ref()
        .map(|b| b.len().saturating_sub(BUNDLE_PUMP_BLOCK_KEEP))
        .unwrap_or(0);
    for _ in 0..excess {
        let min_k = state
            ._bundle_blocks
            .as_ref()
            .and_then(|b| b.keys().copied().min());
        match min_k {
            Some(k) => {
                if let Some(blocks) = state._bundle_blocks.as_mut() {
                    blocks.shift_remove(&k);
                }
            }
            None => break,
        }
    }
}

/// `_bundleEvalBlock(state, bn, e)` (JS L3426–3447).
pub(crate) fn bundle_eval_block(state: &mut TokenState, bn: i64, fp: &FactorParams) {
    let (counted, first_ts, wallets_len, total) = match state
        ._bundle_blocks
        .as_ref()
        .and_then(|b| b.get(&bn))
    {
        Some(e) => (e.counted, e.first_ts, e.wallets.len(), e.total),
        None => return,
    };
    if counted {
        return;
    }
    match state._bundle_max_buy_block {
        None => return,
        Some(max) if bn >= max => return,
        _ => {}
    }
    let since = match state._bundle_counting_since {
        Some(s) => s,
        None => return,
    };
    if first_ts < since {
        return;
    }
    if (wallets_len as f64) < fp.bundle_pump_min_wallets || total < BUNDLE_PUMP_MIN_TOTAL_BNB {
        return;
    }
    if let Some(blocks) = state._bundle_blocks.as_mut() {
        if let Some(e) = blocks.get_mut(&bn) {
            e.counted = true;
        }
    }
    state._entry_bundle_buy_clusters = state._entry_bundle_buy_clusters + 1;
    if state._bundle_cluster_ts.is_none() {
        state._bundle_cluster_ts = Some(serde_json::Value::Array(Vec::new()));
    }
    if let Some(serde_json::Value::Array(arr)) = state._bundle_cluster_ts.as_mut() {
        let mut i = arr.len();
        while i > 0 && crate::util::value_to_number(&arr[i - 1]) > first_ts {
            i -= 1;
        }
        arr.insert(i, jsnum::encode_number(first_ts));
        if i >= 1 {
            let gap = jsnum::abs(crate::util::value_to_number(&arr[i - 1]) - first_ts) / 1000.0;
            if state
                ._entry_bundle_pair_min_gap_sec
                .map_or(true, |m| gap < m)
            {
                state._entry_bundle_pair_min_gap_sec = Some(gap);
            }
        }
        if i + 1 < arr.len() {
            let gap = jsnum::abs(crate::util::value_to_number(&arr[i + 1]) - first_ts) / 1000.0;
            if state
                ._entry_bundle_pair_min_gap_sec
                .map_or(true, |m| gap < m)
            {
                state._entry_bundle_pair_min_gap_sec = Some(gap);
            }
        }
        if arr.len() > BUNDLE_PUMP_CLUSTER_TS_KEEP {
            arr.remove(0);
        }
    }
}

/// Wallet-segment `_bundleBlocks` write + eval (step 6). Returns Err if block
/// table has no entry for this block (two-stage contract broken).
pub(crate) fn bundle_wallet_write(
    state: &mut TokenState,
    token_address: &str,
    bn: Option<i64>,
    is_buy: bool,
    wallet_addr: Option<&str>,
    bnb_amount: f64,
    fp: &FactorParams,
) -> Result<(), crate::types::FaError> {
    if !is_buy {
        return Ok(());
    }
    let bn = match bn {
        Some(b) => b,
        None => return Ok(()),
    };
    let exists = state
        ._bundle_blocks
        .as_ref()
        .map_or(false, |b| b.contains_key(&bn));
    if !exists {
        return Err(crate::types::FaError::BundleBlockMissing {
            token: token_address.to_string(),
            block: bn,
        });
    }
    if let Some(blocks) = state._bundle_blocks.as_mut() {
        if let Some(e) = blocks.get_mut(&bn) {
            if let Some(w) = wallet_addr {
                e.wallets.insert(w.to_string());
            }
            e.total += bnb_amount;
        }
    }
    bundle_eval_block(state, bn, fp);
    Ok(())
}

// ── wallet-segment block buy tables ──

/// JS L4145–4247 block-buy tables inside `if (isBuy && blockNumber !== null)`.
pub(crate) fn apply_block_buy_tables(
    state: &mut TokenState,
    bn: i64,
    wallet_addr: Option<&str>,
    token_amount: f64,
    bnb_amount: f64,
    ts: TimeMs,
) {
    let existed = state._block_buy_agg.contains_key(&bn);
    if existed {
        let agg = match state._block_buy_agg.get_mut(&bn) {
            Some(a) => a,
            None => return,
        };
        agg.b += token_amount;
        agg.bnb_b = js_or_zero(agg.bnb_b) + bnb_amount;
        if let Some(w) = wallet_addr {
            agg.wallets.borrow_mut().insert(w.to_string());
        }
    } else {
        let mut set = IndexSet::new();
        if let Some(w) = wallet_addr {
            set.insert(w.to_string());
        }
        state._block_buy_agg.insert(
            bn,
            BlockBuyAgg {
                t: ts,
                b: token_amount,
                bnb_b: bnb_amount,
                wallets: Rc::new(RefCell::new(set)),
            },
        );
    }
    let e_bnb = state._block_buy_bnb_all.entry(bn).or_insert(0.0);
    *e_bnb = js_or_zero(*e_bnb) + bnb_amount;

    // Max token block + shared wallet set reference.
    let (cur_b, cur_bnb_b, cur_wallets) = match state._block_buy_agg.get(&bn) {
        Some(a) => (a.b, a.bnb_b, Rc::clone(&a.wallets)),
        None => return,
    };
    if cur_b > state._max_block_buy_tokens {
        state._max_block_buy_tokens = cur_b;
        state._max_block_buy_blk = Some(bn);
        state._max_buy_block_wallets = Some(cur_wallets);
    }

    // BNB top1/top2 (block-dedup branch chain).
    if state._max_block_buy_bnb_blk == Some(bn) {
        state._max_block_buy_bnb = cur_bnb_b;
    } else if cur_bnb_b > state._max_block_buy_bnb {
        state._second_block_buy_bnb = state._max_block_buy_bnb;
        state._second_block_buy_blk = state._max_block_buy_bnb_blk;
        state._max_block_buy_bnb = cur_bnb_b;
        state._max_block_buy_bnb_blk = Some(bn);
    } else if state._second_block_buy_blk == Some(bn) {
        state._second_block_buy_bnb = cur_bnb_b;
    } else if cur_bnb_b > state._second_block_buy_bnb {
        state._second_block_buy_bnb = cur_bnb_b;
        state._second_block_buy_blk = Some(bn);
    }

    if let Some(w) = wallet_addr {
        // _blockBuyWalletsAll + _multiWalletBlockBuyers
        {
            let bw = state
                ._block_buy_wallets_all
                .entry(bn)
                .or_insert_with(IndexSet::new);
            let before = bw.len();
            bw.insert(w.to_string());
            if bw.len() >= BUNDLE4_WALLET_MIN {
                if before < BUNDLE4_WALLET_MIN {
                    let existing: Vec<String> = bw.iter().cloned().collect();
                    for mw in existing {
                        state._multi_wallet_block_buyers.insert(mw);
                    }
                } else {
                    state._multi_wallet_block_buyers.insert(w.to_string());
                }
            }
        }
        // _blockBuyWalletBnbAll + _trackSmallBundle5Block
        let was_in_block;
        let snapshot;
        {
            let bwb = state
                ._block_buy_wallet_bnb_all
                .entry(bn)
                .or_insert_with(IndexMap::new);
            was_in_block = bwb.contains_key(w);
            let prev = bwb.get(w).copied().map(js_or_zero).unwrap_or(0.0);
            bwb.insert(w.to_string(), prev + bnb_amount);
            snapshot = bwb.clone();
        }
        track_small_bundle5_block(state, bn, &snapshot, w, was_in_block);
    }
}

/// JS `_trackSmallBundle5Block` (L3649–3674).
pub(crate) fn track_small_bundle5_block(
    state: &mut TokenState,
    block_number: i64,
    wallet_bnb_map: &IndexMap<String, f64>,
    wallet_addr: &str,
    was_in_block: bool,
) {
    if state._small_bundle5_block_qualified.is_none() {
        state._small_bundle5_block_qualified = Some(IndexSet::new());
    }
    if state._small_bundle5_wallet_block_count.is_none() {
        state._small_bundle5_wallet_block_count = Some(IndexMap::new());
    }
    let was_q = state
        ._small_bundle5_block_qualified
        .as_ref()
        .map_or(false, |s| s.contains(&block_number));
    let mut total = 0.0f64;
    for v in wallet_bnb_map.values() {
        total += *v;
    }
    let len = wallet_bnb_map.len();
    let now_q = len >= SMALL_BUNDLE_BLOCK_MIN_WALLETS
        && (total / len as f64) < SMALL_BUNDLE_BLOCK_MAX_PER_WALLET_AVG_BNB;
    let inc = |state: &mut TokenState, w: &str| {
        if let Some(counts) = state._small_bundle5_wallet_block_count.as_mut() {
            let cur = counts.get(w).copied().map(|x| if x != 0 { x } else { 0 }).unwrap_or(0);
            counts.insert(w.to_string(), cur + 1);
        }
    };
    let dec = |state: &mut TokenState, w: &str| {
        if let Some(counts) = state._small_bundle5_wallet_block_count.as_mut() {
            let cur = counts.get(w).copied().map(|x| if x != 0 { x } else { 0 }).unwrap_or(0);
            let n = cur - 1;
            if n > 0 {
                counts.insert(w.to_string(), n);
            } else {
                counts.shift_remove(w);
            }
        }
    };
    if was_q && !now_q {
        for w in wallet_bnb_map.keys() {
            dec(state, w);
        }
        if let Some(q) = state._small_bundle5_block_qualified.as_mut() {
            q.shift_remove(&block_number);
        }
    } else if !was_q && now_q {
        for w in wallet_bnb_map.keys() {
            inc(state, w);
        }
        if let Some(q) = state._small_bundle5_block_qualified.as_mut() {
            q.insert(block_number);
        }
    } else if was_q && now_q && !was_in_block {
        inc(state, wallet_addr);
    }
}

// ── _buyBlockTrack family (JS L3283–3391) ──

#[derive(Debug, Clone, Copy)]
struct BuyBlockContrib {
    n: i64,
    bnb: f64,
    bundle: bool,
    two: bool,
}

fn buy_block_contrib(e: &BuyBlockEntry) -> BuyBlockContrib {
    BuyBlockContrib {
        n: 1,
        bnb: e.bnb,
        bundle: e.wallets.len() >= 3 || e.large,
        two: e.wallets.len() >= 2,
    }
}

fn buy_block_apply(state: &mut TokenState, after: BuyBlockContrib, before: Option<BuyBlockContrib>) {
    let bn = before.map(|b| b.n).unwrap_or(0);
    let bb = before.map(|b| if b.bundle { 1 } else { 0 }).unwrap_or(0);
    let bb_bnb = before.map(|b| b.bnb).unwrap_or(0.0);
    let btwo = before.map(|b| if b.two { b.bnb } else { 0.0 }).unwrap_or(0.0);
    state._buy_block_count += after.n - bn;
    state._bundle_block_count += (if after.bundle { 1 } else { 0 }) - bb;
    state._total_buy_block_bnb += after.bnb - bb_bnb;
    state._bundle2_wallet_bnb += (if after.two { after.bnb } else { 0.0 }) - btwo;
}

fn register_closed_buy_block(state: &mut TokenState, bn: i64) {
    if state._buy_block_win_ring.is_none() {
        state._buy_block_win_ring = Some(Vec::new());
    }
    let ring = match state._buy_block_win_ring.as_mut() {
        Some(r) => r,
        None => return,
    };
    if ring.contains(&bn) {
        return;
    }
    if ring.len() >= BUY_BLOCK_WIN_N && bn <= ring[0] {
        return;
    }
    ring.push(bn);
    ring.sort();
    while ring.len() > BUY_BLOCK_WIN_N {
        ring.remove(0);
    }
}

fn buy_block_judge(state: &mut TokenState, bn: i64) {
    let (judged, c) = match state
        ._buy_blocks
        .as_ref()
        .and_then(|m| m.get(&bn))
    {
        None => return,
        Some(e) => {
            if e.judged {
                return;
            }
            (false, buy_block_contrib(e))
        }
    };
    let _ = judged;
    if let Some(blocks) = state._buy_blocks.as_mut() {
        if let Some(e) = blocks.get_mut(&bn) {
            e.judged = true;
            e.bundle = c.bundle;
            e.two = c.two;
        }
    }
    buy_block_apply(state, c, None);
    register_closed_buy_block(state, bn);
}

/// JS `_buyBlockTrack(state, bn, walletAddr, bnbAmount)`.
pub(crate) fn buy_block_track(
    state: &mut TokenState,
    bn: i64,
    wallet_addr: &str,
    bnb_amount: f64,
) {
    if state._buy_blocks.is_none() {
        state._buy_blocks = Some(IndexMap::new());
        state._buy_max_block = None;
        state._buy_block_win_ring = Some(Vec::new());
    }
    let new_max = state._buy_max_block.map_or(true, |max| bn > max);
    if new_max {
        let prev = state._buy_max_block;
        state._buy_max_block = Some(bn);
        if let Some(p) = prev {
            buy_block_judge(state, p);
        }
    }
    let (before, judged, bnb, large) = {
        let blocks = match state._buy_blocks.as_mut() {
            Some(m) => m,
            None => return,
        };
        let e = blocks.entry(bn).or_insert_with(BuyBlockEntry::default);
        let before = if e.judged {
            Some(buy_block_contrib(e))
        } else {
            None
        };
        e.bnb += bnb_amount;
        e.wallets.insert(wallet_addr.to_string());
        if bnb_amount >= 0.3 {
            e.large = true;
        }
        (before, e.judged, e.bnb, e.large)
    };
    let _ = (bnb, large);
    let max_b = state._buy_max_block.unwrap_or(bn);
    if bn < max_b {
        if !judged {
            let c;
            {
                let blocks = match state._buy_blocks.as_mut() {
                    Some(m) => m,
                    None => return,
                };
                let e = match blocks.get_mut(&bn) {
                    Some(e) => e,
                    None => return,
                };
                e.judged = true;
                c = buy_block_contrib(e);
                e.bundle = c.bundle;
                e.two = c.two;
            }
            buy_block_apply(state, c, None);
            register_closed_buy_block(state, bn);
        } else {
            let after;
            {
                let blocks = match state._buy_blocks.as_mut() {
                    Some(m) => m,
                    None => return,
                };
                let e = match blocks.get_mut(&bn) {
                    Some(e) => e,
                    None => return,
                };
                after = buy_block_contrib(e);
                e.bundle = after.bundle;
                e.two = after.two;
            }
            buy_block_apply(state, after, before);
        }
    }
}

// ── equal bundle window ──

fn settle_equal_bundle_block(state: &mut TokenState, pb: &PendingBundleBlock) {
    let mut mx = 0usize;
    for s in pb.buckets.values() {
        if s.len() > mx {
            mx = s.len();
        }
    }
    if mx as i64 > state._max_equal_bundle_wallets {
        state._max_equal_bundle_wallets = mx as i64;
    }
}

/// JS `_trackEqualBundleBuy` (JS L6580–6595).
pub(crate) fn track_equal_bundle_buy(
    state: &mut TokenState,
    is_buy: bool,
    bnb_amount: f64,
    block_number: Option<i64>,
    wallet_addr: Option<&str>,
) {
    if !is_buy {
        return;
    }
    let bn = match block_number {
        Some(b) if b != 0 => b,
        _ => return,
    };
    let w_raw = match wallet_addr {
        Some(w) if !w.is_empty() => w,
        _ => return,
    };
    if bnb_amount < EQUAL_BUNDLE_WALLET_DUST_BNB {
        return;
    }
    let w = w_raw.to_lowercase();
    if has_aggregator_router_raw(&w) {
        return;
    }
    let same_block = state
        ._pending_bundle_block
        .as_ref()
        .map_or(false, |pb| pb.block == bn);
    if !same_block {
        if let Some(pb) = state._pending_bundle_block.take() {
            settle_equal_bundle_block(state, &pb);
        }
        state._pending_bundle_block = Some(PendingBundleBlock {
            block: bn,
            buckets: IndexMap::new(),
        });
    }
    let key = match jsnum::to_fixed(bnb_amount, Some(&JsValue::Number(4.0))) {
        Ok(s) => s,
        Err(_) => jsnum::number_to_string(bnb_amount),
    };
    if let Some(pb) = state._pending_bundle_block.as_mut() {
        let s = pb.buckets.entry(key).or_insert_with(IndexSet::new);
        s.insert(w);
    }
}

/// JS `_buyBlockWinSharePct(state, windowN)` (JS L3345–3357).
pub(crate) fn buy_block_win_share_pct(state: &TokenState, window_n: usize) -> Option<f64> {
    let ring = match &state._buy_block_win_ring {
        Some(r) if !r.is_empty() => r,
        _ => return None,
    };
    let blocks = state._buy_blocks.as_ref()?;
    let use_slice: &[i64] = if ring.len() > window_n {
        &ring[ring.len() - window_n..]
    } else {
        &ring[..]
    };
    let mut tot = 0.0f64;
    let mut two = 0.0f64;
    for bn in use_slice {
        if let Some(e) = blocks.get(bn) {
            tot += e.bnb;
            if e.wallets.len() >= 2 {
                two += e.bnb;
            }
        }
    }
    if tot > 0.0 {
        Some(crate::util::round_fixed(100.0 * two / tot, 2))
    } else {
        None
    }
}

