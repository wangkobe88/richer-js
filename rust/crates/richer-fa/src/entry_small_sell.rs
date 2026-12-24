//! T4e entrySmallSell event state write point (spec §6.7.1).
//! The `_entrySmallSellBundleFactors` reader is owned by T4f.

use indexmap::IndexMap;

use crate::state::TokenState;
use crate::types::EntrySmallSellBlock;
use crate::util::{js_max_i64, js_or_zero};

pub const ENTRY_SMALL_SELL_MIN_WALLETS: i64 = 10;
pub const ENTRY_SMALL_SELL_MIN_WALLET_BNB: f64 = 0.015;
pub const ENTRY_SMALL_SELL_MAX_WALLET_BNB: f64 = 0.15;
pub const ENTRY_SMALL_SELL_MAX_PRIOR_BUY_SHARE: f64 = 0.2;
pub const ENTRY_SMALL_SELL_LOOSE05_MIN_WALLETS: i64 = 5;
pub const ENTRY_SMALL_SELL_LOOSE05_MAX_MEDIAN_BNB: f64 = 0.055;
pub const ENTRY_SMALL_SELL_LOOSE05_MIN_NO_PRIOR_BUY_SHARE: f64 = 0.8;

/// JS `_trackEntrySmallSellBundle(state, walletAddr, isBuy, bnbAmount, blockNumber, tick)`.
pub(crate) fn track_entry_small_sell_bundle(
    state: &mut TokenState,
    wallet_addr: &str,
    is_buy: bool,
    bnb_amount: f64,
    block_number: Option<i64>,
    ts: Option<f64>,
) {
    let w = wallet_addr.to_lowercase();
    if w.is_empty() {
        return;
    }
    let bn = match block_number {
        Some(b) => b,
        None => return,
    };
    if is_buy {
        if state._wallet_first_buy_block.is_none() {
            state._wallet_first_buy_block = Some(IndexMap::new());
        }
        if let Some(mp) = state._wallet_first_buy_block.as_mut() {
            let prev = mp.get(&w).copied();
            if prev.map_or(true, |p| bn < p) {
                mp.insert(w, bn);
            }
        }
        return;
    }
    let ts = match ts {
        Some(t) if t.is_finite() => t,
        _ => return,
    };
    if state._entry_small_sell_blocks.is_none() {
        state._entry_small_sell_blocks = Some(IndexMap::new());
    }
    let mut added_candidate = false;
    let mut removed_candidate = false;
    {
        let blocks = match state._entry_small_sell_blocks.as_mut() {
            Some(b) => b,
            None => return,
        };
        let e = blocks.entry(bn).or_insert_with(|| EntrySmallSellBlock {
            bn,
            ts,
            per_w: IndexMap::new(),
            qual_count: 0,
        });
        if ts < e.ts {
            e.ts = ts;
        }
        let prev = e.per_w.get(&w).copied().map(js_or_zero).unwrap_or(0.0);
        let next = prev + bnb_amount;
        e.per_w.insert(w, next);
        let lo = ENTRY_SMALL_SELL_MIN_WALLET_BNB;
        let hi = ENTRY_SMALL_SELL_MAX_WALLET_BNB + 1e-9;
        let was_in = prev >= lo && prev <= hi;
        let now_in = next >= lo && next <= hi;
        if !was_in && now_in {
            e.qual_count += 1;
            if e.qual_count >= ENTRY_SMALL_SELL_MIN_WALLETS {
                added_candidate = true;
            }
        } else if was_in && !now_in {
            e.qual_count = js_max_i64(0, e.qual_count - 1);
            if e.qual_count < ENTRY_SMALL_SELL_MIN_WALLETS {
                removed_candidate = true;
            }
        }
    }
    if added_candidate {
        if state._entry_small_sell_bundle_candidate_blocks.is_none() {
            state._entry_small_sell_bundle_candidate_blocks = Some(indexmap::IndexSet::new());
        }
        if let Some(set) = state._entry_small_sell_bundle_candidate_blocks.as_mut() {
            set.insert(bn);
        }
    } else if removed_candidate {
        if let Some(set) = state._entry_small_sell_bundle_candidate_blocks.as_mut() {
            set.shift_remove(&bn);
        }
    }
    // Amortized prune (30s throttle; keep last 120s blocks; only scan if >64).
    let prune_at = state._entry_small_sell_bundle_prune_at;
    let prune_due = prune_at == 0.0 || prune_at.is_nan() || ts - prune_at >= 30000.0;
    if prune_due {
        state._entry_small_sell_bundle_prune_at = ts;
        let too_many = state
            ._entry_small_sell_blocks
            .as_ref()
            .map_or(false, |b| b.len() > 64);
        if too_many {
            let cutoff = ts - 120000.0;
            let to_remove: Vec<i64> = state
                ._entry_small_sell_blocks
                .as_ref()
                .map(|b| {
                    b.iter()
                        .filter(|(_, ent)| ent.ts < cutoff)
                        .map(|(k, _)| *k)
                        .collect()
                })
                .unwrap_or_default();
            for b in to_remove {
                if let Some(blocks) = state._entry_small_sell_blocks.as_mut() {
                    blocks.shift_remove(&b);
                }
                if let Some(set) = state._entry_small_sell_bundle_candidate_blocks.as_mut() {
                    set.shift_remove(&b);
                }
            }
        }
    }
}
