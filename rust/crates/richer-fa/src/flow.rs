//! T4b net-buy windows, block-flow ratio, router share reads (spec §5.4/§5.5).

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::util::{js_math_max_values, round_fixed};

#[derive(Debug, Clone)]
pub struct NetBuyWinFactors {
    pub ratio_short: Option<f64>,
    pub short_bnb: f64,
    pub ratio_long: Option<f64>,
}

impl NetBuyWinFactors {
    pub fn empty() -> Self {
        Self {
            ratio_short: None,
            short_bnb: 0.0,
            ratio_long: None,
        }
    }
}

fn tail_start(len: usize, m: f64) -> usize {
    let raw = len as f64 - m;
    if raw.is_nan() {
        return len;
    }
    let start = js_math_max_values(&[0.0, raw]);
    if start.is_nan() || start >= len as f64 {
        return len;
    }
    if start <= 0.0 {
        return 0;
    }
    start as usize
}

/// `_netBuyWinFactors(state)` (JS L8073–8095).
pub fn net_buy_win_factors(state: &TokenState, fp: &FactorParams) -> NetBuyWinFactors {
    let events = crate::activity::parse_activity_events(state, false, false);
    net_buy_win_factors_view(&events, fp)
}

pub(crate) fn net_buy_win_factors_view(
    events: &[crate::activity::ActEv<'_>],
    fp: &FactorParams,
) -> NetBuyWinFactors {
    if events.is_empty() {
        return NetBuyWinFactors::empty();
    }
    let len = events.len();
    let mut wb = 0.0f64;
    let mut sell_bnb = 0.0f64;
    for e in &events[tail_start(len, fp.net_buy_win_trades)..] {
        let bnb = e.bnb;
        if e.buy {
            wb += bnb;
        } else {
            sell_bnb += bnb;
        }
    }
    let mut lb = 0.0f64;
    let mut lsell = 0.0f64;
    for e in &events[tail_start(len, fp.net_buy_win_long_trades)..] {
        let bnb = e.bnb;
        if e.buy {
            lb += bnb;
        } else {
            lsell += bnb;
        }
    }
    NetBuyWinFactors {
        short_bnb: round_fixed(wb, 4),
        ratio_short: Some(if wb > 0.0 {
            round_fixed((wb - sell_bnb) / wb * 100.0, 2)
        } else {
            -100.0
        }),
        ratio_long: Some(if lb > 0.0 {
            round_fixed((lb - lsell) / lb * 100.0, 2)
        } else {
            -100.0
        }),
    }
}

/// `_blkNetBuyRatioPct(state)` (JS L8105–8119).
pub fn blk_net_buy_ratio_pct(state: &TokenState, fp: &FactorParams) -> Option<f64> {
    if state._blk_flow.is_empty() {
        return None;
    }
    let max_bn = state._blk_flow_max;
    if !(max_bn >= 0) {
        return None;
    }
    let lo = max_bn as f64 - fp.net_buy_win_blocks;
    let mut b = 0.0f64;
    let mut s = 0.0f64;
    for (bn, v) in state._blk_flow.iter() {
        let bn_f = *bn as f64;
        if bn_f > lo && bn_f <= max_bn as f64 {
            b += v.b;
            s += v.s;
        }
    }
    let tot = b + s;
    if !(tot > 0.0) {
        return None;
    }
    Some(round_fixed((b - s) / tot * 100.0, 2))
}

/// `tradesRouterPct` (JS L11001–11008).
pub fn trades_router_pct(state: &TokenState) -> f64 {
    if state.total_buy_bnb > 0.0 {
        round_fixed(
            state.total_router_buy_bnb / state.total_buy_bnb * 100.0,
            2,
        )
    } else {
        0.0
    }
}

/// `gmgnRouterBuySharePct` (JS L11010–11017).
pub fn gmgn_router_buy_share_pct(state: &TokenState) -> Option<f64> {
    if state.total_router_buy_bnb > 0.0 {
        Some(round_fixed(
            state.gmgn_router_buy_bnb / state.total_router_buy_bnb * 100.0,
            2,
        ))
    } else {
        None
    }
}
