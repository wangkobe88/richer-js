//! `_buildFactorMap` T4a full-path implementation (38 keys).

use indexmap::IndexMap;
use richer_core::jsnum::{parse_float, to_fixed, JsValue};
use indexmap::IndexSet;

use crate::config::FactorParams;
use crate::holder_trend_detector::HolderTrendDetector;
use crate::prefilter::{in_any_range, AgeRange};
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::trend_detector::TrendDetector;
use crate::types::{
    FactorMap, FactorValue, LifetimeVolume, GRADUAL_KEYS, T4A_KEYS, T4B_KEYS, T4C_KEYS,
};
use crate::util::{js_or, js_or_zero};

fn round_fixed(x: f64, digits: usize) -> f64 {
    let d = JsValue::Number(digits as f64);
    match to_fixed(x, Some(&d)) {
        Ok(s) => parse_float(&s),
        Err(_) => x,
    }
}

fn opt_number(x: Option<f64>) -> FactorValue {
    match x {
        Some(v) => FactorValue::Number(v),
        None => FactorValue::Null,
    }
}

fn int_factor(x: i64) -> FactorValue {
    FactorValue::Number(x as f64)
}

/// Full-path factor construction for T4a. Mutates only `_preFilterSkipped`
/// (and future slices will add state-advancing side effects in this same point).
#[allow(clippy::too_many_arguments)]
pub fn build_factor_map_inner(
    state: &mut TokenState,
    now_ms: i64,
    fp: &FactorParams,
    pre_filter: &Option<Vec<AgeRange>>,
    pre_filter_skipped: &mut u64,
    shared: &mut SharedFaState,
    lifetime_volumes: &IndexMap<String, LifetimeVolume>,
    grad_funds_thresholds: &IndexMap<Option<String>, f64>,
    ignore_launch_price_bnb: bool,
    trend_detector: &TrendDetector,
    holder_trend_detector: &HolderTrendDetector,
    needed_keys: Option<&IndexSet<String>>,
) -> Option<FactorMap> {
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
    let age = if state.created_at_ms != 0 {
        (now_ms - state.created_at_ms) as f64 / 60000.0
    } else {
        0.0
    };
    let token_age_sec = if state.created_at_ms != 0 {
        (now_ms - state.created_at_ms) as f64 / 1000.0
    } else {
        0.0
    };
    let since_first_trade_sec = if state._first_trade_at_ms > 0 {
        Some((now_ms - state._first_trade_at_ms) as f64 / 1000.0)
    } else {
        None
    };

    if let Some(ranges) = pre_filter {
        if state.position_count() == 0 && !in_any_range(age, ranges) {
            *pre_filter_skipped += 1;
            return None;
        }
    }

    let early_return = if first_price_bnb > 0.0 && current_price_bnb > 0.0 {
        ((current_price_bnb - first_price_bnb) / first_price_bnb) * 100.0
    } else {
        0.0
    };
    let rise_speed = if age > 0.0 {
        early_return / age
    } else {
        0.0
    };
    let drawdown_from_highest = if state.highest_price_bnb > 0.0 && current_price_bnb > 0.0 {
        ((current_price_bnb - state.highest_price_bnb) / state.highest_price_bnb) * 100.0
    } else {
        0.0
    };

    let market_cap = if state.total_supply > 0.0 && current_price_bnb > 0.0 {
        current_price_bnb * state.total_supply
    } else {
        0.0
    };
    let tx_volume_u24h = if bnb_usd > 0.0 {
        (state.total_buy_bnb + state.total_sell_bnb) * bnb_usd
    } else {
        0.0
    };
    let tvl = if bnb_usd > 0.0 {
        state.last_funds_bnb * bnb_usd
    } else {
        0.0
    };

    let platform_is_flap = matches!(state.platform.as_deref(), Some("flap"));
    let platform_is_gang = matches!(state.platform.as_deref(), Some("gang"));
    let graduation_progress = if platform_is_flap || platform_is_gang {
        let threshold = if platform_is_gang {
            state.graduation_threshold_bnb.unwrap_or(15.0)
        } else {
            match grad_funds_thresholds.get(&state.quote_token) {
                Some(v) if *v > 0.0 => *v,
                _ => fp.graduation_funds_bnb,
            }
        };
        if threshold > 0.0 {
            Some(state.pool_inflow_bnb / threshold)
        } else {
            None
        }
    } else if state.total_supply > 0.0 && state._rel_price_bnb > 0.0 {
        Some((state._rel_price_bnb * state.total_supply) / fp.graduation_anchor_bnb)
    } else {
        None
    };

    let fresh_wallet_hold_pct = if shared.fresh_profiles_injected {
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

    let sybil_roster_active = match &shared.sybil_cluster_wallets {
        Some(set) => !set.is_empty(),
        None => false,
    };
    let holders_ex_sybil = if sybil_roster_active {
        let set = shared
            .sybil_cluster_wallets
            .as_ref()
            .map(|s| s.clone())
            .unwrap_or_default();
        let mut cluster_holders = 0i64;
        for (addr, v) in state._wallet_net_tokens.iter() {
            if *v > 0.0 && set.contains(&addr.to_lowercase()) {
                cluster_holders += 1;
            }
        }
        state.holder_count - cluster_holders
    } else {
        state.holder_count
    };

    let buy_count_ratio_pct = if state.trade_count > 0 {
        Some(round_fixed(
            (state.buy_count as f64) / (state.trade_count as f64) * 100.0,
            2,
        ))
    } else {
        None
    };
    let wash_wallet_count = state
        ._wash_dirs
        .values()
        .filter(|d| d.b && d.s)
        .count() as i64;
    let trades_per_sec_since_launch = if token_age_sec > 0.0 {
        Some(round_fixed(
            (state._total_trades as f64) / token_age_sec,
            4,
        ))
    } else {
        None
    };

    let lv = lifetime_volumes.get(&state.token_address);
    let lifetime_buy = lv.map(|v| v.buy).unwrap_or(0.0);
    let lifetime_trade = lv.map(|v| v.buy + v.sell).unwrap_or(0.0);


    let mut factors = FactorMap::new();
    match &state.platform {
        Some(s) if !s.is_empty() => factors.insert_string("platform", s.clone()),
        _ => factors.insert_null("platform"),
    }
    factors.insert_number("age", age);
    factors.insert_number("tokenAgeSec", token_age_sec);
    factors
        .fields
        .insert("sinceFirstTradeSec".to_string(), opt_number(since_first_trade_sec));
    factors.insert_number("currentPrice", current_price);
    factors.insert_number("currentPriceBnb", current_price_bnb);
    factors.insert_number("firstPrice", first_price);
    factors.insert_number("firstPriceBnb", first_price_bnb);
    factors.insert_number(
        "highestPrice",
        if bnb_usd > 0.0 {
            state.highest_price_bnb * bnb_usd
        } else {
            0.0
        },
    );
    factors
        .fields
        .insert("highestPriceTimestamp".to_string(), match state.highest_price_at {
            Some(ts) => int_factor(ts),
            None => FactorValue::Null,
        });
    factors.insert_number("drawdownFromHighest", drawdown_from_highest);
    factors.insert_number("earlyReturn", early_return);
    factors.insert_number("riseSpeed", rise_speed);
    factors.insert_number("collectionPrice", first_price);
    factors.insert_number("launchPrice", first_price);
    factors.insert_number("marketCap", market_cap);
    factors.insert_number("fdv", market_cap);
    factors.insert_number("txVolumeU24h", tx_volume_u24h);
    factors.insert_number("tvl", tvl);
    factors.fields.insert("tradeCount".to_string(), int_factor(state.trade_count));
    factors.fields.insert("buyCount".to_string(), int_factor(state.buy_count));
    factors.fields.insert("sellCount".to_string(), int_factor(state.sell_count));
    factors.fields.insert(
        "uniqueTraderCount".to_string(),
        int_factor(state.unique_traders.len() as i64),
    );
    factors.insert_number("buyVolumeBnb", state.total_buy_bnb);
    factors.fields.insert(
        "buyWallets".to_string(),
        int_factor(state._buyer_addresses.len() as i64),
    );
    factors.insert_number("lifetimeBuyVolumeBnb", lifetime_buy);
    factors.insert_number("lifetimeTradeVolumeBnb", lifetime_trade);
    factors
        .fields
        .insert("freshWalletHoldPct".to_string(), opt_number(fresh_wallet_hold_pct));
    factors.fields.insert("holders".to_string(), int_factor(state.holder_count));
    factors.fields.insert(
        "holdersExDust".to_string(),
        int_factor(state.holder_count_ex_dust),
    );
    factors
        .fields
        .insert("holdersExSybil".to_string(), int_factor(holders_ex_sybil));
    factors
        .fields
        .insert("graduationProgress".to_string(), opt_number(graduation_progress));
    factors.insert_number("tweetAuthorType", 0.0);
    factors.fields.insert(
        "dataCollectionRound".to_string(),
        int_factor(state.data_collection_round),
    );
    factors.fields.insert(
        "buyCountRatioPct".to_string(),
        opt_number(buy_count_ratio_pct),
    );
    factors
        .fields
        .insert("washWalletCount".to_string(), int_factor(wash_wallet_count));
    factors.fields.insert(
        "sinceLaunchTrades".to_string(),
        int_factor(state._total_trades),
    );
    factors.fields.insert(
        "tradesPerSecSinceLaunch".to_string(),
        opt_number(trades_per_sec_since_launch),
    );

    // T4b 82 keys (spec §4; full path when needed_keys is None).
    let t4b = crate::t4b_factors::build_t4b_factors(
        state,
        now_ms,
        fp,
        ignore_launch_price_bnb,
        shared,
        needed_keys,
    );
    for (k, v) in t4b {
        factors.fields.insert(k, v);
    }

    // T4c 80-key family (57 literal keys always emitted + 23 progressive keys).
    let t4c = crate::t4c_factors::build_t4c_factors(
        state,
        now_ms,
        fp,
        ignore_launch_price_bnb,
        trend_detector,
        holder_trend_detector,
        needed_keys,
    );
    for (k, v) in t4c {
        factors.fields.insert(k, v);
    }

    let base_len = T4A_KEYS.len() + T4B_KEYS.len() + T4C_KEYS.len() - GRADUAL_KEYS.len();
    debug_assert!(factors.len() >= base_len && factors.len() <= base_len + GRADUAL_KEYS.len());
    Some(factors)
}

/// Keys returned by `getFactorKeys`: emitted factor keys plus the explicitly
/// merged gradual trend/holderTrend keys.
pub fn merge_gradual_keys(factors: Option<&FactorMap>) -> indexmap::IndexSet<String> {
    let mut keys = indexmap::IndexSet::new();
    if let Some(map) = factors {
        for k in map.keys() {
            keys.insert(k.clone());
        }
    }
    for k in GRADUAL_KEYS {
        keys.insert((*k).to_string());
    }
    keys
}
