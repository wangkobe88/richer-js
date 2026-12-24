//! T4e current/previous block state write + read points and peak mcap (spec §6.7.2/§6.8).

use crate::entry_small_sell::{
    ENTRY_SMALL_SELL_LOOSE05_MAX_MEDIAN_BNB, ENTRY_SMALL_SELL_LOOSE05_MIN_NO_PRIOR_BUY_SHARE,
    ENTRY_SMALL_SELL_LOOSE05_MIN_WALLETS, ENTRY_SMALL_SELL_MAX_PRIOR_BUY_SHARE,
    ENTRY_SMALL_SELL_MAX_WALLET_BNB, ENTRY_SMALL_SELL_MIN_WALLET_BNB,
    ENTRY_SMALL_SELL_MIN_WALLETS,
};
use crate::state::TokenState;
use crate::types::{BlkCur, PrevBlockStat, TimeMs};
use crate::util::round_fixed;

/// JS `_updateCurBlockTick(state, blockNumber, isBuy, bnbAmount, ts)`.
pub(crate) fn update_cur_block_tick(
    state: &mut TokenState,
    block_number: Option<i64>,
    is_buy: bool,
    bnb_amount: f64,
    ts: TimeMs,
) {
    let bn = match block_number {
        Some(b) => b,
        None => return,
    };
    let mut rollover = false;
    match &state._blk_cur {
        None => {
            state._blk_cur = Some(BlkCur::new(bn));
        }
        Some(cur) => {
            if bn > cur.bn {
                rollover = true;
            } else if bn < cur.bn {
                return;
            }
        }
    }
    if rollover {
        let (cur_bn, old_total, cur_sell, cur_rel_close) = match &state._blk_cur {
            Some(c) => (
                c.bn,
                c.buy_bnb + c.sell_bnb,
                c.sell_bnb,
                c.rel_close,
            ),
            None => return,
        };
        let prev_sell_share_pct = if old_total > 0.0 {
            Some(round_fixed(100.0 * cur_sell / old_total, 2))
        } else {
            None
        };
        let prev_prev_close = state._prev_closed_blk_close;
        let closing_close = match cur_rel_close {
            Some(v) => Some(v),
            None => state._prev_closed_blk_close,
        };
        let prev_chg_pct = match (closing_close, prev_prev_close) {
            (Some(cc), Some(ppc)) if ppc > 0.0 => {
                Some(round_fixed((cc / ppc - 1.0) * 100.0, 2))
            }
            _ => None,
        };
        let streak = match prev_sell_share_pct {
            Some(p) if p >= 50.0 => state._sell_streak_blocks + 1,
            _ => 0,
        };
        state._sell_streak_blocks = streak;
        state._prev_block_stat = Some(PrevBlockStat {
            bn: cur_bn,
            sell_share_pct: prev_sell_share_pct,
            chg_pct: prev_chg_pct,
            sell_streak_blocks: streak,
        });
        let new_prev_close = match cur_rel_close {
            Some(v) => Some(v),
            None => state._prev_closed_blk_close,
        };
        state._prev_closed_blk_close = new_prev_close;
        state._blk_cur = Some(BlkCur::new(bn));
    }
    if let Some(cur) = state._blk_cur.as_mut() {
        if ts.is_finite() {
            cur.last_ts = Some(ts);
        }
        if is_buy {
            cur.buy_trades += 1;
        } else {
            cur.sell_trades += 1;
        }
        if bnb_amount > 0.0 {
            if is_buy {
                cur.buy_bnb += bnb_amount;
            } else {
                cur.sell_bnb += bnb_amount;
            }
        }
    }
}

/// JS `_updateCurBlockReliable(state, blockNumber, priceBnb, logIdx)`.
pub(crate) fn update_cur_block_reliable(
    state: &mut TokenState,
    block_number: Option<i64>,
    price_bnb: f64,
    log_index: Option<i64>,
) {
    let bn = match block_number {
        Some(b) => b,
        None => return,
    };
    let cur = match state._blk_cur.as_mut() {
        Some(c) => c,
        None => return,
    };
    if bn != cur.bn {
        return;
    }
    cur.rel_close = Some(price_bnb);
    cur.rel_log_idx = log_index;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct CurBlockPriceFactors {
    pub cur_block_chg_pct: Option<f64>,
    pub cur_block_total_bnb: Option<f64>,
    pub cur_block_sell_share_pct: Option<f64>,
    pub cur_block_buy_bnb: Option<f64>,
}

/// JS `_curBlockPriceFactors(state)`.
pub fn cur_block_price_factors(state: &TokenState) -> CurBlockPriceFactors {
    let cur = match &state._blk_cur {
        Some(c) => c,
        None => return CurBlockPriceFactors::default(),
    };
    let prev = state._prev_closed_blk_close;
    let chg = match (cur.rel_close, prev) {
        (Some(rc), Some(p)) if p > 0.0 => {
            Some(round_fixed((rc / p - 1.0) * 100.0, 2))
        }
        _ => None,
    };
    let total = cur.buy_bnb + cur.sell_bnb;
    let sell_share = if total > 0.0 {
        Some(round_fixed(100.0 * cur.sell_bnb / total, 2))
    } else {
        None
    };
    CurBlockPriceFactors {
        cur_block_chg_pct: chg,
        cur_block_total_bnb: Some(round_fixed(total, 4)),
        cur_block_sell_share_pct: sell_share,
        cur_block_buy_bnb: Some(round_fixed(cur.buy_bnb, 4)),
    }
}

/// JS `_prevBlockPriceFactors(state)`.
pub fn prev_block_price_factors(state: &TokenState) -> (Option<f64>, Option<f64>, i64) {
    match &state._prev_block_stat {
        None => (None, None, state._sell_streak_blocks),
        Some(st) => (
            st.sell_share_pct,
            st.chg_pct,
            state._sell_streak_blocks,
        ),
    }
}

/// JS `_peakMcapFactor(state)`.
pub fn peak_mcap_factor(state: &TokenState) -> Option<f64> {
    if !(state._rel_highest_price_bnb > 0.0) || !(state.total_supply > 0.0) {
        return None;
    }
    Some(round_fixed(
        state._rel_highest_price_bnb * state.total_supply,
        4,
    ))
}

/// JS `_curBlockSellBundleDump(state)`: always number 1/0 or null.
pub fn cur_block_sell_bundle_dump(state: &TokenState) -> Option<f64> {
    let cur = match &state._blk_cur {
        Some(c) => c,
        None => return None,
    };
    let bn = cur.bn;
    let e = match state
        ._entry_small_sell_blocks
        .as_ref()
        .and_then(|b| b.get(&bn))
    {
        Some(e) if !e.per_w.is_empty() => e,
        _ => return Some(0.0),
    };
    let fb_map = state._wallet_first_buy_block.as_ref();
    let lo = ENTRY_SMALL_SELL_MIN_WALLET_BNB;
    let hi = ENTRY_SMALL_SELL_MAX_WALLET_BNB + 1e-9;
    let mut vals: Vec<f64> = Vec::with_capacity(e.per_w.len());
    let mut q = 0i64;
    let mut q_no_prior = 0i64;
    let mut no_prior_all = 0i64;
    for (w, v) in e.per_w.iter() {
        vals.push(*v);
        let no_prior = match fb_map.and_then(|m| m.get(w)) {
            None => true,
            Some(fb) => *fb > bn,
        };
        if no_prior {
            no_prior_all += 1;
        }
        if *v >= lo && *v <= hi {
            q += 1;
            if no_prior {
                q_no_prior += 1;
            }
        }
    }
    if q >= ENTRY_SMALL_SELL_MIN_WALLETS
        && (q - q_no_prior) as f64 / q as f64
            <= ENTRY_SMALL_SELL_MAX_PRIOR_BUY_SHARE + 1e-9
    {
        return Some(1.0);
    }
    let n = e.per_w.len() as i64;
    if n >= ENTRY_SMALL_SELL_LOOSE05_MIN_WALLETS
        && no_prior_all as f64 / n as f64
            >= ENTRY_SMALL_SELL_LOOSE05_MIN_NO_PRIOR_BUY_SHARE - 1e-9
        && cur.sell_bnb > cur.buy_bnb
    {
        vals.sort_by(|a, b| match a.partial_cmp(b) {
            Some(o) => o,
            None => std::cmp::Ordering::Equal,
        });
        let n_us = n as usize;
        let med = if n_us % 2 == 1 {
            vals[(n_us - 1) / 2]
        } else {
            (vals[n_us / 2 - 1] + vals[n_us / 2]) / 2.0
        };
        if med <= ENTRY_SMALL_SELL_LOOSE05_MAX_MEDIAN_BNB {
            return Some(1.0);
        }
    }
    Some(0.0)
}

