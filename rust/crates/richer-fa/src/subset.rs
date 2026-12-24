//! M1-T4i dedicated subset fast path (`_buildSubsetFactorMap`, JS L9192–9747).
//!
//! Computes only requested keys (plus the 12 organic dependency keys when
//! `secSinceOrganicShape` is requested). Formulas are verbatim mirrors of the
//! JS subset function / shared slice helpers; the full path is never invoked.

use indexmap::IndexMap;
use richer_core::jsnum;
use richer_core::launch_price::{floor_launch_price_bnb, resolve_launch_price_bnb};

use crate::activity::{activity_factors_view, parse_activity_events, traded_blk_win, ActivityFactors};
use crate::block_tables::buy_block_win_share_pct;
use crate::concentration::{max_block_buy_circ_pct, sweep_block_stats};
use crate::config::FactorParams;
use crate::cur_block::{cur_block_price_factors, cur_block_sell_bundle_dump, peak_mcap_factor, prev_block_price_factors};
use crate::dip;
use crate::epr;
use crate::famous::famous_sell_window_bnb;
use crate::flow::{gmgn_router_buy_share_pct, trades_router_pct};
use crate::launch::launch_bundle_factors;
use crate::market;

use crate::organic;
use crate::quiet_burst;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::t4c_factors::per_token_launch;
use crate::trend_cognition::{
    block_rise_leg_factors, traded_block_chg_factors,
};
use crate::types::{
    FactorMap, FactorValue, LifetimeVolume, TimeMs, ACTIVITY_FACTOR_KEYS, CIRC_DEN_FACTOR_KEYS,
    CUR_BLOCK_FACTOR_KEYS,
    LAUNCH_BUNDLE_FACTOR_KEYS, SELLPOINT_BLOCK_EXTRA_KEYS, SWEEP_BLOCK_FACTOR_KEYS,
    T4C_TREND_COG_FACTOR_KEYS, T4C_WINDOW_FLOOR_FACTOR_KEYS,
};
use crate::util::{
    js_max2, js_max_zero, js_math_min_values, js_or, js_or_zero, js_truthy_f64, round_fixed,
};

const QUIET_FACTOR_KEYS: [&str; 10] = [
    "quietSpanMs",
    "quietSurgeBuyBnb",
    "quietSurgeSellBnb",
    "quietSurgeSec",
    "quietExitVsLaunchPct",
    "quietExitBigBuyers",
    "quietExitOthersBuyBnb",
    "quietExitTailBuyBnbEx",
    "quietExitEndWithSell",
    "quietExitLatchHoldPct",
];

fn opt_num(v: Option<f64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x),
        None => FactorValue::Null,
    }
}

fn opt_i64(v: Option<i64>) -> FactorValue {
    match v {
        Some(x) => FactorValue::Number(x as f64),
        None => FactorValue::Null,
    }
}

fn opt_str(v: &Option<String>) -> FactorValue {
    match v {
        Some(s) => FactorValue::StrOwned(s.clone()),
        None => FactorValue::Null,
    }
}

#[allow(clippy::too_many_arguments)]
fn activity_value(a: &ActivityFactors, key: &str) -> FactorValue {
    match key {
        "actAvgTradeBnb" => opt_num(a.act_avg_trade_bnb),
        "actBuyBnb" => FactorValue::Number(a.act_buy_bnb),
        "actBuyers" => FactorValue::Number(a.act_buyers as f64),
        "actNetBnb" => FactorValue::Number(a.act_net_bnb),
        "actNewTraders" => FactorValue::Number(a.act_new_traders as f64),
        "actNewTradersRatio" => opt_num(a.act_new_traders_ratio),
        "actSellBnb" => FactorValue::Number(a.act_sell_bnb),
        "actSellers" => FactorValue::Number(a.act_sellers as f64),
        "actTotalBnb" => FactorValue::Number(a.act_total_bnb),
        "actTotalBnb15s" => FactorValue::Number(a.act_total_bnb15s),
        "actTotalBnb300s" => FactorValue::Number(a.act_total_bnb300s),
        "actTotalBnb30s" => FactorValue::Number(a.act_total_bnb30s),
        "actTotalBnb60Ex15" => FactorValue::Number(a.act_total_bnb60_ex15),
        "actTotalBnb60Ex15Buy" => FactorValue::Number(a.act_total_bnb60_ex15_buy),
        "actTotalBnb60s" => FactorValue::Number(a.act_total_bnb60s),
        "actTotalBnb90Ex60" => FactorValue::Number(a.act_total_bnb90_ex60),
        "actTotalBnb90Ex60Buy" => FactorValue::Number(a.act_total_bnb90_ex60_buy),
        "actTotalBnb90s" => FactorValue::Number(a.act_total_bnb90s),
        "actTraders" => FactorValue::Number(a.act_traders as f64),
        "actTradersPerBnb" => opt_num(a.act_traders_per_bnb),
        "actTrades" => FactorValue::Number(a.act_trades as f64),
        "actTradesPerSec" => FactorValue::Number(a.act_trades_per_sec),
        "actTradesPerSec30s" => FactorValue::Number(a.act_trades_per_sec30s),
        "anchor15sMaxBuyBnb" => FactorValue::Number(a.anchor15s_max_buy_bnb),
        "anchorTickIsBuy" => FactorValue::Number(a.anchor_tick_is_buy as f64),
        "buyTickBnb" => opt_num(a.buy_tick_bnb),
        "splitBuyBnb90" => FactorValue::Number(a.split_buy_bnb90),
        "splitBuySharePct90" => opt_num(a.split_buy_share_pct90),
        "splitBuyWallets90" => FactorValue::Number(a.split_buy_wallets90 as f64),
        "tailBuyBnb4s" => FactorValue::Number(a.tail_buy_bnb4s),
        "tailBuyBnb6s" => FactorValue::Number(a.tail_buy_bnb6s),
        _ => FactorValue::Null,
    }
}

fn launch_value(l: &crate::types::LaunchFrozen, key: &str) -> FactorValue {
    match key {
        "launchBigBuyBnb" => FactorValue::Number(l.launch_big_buy_bnb),
        "launchBundleClusterSharePct" => FactorValue::Number(l.launch_bundle_cluster_share_pct),
        "launchBundleClusterSize" => FactorValue::Number(l.launch_bundle_cluster_size as f64),
        "launchEqualClusterWallets" => FactorValue::Number(l.launch_equal_cluster_wallets as f64),
        "launchEqualClusterBnb" => FactorValue::Number(l.launch_equal_cluster_bnb),
        "launchFirstBlockWallets" => FactorValue::Number(l.launch_first_block_wallets as f64),
        "launchFirstWaveWallets" => FactorValue::Number(l.launch_first_wave_wallets as f64),
        "launchSellBundleClusterSize" => {
            FactorValue::Number(l.launch_sell_bundle_cluster_size as f64)
        }
        "launchBuyBundleWaves" => FactorValue::Number(l.launch_buy_bundle_waves as f64),
        "launchBuyBundleDominancePct" => FactorValue::Number(l.launch_buy_bundle_dominance_pct),
        "launchBundleWaveMinWallets" => {
            FactorValue::Number(l.launch_bundle_wave_min_wallets as f64)
        }
        "launchBundleWaveMaxBnb" => FactorValue::Number(l.launch_bundle_wave_max_bnb),
        "launchBundleWaveMaxWalletBnb" => {
            FactorValue::Number(l.launch_bundle_wave_max_wallet_bnb)
        }
        "launchFirstSecondBuyBnb" => FactorValue::Number(l.launch_first_second_buy_bnb),
        "launchPostFirstSecondMaxWalletBuyBnb" => {
            FactorValue::Number(l.launch_post_first_second_max_wallet_buy_bnb)
        }
        _ => FactorValue::Null,
    }
}

/// JS `_buildSubsetFactorMap(state, now, neededKeys)`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_subset_factor_map_inner(
    state: &mut TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    shared: &mut SharedFaState,
    lifetime_volumes: &IndexMap<String, LifetimeVolume>,
    ignore_launch_price_bnb: bool,
    requested: &crate::keys::FastKeySet,
) -> FactorMap {
    let want_organic = requested.contains_key("secSinceOrganicShape");
    let missing_dep = want_organic
        && organic::ORGANIC_SHAPE_DEPENDENCY_KEYS
            .iter()
            .any(|k| !requested.contains_key(k));
    let eff_owned: Option<crate::keys::FastKeySet> = if missing_dep {
        let mut s = requested.clone();
        for k in organic::ORGANIC_SHAPE_DEPENDENCY_KEYS {
            s.insert(k);
        }
        Some(s)
    } else {
        None
    };
    let eff: &crate::keys::FastKeySet = match &eff_owned {
        Some(s) => s,
        None => requested,
    };
    let need = |k: &str| eff.contains_key(k);
    let need_any = |ks: &[&str]| ks.iter().any(|k| eff.contains_key(*k));

    let mut factors = FactorMap::with_capacity(eff.len());
    let bnb_usd = js_or_zero(state.last_implied_bnb_usd);
    let current_price_bnb = js_or_zero(state.current_price_bnb);
    let first_price_bnb = js_or(state.first_price_bnb, current_price_bnb);
    let current_price = if bnb_usd > 0.0 {
        current_price_bnb * bnb_usd
    } else {
        0.0
    };
    let first_price = if bnb_usd > 0.0 {
        first_price_bnb * bnb_usd
    } else {
        0.0
    };
    let age = if js_truthy_f64(state.created_at_ms) {
        (now_ms - state.created_at_ms) / 60000.0
    } else {
        0.0
    };
    let token_age_sec = if js_truthy_f64(state.created_at_ms) {
        (now_ms - state.created_at_ms) / 1000.0
    } else {
        0.0
    };
    let since_first_trade_sec = if state._first_trade_at_ms > 0.0 {
        Some((now_ms - state._first_trade_at_ms) / 1000.0)
    } else {
        None
    };
    let early_return = if first_price_bnb > 0.0 && current_price_bnb > 0.0 {
        ((current_price_bnb - first_price_bnb) / first_price_bnb) * 100.0
    } else {
        0.0
    };
    let rise_speed = if age > 0.0 { early_return / age } else { 0.0 };
    let drawdown_from_highest =
        if state.highest_price_bnb > 0.0 && current_price_bnb > 0.0 {
            ((current_price_bnb - state.highest_price_bnb) / state.highest_price_bnb) * 100.0
        } else {
            0.0
        };

    // ── identity / scalars ──
    if need("platform") {
        let v = match &state.platform {
            Some(s) if !s.is_empty() => FactorValue::StrOwned(s.clone()),
            _ => FactorValue::Null,
        };
        factors.fields.insert("platform".into(), v);
    }
    if need("age") {
        factors.insert_number("age", age);
    }
    if need("tokenAgeSec") {
        factors.insert_number("tokenAgeSec", token_age_sec);
    }
    if need("sinceFirstTradeSec") {
        factors
            .fields
            .insert("sinceFirstTradeSec".into(), opt_num(since_first_trade_sec));
    }
    if need("currentPrice") {
        factors.insert_number("currentPrice", current_price);
    }
    if need("currentPriceBnb") {
        factors.insert_number("currentPriceBnb", current_price_bnb);
    }
    if need("firstPrice") {
        factors.insert_number("firstPrice", first_price);
    }
    if need("firstPriceBnb") {
        factors.insert_number("firstPriceBnb", first_price_bnb);
    }
    if need("earlyReturn") {
        factors.insert_number("earlyReturn", early_return);
    }
    if need("riseSpeed") {
        factors.insert_number("riseSpeed", rise_speed);
    }
    if need("highestPrice") {
        factors.insert_number(
            "highestPrice",
            if bnb_usd > 0.0 {
                state.highest_price_bnb * bnb_usd
            } else {
                0.0
            },
        );
    }
    if need("drawdownFromHighest") {
        factors.insert_number("drawdownFromHighest", drawdown_from_highest);
    }

    // ── market snapshot 14 ──
    if need_any(&market::MARKET_SNAPSHOT_FACTOR_KEYS) {
        let mkt = market::get_market_snapshot(shared, now_ms, fp);
        let mn = |f: fn(&market::MarketSnapshot) -> f64| match &mkt {
            Some(m) => FactorValue::Number(f(m)),
            None => FactorValue::Null,
        };
        let mo = |f: fn(&market::MarketSnapshot) -> Option<f64>| match &mkt {
            Some(m) => opt_num(f(m)),
            None => FactorValue::Null,
        };
        for k in market::MARKET_SNAPSHOT_FACTOR_KEYS {
            if !need(k) {
                continue;
            }
            let v = match k {
                "marketNewbornCount1h" => mn(|m| m.newborn1h),
                "marketRocketRate30m" => mo(|m| m.rocket_rate),
                "marketYoungMeanRet30m" => mo(|m| m.young_mean_ret_pct),
                "marketDeathRate30m" => mo(|m| m.death_rate),
                "marketFlowBsRatio10m" => mo(|m| m.flow_bs_ratio),
                "marketBuyBnb10m" => mn(|m| m.flow_buy_bnb),
                "marketSellBnb10m" => mn(|m| m.flow_sell_bnb),
                "marketTotalBnb10m" => mn(|m| m.total_bnb),
                "marketTradeCount10m" => mn(|m| m.trade_count),
                "marketActiveWallets10m" => mn(|m| m.active_wallets),
                "marketActiveBuyers10m" => mn(|m| m.active_buyers),
                "marketActiveSellers10m" => mn(|m| m.active_sellers),
                "marketAvgTradeBnb10m" => mo(|m| m.avg_trade_bnb),
                "marketBnbPerWallet10m" => mo(|m| m.bnb_per_wallet),
                _ => FactorValue::Null,
            };
            factors.fields.insert(k.into(), v);
        }
    }

    // ── dip / shakeout 5 ──
    if need_any(&dip::DIP_FACTOR_KEYS) {
        let d = dip::dip_factors(state, now_ms);
        if need("dipActive") {
            factors.insert_number("dipActive", d.active);
        }
        if need("dipTriggerDropPct") {
            factors.insert_number("dipTriggerDropPct", d.trigger_drop_pct);
        }
        if need("dipPreHighMcap") {
            factors
                .fields
                .insert("dipPreHighMcap".into(), opt_num(d.pre_high_mcap));
        }
        if need("dipReboundPct") {
            factors.insert_number("dipReboundPct", d.rebound_pct);
        }
        if need("shakeoutReclaim") {
            factors.insert_number("shakeoutReclaim", d.shakeout_reclaim);
        }
    }

    // ── block liquidity 2 (inline mirror of JS subset) ──
    if need_any(&["blockLiquidityMedBnb", "blockLiquidityCv"]) {
        let mut liq_med = None;
        let mut liq_cv = None;
        if let Some(map) = &state._block_liq_map {
            if !map.is_empty() {
                let vals: Vec<f64> = map.values().copied().collect();
                let mut sorted = vals.clone();
                sorted.sort_by(|a, b| match a.partial_cmp(b) {
                    Some(o) => o,
                    None => std::cmp::Ordering::Equal,
                });
                liq_med = Some(round_fixed(sorted[sorted.len() / 2], 4));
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
                        liq_cv = Some(round_fixed(
                            jsnum::sqrt(sq / vals.len() as f64) / mean,
                            3,
                        ));
                    }
                }
            }
        }
        if need("blockLiquidityMedBnb") {
            factors
                .fields
                .insert("blockLiquidityMedBnb".into(), opt_num(liq_med));
        }
        if need("blockLiquidityCv") {
            factors
                .fields
                .insert("blockLiquidityCv".into(), opt_num(liq_cv));
        }
    }

    // ── market cap / launch anchor family ──
    if need("marketCap") {
        factors.insert_number(
            "marketCap",
            if state.total_supply > 0.0 && current_price_bnb > 0.0 {
                current_price_bnb * state.total_supply
            } else {
                0.0
            },
        );
    }
    if need("mcapFromPeakPct") {
        let v = if state.total_supply > 0.0
            && current_price_bnb > 0.0
            && state.highest_price_bnb > 0.0
        {
            Some(round_fixed(
                100.0 * (1.0 - current_price_bnb / state.highest_price_bnb),
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("mcapFromPeakPct".into(), opt_num(v));
    }
    if need("athVsLaunchPct") {
        let v = if state._rel_highest_price_bnb > 0.0 && state._rel_first_price_bnb > 0.0 {
            Some(round_fixed(
                (state._rel_highest_price_bnb / state._rel_first_price_bnb - 1.0) * 100.0,
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("athVsLaunchPct".into(), opt_num(v));
    }

    let has_cheat_anchor = !state.token_address.is_empty()
        && shared
            .cheat_gate_price_anchor
            .as_ref()
            .map_or(false, |m| m.contains_key(&state.token_address));
    let need_launch_anchor = need("currentVsLaunchPct")
        || need("athVsFloorPct")
        || need("launchMinVsFloorPct")
        || need("currentVsFloorPct")
        || need("firstBlockRiseFromLaunchPct")
        || need_any(&T4C_WINDOW_FLOOR_FACTOR_KEYS)
        || has_cheat_anchor;
    let per_launch = per_token_launch(state, ignore_launch_price_bnb);
    let floor_with_min = floor_launch_price_bnb(
        per_launch,
        Some(js_or(state._min_rel_price_bnb, state._first_buy_price_bnb)),
    );
    let launch_anchor = if need_launch_anchor {
        match floor_with_min {
            Some(v) => v,
            None => state._rel_first_price_bnb,
        }
    } else {
        0.0
    };
    let floor_with_first_buy =
        floor_launch_price_bnb(per_launch, Some(state._first_buy_price_bnb));

    let need_cur_vs_launch = need("currentVsLaunchPct");
    let mut cur_vs_launch_val: Option<f64> = None;
    if need_cur_vs_launch || has_cheat_anchor {
        if !(state._rel_price_bnb > 0.0) {
            cur_vs_launch_val = None;
        } else if launch_anchor > 0.0 {
            cur_vs_launch_val = Some(round_fixed(
                100.0 * (state._rel_price_bnb / launch_anchor - 1.0),
                2,
            ));
        } else {
            cur_vs_launch_val = None;
        }
    }
    if need_cur_vs_launch {
        factors
            .fields
            .insert("currentVsLaunchPct".into(), opt_num(cur_vs_launch_val));
    }
    if has_cheat_anchor {
        if let Some(map) = shared.cheat_gate_price_anchor.as_mut() {
            if let Some(anchor) = map.get_mut(&state.token_address) {
                if let Some(vs) = cur_vs_launch_val {
                    anchor.min_vs_launch = match anchor.min_vs_launch {
                        None => Some(vs),
                        Some(cur) => Some(js_math_min_values(&[cur, vs])),
                    };
                }
            }
        }
    }
    if need("athVsFloorPct") {
        let v = if !(state._rel_highest_price_bnb > 0.0) {
            None
        } else if launch_anchor > 0.0 {
            Some(round_fixed(
                100.0 * (state._rel_highest_price_bnb / launch_anchor - 1.0),
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("athVsFloorPct".into(), opt_num(v));
    }
    if need("launchConstVsPct") {
        let v = if !(state._rel_price_bnb > 0.0) {
            None
        } else {
            match resolve_launch_price_bnb(state.platform.as_deref(), state.quote_token.as_deref())
            {
                Some(c) if c > 0.0 => Some(round_fixed(
                    100.0 * (state._rel_price_bnb / c - 1.0),
                    2,
                )),
                _ => None,
            }
        };
        factors
            .fields
            .insert("launchConstVsPct".into(), opt_num(v));
    }
    if need("launchMinVsFloorPct") {
        let v = if !(state._min_rel_price_bnb > 0.0) {
            None
        } else {
            match floor_with_first_buy {
                Some(f) if f > 0.0 => Some(round_fixed(
                    100.0 * (state._min_rel_price_bnb / f - 1.0),
                    2,
                )),
                _ => None,
            }
        };
        factors
            .fields
            .insert("launchMinVsFloorPct".into(), opt_num(v));
    }
    if need("currentVsFloorPct") {
        let v = if !(state._rel_price_bnb > 0.0) {
            None
        } else {
            match floor_with_first_buy {
                Some(f) if f > 0.0 => Some(round_fixed(
                    100.0 * (state._rel_price_bnb / f - 1.0),
                    2,
                )),
                _ => None,
            }
        };
        factors
            .fields
            .insert("currentVsFloorPct".into(), opt_num(v));
    }

    // ── popularity / counts / volume ──
    if need("holders") {
        factors.insert_number("holders", state.holder_count as f64);
    }
    if need("holdersExDust") {
        factors.insert_number("holdersExDust", state.holder_count_ex_dust as f64);
    }
    if need("tradeCount") {
        factors.insert_number("tradeCount", state.trade_count as f64);
    }
    if need("buyCount") {
        factors.insert_number("buyCount", state.buy_count as f64);
    }
    if need("sellCount") {
        factors.insert_number("sellCount", state.sell_count as f64);
    }
    if need("uniqueTraderCount") {
        factors.insert_number("uniqueTraderCount", state.unique_traders.len() as f64);
    }
    if need("buyVolumeBnb") {
        factors.insert_number("buyVolumeBnb", state.total_buy_bnb);
    }
    if need("lifetimeBuyVolumeBnb") || need("lifetimeTradeVolumeBnb") {
        let lv = lifetime_volumes.get(&state.token_address);
        if need("lifetimeBuyVolumeBnb") {
            factors.insert_number("lifetimeBuyVolumeBnb", lv.map(|v| v.buy).unwrap_or(0.0));
        }
        if need("lifetimeTradeVolumeBnb") {
            factors.insert_number(
                "lifetimeTradeVolumeBnb",
                lv.map(|v| v.buy + v.sell).unwrap_or(0.0),
            );
        }
    }
    if need("freshWalletHoldPct") {
        let v = if shared.fresh_profiles_injected {
            let all = js_or_zero(state._all_hold_tokens.flatten().unwrap_or(0.0));
            if all > 0.0 {
                let fresh = js_or_zero(state._fresh_hold_tokens.flatten().unwrap_or(0.0));
                Some(round_fixed((fresh / all) * 100.0, 2))
            } else {
                Some(0.0)
            }
        } else {
            None
        };
        factors
            .fields
            .insert("freshWalletHoldPct".into(), opt_num(v));
    }
    if need("buyWallets") {
        factors.insert_number("buyWallets", state._buyer_addresses.len() as f64);
    }
    if need("txVolumeU24h") {
        factors.insert_number(
            "txVolumeU24h",
            if bnb_usd > 0.0 {
                (state.total_buy_bnb + state.total_sell_bnb) * bnb_usd
            } else {
                0.0
            },
        );
    }
    if need("tvl") {
        factors.insert_number(
            "tvl",
            if bnb_usd > 0.0 {
                state.last_funds_bnb * bnb_usd
            } else {
                0.0
            },
        );
    }
    if need("tradesRouterPct") {
        factors.insert_number("tradesRouterPct", trades_router_pct(state));
    }
    if need("gmgnRouterBuySharePct") {
        factors
            .fields
            .insert("gmgnRouterBuySharePct".into(), opt_num(gmgn_router_buy_share_pct(state)));
    }
    if need("bigBuyersCount") {
        factors.insert_number("bigBuyersCount", state.big_buyers_count as f64);
    }
    if need("bigBuyersHeldDust") {
        factors.insert_number("bigBuyersHeldDust", state.big_buyers_held_dust as f64);
    }

    // ── entry/exit latch keys ──
    if need("boughtByPointType") {
        factors
            .fields
            .insert("boughtByPointType".into(), opt_str(&state._bought_by_point_type));
    }
    if need("entryActTotalBnb30s") {
        factors.fields.insert(
            "entryActTotalBnb30s".into(),
            opt_num(state._entry_act_total_bnb30s),
        );
    }
    if need("entryWeakZhuangShape") {
        factors.fields.insert(
            "entryWeakZhuangShape".into(),
            opt_i64(state._entry_weak_zhuang_shape),
        );
    }
    if need("lastExitKind") {
        factors
            .fields
            .insert("lastExitKind".into(), opt_str(&state._last_exit_kind));
    }
    if need("secSinceLastExit") {
        let v = match state._last_exit_at {
            Some(at) if now_ms.is_finite() => {
                Some(js_max_zero(round_fixed((now_ms - at) / 1000.0, 2)))
            }
            _ => None,
        };
        factors
            .fields
            .insert("secSinceLastExit".into(), opt_num(v));
    }
    if need("rebought") {
        factors.fields.insert("rebought".into(), opt_i64(state._rebought));
    }
    if need("lastExitWeakZhuang") {
        factors.fields.insert(
            "lastExitWeakZhuang".into(),
            opt_i64(state._last_exit_weak_zhuang),
        );
    }

    // ── quiet / burst ──
    if need_any(&QUIET_FACTOR_KEYS) {
        let qb = quiet_burst::quiet_burst_factors(state, now_ms, ignore_launch_price_bnb);
        if need("quietSpanMs") {
            factors.insert_number("quietSpanMs", qb.quiet_span_ms);
        }
        if need("quietSurgeBuyBnb") {
            factors.insert_number("quietSurgeBuyBnb", qb.quiet_surge_buy_bnb);
        }
        if need("quietSurgeSellBnb") {
            factors.insert_number("quietSurgeSellBnb", qb.quiet_surge_sell_bnb);
        }
        if need("quietSurgeSec") {
            factors
                .fields
                .insert("quietSurgeSec".into(), opt_num(qb.quiet_surge_sec));
        }
        if need("quietExitVsLaunchPct") {
            factors.fields.insert(
                "quietExitVsLaunchPct".into(),
                opt_num(qb.quiet_exit_vs_launch_pct),
            );
        }
        if need("quietExitBigBuyers") {
            factors.fields.insert(
                "quietExitBigBuyers".into(),
                opt_num(qb.quiet_exit_big_buyers),
            );
        }
        if need("quietExitOthersBuyBnb") {
            factors.fields.insert(
                "quietExitOthersBuyBnb".into(),
                opt_num(qb.quiet_exit_others_buy_bnb),
            );
        }
        if need("quietExitTailBuyBnbEx") {
            factors.fields.insert(
                "quietExitTailBuyBnbEx".into(),
                opt_num(qb.quiet_exit_tail_buy_bnb_ex),
            );
        }
        if need("quietExitEndWithSell") {
            factors.fields.insert(
                "quietExitEndWithSell".into(),
                opt_num(qb.quiet_exit_end_with_sell),
            );
        }
        if need("quietExitLatchHoldPct") {
            factors.fields.insert(
                "quietExitLatchHoldPct".into(),
                opt_num(qb.quiet_exit_latch_hold_pct),
            );
        }
    }

    // ── block gap / bundle rhythm ──
    if need("blockGapLe1Pct16") {
        let ring = &state._block_gap_ring;
        let v = if ring.len() >= 2 {
            let slice: &[f64] = if ring.len() > 16 {
                &ring[ring.len() - 16..]
            } else {
                &ring[..]
            };
            let cnt = slice.iter().filter(|g| **g <= 1.0).count() as f64;
            Some(round_fixed(100.0 * cnt / slice.len() as f64, 2))
        } else {
            None
        };
        factors
            .fields
            .insert("blockGapLe1Pct16".into(), opt_num(v));
    }
    if need("blockGapLe1Pct64") {
        let ring = &state._block_gap_ring;
        let v = if ring.len() >= 2 {
            let cnt = ring.iter().filter(|g| **g <= 1.0).count() as f64;
            Some(round_fixed(100.0 * cnt / ring.len() as f64, 2))
        } else {
            None
        };
        factors
            .fields
            .insert("blockGapLe1Pct64".into(), opt_num(v));
    }
    if need("bundleBlockDensityPct") {
        let v = if state._buy_block_count >= 4 {
            Some(round_fixed(
                100.0 * state._bundle_block_count as f64 / state._buy_block_count as f64,
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("bundleBlockDensityPct".into(), opt_num(v));
    }
    if need("bundle2WalletBnbSharePct") {
        let v = if state._total_buy_block_bnb > 0.0 {
            Some(round_fixed(
                100.0 * state._bundle2_wallet_bnb / state._total_buy_block_bnb,
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("bundle2WalletBnbSharePct".into(), opt_num(v));
    }
    if need("bundle2WalletBnbShareWinPct") {
        let v = buy_block_win_share_pct(state, 16);
        factors
            .fields
            .insert("bundle2WalletBnbShareWinPct".into(), opt_num(v));
    }
    if need("bundle2WalletBnbShareWin32Pct") {
        let v = buy_block_win_share_pct(state, 32);
        factors
            .fields
            .insert("bundle2WalletBnbShareWin32Pct".into(), opt_num(v));
    }
    if need("tradedBlkWin30s") {
        factors.insert_number("tradedBlkWin30s", traded_blk_win(state, now_ms, 30000.0) as f64);
    }
    if need("tradedBlkWin60s") {
        factors.insert_number("tradedBlkWin60s", traded_blk_win(state, now_ms, 60000.0) as f64);
    }
    if need("maxBlockBuyBnb") {
        factors.insert_number(
            "maxBlockBuyBnb",
            if state._max_block_buy_bnb > 0.0 {
                round_fixed(state._max_block_buy_bnb, 4)
            } else {
                0.0
            },
        );
    }
    if need("top2BlockBuyBnb") {
        factors.insert_number(
            "top2BlockBuyBnb",
            if state._max_block_buy_bnb > 0.0 {
                round_fixed(
                    state._max_block_buy_bnb + js_or_zero(state._second_block_buy_bnb),
                    4,
                )
            } else {
                0.0
            },
        );
    }
    if need("maxBlockDropPct") {
        factors
            .fields
            .insert("maxBlockDropPct".into(), opt_num(state._max_block_drop_pct));
    }
    if need("max5sRisePct") {
        factors.insert_number(
            "max5sRisePct",
            if js_truthy_f64(state._max5s_rise_pct) {
                round_fixed(state._max5s_rise_pct * 100.0, 2)
            } else {
                0.0
            },
        );
    }
    if need("max10sDropPct") {
        factors.insert_number(
            "max10sDropPct",
            if js_truthy_f64(state._max10s_drop_pct) {
                round_fixed(state._max10s_drop_pct, 2)
            } else {
                0.0
            },
        );
    }
    if need("maxTickGapSec") {
        let v = state._max_tick_gap_sec.map(|x| round_fixed(x, 2));
        factors
            .fields
            .insert("maxTickGapSec".into(), opt_num(v));
    }
    if need("entryBundleBuyClusters") {
        factors.insert_number("entryBundleBuyClusters", state._entry_bundle_buy_clusters as f64);
    }
    if need("entryBundlePairGapSec") {
        let v = state._entry_bundle_pair_min_gap_sec.map(|x| round_fixed(x, 2));
        factors
            .fields
            .insert("entryBundlePairGapSec".into(), opt_num(v));
    }
    if need("sinceLaunchTrades") {
        factors.insert_number("sinceLaunchTrades", state._total_trades as f64);
    }
    if need("tradesPerSecSinceLaunch") {
        let v = if token_age_sec > 0.0 {
            Some(round_fixed(state._total_trades as f64 / token_age_sec, 4))
        } else {
            None
        };
        factors
            .fields
            .insert("tradesPerSecSinceLaunch".into(), opt_num(v));
    }
    if need("firstBlockBuyShare") {
        let v = match state._first_buy_at {
            Some(fb) if now_ms - fb >= fp.first_block_window_ms && state.total_buy_bnb > 0.0 => {
                Some(state._first_block_buy_bnb / state.total_buy_bnb)
            }
            _ => None,
        };
        factors
            .fields
            .insert("firstBlockBuyShare".into(), opt_num(v));
    }
    if need("firstBlockBuySupplyPct") {
        let v = if state.total_supply > 0.0 && state.first_block_number.is_some() {
            Some(round_fixed(
                state._first_block_buy_tokens / state.total_supply * 100.0,
                4,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("firstBlockBuySupplyPct".into(), opt_num(v));
    }
    if need("firstBlockBuyAmountSharePct") {
        let v = if state.first_block_number.is_some() && state.total_buy_bnb > 0.0 {
            Some(round_fixed(
                100.0 * state._first_block_buy_bnb_amount / state.total_buy_bnb,
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("firstBlockBuyAmountSharePct".into(), opt_num(v));
    }

    // ── window floor + firstBlockRiseFromLaunchPct (shared launch anchor) ──
    let need_wf = need_any(&T4C_WINDOW_FLOOR_FACTOR_KEYS);
    let need_tcog = need_any(&T4C_TREND_COG_FACTOR_KEYS);
    let need_rel_pairs = need("chg5Pct") || need("chg10Pct") || need("chg30Pct") || need("priceMa60SlopePct");
    let need_chg_only = need_rel_pairs && !need_wf && !need_tcog && !need("priceMa60SlopePct");
    let rel_cache = if need_wf || need_tcog || (need_rel_pairs && !need_chg_only) {
        crate::momentum::parse_rel_cache(&state._rel_price_trend, false)
    } else {
        crate::momentum::RelCache { pairs: Vec::new(), blks: Vec::new() }
    };
    if need("firstBlockRiseFromLaunchPct") {
        let v = if state._first_block_last_rel_price_bnb > 0.0 && launch_anchor > 0.0 {
            Some(round_fixed(
                100.0 * (state._first_block_last_rel_price_bnb / launch_anchor - 1.0),
                2,
            ))
        } else {
            None
        };
        factors
            .fields
            .insert("firstBlockRiseFromLaunchPct".into(), opt_num(v));
    }
    if need_wf {
        let lp_pair = state
            ._rel_price_trend_last_pruned
            .as_ref()
            .map(crate::window_floor::obj_ts_price);
        let wf = crate::window_floor::dual_window_floor_stats_core(
            &rel_cache.pairs,
            lp_pair,
            now_ms,
        );
        if need("minMcap180s") {
            let v = match wf.min180 {
                Some(m) if state.total_supply > 0.0 => Some(m * state.total_supply),
                _ => None,
            };
            factors.fields.insert("minMcap180s".into(), opt_num(v));
        }
        if need("minCurVs180sPct") {
            let v = match wf.min180 {
                Some(m) if launch_anchor > 0.0 => {
                    Some(round_fixed(100.0 * (m / launch_anchor - 1.0), 2))
                }
                _ => None,
            };
            factors
                .fields
                .insert("minCurVs180sPct".into(), opt_num(v));
        }
        if need("relTrades180s") {
            factors.insert_number("relTrades180s", wf.cnt180 as f64);
        }
        if need("minMcap300s") {
            let v = match wf.min300 {
                Some(m) if state.total_supply > 0.0 => Some(m * state.total_supply),
                _ => None,
            };
            factors.fields.insert("minMcap300s".into(), opt_num(v));
        }
        if need("minCurVs300sPct") {
            let v = match wf.min300 {
                Some(m) if launch_anchor > 0.0 => {
                    Some(round_fixed(100.0 * (m / launch_anchor - 1.0), 2))
                }
                _ => None,
            };
            factors
                .fields
                .insert("minCurVs300sPct".into(), opt_num(v));
        }
        if need("relTrades60s") {
            factors.insert_number("relTrades60s", wf.cnt60 as f64);
        }
        if need("priceVsMean180Pct") {
            let v = match wf.mean180 {
                Some(m) if m > 0.0 && state.current_price_bnb > 0.0 => {
                    Some(round_fixed((state.current_price_bnb / m - 1.0) * 100.0, 2))
                }
                _ => None,
            };
            factors
                .fields
                .insert("priceVsMean180Pct".into(), opt_num(v));
        }
    }

    // ── momentum / trend cognition / traded block windows ──
    let rel_pairs: &[(f64, f64)] = if need_rel_pairs && !need_chg_only {
        &rel_cache.pairs
    } else {
        &[]
    };
    if need_chg_only {
        let wins = [5.0f64, 10.0, 30.0];
        let vals = crate::momentum::chg_of_windows_raw(&state._rel_price_trend, &wins);
        if need("chg5Pct") {
            factors.fields.insert("chg5Pct".into(), opt_num(vals[0]));
        }
        if need("chg10Pct") {
            factors.fields.insert("chg10Pct".into(), opt_num(vals[1]));
        }
        if need("chg30Pct") {
            factors.fields.insert("chg30Pct".into(), opt_num(vals[2]));
        }
    } else {
        if need("chg5Pct") {
            factors.fields.insert(
                "chg5Pct".into(),
                opt_num(crate::momentum::chg_of_window_pairs(rel_pairs, 5.0)),
            );
        }
        if need("chg10Pct") {
            factors.fields.insert(
                "chg10Pct".into(),
                opt_num(crate::momentum::chg_of_window_pairs(rel_pairs, 10.0)),
            );
        }
        if need("chg30Pct") {
            factors.fields.insert(
                "chg30Pct".into(),
                opt_num(crate::momentum::chg_of_window_pairs(rel_pairs, 30.0)),
            );
        }
    }
    if need("priceMa60SlopePct") {
        factors.fields.insert(
            "priceMa60SlopePct".into(),
            opt_num(crate::momentum::price_ma_slope_of_pairs(rel_pairs)),
        );
    }
    if need("minMaxBlockSpan") {
        let v = block_rise_leg_factors(state).min_max_block_span;
        factors
            .fields
            .insert("minMaxBlockSpan".into(), opt_num(v));
    }
    if need_tcog {
        let tc = crate::trend_cognition::trend_cognition_factors_cached(
            state,
            now_ms,
            Some(eff),
            &rel_cache.pairs,
        );
        for k in T4C_TREND_COG_FACTOR_KEYS {
            if need(k) {
                if let Some(v) = tc.value_for_key(k) {
                    factors.fields.insert(k.into(), v);
                }
            }
        }
    }
    if need_any(&[
        "tradedBlkChg5Pct",
        "tradedBlkChg10Pct",
        "tradedBlkChg20Pct",
        "tradedBlkCount",
    ]) {
        let blk = traded_block_chg_factors(state);
        if need("tradedBlkChg5Pct") {
            factors
                .fields
                .insert("tradedBlkChg5Pct".into(), opt_num(blk.chg5));
        }
        if need("tradedBlkChg10Pct") {
            factors
                .fields
                .insert("tradedBlkChg10Pct".into(), opt_num(blk.chg10));
        }
        if need("tradedBlkChg20Pct") {
            factors
                .fields
                .insert("tradedBlkChg20Pct".into(), opt_num(blk.chg20));
        }
        if need("tradedBlkCount") {
            factors.insert_number("tradedBlkCount", blk.count as f64);
        }
    }

    // ── early pullback hold 5 ──
    if need_any(&epr::EARLY_PULLBACK_HOLD_FACTOR_KEYS) {
        let epr = epr::early_pullback_hold_factors(state, now_ms);
        for k in epr::EARLY_PULLBACK_HOLD_FACTOR_KEYS {
            if !need(k) {
                continue;
            }
            let v = match k {
                "postPeakLowAgeSec" => opt_num(epr.post_peak_low_age_sec),
                "reboundFromPostPeakLowPct" => opt_num(epr.rebound_from_post_peak_low_pct),
                "maxDrawdownFromPeakPct" => opt_num(epr.max_drawdown_from_peak_pct),
                "upLegNetBnb" => opt_num(epr.up_leg_net_bnb),
                "waveBuyerStillLongPct" => opt_num(epr.wave_buyer_still_long_pct),
                _ => FactorValue::Null,
            };
            factors.fields.insert(k.into(), v);
        }
    }

    // ── activity sliding window 31 ──
    if need_any(&ACTIVITY_FACTOR_KEYS) {
        let act_keys: Vec<&'static str> = ACTIVITY_FACTOR_KEYS
            .iter()
            .copied()
            .filter(|k| need(k))
            .collect();
        if !act_keys.is_empty()
            && act_keys.iter().all(|k| {
                *k == "buyTickBnb"
                    || crate::activity::PURE_TOTAL_ACTIVITY_KEYS.contains(k)
            })
        {
            let a = crate::activity::activity_sparse_raw(state, now_ms, fp, &act_keys);
            for k in act_keys {
                factors.fields.insert(k.into(), activity_value(&a, k));
            }
        } else {
            let need_anchor =
                need("anchorTickIsBuy") || need("buyTickBnb") || need("anchor15sMaxBuyBnb");
            let need_wallet = crate::activity::activity_needs_wallet(Some(eff));
            let events = parse_activity_events(state, need_anchor, need_wallet);
            let a = activity_factors_view(state, &events, now_ms, fp, Some(eff));
            for k in act_keys {
                factors.fields.insert(k.into(), activity_value(&a, k));
            }
        }
    }

    // ── launch bundle 15 ──
    if need_any(&LAUNCH_BUNDLE_FACTOR_KEYS) {
        let l = launch_bundle_factors(state, fp);
        for k in LAUNCH_BUNDLE_FACTOR_KEYS {
            if need(k) {
                factors.fields.insert(k.into(), launch_value(&l, k));
            }
        }
    }

    // ── concentration denominator + holder/wallet scans ──
    let mut pos_net_sum = 0.0f64;
    if need_any(&CIRC_DEN_FACTOR_KEYS) {
        for v in state._wallet_net_tokens.values() {
            if *v > 0.0 {
                pos_net_sum += *v;
            }
        }
    }
    let circ_den = js_max2(state._circ_tokens, pos_net_sum);

    if need("maxBlockBuyCircPct") {
        factors.insert_number("maxBlockBuyCircPct", max_block_buy_circ_pct(state, circ_den));
    }
    if need_any(&SWEEP_BLOCK_FACTOR_KEYS) {
        let sweep =
            sweep_block_stats(&state._block_buy_wallets_all, &state._block_buy_bnb_all);
        if need("maxBlockBuyWallets") {
            factors.insert_number("maxBlockBuyWallets", sweep.max_wallets as f64);
        }
        if need("postSweepMedBlockBuyBnb") {
            factors.fields.insert(
                "postSweepMedBlockBuyBnb".into(),
                opt_num(sweep.med_post_buy_bnb),
            );
        }
    }

    let mut top1_net = 0.0f64;
    if need("top1HolderSupplyPct") {
        for v in state._wallet_net_tokens.values() {
            if *v > top1_net {
                top1_net = *v;
            }
        }
    }

    let mut top20: Vec<(String, f64)> = Vec::new();
    let mut dev_hold_net = 0.0f64;
    let has_dev = !state._dev_wallets.is_empty();
    if need_any(&[
        "top2HolderCircPct",
        "top2HolderSupplyPct",
        "top3HolderShare",
        "top5HolderShare",
        "sniperHolderShare",
        "gmgnUserPct",
        "devHoldSupplyPct",
    ]) {
        for (addr, v) in state._wallet_net_tokens.iter() {
            if *v <= 0.0 {
                continue;
            }
            if has_dev && state._dev_wallets.contains(&addr.to_lowercase()) {
                dev_hold_net += *v;
            }
            let mut i = top20.len();
            while i > 0 && top20[i - 1].1 < *v {
                i -= 1;
            }
            if i >= 20 {
                continue;
            }
            top20.insert(i, (addr.clone(), *v));
            if top20.len() > 20 {
                top20.pop();
            }
        }
    }
    let n_a = top20.first().map(|x| x.1).unwrap_or(0.0);
    let n_b = top20.get(1).map(|x| x.1).unwrap_or(0.0);
    if need("top2HolderCircPct") {
        factors.insert_number(
            "top2HolderCircPct",
            if circ_den > 0.0 {
                (n_a + n_b) / circ_den * 100.0
            } else {
                0.0
            },
        );
    }
    if need("top1HolderSupplyPct") {
        let v = if state.total_supply > 0.0 {
            Some(top1_net / state.total_supply * 100.0)
        } else {
            None
        };
        factors
            .fields
            .insert("top1HolderSupplyPct".into(), opt_num(v));
    }
    if need("devSelfBuySupplyPct") {
        let v = if state.total_supply > 0.0 {
            Some(state._dev_self_buy_tokens / state.total_supply * 100.0)
        } else {
            None
        };
        factors
            .fields
            .insert("devSelfBuySupplyPct".into(), opt_num(v));
    }
    if need("devHoldSupplyPct") {
        let v = if state.total_supply > 0.0 {
            Some(dev_hold_net / state.total_supply * 100.0)
        } else {
            None
        };
        factors
            .fields
            .insert("devHoldSupplyPct".into(), opt_num(v));
    }

    // famous copy / shares
    let famous_list = shared
        .famous_copy_wallets
        .as_ref()
        .filter(|s| !s.is_empty());
    let mut famous_copy_circ = 0.0f64;
    let mut famous_buy_share = 0.0f64;
    let mut famous_hold_share = 0.0f64;
    if let Some(list) = famous_list {
        if need("famousCopyWalletCircPct") || need("famousCopyWalletSupplyPct") {
            let mut famous_net = 0.0f64;
            for (addr, v) in state._wallet_net_tokens.iter() {
                if *v > famous_net && *v > 0.0 && list.contains(&addr.to_lowercase()) {
                    famous_net = *v;
                }
            }
            famous_copy_circ = if circ_den > 0.0 {
                famous_net / circ_den * 100.0
            } else {
                0.0
            };
        }
        if need("famousBuySharePct") && state.total_buy_bnb > 0.0 {
            famous_buy_share = round_fixed(
                js_or_zero(state._famous_lifetime_buy_bnb) / state.total_buy_bnb * 100.0,
                2,
            );
        }
        if need("famousHoldSharePct") && pos_net_sum > 0.0 {
            let mut sum = 0.0f64;
            for (addr, v) in state._wallet_net_tokens.iter() {
                if *v > 0.0 && list.contains(&addr.to_lowercase()) {
                    sum += *v;
                }
            }
            famous_hold_share = round_fixed(sum / pos_net_sum * 100.0, 2);
        }
    }
    if need("famousCopyWalletCircPct") {
        factors.insert_number("famousCopyWalletCircPct", famous_copy_circ);
    }
    if need("famousBuySharePct") {
        factors.insert_number("famousBuySharePct", famous_buy_share);
    }
    if need("famousHoldSharePct") {
        factors.insert_number("famousHoldSharePct", famous_hold_share);
    }

    if need("notoriousWalletCircPct") || need("notoriousWalletSupplyPct") {
        let mut circ = 0.0f64;
        let mut supply = FactorValue::Number(0.0);
        if let Some(list) = shared.notorious_wallets.as_ref().filter(|s| !s.is_empty()) {
            let mut net = 0.0f64;
            for (addr, v) in state._wallet_net_tokens.iter() {
                if *v > 0.0 && list.contains(&addr.to_lowercase()) {
                    net += *v;
                }
            }
            circ = if circ_den > 0.0 {
                net / circ_den * 100.0
            } else {
                0.0
            };
            supply = if state.total_supply > 0.0 {
                FactorValue::Number(net / state.total_supply * 100.0)
            } else {
                FactorValue::Null
            };
        }
        if need("notoriousWalletCircPct") {
            factors.insert_number("notoriousWalletCircPct", circ);
        }
        if need("notoriousWalletSupplyPct") {
            factors
                .fields
                .insert("notoriousWalletSupplyPct".into(), supply);
        }
    }
    if need("cheatCrewBuyBnb") {
        let mut sum = 0.0f64;
        if let Some(list) = shared.cheat_crew_wallets.as_ref().filter(|s| !s.is_empty()) {
            for (addr, v) in state._buyer_volume.iter() {
                if *v > 0.0 && list.contains(&addr.to_lowercase()) {
                    sum += *v;
                }
            }
            sum = jsnum::round(sum * 1e4) / 1e4;
        }
        factors.insert_number("cheatCrewBuyBnb", sum);
    }
    if need("famousFollowSlotMaxWallets") {
        let mut mx = if state._famous_follow_max_wallets != 0 {
            state._famous_follow_max_wallets as f64
        } else {
            0.0
        };
        for a in state._famous_follow_anchors.iter() {
            let sz = a.set.len() as f64;
            if sz > mx {
                mx = sz;
            }
        }
        factors.insert_number("famousFollowSlotMaxWallets", mx);
    }
    if need("famousLifetimeBuyBnb") {
        factors.insert_number("famousLifetimeBuyBnb", js_or_zero(state._famous_lifetime_buy_bnb));
    }
    if need("famousLifetimeBuyN") {
        factors.insert_number(
            "famousLifetimeBuyN",
            state._famous_lifetime_buy_wallets.len() as f64,
        );
    }
    if need("famousParticipantWallets") {
        factors.insert_number(
            "famousParticipantWallets",
            state._famous_buy_wallets_ex_notorious.len() as f64,
        );
    }
    if need("smartLifetimeBuyN") {
        factors.insert_number(
            "smartLifetimeBuyN",
            state._smart_lifetime_buy_wallets.len() as f64,
        );
    }
    if need("famousEarlyBuySharePct") {
        let v = if state._early_buy_bnb > 0.0 {
            round_fixed(
                js_or_zero(state._early_famous_buy_bnb) / state._early_buy_bnb * 100.0,
                2,
            )
        } else {
            0.0
        };
        factors.insert_number("famousEarlyBuySharePct", v);
    }
    if need("sinceLastFamousBigBuySec") {
        let v = state
            ._famous_big_buy_last_at
            .map(|t| round_fixed((now_ms - t) / 1000.0, 1));
        factors
            .fields
            .insert("sinceLastFamousBigBuySec".into(), opt_num(v));
    }
    if need("recentFamousSellBnb") {
        factors.insert_number(
            "recentFamousSellBnb",
            round_fixed(famous_sell_window_bnb(state, now_ms, fp), 4),
        );
    }

    // ── cur block 5 + prev/sellpoint extras 4 ──
    if need_any(&CUR_BLOCK_FACTOR_KEYS) {
        let cur = cur_block_price_factors(state);
        if need("curBlockChgPct") {
            factors
                .fields
                .insert("curBlockChgPct".into(), opt_num(cur.cur_block_chg_pct));
        }
        if need("curBlockTotalBnb") {
            factors
                .fields
                .insert("curBlockTotalBnb".into(), opt_num(cur.cur_block_total_bnb));
        }
        if need("curBlockSellSharePct") {
            factors.fields.insert(
                "curBlockSellSharePct".into(),
                opt_num(cur.cur_block_sell_share_pct),
            );
        }
        if need("curBlockSellBundleDump") {
            factors.fields.insert(
                "curBlockSellBundleDump".into(),
                opt_num(cur_block_sell_bundle_dump(state)),
            );
        }
        if need("curBlockBuyBnb") {
            factors
                .fields
                .insert("curBlockBuyBnb".into(), opt_num(cur.cur_block_buy_bnb));
        }
    }
    if need_any(&SELLPOINT_BLOCK_EXTRA_KEYS) {
        let (prev_sell, prev_chg, streak) = prev_block_price_factors(state);
        if need("peakMcapBnb") {
            factors
                .fields
                .insert("peakMcapBnb".into(), opt_num(peak_mcap_factor(state)));
        }
        if need("prevBlockSellSharePct") {
            factors.fields.insert(
                "prevBlockSellSharePct".into(),
                opt_num(prev_sell),
            );
        }
        if need("prevBlockChgPct") {
            factors
                .fields
                .insert("prevBlockChgPct".into(), opt_num(prev_chg));
        }
        if need("sellStreakBlocks") {
            factors.insert_number("sellStreakBlocks", streak as f64);
        }
    }

    // ── organic latch at end (same function/order as full path) ──
    if want_organic {
        let sec = organic::note_organic_shape_state(state, now_ms, Some(&factors));
        factors
            .fields
            .insert("secSinceOrganicShape".into(), opt_num(sec));
    }

    factors
}
