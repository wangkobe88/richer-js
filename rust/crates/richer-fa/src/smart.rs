//! T4d smart-money position peak tracking (spec §4.2.3) and smart big-position reads.

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{SmartPosEv, SmartPosPeak, SmartPosState};
use crate::util::round_fixed;

pub const SMART_POS_KEEP_EVTS: usize = 128;

/// JS `_smartPosStep(c, evs, from, to)`: advance cursor in place.
pub fn smart_pos_step(c: &mut SmartPosState, evs: &[SmartPosEv], from: usize, to: usize) {
    let mut i = from;
    while i < to && i < evs.len() {
        let e = &evs[i];
        c.net += e.d;
        if e.t > 0.0 {
            c.bt += e.t;
            c.bb += e.b;
        }
        let pos = if c.net > 0.0 { c.net } else { 0.0 };
        if pos > c.pk {
            c.pk = pos;
        }
        let pc = pos * (if c.bt > 0.0 { c.bb / c.bt } else { 0.0 });
        if pc > c.pc {
            c.pc = pc;
        }
        i += 1;
    }
}

/// JS `_smartPosReplay(p)`: cur <- base replayed over sorted evs.
pub fn smart_pos_replay(p: &mut SmartPosPeak) {
    let mut c = p.base;
    let len = p.evs.len();
    let evs = &p.evs;
    smart_pos_step(&mut c, evs, 0, len);
    p.cur = c;
}

/// JS `_noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, seq)`.
pub fn note_smart_position(
    state: &mut TokenState,
    wallet_addr: &str,
    is_buy: bool,
    bnb_amount: f64,
    token_amount: f64,
    seq: f64,
) {
    let key = wallet_addr.to_lowercase();
    let p = state
        ._smart_pos_peak
        .entry(key)
        .or_insert_with(SmartPosPeak::default);
    p.evs.push(SmartPosEv {
        s: seq,
        d: if is_buy { token_amount } else { -token_amount },
        t: if is_buy { token_amount } else { 0.0 },
        b: if is_buy { bnb_amount } else { 0.0 },
    });
    let late = seq < p.last_seq;
    if seq > p.last_seq {
        p.last_seq = seq;
    }
    if late || p.evs.len() > SMART_POS_KEEP_EVTS * 2 {
        if late {
            p.evs.sort_by(|a, b| match a.s.partial_cmp(&b.s) {
                Some(o) => o,
                None => std::cmp::Ordering::Equal,
            });
        }
        smart_pos_replay(p);
        if p.evs.len() > SMART_POS_KEEP_EVTS * 2 {
            let cut = p.evs.len() - SMART_POS_KEEP_EVTS;
            let mut nb = p.base;
            {
                let evs = &p.evs;
                smart_pos_step(&mut nb, evs, 0, cut);
            }
            p.base = nb;
            p.evs = p.evs[cut..].to_vec();
        }
        return;
    }
    let len = p.evs.len();
    let evs = &p.evs;
    smart_pos_step(&mut p.cur, evs, len - 1, len);
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SmartBigPos {
    pub remain_pct: Option<f64>,
    pub wallets: i64,
}

/// JS `smartBigPosRemainPct`/`smartBigPosWallets` read block.
pub fn smart_big_pos_read(
    state: &TokenState,
    fp: &FactorParams,
    shared: &SharedFaState,
) -> SmartBigPos {
    let roster_active = matches!(&shared.smart_money_wallets, Some(s) if !s.is_empty());
    if !roster_active || state._smart_pos_peak.is_empty() {
        return SmartBigPos {
            remain_pct: None,
            wallets: 0,
        };
    }
    let line = fp.smart_unwind_big_pos_bnb;
    let mut wallets = 0i64;
    let mut pk = 0.0f64;
    let mut net = 0.0f64;
    for p in state._smart_pos_peak.values() {
        let c = &p.cur;
        if !(c.pc >= line) || !(c.pk > 0.0) {
            continue;
        }
        wallets += 1;
        pk += c.pk;
        if c.net > 0.0 {
            net += c.net;
        }
    }
    let remain_pct = if wallets > 0 && pk > 0.0 {
        Some(round_fixed(net / pk * 100.0, 1))
    } else {
        None
    };
    SmartBigPos {
        remain_pct,
        wallets,
    }
}
