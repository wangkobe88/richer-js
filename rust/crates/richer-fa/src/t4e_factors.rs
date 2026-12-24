//! T4e 81-key factor emission and read helpers (spec §7).

use indexmap::{IndexMap, IndexSet};
use std::collections::{HashMap, HashSet};
use crate::util::FnvBuildHasher;
use richer_core::jsnum;

use crate::block_tables::buy_block_win_share_pct;
use crate::config::FactorParams;
use crate::cur_block::{
    cur_block_price_factors, cur_block_sell_bundle_dump, peak_mcap_factor, prev_block_price_factors,
};
use crate::launch::launch_bundle_factors;
use crate::state::TokenState;
use crate::types::{
    FactorValue, TimeMs, BUNDLED_AVG_FACTOR_KEYS, CIRC_DEN_FACTOR_KEYS, CUR_BLOCK_FACTOR_KEYS,
    FIRST_BIG_BUY_FACTOR_KEYS, LAUNCH_BUNDLE_FACTOR_KEYS, SELLPOINT_BLOCK_EXTRA_KEYS,
};
use crate::util::{js_max2, js_max_i64, js_or_zero, round_fixed};

pub const MICRO_BUNDLE_MIN_WALLETS: usize = 6;
pub const MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB: f64 = 0.08;
pub const BUY_AMOUNT_CORE_DUST_BNB: f64 = 0.01;
pub const BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR: f64 = 0.5;
pub const FIRST_BIG_BUY_BLOCK_MIN_BNB_05: f64 = 0.5;
pub const FIRST_BIG_BUY_BLOCK_MIN_BNB_08: f64 = 0.8;

const BUNDLE_CLUSTER_T4E_KEYS_11: [&str; 11] = [
    "bundleClusterSize",
    "bundleClusterSharePct",
    "bundleClusterAmountRatio",
    "bundleClusterEvenGap",
    "bundleClusterSameTrader",
    "bundleClusterHoldCircPct",
    "top2BundleClusterHoldCircPct",
    "top3BundleClusterHoldCircPct",
    "evenClusterHoldCircPct",
    "evenClusterWallets",
    "evenClusterGroups",
];

pub fn need(key: &str, needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => set.contains(key),
    }
}

pub fn need_any(keys: &[&str], needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => keys.iter().any(|k| set.contains(*k)),
    }
}

fn opt_num(v: Option<f64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x),
        None => FactorValue::Null,
    }
}

/// 11 T4e bundle-cluster factor values (T4d `maxBlockBuyCircPct` excluded).
#[derive(Debug, Clone, PartialEq)]
pub struct BundleClusterValues {
    pub bundle_cluster_size: i64,
    pub bundle_cluster_share_pct: f64,
    pub bundle_cluster_amount_ratio: f64,
    pub bundle_cluster_even_gap: i64,
    pub bundle_cluster_same_trader: f64,
    pub bundle_cluster_hold_circ_pct: f64,
    pub top2_bundle_cluster_hold_circ_pct: f64,
    pub top3_bundle_cluster_hold_circ_pct: f64,
    pub even_cluster_hold_circ_pct: f64,
    pub even_cluster_wallets: i64,
    pub even_cluster_groups: i64,
}

impl BundleClusterValues {
    pub fn zero() -> Self {
        Self {
            bundle_cluster_size: 0,
            bundle_cluster_share_pct: 0.0,
            bundle_cluster_amount_ratio: 0.0,
            bundle_cluster_even_gap: 0,
            bundle_cluster_same_trader: 0.0,
            bundle_cluster_hold_circ_pct: 0.0,
            top2_bundle_cluster_hold_circ_pct: 0.0,
            top3_bundle_cluster_hold_circ_pct: 0.0,
            even_cluster_hold_circ_pct: 0.0,
            even_cluster_wallets: 0,
            even_cluster_groups: 0,
        }
    }
}

/// T4e part of `out` (10 keys; excludes T4d `maxBlockBuyHoldTokens`).
#[derive(Debug, Clone, Default)]
pub struct BundleClusterOut {
    pub blk: Option<i64>,
    pub wallets: Vec<String>,
    pub window_buy_bnb: f64,
    pub circ_tokens: f64,
    pub max_block_buy_tokens: f64,
    pub max_block_buy_blk: Option<i64>,
    pub max_all_block_hold_tokens: f64,
    pub top2_union_hold_tokens: f64,
    pub top3_union_hold_tokens: f64,
    pub even_union_hold_tokens: f64,
}

pub fn compute_circ_den(state: &TokenState) -> f64 {
    let mut pos_net_sum = 0.0f64;
    for v in state._wallet_net_tokens.values() {
        if *v > 0.0 {
            pos_net_sum += *v;
        }
    }
    js_max2(state._circ_tokens, pos_net_sum)
}

/// JS `_bundleClusterFactors(state, now, circDen, out)` T4e 11 keys.
pub fn bundle_cluster_factors(
    state: &TokenState,
    now: TimeMs,
    fp: &FactorParams,
    circ_den: f64,
    out: Option<&mut BundleClusterOut>,
) -> BundleClusterValues {
    let cutoff = now - fp.bundle_win_ms;
    let mut per_wallet: IndexMap<&str, usize, FnvBuildHasher> =
        IndexMap::with_hasher(FnvBuildHasher::default());
    for (idx, e) in state._bundle_events.iter().enumerate() {
        if e.ts < cutoff {
            continue;
        }
        let earlier = match per_wallet.get(e.w.as_str()) {
            None => true,
            Some(&pi) => {
                let prev = &state._bundle_events[pi];
                e.ts < prev.ts
                    || (e.ts == prev.ts
                        && e.blk.is_some()
                        && prev.blk.is_some()
                        && match (e.blk, prev.blk) {
                            (Some(eb), Some(pb)) => {
                                eb < pb
                                    || (eb == pb
                                        && e.li.is_some()
                                        && prev.li.is_some()
                                        && match (e.li, prev.li) {
                                            (Some(el), Some(pl)) => el < pl,
                                            _ => false,
                                        })
                            }
                            _ => false,
                        })
            }
        };
        if earlier {
            per_wallet.insert(e.w.as_str(), idx);
        }
    }
    let mut by_block: IndexMap<i64, (f64, Vec<usize>)> = IndexMap::new();
    for &idx in per_wallet.values() {
        let e = &state._bundle_events[idx];
        let blk = match e.blk {
            Some(b) => b,
            None => continue,
        };
        let c = by_block.entry(blk).or_insert((0.0, Vec::new()));
        c.0 += e.bnb;
        c.1.push(idx);
    }
    let mut best: Option<(i64, f64, Vec<usize>)> = None;
    for (blk, (bnb, rows)) in by_block.iter() {
        let take = match &best {
            None => true,
            Some((best_blk, best_bnb, best_rows)) => {
                *bnb > *best_bnb
                    || (*bnb == *best_bnb
                        && (rows.len() > best_rows.len()
                            || (rows.len() == best_rows.len() && *blk < *best_blk)))
            }
        };
        if take {
            best = Some((*blk, *bnb, rows.clone()));
        }
    }
    let mut win_buy_bnb = 0.0f64;
    for e in state._activity_events.iter() {
        let mut e_ts = f64::NAN;
        let mut e_buy = false;
        let mut e_bnb = f64::NAN;
        if let serde_json::Value::Object(m) = e {
            let mut got_ts = false;
            let mut got_buy = false;
            let mut got_bnb = false;
            for (k, v) in m {
                match k.as_str() {
                    "ts" => {
                        e_ts = crate::util::value_to_number(v);
                        got_ts = true;
                    }
                    "buy" => {
                        e_buy = crate::util::value_truthy(v);
                        got_buy = true;
                    }
                    "bnb" => {
                        e_bnb = crate::util::value_to_number(v);
                        got_bnb = true;
                    }
                    _ => {}
                }
                if got_ts && got_buy && got_bnb {
                    break;
                }
            }
        }
        if e_ts >= cutoff && e_buy {
            win_buy_bnb += e_bnb;
        }
    }
    let rows: &[usize] = match &best {
        Some((_, _, r)) => r.as_slice(),
        None => &[],
    };
    let size = rows.len() as i64;
    let share_pct = match &best {
        Some((_, bnb, _)) if win_buy_bnb > 0.0 => *bnb / win_buy_bnb * 100.0,
        _ => 0.0,
    };
    let mut amount_ratio = 0.0f64;
    if rows.len() >= 2 {
        let mut mn = f64::INFINITY;
        let mut mx = 0.0f64;
        for &ri in rows {
            let b = state._bundle_events[ri].bnb;
            if b < mn {
                mn = b;
            }
            if b > mx {
                mx = b;
            }
        }
        if mn > 0.0 {
            amount_ratio = mx / mn;
        }
    }
    let mut even_gap = 0i64;
    if rows.len() >= 2 {
        let mut lis: Vec<f64> = Vec::with_capacity(rows.len());
        let mut all_present = true;
        for &ri in rows {
            match state._bundle_events[ri].li {
                Some(v) => lis.push(v as f64),
                None => {
                    all_present = false;
                    break;
                }
            }
        }
        if all_present {
            lis.sort_by(|a, b| match a.partial_cmp(b) {
                Some(o) => o,
                None => std::cmp::Ordering::Equal,
            });
            even_gap = 1;
            for i in 2..lis.len() {
                if lis[i] - lis[i - 1] != lis[1] - lis[0] {
                    even_gap = 0;
                    break;
                }
            }
        }
    }
    let mut same_trader = 0.0f64;
    if !rows.is_empty() {
        let mut cnt: HashMap<Option<&str>, i64, FnvBuildHasher> =
            HashMap::with_hasher(FnvBuildHasher::default());
        for &ri in rows {
            let key = state._bundle_events[ri].trader.as_deref();
            let e = cnt.entry(key).or_insert(0);
            *e += 1;
        }
        let mut mode = 0i64;
        for v in cnt.values() {
            if *v > mode {
                mode = *v;
            }
        }
        same_trader = mode as f64 / rows.len() as f64 * 100.0;
    }

    // Historical block-buyers holdings top1/top2/top3 (union dedup).
    let mut max_all_blk_hold = 0.0f64;
    let mut top2_sum = -1.0f64;
    let mut top3_sum = -1.0f64;
    let mut top1_ws: Option<&IndexSet<String>> = None;
    let mut top2_ws: Option<&IndexSet<String>> = None;
    let mut top3_ws: Option<&IndexSet<String>> = None;
    for ws in state._block_buy_wallets_all.values() {
        let mut s = 0.0f64;
        for w in ws.iter() {
            if let Some(v) = state._wallet_net_tokens.get(w) {
                if *v > 0.0 {
                    s += *v;
                }
            }
        }
        if s > max_all_blk_hold {
            top3_sum = top2_sum;
            top3_ws = top2_ws;
            top2_sum = max_all_blk_hold;
            top2_ws = top1_ws;
            max_all_blk_hold = s;
            top1_ws = Some(ws);
        } else if top1_ws.is_some() && s > top2_sum {
            top3_sum = top2_sum;
            top3_ws = top2_ws;
            top2_sum = s;
            top2_ws = Some(ws);
        } else if top1_ws.is_some() && s > top3_sum {
            top3_sum = s;
            top3_ws = Some(ws);
        }
    }
    let hold_circ_pct = if max_all_blk_hold > 0.0 && circ_den > 0.0 {
        max_all_blk_hold / circ_den * 100.0
    } else {
        0.0
    };
    let mut top2_union_hold = max_all_blk_hold;
    if let Some(t2) = top2_ws {
        for w in t2.iter() {
            if let Some(t1) = top1_ws {
                if t1.contains(w) {
                    continue;
                }
            }
            if let Some(v) = state._wallet_net_tokens.get(w) {
                if *v > 0.0 {
                    top2_union_hold += *v;
                }
            }
        }
    }
    let mut top3_union_hold = top2_union_hold;
    if let Some(t3) = top3_ws {
        for w in t3.iter() {
            if let Some(t1) = top1_ws {
                if t1.contains(w) {
                    continue;
                }
            }
            if let Some(t2) = top2_ws {
                if t2.contains(w) {
                    continue;
                }
            }
            if let Some(v) = state._wallet_net_tokens.get(w) {
                if *v > 0.0 {
                    top3_union_hold += *v;
                }
            }
        }
    }
    let top2_hold_pct = if top2_union_hold > 0.0 && circ_den > 0.0 {
        top2_union_hold / circ_den * 100.0
    } else {
        0.0
    };
    let top3_hold_pct = if top3_union_hold > 0.0 && circ_den > 0.0 {
        top3_union_hold / circ_den * 100.0
    } else {
        0.0
    };

    // Even-amount cluster buckets (T4d writes `_evenBuyBuckets`; T4e reads only).
    let mut even_union: Option<HashSet<&str, FnvBuildHasher>> = None;
    let mut even_groups = 0i64;
    for ws in state._even_buy_buckets.values() {
        if ws.len() < 3 {
            continue;
        }
        even_groups += 1;
        let u = even_union
            .get_or_insert_with(|| HashSet::with_hasher(FnvBuildHasher::default()));
        for w in ws.iter() {
            u.insert(w.as_str());
        }
    }
    let mut even_hold = 0.0f64;
    if let Some(u) = &even_union {
        for w in u.iter() {
            if let Some(v) = state._wallet_net_tokens.get(*w) {
                if *v > 0.0 {
                    even_hold += *v;
                }
            }
        }
    }
    let even_hold_pct = if even_hold > 0.0 && circ_den > 0.0 {
        even_hold / circ_den * 100.0
    } else {
        0.0
    };
    if let Some(out) = out {
        out.blk = best.as_ref().map(|(b, _, _)| *b);
        out.wallets = rows
            .iter()
            .map(|&ri| state._bundle_events[ri].w.clone())
            .collect();
        out.window_buy_bnb = win_buy_bnb;
        out.circ_tokens = state._circ_tokens;
        out.max_block_buy_tokens = state._max_block_buy_tokens;
        out.max_block_buy_blk = state._max_block_buy_blk;
        out.max_all_block_hold_tokens = max_all_blk_hold;
        out.top2_union_hold_tokens = top2_union_hold;
        out.top3_union_hold_tokens = top3_union_hold;
        out.even_union_hold_tokens = even_hold;
    }
    BundleClusterValues {
        bundle_cluster_size: size,
        bundle_cluster_share_pct: jsnum::round(share_pct * 10.0) / 10.0,
        bundle_cluster_amount_ratio: amount_ratio,
        bundle_cluster_even_gap: even_gap,
        bundle_cluster_same_trader: jsnum::round(same_trader * 10.0) / 10.0,
        bundle_cluster_hold_circ_pct: jsnum::round(hold_circ_pct * 10.0) / 10.0,
        top2_bundle_cluster_hold_circ_pct: jsnum::round(top2_hold_pct * 10.0) / 10.0,
        top3_bundle_cluster_hold_circ_pct: jsnum::round(top3_hold_pct * 10.0) / 10.0,
        even_cluster_hold_circ_pct: jsnum::round(even_hold_pct * 10.0) / 10.0,
        even_cluster_wallets: even_union.as_ref().map(|u| u.len() as i64).unwrap_or(0),
        even_cluster_groups: even_groups,
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct BundledAvgValues {
    pub win_buy_bnb: f64,
    pub n_buyers: i64,
    pub bundle_entities: i64,
    pub eff_buyers: i64,
}

/// JS `_bundledAvgTradeFactors(state, now)`.
pub fn bundled_avg_trade_factors(
    state: &TokenState,
    now: TimeMs,
    fp: &FactorParams,
) -> BundledAvgValues {
    let cutoff = now - fp.slow_dev_avg_win_ms;
    let mut per_wallet: IndexMap<&str, usize, FnvBuildHasher> =
        IndexMap::with_hasher(FnvBuildHasher::default());
    for (idx, e) in state._slow_dev_buy_ring.iter().enumerate() {
        if e.ts < cutoff {
            continue;
        }
        let earlier = match per_wallet.get(e.w.as_str()) {
            None => true,
            Some(&pi) => {
                let prev = &state._slow_dev_buy_ring[pi];
                e.ts < prev.ts
                    || (e.ts == prev.ts
                        && e.blk.is_some()
                        && prev.blk.is_some()
                        && match (e.blk, prev.blk) {
                            (Some(eb), Some(pb)) => {
                                eb < pb
                                    || (eb == pb
                                        && e.li.is_some()
                                        && prev.li.is_some()
                                        && match (e.li, prev.li) {
                                            (Some(el), Some(pl)) => el < pl,
                                            _ => false,
                                        })
                            }
                            _ => false,
                        })
            }
        };
        if earlier {
            per_wallet.insert(e.w.as_str(), idx);
        }
    }
    let mut win_buy_bnb = 0.0f64;
    for e in state._slow_dev_buy_ring.iter() {
        if e.ts >= cutoff {
            win_buy_bnb += e.bnb;
        }
    }
    let mut by_block: IndexMap<i64, Vec<usize>> = IndexMap::new();
    for &idx in per_wallet.values() {
        let e = &state._slow_dev_buy_ring[idx];
        let blk = match e.blk {
            Some(b) => b,
            None => continue,
        };
        if e.bnb < 0.001 {
            continue;
        }
        by_block.entry(blk).or_insert_with(Vec::new).push(idx);
    }
    let mut bundle_entities = 0i64;
    let mut bundle_wallets: HashSet<&str, FnvBuildHasher> =
        HashSet::with_hasher(FnvBuildHasher::default());
    for arr in by_block.values() {
        let mut groups: IndexMap<i64, Vec<usize>> = IndexMap::new();
        for &idx in arr {
            let k = jsnum::round(state._slow_dev_buy_ring[idx].bnb * 10000.0) as i64;
            groups.entry(k).or_insert_with(Vec::new).push(idx);
        }
        let mut gkeys: Vec<i64> = groups.keys().copied().collect();
        gkeys.sort();
        let mut merged: Vec<(i64, Vec<usize>)> = Vec::new();
        for k in gkeys {
            let rows = groups.get(&k).cloned().unwrap_or_default();
            let hit_idx = merged.iter().position(|(mk, _)| {
                jsnum::abs((*mk - k) as f64) / js_max2(*mk as f64, k as f64) <= 0.02
            });
            match hit_idx {
                Some(i) => merged[i].1.extend(rows),
                None => merged.push((k, rows)),
            }
        }
        for (_, rows) in merged {
            if rows.len() >= 2 {
                bundle_entities += 1;
                for idx in rows {
                    bundle_wallets.insert(state._slow_dev_buy_ring[idx].w.as_str());
                }
            }
        }
    }
    let n_buyers = per_wallet.len() as i64;
    let eff = js_max_i64(
        n_buyers - bundle_wallets.len() as i64 + bundle_entities,
        1,
    );
    BundledAvgValues {
        win_buy_bnb,
        n_buyers,
        bundle_entities,
        eff_buyers: eff,
    }
}

/// JS `_firstBigBuySinceFactors(state, now)` (12 keys, all present).
pub fn first_big_buy_since_factors(state: &TokenState, now: TimeMs) -> crate::types::FactorFields {
    let mut out: crate::types::FactorFields = IndexMap::with_hasher(Default::default());
    for k in FIRST_BIG_BUY_FACTOR_KEYS {
        out.insert(k.into(), FactorValue::Null);
    }
    if state._block_buy_bnb_all.is_empty() {
        return out;
    }
    let mut a05: Option<i64> = None;
    let mut a08: Option<i64> = None;
    for (blk, buy) in state._block_buy_bnb_all.iter() {
        let v = *buy;
        if !v.is_finite() || v <= 0.0 {
            continue;
        }
        if v >= FIRST_BIG_BUY_BLOCK_MIN_BNB_05 && a05.map_or(true, |a| *blk < a) {
            a05 = Some(*blk);
        }
        if v >= FIRST_BIG_BUY_BLOCK_MIN_BNB_08 && a08.map_or(true, |a| *blk < a) {
            a08 = Some(*blk);
        }
    }
    if a05.is_none() && a08.is_none() {
        return out;
    }
    let chain = &state._traded_block_prices;
    let fill = |is05: bool, anchor: Option<i64>, out: &mut crate::types::FactorFields| {
        let anchor = match anchor {
            Some(a) => a,
            None => return,
        };
        let first_ts = state._block_first_ts_all.get(&anchor).copied();
        let has_ts = first_ts.map_or(false, |t| t.is_finite());
        let age_sec = if has_ts {
            let ts = first_ts.unwrap_or(0.0);
            Some(round_fixed(js_max2(0.0, (now - ts) / 1000.0), 2))
        } else {
            None
        };
        let launch_sec = if has_ts {
            match state.first_tick_at {
                Some(ft) => {
                    let ts = first_ts.unwrap_or(0.0);
                    Some(round_fixed(js_max2(0.0, (ts - ft) / 1000.0), 2))
                }
                None => None,
            }
        } else {
            None
        };
        let since: Vec<&crate::types::TradedBlockPrice> = chain
            .iter()
            .filter(|x| {
                let bn = match x.block_number {
                    Some(b) => b as f64,
                    None => 0.0,
                };
                bn >= anchor as f64
            })
            .collect();
        let spanned = since.len() >= 2;
        let span = if spanned {
            let mut min_i = 0usize;
            let mut max_i = 0usize;
            for i in 1..since.len() {
                if since[i].price < since[min_i].price {
                    min_i = i;
                }
                if since[i].price > since[max_i].price {
                    max_i = i;
                }
            }
            Some((max_i as i64 - min_i as i64).abs() + 1)
        } else {
            None
        };
        let mut ticks = 0.0f64;
        for (blk, c) in state._block_tick_count_all.iter() {
            if (*blk as f64) >= anchor as f64 && (*c as f64).is_finite() {
                ticks += *c as f64;
            }
        }
        let tps = match age_sec {
            Some(a) if a > 0.0 => Some(round_fixed(ticks / a, 3)),
            _ => None,
        };
        let mut buy_since = 0.0f64;
        for (blk, buy) in state._block_buy_bnb_all.iter() {
            if (*blk as f64) >= anchor as f64 && buy.is_finite() {
                buy_since += *buy;
            }
        }
        let span_val = match span {
            Some(v) => FactorValue::Number(v as f64),
            None => FactorValue::Null,
        };
        let buy_val = FactorValue::Number(round_fixed(buy_since, 4));
        if is05 {
            out.insert("tokenAgeSecSinceFirstBigBuy05".into(), opt_num(age_sec));
            out.insert(
                "tradedBlkCountSinceFirstBigBuy05".into(),
                FactorValue::Number(since.len() as f64),
            );
            out.insert("tradesPerSecSinceFirstBigBuy05".into(), opt_num(tps));
            out.insert("minMaxBlockSpanSinceFirstBigBuy05".into(), span_val);
            out.insert("launchToFirstBigBuy05Sec".into(), opt_num(launch_sec));
            out.insert("buyVolumeBnbSinceFirstBigBuy05".into(), buy_val);
        } else {
            out.insert("tokenAgeSecSinceFirstBigBuy08".into(), opt_num(age_sec));
            out.insert(
                "tradedBlkCountSinceFirstBigBuy08".into(),
                FactorValue::Number(since.len() as f64),
            );
            out.insert("tradesPerSecSinceFirstBigBuy08".into(), opt_num(tps));
            out.insert("minMaxBlockSpanSinceFirstBigBuy08".into(), span_val);
            out.insert("launchToFirstBigBuy08Sec".into(), opt_num(launch_sec));
            out.insert("buyVolumeBnbSinceFirstBigBuy08".into(), buy_val);
        }
    };
    fill(true, a05, &mut out);
    fill(false, a08, &mut out);
    out
}

fn micro_bundle_factors(state: &TokenState) -> (i64, i64) {
    let mut bns: Vec<i64> = Vec::new();
    for (bn, mw_map) in state._block_buy_wallet_bnb_all.iter() {
        if mw_map.len() < MICRO_BUNDLE_MIN_WALLETS {
            continue;
        }
        let mut vals: Vec<f64> = mw_map.values().copied().collect();
        vals.sort_by(|a, b| match a.partial_cmp(b) {
            Some(o) => o,
            None => std::cmp::Ordering::Equal,
        });
        let mid = vals.len() >> 1;
        let med = if vals.len() % 2 == 1 {
            vals[mid]
        } else {
            (vals[mid - 1] + vals[mid]) / 2.0
        };
        if med <= MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB {
            bns.push(*bn);
        }
    }
    bns.sort();
    let count = bns.len() as i64;
    let mut streak = 0i64;
    let mut run = 0i64;
    let mut prev: Option<i64> = None;
    for bn in bns {
        run = match prev {
            Some(p) if bn - p == 1 => run + 1,
            _ => 1,
        };
        if run > streak {
            streak = run;
        }
        prev = Some(bn);
    }
    (count, streak)
}

fn buy_amount_core_factors(state: &TokenState) -> (i64, Option<f64>) {
    let mut vals: Vec<f64> = state
        ._buy_amounts_all
        .iter()
        .copied()
        .filter(|v| *v >= BUY_AMOUNT_CORE_DUST_BNB)
        .collect();
    if vals.is_empty() {
        return (0, None);
    }
    vals.sort_by(|a, b| match a.partial_cmp(b) {
        Some(o) => o,
        None => std::cmp::Ordering::Equal,
    });
    let mid = vals.len() >> 1;
    let med = if vals.len() % 2 == 1 {
        vals[mid]
    } else {
        (vals[mid - 1] + vals[mid]) / 2.0
    };
    let core_lo = med * BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR;
    let mut count = 0i64;
    let mut min_v = f64::INFINITY;
    let mut max_v = 0.0f64;
    for v in vals {
        if v < core_lo {
            continue;
        }
        count += 1;
        if v < min_v {
            min_v = v;
        }
        if v > max_v {
            max_v = v;
        }
    }
    let ratio = if count >= 2 && min_v > 0.0 {
        Some(round_fixed(max_v / min_v, 2))
    } else {
        None
    };
    (count, ratio)
}

/// Build all 81 T4e keys (full path when needed_keys=None; JS §7.9.2 semantics).
pub(crate) fn build_t4e_factors(
    state: &TokenState,
    now: TimeMs,
    fp: &FactorParams,
    ignore_launch_price_bnb: bool,
    needed_keys: Option<&IndexSet<String>>,
    out: &mut crate::types::FactorFields,
) {

    // Bundle cluster 11 keys.
    let need_bundle_full = match needed_keys {
        None => true,
        Some(set) => BUNDLE_CLUSTER_T4E_KEYS_11.iter().any(|k| set.contains(*k)),
    };
    let bundle = if need_bundle_full {
        let mut pos_sum = 0.0f64;
        let need_circ = need_any(&CIRC_DEN_FACTOR_KEYS, needed_keys);
        if need_circ {
            for v in state._wallet_net_tokens.values() {
                if *v > 0.0 {
                    pos_sum += *v;
                }
            }
        }
        let circ_den = js_max2(state._circ_tokens, pos_sum);
        bundle_cluster_factors(state, now, fp, circ_den, None)
    } else {
        BundleClusterValues::zero()
    };

    // Bundled avg.
    let avg = if need_any(&BUNDLED_AVG_FACTOR_KEYS, needed_keys) {
        bundled_avg_trade_factors(state, now, fp)
    } else {
        BundledAvgValues {
            win_buy_bnb: 0.0,
            n_buyers: 0,
            bundle_entities: 0,
            eff_buyers: 1,
        }
    };
    let avg_trade = round_fixed(avg.win_buy_bnb / avg.eff_buyers as f64, 4);

    // Launch 15 keys.
    let launch = if need_any(&LAUNCH_BUNDLE_FACTOR_KEYS, needed_keys) {
        launch_bundle_factors(state, fp)
    } else {
        crate::types::LaunchFrozen::default()
    };

    // Cur block 5 keys.
    let (cur_chg, cur_total, cur_sell, cur_dump, cur_buy) =
        if need_any(&CUR_BLOCK_FACTOR_KEYS, needed_keys) {
            let cur = cur_block_price_factors(state);
            (
                if need("curBlockChgPct", needed_keys) {
                    cur.cur_block_chg_pct
                } else {
                    None
                },
                if need("curBlockTotalBnb", needed_keys) {
                    cur.cur_block_total_bnb
                } else {
                    None
                },
                if need("curBlockSellSharePct", needed_keys) {
                    cur.cur_block_sell_share_pct
                } else {
                    None
                },
                if need("curBlockSellBundleDump", needed_keys) {
                    cur_block_sell_bundle_dump(state)
                } else {
                    None
                },
                if need("curBlockBuyBnb", needed_keys) {
                    cur.cur_block_buy_bnb
                } else {
                    None
                },
            )
        } else {
            (None, None, None, None, None)
        };

    // Sellpoint block extras.
    let (peak_mcap, prev_sell, prev_chg, sell_streak) =
        if need_any(&SELLPOINT_BLOCK_EXTRA_KEYS, needed_keys) {
            let (ps, pc, sk) = prev_block_price_factors(state);
            (
                if need("peakMcapBnb", needed_keys) {
                    peak_mcap_factor(state)
                } else {
                    None
                },
                if need("prevBlockSellSharePct", needed_keys) {
                    ps
                } else {
                    None
                },
                if need("prevBlockChgPct", needed_keys) {
                    pc
                } else {
                    None
                },
                if need("sellStreakBlocks", needed_keys) {
                    sk
                } else {
                    0
                },
            )
        } else {
            (None, None, None, 0)
        };

    // Unconditional reads.
    let ring = &state._block_gap_ring;
    let (gap16, gap64) = if ring.len() >= 2 {
        let cnt64 = ring.iter().filter(|g| **g <= 1.0).count() as f64;
        let g64 = round_fixed(100.0 * cnt64 / ring.len() as f64, 2);
        let slice: &[f64] = if ring.len() > 16 {
            &ring[ring.len() - 16..]
        } else {
            &ring[..]
        };
        let cnt16 = slice.iter().filter(|g| **g <= 1.0).count() as f64;
        let g16 = round_fixed(100.0 * cnt16 / slice.len() as f64, 2);
        (Some(g16), Some(g64))
    } else {
        (None, None)
    };
    let block_density = if state._buy_block_count >= 4 {
        Some(round_fixed(
            100.0 * state._bundle_block_count as f64 / state._buy_block_count as f64,
            2,
        ))
    } else {
        None
    };
    let bundle2_share = if state._total_buy_block_bnb > 0.0 {
        Some(round_fixed(
            100.0 * state._bundle2_wallet_bnb / state._total_buy_block_bnb,
            2,
        ))
    } else {
        None
    };
    let max_block_buy_bnb = if state._max_block_buy_bnb > 0.0 {
        round_fixed(state._max_block_buy_bnb, 4)
    } else {
        0.0
    };
    let top2_block_buy_bnb = if state._max_block_buy_bnb > 0.0 {
        round_fixed(
            state._max_block_buy_bnb + js_or_zero(state._second_block_buy_bnb),
            4,
        )
    } else {
        0.0
    };
    let bundle4_buyer_share = if !state._buyer_addresses.is_empty() {
        Some(round_fixed(
            100.0 * state._multi_wallet_block_buyers.len() as f64
                / state._buyer_addresses.len() as f64,
            2,
        ))
    } else {
        None
    };
    let small_bundle5_share = if !state._buyer_addresses.is_empty() {
        let n = state
            ._small_bundle5_wallet_block_count
            .as_ref()
            .map(|m| m.len() as f64)
            .unwrap_or(0.0);
        Some(round_fixed(
            100.0 * n / state._buyer_addresses.len() as f64,
            2,
        ))
    } else {
        None
    };
    let max_single_buy_tick = round_fixed(js_or_zero(state._max_single_buy_tick_bnb), 4);
    let exact_rt_wallet = if !state._buyer_addresses.is_empty() {
        Some(round_fixed(
            100.0 * state._rt_wallet_exact_count as f64
                / state._buyer_addresses.len() as f64,
            2,
        ))
    } else {
        None
    };
    let exact_rt_sell = if state._rt_total_sells > 0 {
        Some(round_fixed(
            100.0 * state._rt_exact_sell_count as f64 / state._rt_total_sells as f64,
            2,
        ))
    } else {
        None
    };
    let sb_pair_count = if state._sb_eq_bnb_pair_count != 0 {
        state._sb_eq_bnb_pair_count
    } else {
        0
    };
    let sb_pair_share = if state._sb_eq_bnb_sell_count > 0 {
        Some(round_fixed(
            100.0 * sb_pair_count as f64 / state._sb_eq_bnb_sell_count as f64,
            2,
        ))
    } else {
        None
    };
    let entry_clusters = if state._entry_bundle_buy_clusters != 0 {
        state._entry_bundle_buy_clusters
    } else {
        0
    };
    let entry_gap = state
        ._entry_bundle_pair_min_gap_sec
        .map(|g| round_fixed(g, 2));
    let first_block_share = match state._first_buy_at {
        Some(fb) if now - fb >= fp.first_block_window_ms && state.total_buy_bnb > 0.0 => {
            Some(state._first_block_buy_bnb / state.total_buy_bnb)
        }
        _ => None,
    };
    let first_block_supply_pct = if state.total_supply > 0.0 && state.first_block_number.is_some() {
        Some(round_fixed(
            state._first_block_buy_tokens / state.total_supply * 100.0,
            4,
        ))
    } else {
        None
    };

    // Need-gated reads.
    let win16 = if need("bundle2WalletBnbShareWinPct", needed_keys) {
        buy_block_win_share_pct(state, 16)
    } else {
        None
    };
    let win32 = if need("bundle2WalletBnbShareWin32Pct", needed_keys) {
        buy_block_win_share_pct(state, 32)
    } else {
        None
    };
    let (liq_med, liq_cv) = if need_any(&["blockLiquidityMedBnb", "blockLiquidityCv"], needed_keys) {
        match &state._block_liq_map {
            Some(map) if !map.is_empty() => {
                let vals: Vec<f64> = map.values().copied().collect();
                let mut sorted = vals.clone();
                sorted.sort_by(|a, b| match a.partial_cmp(b) {
                    Some(o) => o,
                    None => std::cmp::Ordering::Equal,
                });
                let med = Some(round_fixed(sorted[sorted.len() / 2], 4));
                let mut cv = None;
                if vals.len() >= 2 {
                    let mut sum = 0.0f64;
                    for v in vals.iter() {
                        sum += *v;
                    }
                    let mean = sum / vals.len() as f64;
                    if mean > 0.0 {
                        let mut sq = 0.0f64;
                        for v in vals.iter() {
                            let d = *v - mean;
                            sq += d * d;
                        }
                        cv = Some(round_fixed(
                            jsnum::sqrt(sq / vals.len() as f64) / mean,
                            3,
                        ));
                    }
                }
                (med, cv)
            }
            _ => (None, None),
        }
    } else {
        (None, None)
    };
    let single_seller = if need_any(&["singleSellerBlockSellBnb"], needed_keys) {
        match &state._sell_block_map {
            Some(map) if !map.is_empty() => {
                let mut solo = 0.0f64;
                for se in map.values() {
                    if se.wallets.len() == 1 {
                        solo += se.bnb;
                    }
                }
                round_fixed(solo, 4)
            }
            _ => 0.0,
        }
    } else {
        0.0
    };
    let first_block_total = if need("firstBlockBuyTotalBnb", needed_keys) {
        if state.first_block_number.is_some() {
            Some(round_fixed(js_or_zero(state._first_block_buy_bnb_amount), 4))
        } else {
            None
        }
    } else {
        None
    };
    let first_block_max_wallet = if need("firstBlockBuyMaxWalletBnb", needed_keys) {
        let mut max_w = -1.0f64;
        for v in state._first_block_buyer_bnb.values() {
            if *v > max_w {
                max_w = *v;
            }
        }
        if max_w >= 0.0 {
            Some(round_fixed(max_w, 4))
        } else {
            None
        }
    } else {
        None
    };
    let first_block_rise = if need("firstBlockRiseFromLaunchPct", needed_keys) {
        let last = state._first_block_last_rel_price_bnb;
        let launch_const = if ignore_launch_price_bnb {
            richer_core::launch_price::resolve_launch_price_bnb(
                state.platform.as_deref(),
                state.quote_token.as_deref(),
            )
        } else if state.launch_price_bnb > 0.0 {
            Some(state.launch_price_bnb)
        } else {
            richer_core::launch_price::resolve_launch_price_bnb(
                state.platform.as_deref(),
                state.quote_token.as_deref(),
            )
        };
        let min_rel = crate::util::js_or(state._min_rel_price_bnb, state._first_buy_price_bnb);
        let wf_launch = richer_core::launch_price::floor_launch_price_bnb(launch_const, Some(min_rel))
            .unwrap_or(state._rel_first_price_bnb);
        if last > 0.0 && wf_launch > 0.0 {
            Some(round_fixed(100.0 * (last / wf_launch - 1.0), 2))
        } else {
            None
        }
    } else {
        None
    };
    let first_block_amount_share = if need("firstBlockBuyAmountSharePct", needed_keys) {
        if state.first_block_number.is_some() && state.total_buy_bnb > 0.0 {
            Some(round_fixed(
                100.0 * state._first_block_buy_bnb_amount / state.total_buy_bnb,
                2,
            ))
        } else {
            None
        }
    } else {
        None
    };
    let (micro_count, micro_streak) =
        if need_any(&["microBundleBlockCount", "microBundleBlockStreak"], needed_keys) {
            micro_bundle_factors(state)
        } else {
            (0, 0)
        };
    let (core_count, core_ratio) =
        if need_any(&["buyAmountCoreCount", "buyAmountCoreRatio"], needed_keys) {
            buy_amount_core_factors(state)
        } else {
            (0, None)
        };
    let bundle4_median = if need("bundle4WalletPerWalletMedianBnb", needed_keys) {
        let mut vals: Vec<f64> = Vec::new();
        for inner in state._block_buy_wallet_bnb_all.values() {
            if inner.len() >= 4 {
                for v in inner.values() {
                    vals.push(*v);
                }
            }
        }
        if vals.is_empty() {
            None
        } else {
            vals.sort_by(|a, b| match a.partial_cmp(b) {
                Some(o) => o,
                None => std::cmp::Ordering::Equal,
            });
            let n = vals.len();
            let mid = n >> 1;
            let med = if n % 2 == 1 {
                vals[mid]
            } else {
                (vals[mid - 1] + vals[mid]) / 2.0
            };
            Some(round_fixed(med, 4))
        }
    } else {
        None
    };

    // ── emit all 81 keys in T4E_KEYS order ──
    for key in crate::types::T4E_KEYS.iter() {
        if FIRST_BIG_BUY_FACTOR_KEYS.contains(key) {
            continue;
        }
        let val = match *key {
            "launchBigBuyBnb" => FactorValue::Number(launch.launch_big_buy_bnb),
            "launchBundleClusterSharePct" => {
                FactorValue::Number(launch.launch_bundle_cluster_share_pct)
            }
            "launchBundleClusterSize" => {
                FactorValue::Number(launch.launch_bundle_cluster_size as f64)
            }
            "launchBundleWaveMaxBnb" => FactorValue::Number(launch.launch_bundle_wave_max_bnb),
            "launchBundleWaveMaxWalletBnb" => {
                FactorValue::Number(launch.launch_bundle_wave_max_wallet_bnb)
            }
            "launchBundleWaveMinWallets" => {
                FactorValue::Number(launch.launch_bundle_wave_min_wallets as f64)
            }
            "launchBuyBundleDominancePct" => {
                FactorValue::Number(launch.launch_buy_bundle_dominance_pct)
            }
            "launchBuyBundleWaves" => FactorValue::Number(launch.launch_buy_bundle_waves as f64),
            "launchEqualClusterBnb" => FactorValue::Number(launch.launch_equal_cluster_bnb),
            "launchEqualClusterWallets" => {
                FactorValue::Number(launch.launch_equal_cluster_wallets as f64)
            }
            "launchFirstBlockWallets" => {
                FactorValue::Number(launch.launch_first_block_wallets as f64)
            }
            "launchFirstSecondBuyBnb" => FactorValue::Number(launch.launch_first_second_buy_bnb),
            "launchFirstWaveWallets" => {
                FactorValue::Number(launch.launch_first_wave_wallets as f64)
            }
            "launchPostFirstSecondMaxWalletBuyBnb" => {
                FactorValue::Number(launch.launch_post_first_second_max_wallet_buy_bnb)
            }
            "launchSellBundleClusterSize" => {
                FactorValue::Number(launch.launch_sell_bundle_cluster_size as f64)
            }
            "bundle2WalletBnbSharePct" => opt_num(bundle2_share),
            "bundle2WalletBnbShareWin32Pct" => opt_num(win32),
            "bundle2WalletBnbShareWinPct" => opt_num(win16),
            "bundle4WalletBuyerSharePct" => opt_num(bundle4_buyer_share),
            "bundle4WalletPerWalletMedianBnb" => opt_num(bundle4_median),
            "bundleBlockDensityPct" => opt_num(block_density),
            "bundleClusterAmountRatio" => FactorValue::Number(bundle.bundle_cluster_amount_ratio),
            "bundleClusterEvenGap" => {
                FactorValue::Number(bundle.bundle_cluster_even_gap as f64)
            }
            "bundleClusterHoldCircPct" => {
                FactorValue::Number(bundle.bundle_cluster_hold_circ_pct)
            }
            "bundleClusterSameTrader" => FactorValue::Number(bundle.bundle_cluster_same_trader),
            "bundleClusterSharePct" => FactorValue::Number(bundle.bundle_cluster_share_pct),
            "bundleClusterSize" => FactorValue::Number(bundle.bundle_cluster_size as f64),
            "maxBlockBuyBnb" => FactorValue::Number(max_block_buy_bnb),
            "top2BlockBuyBnb" => FactorValue::Number(top2_block_buy_bnb),
            "evenClusterGroups" => FactorValue::Number(bundle.even_cluster_groups as f64),
            "evenClusterHoldCircPct" => {
                FactorValue::Number(bundle.even_cluster_hold_circ_pct)
            }
            "evenClusterWallets" => FactorValue::Number(bundle.even_cluster_wallets as f64),
            "top2BundleClusterHoldCircPct" => {
                FactorValue::Number(bundle.top2_bundle_cluster_hold_circ_pct)
            }
            "top3BundleClusterHoldCircPct" => {
                FactorValue::Number(bundle.top3_bundle_cluster_hold_circ_pct)
            }
            "firstBlockBuyAmountSharePct" => opt_num(first_block_amount_share),
            "firstBlockBuyMaxWalletBnb" => opt_num(first_block_max_wallet),
            "firstBlockBuyShare" => opt_num(first_block_share),
            "firstBlockBuySupplyPct" => opt_num(first_block_supply_pct),
            "firstBlockBuyTotalBnb" => opt_num(first_block_total),
            "firstBlockRiseFromLaunchPct" => opt_num(first_block_rise),
            "microBundleBlockCount" => FactorValue::Number(micro_count as f64),
            "microBundleBlockStreak" => FactorValue::Number(micro_streak as f64),
            "smallBundle5WalletBuyerSharePct" => opt_num(small_bundle5_share),
            "maxSingleBuyTickBnb" => FactorValue::Number(max_single_buy_tick),
            "singleSellerBlockSellBnb" => FactorValue::Number(single_seller),
            "sbEqBnbPairCount" => FactorValue::Number(sb_pair_count as f64),
            "sbEqBnbPairSellSharePct" => opt_num(sb_pair_share),
            "exactRoundTripSellSharePct" => opt_num(exact_rt_sell),
            "exactRoundTripWalletSharePct" => opt_num(exact_rt_wallet),
            "crossWalletExactSellCount" => {
                FactorValue::Number(state._rt_cross_exact_sell_count as f64)
            }
            "entryBundleBuyClusters" => FactorValue::Number(entry_clusters as f64),
            "entryBundlePairGapSec" => opt_num(entry_gap),
            "buyAmountCoreCount" => FactorValue::Number(core_count as f64),
            "buyAmountCoreRatio" => opt_num(core_ratio),
            "bundledAvgTradeBnb300" => FactorValue::Number(avg_trade),
            "bundledEffBuyers300" => FactorValue::Number(avg.eff_buyers as f64),
            "curBlockBuyBnb" => opt_num(cur_buy),
            "curBlockChgPct" => opt_num(cur_chg),
            "curBlockSellBundleDump" => opt_num(cur_dump),
            "curBlockSellSharePct" => opt_num(cur_sell),
            "curBlockTotalBnb" => opt_num(cur_total),
            "peakMcapBnb" => opt_num(peak_mcap),
            "prevBlockChgPct" => opt_num(prev_chg),
            "prevBlockSellSharePct" => opt_num(prev_sell),
            "sellStreakBlocks" => FactorValue::Number(sell_streak as f64),
            "blockGapLe1Pct16" => opt_num(gap16),
            "blockGapLe1Pct64" => opt_num(gap64),
            "blockLiquidityCv" => opt_num(liq_cv),
            "blockLiquidityMedBnb" => opt_num(liq_med),
            _ => FactorValue::Null,
        };
        out.insert((*key).into(), val);
    }

    // FirstBigBuy 12 keys: only when needAny; insert only needed keys.
    if need_any(&FIRST_BIG_BUY_FACTOR_KEYS, needed_keys) {
        let fbb = first_big_buy_since_factors(state, now);
        for k in FIRST_BIG_BUY_FACTOR_KEYS.iter() {
            if need(k, needed_keys) {
                if let Some(v) = fbb.get(*k) {
                    out.insert((*k).into(), v.clone());
                }
            }
        }
    }
}
