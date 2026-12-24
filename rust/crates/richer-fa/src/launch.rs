//! T4e launch window state write points and `_launchBundleFactors` reader (spec §6.9/§7.3).

use indexmap::IndexMap;
use richer_core::jsnum;

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::{BundleEvent, LaunchFirstBuy, LaunchFrozen, TimeMs};
use crate::util::{js_max2, js_or_zero, round_fixed};

const LAUNCH_MAX_WALLETS: usize = 5000;
const LAUNCH_FIRST_WAVE_MS: f64 = 2000.0;
const LAUNCH_BUNDLE_WAVE_MIN_WALLETS: i64 = 5;

/// JS `_launchWindowAdvance(state, ts)`.
pub(crate) fn launch_window_advance(state: &mut TokenState, ts: TimeMs, fp: &FactorParams) {
    if state._launch_window_closed {
        return;
    }
    let first = state.first_tick_at.unwrap_or(0.0);
    if ts - first <= fp.launch_bundle_win_ms {
        return;
    }
    state._launch_window_closed = true;
    let frozen = match &state._launch_frozen {
        Some(f) => f.clone(),
        None => compute_launch_bundle_factors(state, fp),
    };
    state._launch_frozen = Some(frozen);
}

/// Launch wallet-segment writes inside `if (isBuy && walletAddr)` (after buy block
/// tables / `_buyBlockTrack`; before `_launchBuyBnb` tail).
#[allow(clippy::too_many_arguments)]
pub(crate) fn launch_buy_wallet_segment(
    state: &mut TokenState,
    wallet_addr: &str,
    block_number: Option<i64>,
    ts: TimeMs,
    log_index: Option<i64>,
    trader: Option<String>,
    bnb_amount: f64,
) {
    if !state._launch_window_closed {
        let entry = state
            ._launch_wallet_buys
            .entry(wallet_addr.to_string())
            .or_insert(0.0);
        *entry += bnb_amount;
        if let Some(bn) = block_number {
            let bm = state
                ._launch_block_buys
                .entry(bn)
                .or_insert_with(IndexMap::new);
            let e = bm.entry(wallet_addr.to_string()).or_insert(0.0);
            *e += bnb_amount;
        }
    }
    let prev = state._wallet_first_buy_ts.get(wallet_addr).copied();
    if prev.map_or(true, |p| ts < p) {
        state
            ._wallet_first_buy_ts
            .insert(wallet_addr.to_string(), ts);
        let row = BundleEvent {
            ts,
            blk: block_number,
            li: log_index,
            w: wallet_addr.to_string(),
            bnb: bnb_amount,
            trader: trader.clone(),
            raw: None,
        };
        state._bundle_events.push(row);
        if !state._launch_window_closed
            && (state._launch_first_buys.len() < LAUNCH_MAX_WALLETS
                || state._launch_first_buys.contains_key(wallet_addr))
        {
            state._launch_first_buys.insert(
                wallet_addr.to_string(),
                LaunchFirstBuy {
                    ts,
                    blk: block_number,
                    li: log_index,
                    w: wallet_addr.to_string(),
                    bnb: bnb_amount,
                    trader,
                },
            );
        }
    }
}

/// Launch tail writes after `if (isBuy)` (JS L4331–4359).
pub(crate) fn launch_tail_writes(
    state: &mut TokenState,
    is_buy: bool,
    wallet_addr: Option<&str>,
    block_number: Option<i64>,
    ts: TimeMs,
    bnb_amount: f64,
) {
    if !state._launch_window_closed && is_buy {
        state._launch_buy_bnb += bnb_amount;
    }
    if !state._launch_window_closed && !is_buy {
        if let Some(w) = wallet_addr {
            let e = state
                ._launch_wallet_sells
                .entry(w.to_string())
                .or_insert(0.0);
            *e += bnb_amount;
            if let Some(bn) = block_number {
                state
                    ._launch_block_sell_wallets
                    .entry(bn)
                    .or_insert_with(indexmap::IndexSet::new)
                    .insert(w.to_string());
            }
        }
    }
    if !state._launch_window_closed {
        if let Some(bn) = block_number {
            let prev = state._launch_blk_first_ts.get(&bn).copied();
            if prev.map_or(true, |p| ts < p) {
                state._launch_blk_first_ts.insert(bn, ts);
            }
        }
    }
}

/// JS `_launchBundleFactors(state)` (returns frozen snapshot if present).
pub(crate) fn launch_bundle_factors(state: &TokenState, fp: &FactorParams) -> LaunchFrozen {
    if let Some(f) = &state._launch_frozen {
        return f.clone();
    }
    compute_launch_bundle_factors(state, fp)
}

fn compute_launch_bundle_factors(state: &TokenState, fp: &FactorParams) -> LaunchFrozen {
    let rows: Vec<&LaunchFirstBuy> = state._launch_first_buys.values().collect();
    let buy_dust = js_or_zero(fp.holder_dust_bnb);
    let sized: Vec<&LaunchFirstBuy> = if buy_dust > 0.0 {
        rows.iter()
            .copied()
            .filter(|e| {
                state
                    ._launch_wallet_buys
                    .get(&e.w)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0)
                    >= buy_dust
            })
            .collect()
    } else {
        rows.clone()
    };

    // T172 same-block equal-rounded first-buy grouping + big buyer sum.
    let dust = fp.early_uniform_dust_bnb;
    let mut eq_groups: IndexMap<String, Vec<String>> = IndexMap::new();
    for e in rows.iter() {
        let blk = match e.blk {
            Some(b) => b,
            None => continue,
        };
        if e.bnb < dust {
            continue;
        }
        let rounded = jsnum::round(e.bnb * 1e4) / 1e4;
        let key = format!(
            "{}|{}",
            jsnum::number_to_string(blk as f64),
            jsnum::number_to_string(rounded)
        );
        eq_groups
            .entry(key)
            .or_insert_with(Vec::new)
            .push(e.w.clone());
    }
    let mut grouped: indexmap::IndexSet<String> = indexmap::IndexSet::new();
    for arr in eq_groups.values() {
        if arr.len() >= 2 {
            for w in arr {
                grouped.insert(w.clone());
            }
        }
    }
    let mut big_buy_sum = 0.0f64;
    for (w, v) in state._launch_wallet_buys.iter() {
        if grouped.contains(w) {
            continue;
        }
        if *v >= 0.19 {
            big_buy_sum += *v;
        }
    }
    for arr in eq_groups.values() {
        if arr.len() < 2 {
            continue;
        }
        let mut merged = 0.0f64;
        for w in arr {
            merged += state
                ._launch_wallet_buys
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
        }
        if merged >= 0.19 {
            big_buy_sum += merged;
        }
    }

    // Same-block cluster (wallet count first → bnb → smaller block).
    let mut by_block: IndexMap<i64, (f64, i64)> = IndexMap::new();
    for e in sized.iter() {
        let blk = match e.blk {
            Some(b) => b,
            None => continue,
        };
        let c = by_block.entry(blk).or_insert((0.0, 0));
        c.0 += e.bnb;
        c.1 += 1;
    }
    let mut best: Option<(i64, (f64, i64))> = None;
    for (blk, c) in by_block.iter() {
        let take = match &best {
            None => true,
            Some((bblk, bc)) => {
                c.1 > bc.1
                    || (c.1 == bc.1
                        && (c.0 > bc.0 || (c.0 == bc.0 && *blk < *bblk)))
            }
        };
        if take {
            best = Some((*blk, *c));
        }
    }
    let (size, share_pct) = match &best {
        Some((_, (bnb, n))) => {
            let share = if state._launch_buy_bnb > 0.0 {
                *bnb / state._launch_buy_bnb * 100.0
            } else {
                0.0
            };
            (*n, share)
        }
        None => (0, 0.0),
    };

    // Equal-amount cross-block chain cluster.
    let mut eq: Vec<&LaunchFirstBuy> = rows
        .iter()
        .copied()
        .filter(|r| r.bnb >= dust)
        .collect();
    eq.sort_by(|a, b| match a.bnb.partial_cmp(&b.bnb) {
        Some(o) => o,
        None => std::cmp::Ordering::Equal,
    });
    let mut eq_n = 0i64;
    let mut eq_bnb = 0.0f64;
    let mut i = 0usize;
    while i < eq.len() {
        let mut j = i + 1;
        let mut bnb = eq[i].bnb;
        while j < eq.len() {
            let prev = eq[j - 1].bnb;
            let cur = eq[j].bnb;
            let rel = jsnum::abs(cur - prev) / js_max2(prev, 1e-12);
            if rel < 1e-5 {
                bnb += cur;
                j += 1;
            } else {
                break;
            }
        }
        let cnt = (j - i) as i64;
        if cnt > eq_n || (cnt == eq_n && bnb > eq_bnb) {
            eq_n = cnt;
            eq_bnb = bnb;
        }
        i = j;
    }
    if eq_n < 3 {
        eq_n = 0;
        eq_bnb = 0.0;
    }

    // First two waves.
    let fb = state.first_block_number;
    let mut f0 = 0i64;
    let mut f_next = 0i64;
    if let Some(fb) = fb {
        for e in sized.iter() {
            if e.blk == Some(fb) {
                f0 += 1;
            }
        }
        if let Some(fb_ts) = state._launch_blk_first_ts.get(&fb).copied() {
            let mut wave_blks: indexmap::IndexSet<i64> = indexmap::IndexSet::new();
            for (blk, ts) in state._launch_blk_first_ts.iter() {
                if *blk > fb && *ts - fb_ts <= LAUNCH_FIRST_WAVE_MS {
                    wave_blks.insert(*blk);
                }
            }
            for e in sized.iter() {
                if let Some(b) = e.blk {
                    if wave_blks.contains(&b) {
                        f_next += 1;
                    }
                }
            }
        }
    }

    // Largest same-block sell cluster.
    let sell_dust = js_or_zero(fp.holder_dust_bnb);
    let mut sell_cluster_size = 0i64;
    for ws in state._launch_block_sell_wallets.values() {
        let mut n = 0i64;
        for w in ws {
            let v = state
                ._launch_wallet_sells
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            if v >= sell_dust {
                n += 1;
            }
        }
        if n > sell_cluster_size {
            sell_cluster_size = n;
        }
    }

    // Two-wave bundled buys.
    let wave_dust = js_or_zero(fp.holder_dust_bnb);
    let mut buy_waves = 0i64;
    let mut wave_bnb = 0.0f64;
    let mut wave_blocks: Vec<(i64, i64, f64, f64)> = Vec::new();
    for (blk, bm) in state._launch_block_buys.iter() {
        let mut n = 0i64;
        let mut bnb = 0.0f64;
        let mut max_wallet = 0.0f64;
        for (w, v) in bm.iter() {
            let total_w = state
                ._launch_wallet_buys
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            if total_w >= wave_dust {
                n += 1;
                bnb += *v;
                if *v > max_wallet {
                    max_wallet = *v;
                }
            }
        }
        if n >= LAUNCH_BUNDLE_WAVE_MIN_WALLETS {
            buy_waves += 1;
            wave_bnb += bnb;
            wave_blocks.push((*blk, n, bnb, max_wallet));
        }
    }
    let mut wave_min_wallets = 0i64;
    let mut wave_max_bnb = 0.0f64;
    let mut wave_max_wallet_bnb = 0.0f64;
    if wave_blocks.len() >= 2 {
        wave_blocks.sort_by(|a, b| a.0.cmp(&b.0));
        let a = wave_blocks[0];
        let b = wave_blocks[1];
        wave_min_wallets = a.1.min(b.1);
        wave_max_bnb = round_fixed(js_max2(a.2, b.2), 4);
        wave_max_wallet_bnb = round_fixed(js_max2(a.3, b.3), 4);
    }
    let wave_dom_pct = if state._launch_buy_bnb > 0.0 {
        wave_bnb / state._launch_buy_bnb * 100.0
    } else {
        0.0
    };

    // First-second buy + max wallet outside.
    let mut first_second_buy_bnb = 0.0f64;
    let mut post_first_second_max_wallet_bnb = 0.0f64;
    if let Some(fb) = fb {
        if let Some(fb_ts) = state._launch_blk_first_ts.get(&fb).copied() {
            let mut first_second_blocks: indexmap::IndexSet<i64> = indexmap::IndexSet::new();
            for (blk, ts) in state._launch_blk_first_ts.iter() {
                if *ts - fb_ts < 1000.0 {
                    first_second_blocks.insert(*blk);
                }
            }
            for blk in first_second_blocks.iter() {
                if let Some(bm) = state._launch_block_buys.get(blk) {
                    for v in bm.values() {
                        first_second_buy_bnb += *v;
                    }
                }
            }
            let mut first_second_wallets: indexmap::IndexSet<String> =
                indexmap::IndexSet::new();
            for e in rows.iter() {
                if let Some(b) = e.blk {
                    if first_second_blocks.contains(&b) {
                        first_second_wallets.insert(e.w.clone());
                    }
                }
            }
            for (w, v) in state._launch_wallet_buys.iter() {
                if first_second_wallets.contains(w) {
                    continue;
                }
                if *v > post_first_second_max_wallet_bnb {
                    post_first_second_max_wallet_bnb = *v;
                }
            }
        }
    }

    LaunchFrozen {
        launch_bundle_cluster_size: size,
        launch_bundle_cluster_share_pct: jsnum::round(share_pct * 10.0) / 10.0,
        launch_equal_cluster_wallets: eq_n,
        launch_equal_cluster_bnb: round_fixed(eq_bnb, 4),
        launch_first_block_wallets: f0,
        launch_first_wave_wallets: f0 + f_next,
        launch_big_buy_bnb: round_fixed(big_buy_sum, 4),
        launch_sell_bundle_cluster_size: sell_cluster_size,
        launch_buy_bundle_waves: buy_waves,
        launch_buy_bundle_dominance_pct: jsnum::round(wave_dom_pct * 10.0) / 10.0,
        launch_bundle_wave_min_wallets: wave_min_wallets,
        launch_bundle_wave_max_bnb: wave_max_bnb,
        launch_bundle_wave_max_wallet_bnb: wave_max_wallet_bnb,
        launch_first_second_buy_bnb: round_fixed(first_second_buy_bnb, 4),
        launch_post_first_second_max_wallet_buy_bnb: round_fixed(
            post_first_second_max_wallet_bnb,
            4,
        ),
    }
}
