//! T4d smart-inflow state machine (spec §4.4).

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{InflowEntity, JsKey, TimeMs};
use crate::util::js_max2;

/// JS `_isInflowWallet(walletAddr)`: raw (case-sensitive) roster lookup.
pub fn is_inflow_wallet(wallet_addr: &str, shared: &SharedFaState) -> bool {
    if let Some(f) = &shared.famous_copy_wallets {
        if !f.is_empty() && f.contains(wallet_addr) {
            return true;
        }
    }
    if let Some(s) = &shared.smart_money_wallets {
        if !s.is_empty() && s.contains(wallet_addr) {
            return true;
        }
    }
    false
}

/// JS `_noteSmartInflow(state, wallet, priceBnb, bnbAmount, tokenAmount, ts,
/// blockNumber, isBuy)`.
#[allow(clippy::too_many_arguments)]
pub fn note_smart_inflow(
    state: &mut TokenState,
    wallet: &JsKey,
    price_bnb: f64,
    bnb_amount: f64,
    token_amount: f64,
    ts: TimeMs,
    block_number: Option<&JsKey>,
    is_buy: bool,
    fp: &FactorParams,
) {
    let bn = match block_number {
        Some(b) => b,
        None => return,
    };
    if !(price_bnb > 0.0) {
        return;
    }
    if is_buy {
        if let Some(&idx) = state._inflow_entities.get(wallet) {
            state._inflow_entity_pool[idx].bought_tok += token_amount;
            return;
        }
        let mut matched: Option<usize> = None;
        for idx in 0..state._inflow_entity_pool.len() {
            let e = &state._inflow_entity_pool[idx];
            if &e.blk == bn {
                let denom = js_max2(e.amt, bnb_amount);
                let rel = (e.amt - bnb_amount).abs() / denom;
                if rel < fp.inflow_mirror_amt_tol {
                    matched = Some(idx);
                    break;
                }
            }
        }
        if let Some(idx) = matched {
            let e = &mut state._inflow_entity_pool[idx];
            e.amt += bnb_amount;
            e.first_tok += token_amount;
            e.bought_tok += token_amount;
            state._inflow_entities.insert(wallet.clone(), idx);
            eval_inflow_event(state, fp);
            return;
        }
        let idx = state._inflow_entity_pool.len();
        state._inflow_entity_pool.push(InflowEntity {
            ts,
            blk: bn.clone(),
            price: price_bnb,
            amt: bnb_amount,
            first_tok: token_amount,
            bought_tok: token_amount,
            sold_tok: 0.0,
        });
        state._inflow_entities.insert(wallet.clone(), idx);
        eval_inflow_event(state, fp);
    } else if let Some(&idx) = state._inflow_entities.get(wallet) {
        state._inflow_entity_pool[idx].sold_tok += token_amount;
    }
}

/// JS `_evalInflowEvent(state)`.
pub fn eval_inflow_event(state: &mut TokenState, fp: &FactorParams) {
    if state._inflow_event_at.is_some() {
        return;
    }
    let mut found: Option<TimeMs> = None;
    {
        let pool = &state._inflow_entity_pool;
        let n = pool.len();
        let mut order: Vec<usize> = (0..n).collect();
        order.sort_by(|&a, &b| match pool[a].ts.partial_cmp(&pool[b].ts) {
            Some(o) => o,
            None => std::cmp::Ordering::Equal,
        });
        let mut j = 2usize;
        while j < n {
            let e_idx = order[j];
            let e_ts = pool[e_idx].ts;
            let mut prior: Vec<usize> = Vec::new();
            for k in 0..j {
                let x_idx = order[k];
                if e_ts - pool[x_idx].ts <= fp.inflow_window_ms {
                    prior.push(x_idx);
                }
            }
            if prior.len() < 2 {
                j += 1;
                continue;
            }
            let mut chain: Vec<usize> = prior.clone();
            chain.push(e_idx);
            let mut strict = true;
            for i in 1..chain.len() {
                let cur = &pool[chain[i]];
                let prev = &pool[chain[i - 1]];
                if !(cur.price >= prev.price * (1.0 - fp.inflow_price_tol)) {
                    strict = false;
                    break;
                }
            }
            if !strict {
                j += 1;
                continue;
            }
            if fp.inflow_presence_min_ratio > 0.0 {
                let mut present = true;
                for &p_idx in &prior {
                    let x = &pool[p_idx];
                    if !((x.bought_tok - x.sold_tok)
                        >= x.first_tok * fp.inflow_presence_min_ratio)
                    {
                        present = false;
                        break;
                    }
                }
                if !present {
                    j += 1;
                    continue;
                }
            }
            let mut amt = 0.0f64;
            for &c_idx in &chain {
                amt += pool[c_idx].amt;
            }
            if amt > fp.inflow_max_chain_bnb {
                j += 1;
                continue;
            }
            found = Some(e_ts);
            break;
        }
    }
    if let Some(t) = found {
        state._inflow_event_at = Some(t);
    }
}

/// JS `smartInflowReady` read.
pub fn smart_inflow_ready(state: &TokenState, now: TimeMs, fp: &FactorParams) -> f64 {
    match state._inflow_event_at {
        None => 0.0,
        Some(ev) => {
            if now - ev <= fp.inflow_ready_hold_ms {
                1.0
            } else {
                0.0
            }
        }
    }
}
