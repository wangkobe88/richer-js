//! T4d shared helpers: `sweep_block_stats`, `max_block_buy_circ_pct`,
//! `sybil_stats` (single source of truth with T4a `holdersExSybil` / T4e).

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;

use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::SybilStats;
use crate::util::round_fixed;

#[derive(Debug, Clone, PartialEq)]
pub struct SweepBlockStats {
    pub max_wallets: i64,
    pub sweep_blk: Option<i64>,
    pub post_blk_n: i64,
    pub med_post_buy_bnb: Option<f64>,
}

/// JS `_sweepBlockStats(walletsByBlk, bnbByBlk)` (JS L533–563).
pub fn sweep_block_stats(
    wallets_by_blk: &IndexMap<i64, IndexSet<String>>,
    bnb_by_blk: &IndexMap<i64, f64>,
) -> SweepBlockStats {
    let mut max_wallets = 0i64;
    let mut sweep_blk: Option<i64> = None;
    let mut sweep_bnb = -1.0f64;
    let mut post_blk_n = 0i64;
    if !wallets_by_blk.is_empty() {
        for (bn, ws) in wallets_by_blk.iter() {
            let n = ws.len() as i64;
            if n > max_wallets {
                max_wallets = n;
                sweep_blk = Some(*bn);
                sweep_bnb = -1.0;
            } else if n == max_wallets && n > 0 && sweep_blk.is_some() {
                let sb = match sweep_blk {
                    Some(v) => v,
                    None => continue,
                };
                if *bn != sb {
                    let b = bnb_by_blk.get(bn).copied().unwrap_or(0.0);
                    if sweep_bnb < 0.0 {
                        sweep_bnb = bnb_by_blk.get(&sb).copied().unwrap_or(0.0);
                    }
                    if b > sweep_bnb || (b == sweep_bnb && *bn < sb) {
                        sweep_blk = Some(*bn);
                        sweep_bnb = b;
                    }
                }
            }
        }
    }
    let mut med_post_buy_bnb = None;
    if let Some(sb) = sweep_blk {
        if !bnb_by_blk.is_empty() {
            let mut post: Vec<f64> = Vec::new();
            for (bn, b) in bnb_by_blk.iter() {
                if *bn > sb && *b > 0.0 {
                    post.push(*b);
                }
            }
            post_blk_n = post.len() as i64;
            if !post.is_empty() {
                post.sort_by(|a, b| match a.partial_cmp(b) {
                    Some(o) => o,
                    None => std::cmp::Ordering::Equal,
                });
                let mid = post[post.len() / 2];
                med_post_buy_bnb = Some(round_fixed(mid, 4));
            }
        }
    }
    SweepBlockStats {
        max_wallets,
        sweep_blk,
        post_blk_n,
        med_post_buy_bnb,
    }
}

/// JS `maxBlockBuyCircPct` formula shared by full/neededKeys/subset paths.
pub fn max_block_buy_circ_pct(state: &TokenState, circ_den: f64) -> f64 {
    let mut max_blk_hold = 0.0f64;
    if let Some(handle) = &state._max_buy_block_wallets {
        let set = handle.borrow();
        for w in set.iter() {
            if let Some(v) = state._wallet_net_tokens.get(w) {
                if *v > 0.0 {
                    max_blk_hold += *v;
                }
            }
        }
    }
    let circ_pct = if max_blk_hold > 0.0 && circ_den > 0.0 {
        max_blk_hold / circ_den * 100.0
    } else {
        0.0
    };
    jsnum::round(circ_pct * 10.0) / 10.0
}

/// Shared `sybil_stats`: `active = need_sybil && roster非空`; scans `_wn` and
/// `_buyerVolume` once (used by `sybilClusterHolderCircPct`,
/// `buyVolumeBnbExSybil` and T4a `holdersExSybil`).
pub fn sybil_stats(state: &TokenState, shared: &SharedFaState, need_sybil: bool) -> SybilStats {
    let list = match &shared.sybil_cluster_wallets {
        Some(s) if need_sybil && !s.is_empty() => s,
        _ => return SybilStats::default(),
    };
    let mut cluster_net = 0.0f64;
    let mut cluster_holder_n = 0i64;
    for (addr, v) in state._wallet_net_tokens.iter() {
        if *v > 0.0 && list.contains(&addr.to_lowercase()) {
            cluster_net += *v;
            cluster_holder_n += 1;
        }
    }
    let mut cluster_buy_bnb = 0.0f64;
    for (addr, v) in state._buyer_volume.iter() {
        if list.contains(&addr.to_lowercase()) {
            cluster_buy_bnb += *v;
        }
    }
    SybilStats {
        active: true,
        cluster_net,
        cluster_holder_n,
        cluster_buy_bnb,
    }
}
