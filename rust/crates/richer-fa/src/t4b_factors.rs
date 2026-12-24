//! T4b 82-key factor emission (spec §4) — called from `build_factor_map_inner`.

use indexmap::IndexSet;

use crate::activity::{
    activity_factors_view, crowd_wallets_30s_view, parse_activity_events, tiny_buy_crowd_view,
    traded_blk_win, ActivityFactors, TinyBuyCrowd,
};
use crate::block_window::{
    max_block_rise_pct, recent_block_drop_pct, recent_max_block_rise_pct,
};
use crate::config::FactorParams;
use crate::flow::{
    blk_net_buy_ratio_pct, gmgn_router_buy_share_pct, net_buy_win_factors_view,
    trades_router_pct, NetBuyWinFactors,
};
use crate::gaps::gap_idle_factors;
use crate::momentum::{
    chg_of_window_pairs, crash_rise_factors, price_ma_slope_of_pairs,
    rebound_from_window_low_pairs, recent_ticks_buy_ts, scan_recent_ticks_with_params,
    ScanRecentResult,
};
use crate::price_back::{compute_price_back_to_almost_launch, price_back_factor_value};
use crate::quiet_burst::quiet_burst_factors;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{
    FactorValue, TimeMs, ACTIVITY_FACTOR_KEYS, NET_BUY_WIN_FACTOR_KEYS, SCAN_RECENT_FACTOR_KEYS,
    TINY_BUY_CROWD_FACTOR_KEYS,
};
use crate::util::{js_truthy_f64, round_fixed};

fn need(key: &str, needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => set.contains(key),
    }
}

fn need_any(keys: &[&str], needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => keys.iter().any(|k| set.contains(*k)),
    }
}

fn opt_num_fv(v: Option<f64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x),
        None => FactorValue::Null,
    }
}

/// Compute all T4b keys (full path when `needed = None`; §4.5 placeholders when
/// a needed-keys set is supplied).
pub(crate) fn build_t4b_factors(
    state: &mut TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    ignore_launch_price_bnb: bool,
    shared: &mut SharedFaState,
    needed: Option<&IndexSet<String>>,
    out: &mut crate::types::FactorFields,
) {
    let need_act_view = need_any(&ACTIVITY_FACTOR_KEYS, needed)
        || need_any(&TINY_BUY_CROWD_FACTOR_KEYS, needed)
        || need("crowdWallets30s", needed)
        || need_any(&NET_BUY_WIN_FACTOR_KEYS, needed);
    let need_act_anchor = need_any(&ACTIVITY_FACTOR_KEYS, needed);
    let need_act_wallet = crate::activity::activity_needs_wallet(needed);
    let act_events = if need_act_view {
        parse_activity_events(state, need_act_anchor, need_act_wallet)
    } else {
        Vec::new()
    };
    let activity: ActivityFactors = if need_any(&ACTIVITY_FACTOR_KEYS, needed) {
        activity_factors_view(state, &act_events, now_ms, fp, needed)
    } else {
        ActivityFactors::empty()
    };
    let tiny: TinyBuyCrowd = if need_any(&TINY_BUY_CROWD_FACTOR_KEYS, needed) {
        tiny_buy_crowd_view(&act_events, now_ms)
    } else {
        TinyBuyCrowd {
            count: 0,
            tiny_share_pct: None,
        }
    };
    let crowd = if need("crowdWallets30s", needed) {
        crowd_wallets_30s_view(state, &act_events, now_ms)
    } else {
        None
    };
    let traded_blk_win30s = if need("tradedBlkWin30s", needed) {
        traded_blk_win(state, now_ms, 30000.0)
    } else {
        0
    };
    let traded_blk_win60s = if need("tradedBlkWin60s", needed) {
        traded_blk_win(state, now_ms, 60000.0)
    } else {
        0
    };
    let net_buy: NetBuyWinFactors = if need_any(&NET_BUY_WIN_FACTOR_KEYS, needed) {
        net_buy_win_factors_view(&act_events, fp)
    } else {
        NetBuyWinFactors::empty()
    };
    let blk_net_buy = if need("blkNetBuyRatioPct", needed) {
        blk_net_buy_ratio_pct(state, fp)
    } else {
        None
    };

    // `_scanRecentTicks` single pass (only when a scan key is needed).
    let mut scan: Option<ScanRecentResult> = None;
    let mut rs_buy_ts = 0.0f64;
    if need_any(&SCAN_RECENT_FACTOR_KEYS, needed) {
        rs_buy_ts = recent_ticks_buy_ts(state);
        scan = Some(scan_recent_ticks_with_params(state, now_ms, rs_buy_ts, fp));
    }
    let crash_rise = crash_rise_factors(state, now_ms, fp, scan.as_ref(), rs_buy_ts);

    let qb = quiet_burst_factors(state, now_ms, ignore_launch_price_bnb);
    let gaps = gap_idle_factors(state, now_ms);

    let max5s = if js_truthy_f64(state._max5s_rise_pct) {
        round_fixed(state._max5s_rise_pct * 100.0, 2)
    } else {
        0.0
    };
    let max10s = if js_truthy_f64(state._max10s_drop_pct) {
        round_fixed(state._max10s_drop_pct, 2)
    } else {
        0.0
    };

    // priceBackToAlmostLaunch: currentVsLaunchPct is wired by T4c/T4h; in T4b
    // it is None (JS build block still runs the anchor lookup/min update).
    let current_vs_launch_pct: Option<f64> = None;
    let price_back = compute_price_back_to_almost_launch(
        current_vs_launch_pct,
        &state.token_address,
        &mut shared.cheat_gate_price_anchor,
    );

    let need_rel_pairs = need("chg3Pct", needed)
        || need("chg5Pct", needed)
        || need("chg10Pct", needed)
        || need("chg30Pct", needed)
        || need("chg60Pct", needed)
        || need("chg300Pct", needed)
        || need("priceMa60SlopePct", needed)
        || need("reboundFromLow5sPct", needed);
    let rel_pairs = if need_rel_pairs {
        crate::momentum::extract_rel_pairs(&state._rel_price_trend)
    } else {
        Vec::new()
    };
    // Activity family (31 keys).
    out.insert("actAvgTradeBnb".into(), opt_num_fv(activity.act_avg_trade_bnb));
    out.insert("actBuyBnb".into(), FactorValue::Number(activity.act_buy_bnb));
    out.insert("actBuyers".into(), FactorValue::Number(activity.act_buyers as f64));
    out.insert("actNetBnb".into(), FactorValue::Number(activity.act_net_bnb));
    out.insert(
        "actNewTraders".into(),
        FactorValue::Number(activity.act_new_traders as f64),
    );
    out.insert(
        "actNewTradersRatio".into(),
        opt_num_fv(activity.act_new_traders_ratio),
    );
    out.insert("actSellBnb".into(), FactorValue::Number(activity.act_sell_bnb));
    out.insert("actSellers".into(), FactorValue::Number(activity.act_sellers as f64));
    out.insert("actTotalBnb".into(), FactorValue::Number(activity.act_total_bnb));
    out.insert("actTotalBnb15s".into(), FactorValue::Number(activity.act_total_bnb15s));
    out.insert("actTotalBnb300s".into(), FactorValue::Number(activity.act_total_bnb300s));
    out.insert("actTotalBnb30s".into(), FactorValue::Number(activity.act_total_bnb30s));
    out.insert("actTotalBnb60Ex15".into(), FactorValue::Number(activity.act_total_bnb60_ex15));
    out.insert(
        "actTotalBnb60Ex15Buy".into(),
        FactorValue::Number(activity.act_total_bnb60_ex15_buy),
    );
    out.insert("actTotalBnb60s".into(), FactorValue::Number(activity.act_total_bnb60s));
    out.insert("actTotalBnb90Ex60".into(), FactorValue::Number(activity.act_total_bnb90_ex60));
    out.insert(
        "actTotalBnb90Ex60Buy".into(),
        FactorValue::Number(activity.act_total_bnb90_ex60_buy),
    );
    out.insert("actTotalBnb90s".into(), FactorValue::Number(activity.act_total_bnb90s));
    out.insert("actTraders".into(), FactorValue::Number(activity.act_traders as f64));
    out.insert(
        "actTradersPerBnb".into(),
        opt_num_fv(activity.act_traders_per_bnb),
    );
    out.insert("actTrades".into(), FactorValue::Number(activity.act_trades as f64));
    out.insert("actTradesPerSec".into(), FactorValue::Number(activity.act_trades_per_sec));
    out.insert(
        "actTradesPerSec30s".into(),
        FactorValue::Number(activity.act_trades_per_sec30s),
    );
    out.insert("anchor15sMaxBuyBnb".into(), FactorValue::Number(activity.anchor15s_max_buy_bnb));
    out.insert(
        "anchorTickIsBuy".into(),
        FactorValue::Number(activity.anchor_tick_is_buy as f64),
    );
    out.insert("buyTickBnb".into(), opt_num_fv(activity.buy_tick_bnb));
    out.insert("tailBuyBnb4s".into(), FactorValue::Number(activity.tail_buy_bnb4s));
    out.insert("tailBuyBnb6s".into(), FactorValue::Number(activity.tail_buy_bnb6s));
    out.insert("splitBuyBnb90".into(), FactorValue::Number(activity.split_buy_bnb90));
    out.insert(
        "splitBuySharePct90".into(),
        opt_num_fv(activity.split_buy_share_pct90),
    );
    out.insert(
        "splitBuyWallets90".into(),
        FactorValue::Number(activity.split_buy_wallets90 as f64),
    );

    // QuietExit / quiet / burst.
    out.insert("quietExitBigBuyers".into(), opt_num_fv(qb.quiet_exit_big_buyers));
    out.insert("quietExitEndWithSell".into(), opt_num_fv(qb.quiet_exit_end_with_sell));
    out.insert(
        "quietExitLatchHoldPct".into(),
        opt_num_fv(qb.quiet_exit_latch_hold_pct),
    );
    out.insert(
        "quietExitOthersBuyBnb".into(),
        opt_num_fv(qb.quiet_exit_others_buy_bnb),
    );
    out.insert(
        "quietExitTailBuyBnbEx".into(),
        opt_num_fv(qb.quiet_exit_tail_buy_bnb_ex),
    );
    out.insert(
        "quietExitVsLaunchPct".into(),
        opt_num_fv(qb.quiet_exit_vs_launch_pct),
    );
    out.insert("quietSpanMs".into(), FactorValue::Number(qb.quiet_span_ms));
    out.insert("quietSurgeBuyBnb".into(), FactorValue::Number(qb.quiet_surge_buy_bnb));
    out.insert("quietSurgeSec".into(), opt_num_fv(qb.quiet_surge_sec));
    out.insert("quietSurgeSellBnb".into(), FactorValue::Number(qb.quiet_surge_sell_bnb));
    out.insert("burstStallMs".into(), FactorValue::Number(qb.burst_stall_ms));
    out.insert("burstWaveBuyBnb".into(), FactorValue::Number(qb.burst_wave_buy_bnb));
    out.insert(
        "burstWaveBuyN".into(),
        FactorValue::Number(qb.burst_wave_buy_n as f64),
    );
    out.insert("burstWaveSec".into(), opt_num_fv(qb.burst_wave_sec));
    out.insert("burstWaveSellBnb".into(), FactorValue::Number(qb.burst_wave_sell_bnb));

    // Gaps / idle.
    out.insert(
        "idleSecSinceLastSubstantialTick".into(),
        opt_num_fv(gaps.idle_since_last_substantial),
    );
    out.insert(
        "idleSecSinceLastTick".into(),
        opt_num_fv(gaps.idle_since_last_tick),
    );
    out.insert(
        "maxTickGapAfter20TradesSec".into(),
        opt_num_fv(gaps.max_tick_gap_after20),
    );
    out.insert("maxTickGapSec".into(), opt_num_fv(gaps.max_tick_gap));
    out.insert(
        "prevTickGapBlocks".into(),
        match gaps.prev_tick_gap_blocks {
            Some(x) => FactorValue::Number(x as f64),
            None => FactorValue::Null,
        },
    );
    out.insert("prevTickGapSec".into(), opt_num_fv(gaps.prev_tick_gap_sec));
    out.insert(
        "secSinceLastLongTickGap".into(),
        opt_num_fv(gaps.sec_since_last_long_tick_gap),
    );

    // Block windows / tiny / crowd / net-buy / router.
    out.insert("tradedBlkWin30s".into(), FactorValue::Number(traded_blk_win30s as f64));
    out.insert("tradedBlkWin60s".into(), FactorValue::Number(traded_blk_win60s as f64));
    out.insert("buyCount60s".into(), FactorValue::Number(tiny.count as f64));
    out.insert("tinyBuySharePct60s".into(), opt_num_fv(tiny.tiny_share_pct));
    out.insert(
        "crowdWallets30s".into(),
        match crowd {
            Some(x) => FactorValue::Number(x as f64),
            None => FactorValue::Null,
        },
    );
    out.insert(
        "tradesNetBuyRatioLongWin".into(),
        opt_num_fv(net_buy.ratio_long),
    );
    out.insert(
        "tradesNetBuyRatioShortWin".into(),
        opt_num_fv(net_buy.ratio_short),
    );
    out.insert(
        "tradesNetBuyShortWinBnb".into(),
        FactorValue::Number(net_buy.short_bnb),
    );
    out.insert("blkNetBuyRatioPct".into(), opt_num_fv(blk_net_buy));
    out.insert("tradesRouterPct".into(), FactorValue::Number(trades_router_pct(state)));
    out.insert(
        "gmgnRouterBuySharePct".into(),
        opt_num_fv(gmgn_router_buy_share_pct(state)),
    );

    // Block rise/drop chain.
    out.insert(
        "maxBlockDropPct".into(),
        opt_num_fv(state._max_block_drop_pct),
    );
    out.insert(
        "maxBlockRisePct".into(),
        opt_num_fv(max_block_rise_pct(state)),
    );
    out.insert(
        "recentMaxBlockRisePct".into(),
        opt_num_fv(recent_max_block_rise_pct(state, now_ms)),
    );
    out.insert(
        "recentBlockDropPct".into(),
        if need("recentBlockDropPct", needed) {
            opt_num_fv(recent_block_drop_pct(state))
        } else {
            FactorValue::Null
        },
    );

    // Momentum.
    out.insert("max5sRisePct".into(), FactorValue::Number(max5s));
    out.insert("max10sDropPct".into(), FactorValue::Number(max10s));
    out.insert(
        "chg3Pct".into(),
        opt_num_fv(if need("chg3Pct", needed) {
            chg_of_window_pairs(&rel_pairs, 3.0)
        } else {
            None
        }),
    );
    out.insert(
        "chg5Pct".into(),
        opt_num_fv(if need("chg5Pct", needed) {
            chg_of_window_pairs(&rel_pairs, 5.0)
        } else {
            None
        }),
    );
    out.insert(
        "chg10Pct".into(),
        opt_num_fv(if need("chg10Pct", needed) {
            chg_of_window_pairs(&rel_pairs, 10.0)
        } else {
            None
        }),
    );
    out.insert(
        "chg30Pct".into(),
        opt_num_fv(if need("chg30Pct", needed) {
            chg_of_window_pairs(&rel_pairs, 30.0)
        } else {
            None
        }),
    );
    out.insert(
        "chg60Pct".into(),
        opt_num_fv(if need("chg60Pct", needed) {
            chg_of_window_pairs(&rel_pairs, 60.0)
        } else {
            None
        }),
    );
    out.insert(
        "chg300Pct".into(),
        opt_num_fv(if need("chg300Pct", needed) {
            chg_of_window_pairs(&rel_pairs, 300.0)
        } else {
            None
        }),
    );
    out.insert(
        "priceMa60SlopePct".into(),
        opt_num_fv(if need("priceMa60SlopePct", needed) {
            price_ma_slope_of_pairs(&rel_pairs)
        } else {
            None
        }),
    );
    out.insert(
        "reboundFromLow5sPct".into(),
        opt_num_fv(if need("reboundFromLow5sPct", needed) {
            rebound_from_window_low_pairs(&rel_pairs, 5.0)
        } else {
            None
        }),
    );
    out.insert(
        "crashSpeedPctPerSec".into(),
        FactorValue::Number(crash_rise.crash_speed_pct_per_sec),
    );
    out.insert("risePct5m".into(), opt_num_fv(crash_rise.rise_pct_5m));
    out.insert("riseVel5m".into(), opt_num_fv(crash_rise.rise_vel_5m));
    out.insert("priceBackToAlmostLaunch".into(), price_back_factor_value(price_back));

}
