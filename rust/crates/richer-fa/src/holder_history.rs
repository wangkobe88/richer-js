//! holderHistory state (T404, JS L6082–6235): direct/deferred writers,
//! deferred replay rebuild, and 7-key shape factor emission.

use indexmap::{IndexMap, IndexSet};

use crate::state::TokenState;
use crate::types::{
    FactorValue, HolderHistoryBlockRec, HolderHistorySnap, T4C_HOLDER_HISTORY_FACTOR_KEYS,
};
use crate::util::js_or_zero;

pub const HOLDER_HISTORY_RECENT_BLOCKS: usize = 4;
pub const HOLDER_FAST_DRAWDOWN_MIN_ABS: f64 = 3.0;
pub const HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS: i64 = 3;
pub const HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS: i64 = 4;
pub const HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS: f64 = 2000.0;
pub const HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP: f64 = 5.0;

fn finite_ts(ts: Option<f64>) -> Option<f64> {
    match ts {
        Some(v) if v.is_finite() => Some(v),
        _ => None,
    }
}

/// `_recordHolderHistoryDirect(state, blockNumber, ts)`.
pub fn record_holder_history_direct(
    state: &mut TokenState,
    block_number: i64,
    ts: Option<f64>,
) {
    state._holder_history_deferred = false;
    let tsv = finite_ts(ts);
    let hc = state.holder_count;
    let arr = &mut state._holder_history_snapshots;
    if !arr.is_empty() {
        let last_idx = arr.len() - 1;
        if arr[last_idx].block == block_number {
            arr[last_idx].count = hc;
            if let Some(t) = tsv {
                match arr[last_idx].ts {
                    None => arr[last_idx].ts = Some(t),
                    Some(lt) => {
                        if t < lt {
                            arr[last_idx].ts = Some(t);
                        }
                    }
                }
            }
            return;
        }
        if block_number > arr[last_idx].block {
            arr.push(HolderHistorySnap {
                block: block_number,
                count: hc,
                ts: tsv,
            });
            return;
        }
        let mut i = arr.len() as i64 - 1;
        while i >= 0 {
            let idx = i as usize;
            if arr[idx].block == block_number {
                arr[idx].count = hc;
                if let Some(t) = tsv {
                    match arr[idx].ts {
                        None => arr[idx].ts = Some(t),
                        Some(lt) => {
                            if t < lt {
                                arr[idx].ts = Some(t);
                            }
                        }
                    }
                }
                return;
            }
            if arr[idx].block < block_number {
                arr.insert(
                    idx + 1,
                    HolderHistorySnap {
                        block: block_number,
                        count: hc,
                        ts: tsv,
                    },
                );
                return;
            }
            i -= 1;
        }
        arr.insert(
            0,
            HolderHistorySnap {
                block: block_number,
                count: hc,
                ts: tsv,
            },
        );
        return;
    }
    arr.push(HolderHistorySnap {
        block: block_number,
        count: hc,
        ts: tsv,
    });
}

/// `_recordHolderHistoryDeferred(state, blockNumber, ts, walletAddr, isBuy, tokenAmount)`.
pub fn record_holder_history_deferred(
    state: &mut TokenState,
    block_number: i64,
    ts: Option<f64>,
    wallet_addr: Option<&str>,
    is_buy: bool,
    token_amount: f64,
) {
    state._holder_history_deferred = true;
    if state._holder_history_blocks_map.is_none() {
        state._holder_history_blocks_map = Some(IndexMap::new());
    }
    if let Some(map) = state._holder_history_blocks_map.as_mut() {
        let rec = map.entry(block_number).or_insert_with(|| HolderHistoryBlockRec {
            block: block_number,
            ts: None,
            deltas: IndexMap::new(),
        });
        if let Some(t) = ts {
            if t.is_finite() {
                let update = match rec.ts {
                    None => true,
                    Some(cur) => t < cur,
                };
                if update {
                    rec.ts = Some(t);
                }
            }
        }
        if let Some(w) = wallet_addr {
            if !w.is_empty() && token_amount > 0.0 {
                let delta = if is_buy { token_amount } else { -token_amount };
                let prev = js_or_zero(rec.deltas.get(w).copied().unwrap_or(0.0));
                rec.deltas.insert(w.to_string(), prev + delta);
            }
        }
    }
    state._holder_history_dirty = true;
}

/// `_rebuildHolderHistory(state)` — replay block map ascending from count 0.
pub fn rebuild_holder_history(state: &mut TokenState) {
    let mut snapshots: Vec<HolderHistorySnap> = Vec::new();
    if let Some(map) = &state._holder_history_blocks_map {
        if !map.is_empty() {
            let mut blocks: Vec<&HolderHistoryBlockRec> = map.values().collect();
            blocks.sort_by(|a, b| a.block.cmp(&b.block));
            let mut nets: IndexMap<String, f64> = IndexMap::new();
            let mut count: i64 = 0;
            for rec in blocks {
                for (wallet, delta) in rec.deltas.iter() {
                    let prev = js_or_zero(nets.get(wallet).copied().unwrap_or(0.0));
                    let cur = prev + *delta;
                    nets.insert(wallet.clone(), cur);
                    if prev <= 0.0 && cur > 0.0 {
                        count += 1;
                    } else if prev > 0.0 && cur <= 0.0 {
                        count -= 1;
                    }
                }
                snapshots.push(HolderHistorySnap {
                    block: rec.block,
                    count,
                    ts: rec.ts,
                });
            }
        }
    }
    state._holder_history_snapshots = snapshots;
    state._holder_history_dirty = false;
}

#[derive(Debug, Clone, Copy)]
struct DrawdownCand {
    abs: f64,
    drop_blocks: f64,
    recovery_blocks: f64,
    recovery_ms: f64,
    jump: f64,
    peak_block: i64,
}

fn cand_better(cand: &DrawdownCand, best: &DrawdownCand) -> bool {
    cand.abs > best.abs || (cand.abs == best.abs && cand.peak_block < best.peak_block)
}

/// `_holderHistoryFactors(state)` (rebuilds deferred dirty first). When
/// `needed` is `Some`, emits only whitelisted keys present in the set (JS
/// `for (const k of HOLDER_HISTORY_FACTOR_KEYS) if (_need(k))`).
pub fn holder_history_factors(
    state: &mut TokenState,
    needed: Option<&IndexSet<String>>,
) -> IndexMap<String, FactorValue> {
    if state._holder_history_deferred && state._holder_history_dirty {
        rebuild_holder_history(state);
    }
    let snaps = &state._holder_history_snapshots;
    let len = snaps.len();
    let mut recent4: Option<f64> = None;
    let mut hit: Option<f64> = if len >= 2 { Some(0.0) } else { None };
    let mut chosen_metrics: Option<(f64, f64, f64, f64, f64)> = None;
    if len >= HOLDER_HISTORY_RECENT_BLOCKS + 1 {
        recent4 = Some(
            (snaps[len - 1].count - snaps[len - 1 - HOLDER_HISTORY_RECENT_BLOCKS].count) as f64,
        );
    }
    if len >= 2 {
        let mut run_max = -1.0f64;
        let mut best_hit: Option<DrawdownCand> = None;
        let mut best_speed: Option<DrawdownCand> = None;
        let max_look_blocks = HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS
            + HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS;
        for p in 0..len {
            let cp = snaps[p].count as f64;
            let is_running_max = cp >= run_max;
            if cp > run_max {
                run_max = cp;
            }
            if !is_running_max {
                continue;
            }
            let mut rec_idx: Option<usize> = None;
            let mut trough_idx: Option<usize> = None;
            let mut min_c = f64::INFINITY;
            for j in (p + 1)..len {
                if snaps[j].block - snaps[p].block > max_look_blocks {
                    break;
                }
                let cj = snaps[j].count as f64;
                if cj >= cp {
                    rec_idx = Some(j);
                    break;
                }
                if cj < min_c {
                    min_c = cj;
                    trough_idx = Some(j);
                }
            }
            let (rec_i, trough_i) = match (rec_idx, trough_idx) {
                (Some(r), Some(t)) => (r, t),
                _ => continue,
            };
            let abs = cp - min_c;
            let drop_blocks = snaps[trough_i].block - snaps[p].block;
            let recovery_blocks = snaps[rec_i].block - snaps[trough_i].block;
            let t0 = snaps[trough_i].ts;
            let t1 = snaps[rec_i].ts;
            let recovery_ms = match (t0, t1) {
                (Some(a), Some(b)) if a.is_finite() && b.is_finite() => b - a,
                _ => continue,
            };
            if recovery_ms < 0.0 {
                continue;
            }
            let mut jump = 0.0f64;
            for j in (trough_i + 1)..=rec_i {
                let dj = (snaps[j].count - snaps[j - 1].count) as f64;
                if dj > jump {
                    jump = dj;
                }
            }
            if drop_blocks > HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS
                || recovery_blocks > HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS
                || recovery_ms > HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS
            {
                continue;
            }
            let cand = DrawdownCand {
                abs,
                drop_blocks: drop_blocks as f64,
                recovery_blocks: recovery_blocks as f64,
                recovery_ms,
                jump,
                peak_block: snaps[p].block,
            };
            let replace_speed = match best_speed {
                None => true,
                Some(bs) => cand_better(&cand, &bs),
            };
            if replace_speed {
                best_speed = Some(cand);
            }
            if abs >= HOLDER_FAST_DRAWDOWN_MIN_ABS && jump >= HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP
            {
                hit = Some(1.0);
                let replace_hit = match best_hit {
                    None => true,
                    Some(bh) => cand_better(&cand, &bh),
                };
                if replace_hit {
                    best_hit = Some(cand);
                }
            }
        }
        if let Some(c) = best_hit.or(best_speed) {
            chosen_metrics = Some((
                c.abs,
                c.drop_blocks,
                c.recovery_blocks,
                c.recovery_ms,
                c.jump,
            ));
        }
    }
    let values: [(&str, FactorValue); 7] = [
        (
            "holderRecent4BlockNetChange",
            match recent4 {
                Some(x) => FactorValue::Number(x),
                None => FactorValue::Null,
            },
        ),
        (
            "holderFastDrawdownHit",
            match hit {
                Some(x) => FactorValue::Number(x),
                None => FactorValue::Null,
            },
        ),
        (
            "holderFastDrawdownAbs",
            match chosen_metrics {
                Some((a, _, _, _, _)) => FactorValue::Number(a),
                None => FactorValue::Null,
            },
        ),
        (
            "holderFastDrawdownDropBlocks",
            match chosen_metrics {
                Some((_, d, _, _, _)) => FactorValue::Number(d),
                None => FactorValue::Null,
            },
        ),
        (
            "holderFastDrawdownRecoveryBlocks",
            match chosen_metrics {
                Some((_, _, rb, _, _)) => FactorValue::Number(rb),
                None => FactorValue::Null,
            },
        ),
        (
            "holderFastDrawdownRecoveryMs",
            match chosen_metrics {
                Some((_, _, _, rm, _)) => FactorValue::Number(rm),
                None => FactorValue::Null,
            },
        ),
        (
            "holderFastDrawdownReboundJump",
            match chosen_metrics {
                Some((_, _, _, _, j)) => FactorValue::Number(j),
                None => FactorValue::Null,
            },
        ),
    ];
    let mut out: IndexMap<String, FactorValue> = IndexMap::new();
    for (i, (k, v)) in values.into_iter().enumerate() {
        let key_str = T4C_HOLDER_HISTORY_FACTOR_KEYS[i];
        let wanted = match needed {
            None => true,
            Some(set) => set.contains(key_str),
        };
        if wanted {
            out.insert(k.to_string(), v);
        }
    }
    out
}
