//! T4d `_dumpQualOf` / `_dumpBetter` / `_dumpScan` / `_dumpTouch` and the
//! `_walletDump` write point (spec §4.2.9).

use crate::state::TokenState;
use crate::types::{DumpBest, DumpSell, TimeMs, WalletDumpRec};

#[derive(Debug, Clone, PartialEq)]
pub struct DumpQual {
    pub mb: f64,
    pub last_sell_ts: TimeMs,
}

/// JS `_dumpQualOf(r)`.
pub fn dump_qual_of(r: Option<&WalletDumpRec>) -> Option<DumpQual> {
    let r = r?;
    if !(r.mb > 0.0) {
        return None;
    }
    let s1 = r.s1?;
    let s2 = r.s2?;
    if !(s1.seq > r.ms && s2.seq > r.ms) {
        return None;
    }
    Some(DumpQual {
        mb: r.mb,
        last_sell_ts: s1.ts,
    })
}

/// JS string `<` over UTF-16 code units (ASCII addresses identical to bytes).
pub fn js_string_lt(a: &str, b: &str) -> bool {
    let mut ia = a.encode_utf16();
    let mut ib = b.encode_utf16();
    loop {
        match (ia.next(), ib.next()) {
            (None, None) => return false,
            (None, Some(_)) => return true,
            (Some(_), None) => return false,
            (Some(x), Some(y)) => {
                if x != y {
                    return x < y;
                }
            }
        }
    }
}

/// JS static `_dumpBetter(q, wallet, best)`.
pub fn dump_better(q: &DumpQual, wallet: &str, best: Option<&DumpBest>) -> bool {
    match best {
        None => true,
        Some(b) => q.mb > b.mb || (q.mb == b.mb && js_string_lt(wallet, &b.wallet)),
    }
}

/// JS `_dumpScan(state)`: full rescan in `_walletDump` insertion order.
pub fn dump_scan(state: &TokenState) -> Option<DumpBest> {
    let mut best: Option<DumpBest> = None;
    for (addr, r) in state._wallet_dump.iter() {
        if let Some(q) = dump_qual_of(Some(r)) {
            if dump_better(&q, addr, best.as_ref()) {
                best = Some(DumpBest {
                    wallet: addr.clone(),
                    mb: q.mb,
                    last_sell_ts: q.last_sell_ts,
                });
            }
        }
    }
    best
}

/// JS `_dumpTouch(state, addr)`: maintain `_dumpBest` invariant O(1).
pub fn dump_touch(state: &mut TokenState, addr: &str) {
    let q = dump_qual_of(state._wallet_dump.get(addr));
    let best_matches = match &state._dump_best {
        Some(b) => b.wallet == addr,
        None => false,
    };
    if best_matches {
        match q {
            Some(q) => {
                if let Some(best) = state._dump_best.as_mut() {
                    best.mb = q.mb;
                    best.last_sell_ts = q.last_sell_ts;
                }
            }
            None => {
                state._dump_best = dump_scan(state);
            }
        }
        return;
    }
    if let Some(q) = q {
        if dump_better(&q, addr, state._dump_best.as_ref()) {
            state._dump_best = Some(DumpBest {
                wallet: addr.to_string(),
                mb: q.mb,
                last_sell_ts: q.last_sell_ts,
            });
        }
    }
}

/// Wallet segment step 15 (JS L3941–3957): update `_walletDump` and `_dumpTouch`.
pub fn dump_record_tick(
    state: &mut TokenState,
    wallet_addr: &str,
    is_buy: bool,
    bnb_amount: f64,
    ts: TimeMs,
    block_number: Option<i64>,
    log_index: Option<i64>,
) {
    if !(bnb_amount > 0.0) {
        return;
    }
    let seq: f64 = match block_number {
        Some(bn) => {
            (bn as f64) * 1e7 + log_index.map(|li| li as f64).unwrap_or(0.0)
        }
        None => {
            state._dump_arrival_seq = if state._dump_arrival_seq == 0 {
                1
            } else {
                state._dump_arrival_seq + 1
            };
            state._dump_arrival_seq as f64
        }
    };
    let rec = state
        ._wallet_dump
        .entry(wallet_addr.to_string())
        .or_insert_with(WalletDumpRec::default);
    if is_buy {
        if bnb_amount > rec.mb || (bnb_amount == rec.mb && seq < rec.ms) {
            rec.mb = bnb_amount;
            rec.ms = seq;
        }
    } else {
        let s = DumpSell { seq, ts };
        let replace_s1 = match &rec.s1 {
            None => true,
            Some(x) => seq > x.seq,
        };
        if replace_s1 {
            rec.s2 = rec.s1;
            rec.s1 = Some(s);
        } else {
            let replace_s2 = match &rec.s2 {
                None => true,
                Some(x) => seq > x.seq,
            };
            if replace_s2 {
                rec.s2 = Some(s);
            }
        }
    }
    dump_touch(state, wallet_addr);
}
