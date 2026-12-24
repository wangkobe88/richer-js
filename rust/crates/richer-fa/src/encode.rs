//! Fixture encoding helpers (codec §9.1: `$jsNumber`/`$jsUndefined`/`$jsSet`/
//! `$jsMap`) and state field snapshot/patch used by the T4a parity harness.

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{self, decode_value, encode_number, to_number_value, JsValue};
use serde_json::{Map, Value};

use crate::state::TokenState;
use crate::types::{
    Bar5mCurrent, BlockFlow, FirstBigBuyer, FlapFitTick, HolderEvent, HolderHistoryBlockRec,
    HolderHistorySnap, HolderSeriesPoint, PositionSeed, PriceSeriesPoint, QuietExitSnap,
    SecCurrent, TradedBlockPrice, WalletEvent, WashDir,
};
use crate::util::{
    decode_map_entries, decode_string_set, value_is_js_undefined, value_is_nullish, value_truthy,
};

pub const DEFAULT_STATE_FIELDS: &[&str] = &[
    "tokenAddress",
    "registered",
    "createdAtMs",
    "totalSupply",
    "name",
    "symbol",
    "creatorAddress",
    "createTxHash",
    "_devSelfBuyTokens",
    "_devWallets",
    "platform",
    "graduated",
    "quoteToken",
    "launchPriceBnb",
    "_launchFitTicks",
    "poolInflowBnb",
    "graduationThresholdBnb",
    "firstTickAt",
    "firstBlockNumber",
    "lastTickAt",
    "tickCount",
    "firstPriceBnb",
    "currentPriceBnb",
    "highestPriceBnb",
    "highestPriceAt",
    "lastPriceAt",
    "lastImpliedBnbUsd",
    "lastFundsBnb",
    "lastOffers",
    "_recentPrices",
    "tradeCount",
    "buyCount",
    "sellCount",
    "totalBuyBnb",
    "totalSellBnb",
    "totalBuyTokens",
    "totalSellTokens",
    "uniqueTraders",
    "_walletNetTokens",
    "_washDirs",
    "holderCount",
    "_holderDustTokens",
    "holderCountExDust",
    "_totalTrades",
    "_buyerAddresses",
    "_buyerVolume",
    "_sellerAddresses",
    "_sellerVolume",
    "_allHoldTokens",
    "_freshHoldTokens",
    "_tradedBlockPrices",
    "_tradedBlockCount",
    "_circTokens",
    "_relPriceBnb",
    "_relFirstPriceBnb",
    "_firstBuyPriceBnb",
    "_firstTradeAtMs",
    "_minRelPriceBnb",
    "_relHighestPriceBnb",
    "_relHighestAt",
    "_firstBuyAt",
    "_firstBlockBuyBnb",
    "_firstBlockBuyTokens",
    "_firstBlockBuyBnbAmount",
    "_firstBlockLastRelPriceBnb",
    "_recentCumBnb",
    "_recentCumStartTs",
    "_rtArrivalSeq",
    "_bcRing",
    "_bcArm",
    "_lastChainBlock",
    "_lastChainLogIdx",
    "dataCollectionRound",
];

pub const EXTRA_STATE_FIELDS: &[&str] = &[
    "_recentTicks",
    "_activityEvents",
    "_bundleEvents",
    "_blockBuyAgg",
    // T4b fields (spec §8.1)
    "_blockGapRing",
    "_blockGapLast",
    "_lastTickGapBlocks",
    "_maxTickGapSec",
    "_maxTickGapAfter20TradesSec",
    "_lastLongTickGapEndAt",
    "_lastTickGapSec",
    "lastSubstantialTickAt",
    "_quietSpanMs",
    "_quietSurgeStartTs",
    "_quietSurgeBuyBnb",
    "_quietSurgeSellBnb",
    "_quietExitPriceBnb",
    "_quietExitSnap",
    "_burstStallMs",
    "_burstWaveStartTs",
    "_burstWaveBuyBnb",
    "_burstWaveSellBnb",
    "_burstWaveBuyN",
    "_blkFlow",
    "_blkFlowMax",
    "_actBlockTs",
    "_walletFirstSeenTs",
    "_relPriceTrend",
    "_relPriceTrendLastPruned",
    "_max5sRisePct",
    "_max10sDropPct",
    "_curBlock",
    "_curBlockClose",
    "_curBlockHigh",
    "_prevBlockClose",
    "_maxBlockDropPct",
    "_maxBlockRisePct",
    "_blockRiseRing",
    "_blockCloseRing",
    "totalRouterBuyBnb",
    "gmgnRouterBuyBnb",
    "_walletEvents",
    "_firstBigBuyer",
    "_positions",
    "_lastPositionKey",
    // T4c fields (spec §9.1 whitelist extension)
    "_priceSeries",
    "_trendRunMaxPrice",
    "_trendPullbackN",
    "_trendMaxPullbackPct",
    "_postPeakBuyBnb",
    "_postPeakBuyCnt",
    "_postPeakSmallBuyBnb08",
    "_postPeakSmallBuyCnt10",
    "_secCurrent",
    "_secCloses",
    "_bar5mCurrent",
    "_bar5mCloses",
    "_holderSeries",
    "_holderExSniperStartBlock",
    "_holderDistinctBlocks",
    "_holderEvents",
    "_holderSeriesDirty",
    "_holderHistorySnapshots",
    "_holderHistoryBlocksMap",
    "_holderHistoryDirty",
    "_holderHistoryDeferred",
];

pub fn is_allowed_state_field(field: &str) -> bool {
    DEFAULT_STATE_FIELDS.contains(&field) || EXTRA_STATE_FIELDS.contains(&field)
}

fn encode_lazy_f64(v: Option<Option<f64>>) -> Value {
    match v {
        None => js_undefined_json(),
        Some(None) => Value::Null,
        Some(Some(x)) => encode_number(x),
    }
}

fn js_undefined_json() -> Value {
    jsnum::encode_value(&JsValue::Undefined)
}

fn opt_str_json(s: &Option<String>) -> Value {
    match s {
        Some(v) => Value::String(v.clone()),
        None => Value::Null,
    }
}

fn opt_i64_json(v: Option<i64>) -> Value {
    match v {
        Some(x) => Value::Number(x.into()),
        None => Value::Null,
    }
}

fn set_json(set: &IndexSet<String>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsSet".to_string(),
        Value::Array(set.iter().map(|s| Value::String(s.clone())).collect()),
    );
    Value::Object(m)
}

fn map_f64_json(map: &IndexMap<String, f64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::String(k.clone()), encode_number(*v)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn wash_dirs_json(map: &IndexMap<String, WashDir>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    let mut wd = Map::new();
                    wd.insert("b".to_string(), Value::Bool(v.b));
                    wd.insert("s".to_string(), Value::Bool(v.s));
                    Value::Array(vec![
                        Value::String(k.clone()),
                        Value::Object(wd),
                    ])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn traded_block_json(arr: &[TradedBlockPrice]) -> Value {
    Value::Array(
        arr.iter()
            .map(|e| {
                let mut m = Map::new();
                m.insert("blockNumber".to_string(), opt_i64_json(e.block_number));
                m.insert("ts".to_string(), Value::Number(e.ts.into()));
                m.insert("price".to_string(), encode_number(e.price));
                Value::Object(m)
            })
            .collect(),
    )
}

fn fit_ticks_json(arr: &[FlapFitTick]) -> Value {
    Value::Array(arr.iter().map(|t| t.to_json_encoded()).collect())
}

fn opt_f64_json(v: Option<f64>) -> Value {
    match v {
        Some(x) => encode_number(x),
        None => Value::Null,
    }
}

fn f64_list_json(xs: &[f64]) -> Value {
    Value::Array(xs.iter().map(|x| encode_number(*x)).collect())
}

fn blk_flow_json(map: &IndexMap<i64, BlockFlow>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    let mut obj = Map::new();
                    obj.insert("b".to_string(), encode_number(v.b));
                    obj.insert("s".to_string(), encode_number(v.s));
                    Value::Array(vec![Value::Number((*k).into()), Value::Object(obj)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn act_block_ts_json(map: &Option<IndexMap<i64, i64>>) -> Value {
    match map {
        None => Value::Null,
        Some(m) => {
            let mut out = Map::new();
            out.insert(
                "$jsMap".to_string(),
                Value::Array(
                    m.iter()
                        .map(|(k, v)| {
                            Value::Array(vec![
                                Value::Number((*k).into()),
                                Value::Number((*v).into()),
                            ])
                        })
                        .collect(),
                ),
            );
            Value::Object(out)
        }
    }
}

fn i64_string_map_json(map: &IndexMap<String, i64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![
                        Value::String(k.clone()),
                        Value::Number((*v).into()),
                    ])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn positions_json(map: &IndexMap<String, PositionSeed>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::String(k.clone()), v.to_encoded()])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn price_series_json(arr: &[PriceSeriesPoint]) -> Value {
    Value::Array(
        arr.iter()
            .map(|p| {
                let mut m = Map::new();
                m.insert("bucket".to_string(), Value::Number(p.bucket.into()));
                m.insert("price".to_string(), encode_number(p.price));
                Value::Object(m)
            })
            .collect(),
    )
}

fn holder_series_json(arr: &[HolderSeriesPoint]) -> Value {
    Value::Array(
        arr.iter()
            .map(|p| {
                let mut m = Map::new();
                m.insert("block".to_string(), Value::Number(p.block.into()));
                m.insert("count".to_string(), Value::Number(p.count.into()));
                Value::Object(m)
            })
            .collect(),
    )
}

fn holder_events_json(evs: &[HolderEvent]) -> Value {
    Value::Array(
        evs.iter()
            .map(|e| {
                let mut m = Map::new();
                m.insert("block".to_string(), Value::Number(e.block.into()));
                m.insert(
                    "wallet".to_string(),
                    match &e.wallet {
                        Some(s) => Value::String(s.clone()),
                        None => Value::Null,
                    },
                );
                m.insert("buy".to_string(), Value::Bool(e.buy));
                m.insert("amt".to_string(), encode_number(e.amt));
                Value::Object(m)
            })
            .collect(),
    )
}

fn holder_history_snaps_json(arr: &[HolderHistorySnap]) -> Value {
    Value::Array(
        arr.iter()
            .map(|s| {
                let mut m = Map::new();
                m.insert("block".to_string(), Value::Number(s.block.into()));
                m.insert("count".to_string(), Value::Number(s.count.into()));
                m.insert("ts".to_string(), opt_f64_json(s.ts));
                Value::Object(m)
            })
            .collect(),
    )
}

fn holder_history_map_json(map: &Option<IndexMap<i64, HolderHistoryBlockRec>>) -> Value {
    match map {
        None => Value::Null,
        Some(m) => {
            let mut out = Map::new();
            out.insert(
                "$jsMap".to_string(),
                Value::Array(
                    m.values()
                        .map(|rec| {
                            let mut rec_obj = Map::new();
                            rec_obj.insert("block".to_string(), Value::Number(rec.block.into()));
                            rec_obj.insert("ts".to_string(), opt_f64_json(rec.ts));
                            let mut deltas = Map::new();
                            deltas.insert(
                                "$jsMap".to_string(),
                                Value::Array(
                                    rec.deltas
                                        .iter()
                                        .map(|(k, v)| {
                                            Value::Array(vec![
                                                Value::String(k.clone()),
                                                encode_number(*v),
                                            ])
                                        })
                                        .collect(),
                                ),
                            );
                            rec_obj.insert("deltas".to_string(), Value::Object(deltas));
                            Value::Array(vec![
                                Value::Number(rec.block.into()),
                                Value::Object(rec_obj),
                            ])
                        })
                        .collect(),
                ),
            );
            Value::Object(out)
        }
    }
}

fn sec_current_json(v: &Option<SecCurrent>) -> Value {
    match v {
        None => Value::Null,
        Some(c) => {
            let mut m = Map::new();
            m.insert("sec".to_string(), encode_number(c.sec));
            m.insert("close".to_string(), encode_number(c.close));
            Value::Object(m)
        }
    }
}

fn bar5m_current_json(v: &Option<Bar5mCurrent>) -> Value {
    match v {
        None => Value::Null,
        Some(c) => {
            let mut m = Map::new();
            m.insert("bar".to_string(), encode_number(c.bar));
            m.insert("close".to_string(), encode_number(c.close));
            Value::Object(m)
        }
    }
}

fn wallet_events_json(evs: &[WalletEvent]) -> Value {
    Value::Array(evs.iter().map(|e| e.to_encoded()).collect())
}

fn first_big_buyer_json(fb: &Option<FirstBigBuyer>) -> Value {
    match fb {
        Some(b) => b.to_encoded(),
        None => Value::Null,
    }
}

fn quiet_exit_snap_json(snap: &Option<QuietExitSnap>) -> Value {
    match snap {
        Some(s) => s.to_encoded(),
        None => Value::Null,
    }
}

fn raw_option_json(v: &Option<Value>) -> Value {
    match v {
        Some(x) => x.clone(),
        None => Value::Null,
    }
}

fn decode_i64_map_key(k: &Value) -> Option<i64> {
    let x = decode_f64(k);
    if x.is_finite() {
        Some(x as i64)
    } else {
        None
    }
}

fn decode_i64_keyed_map(v: &Value) -> Option<IndexMap<i64, i64>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        out.insert(key, decode_i64(&val));
    }
    Some(out)
}

fn decode_blk_flow(v: &Value) -> Option<IndexMap<i64, BlockFlow>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let b = match val.get("b") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let s = match val.get("s") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.insert(key, BlockFlow { b, s });
    }
    Some(out)
}

fn decode_positions(v: &Value) -> Option<IndexMap<String, PositionSeed>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(key, PositionSeed::from_encoded(&val));
    }
    Some(out)
}

fn decode_wallet_events(v: &Value) -> Option<Vec<WalletEvent>> {
    let arr = v.as_array()?;
    Some(arr.iter().map(WalletEvent::from_encoded).collect())
}


fn decode_f64_vec(v: &Value) -> Option<Vec<f64>> {
    let arr = v.as_array()?;
    Some(arr.iter().map(decode_f64).collect())
}

/// Encode a whitelisted state field to fixture JSON form.
pub fn encode_state_field(state: &TokenState, field: &str) -> Option<Value> {
    let v = match field {
        "tokenAddress" => Value::String(state.token_address.clone()),
        "registered" => Value::Bool(state.registered),
        "createdAtMs" => Value::Number(state.created_at_ms.into()),
        "totalSupply" => encode_number(state.total_supply),
        "name" => opt_str_json(&state.name),
        "symbol" => opt_str_json(&state.symbol),
        "creatorAddress" => opt_str_json(&state.creator_address),
        "createTxHash" => opt_str_json(&state.create_tx_hash),
        "_devSelfBuyTokens" => encode_number(state._dev_self_buy_tokens),
        "_devWallets" => set_json(&state._dev_wallets),
        "platform" => opt_str_json(&state.platform),
        "graduated" => Value::Bool(state.graduated),
        "quoteToken" => opt_str_json(&state.quote_token),
        "launchPriceBnb" => encode_number(state.launch_price_bnb),
        "_launchFitTicks" => fit_ticks_json(&state._launch_fit_ticks),
        "poolInflowBnb" => encode_number(state.pool_inflow_bnb),
        "graduationThresholdBnb" => match state.graduation_threshold_bnb {
            Some(x) => encode_number(x),
            None => Value::Null,
        },
        "firstTickAt" => opt_i64_json(state.first_tick_at),
        "firstBlockNumber" => opt_i64_json(state.first_block_number),
        "lastTickAt" => opt_i64_json(state.last_tick_at),
        "tickCount" => Value::Number(state.tick_count.into()),
        "firstPriceBnb" => encode_number(state.first_price_bnb),
        "currentPriceBnb" => encode_number(state.current_price_bnb),
        "highestPriceBnb" => encode_number(state.highest_price_bnb),
        "highestPriceAt" => opt_i64_json(state.highest_price_at),
        "lastPriceAt" => opt_i64_json(state.last_price_at),
        "lastImpliedBnbUsd" => encode_number(state.last_implied_bnb_usd),
        "lastFundsBnb" => encode_number(state.last_funds_bnb),
        "lastOffers" => encode_number(state.last_offers),
        "_recentPrices" => Value::Array(
            state
                ._recent_prices
                .iter()
                .map(|x| encode_number(*x))
                .collect(),
        ),
        "tradeCount" => Value::Number(state.trade_count.into()),
        "buyCount" => Value::Number(state.buy_count.into()),
        "sellCount" => Value::Number(state.sell_count.into()),
        "totalBuyBnb" => encode_number(state.total_buy_bnb),
        "totalSellBnb" => encode_number(state.total_sell_bnb),
        "totalBuyTokens" => encode_number(state.total_buy_tokens),
        "totalSellTokens" => encode_number(state.total_sell_tokens),
        "uniqueTraders" => set_json(&state.unique_traders),
        "_walletNetTokens" => map_f64_json(&state._wallet_net_tokens),
        "_washDirs" => wash_dirs_json(&state._wash_dirs),
        "holderCount" => Value::Number(state.holder_count.into()),
        "_holderDustTokens" => encode_number(state._holder_dust_tokens),
        "holderCountExDust" => Value::Number(state.holder_count_ex_dust.into()),
        "_totalTrades" => Value::Number(state._total_trades.into()),
        "_buyerAddresses" => set_json(&state._buyer_addresses),
        "_buyerVolume" => map_f64_json(&state._buyer_volume),
        "_sellerAddresses" => set_json(&state._seller_addresses),
        "_sellerVolume" => map_f64_json(&state._seller_volume),
        "_allHoldTokens" => encode_lazy_f64(state._all_hold_tokens),
        "_freshHoldTokens" => encode_lazy_f64(state._fresh_hold_tokens),
        "_tradedBlockPrices" => traded_block_json(&state._traded_block_prices),
        "_tradedBlockCount" => Value::Number(state._traded_block_count.into()),
        "_circTokens" => encode_number(state._circ_tokens),
        "_relPriceBnb" => encode_number(state._rel_price_bnb),
        "_relFirstPriceBnb" => encode_number(state._rel_first_price_bnb),
        "_firstBuyPriceBnb" => encode_number(state._first_buy_price_bnb),
        "_firstTradeAtMs" => Value::Number(state._first_trade_at_ms.into()),
        "_minRelPriceBnb" => encode_number(state._min_rel_price_bnb),
        "_relHighestPriceBnb" => encode_number(state._rel_highest_price_bnb),
        "_relHighestAt" => Value::Number(state._rel_highest_at.into()),
        "_firstBuyAt" => opt_i64_json(state._first_buy_at),
        "_firstBlockBuyBnb" => encode_number(state._first_block_buy_bnb),
        "_firstBlockBuyTokens" => encode_number(state._first_block_buy_tokens),
        "_firstBlockBuyBnbAmount" => encode_number(state._first_block_buy_bnb_amount),
        "_firstBlockLastRelPriceBnb" => encode_number(state._first_block_last_rel_price_bnb),
        "_recentCumBnb" => match state._recent_cum_bnb {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(x)) => encode_number(x),
        },
        "_recentCumStartTs" => match state._recent_cum_start_ts {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(x)) => Value::Number(x.into()),
        },
        "_rtArrivalSeq" => match state._rt_arrival_seq {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(x)) => Value::Number(x.into()),
        },
        "_bcRing" => match &state._bc_ring {
            Some(v) => v.clone(),
            None => js_undefined_json(),
        },
        "_bcArm" => match &state._bc_arm {
            Some(v) => v.clone(),
            None => js_undefined_json(),
        },
        "_lastChainBlock" => opt_i64_json(state._last_chain_block),
        "_lastChainLogIdx" => opt_i64_json(state._last_chain_log_idx),
        "dataCollectionRound" => Value::Number(state.data_collection_round.into()),
        "_recentTicks" => Value::Array(state._recent_ticks.clone()),
        "_activityEvents" => Value::Array(state._activity_events.clone()),
        "_bundleEvents" => Value::Array(state._bundle_events.clone()),
        "_blockBuyAgg" => {
            let mut m = Map::new();
            m.insert(
                "$jsMap".to_string(),
                Value::Array(
                    state
                        ._block_buy_agg
                        .iter()
                        .map(|(k, v)| Value::Array(vec![k.clone(), v.clone()]))
                        .collect(),
                ),
            );
            Value::Object(m)
        }
        // ── T4b fields ──
        "_blockGapRing" => f64_list_json(&state._block_gap_ring),
        "_blockGapLast" => opt_i64_json(state._block_gap_last),
        "_lastTickGapBlocks" => opt_i64_json(state._last_tick_gap_blocks),
        "_maxTickGapSec" => opt_f64_json(state._max_tick_gap_sec),
        "_maxTickGapAfter20TradesSec" => opt_f64_json(state._max_tick_gap_after20_trades_sec),
        "_lastLongTickGapEndAt" => opt_i64_json(state._last_long_tick_gap_end_at),
        "_lastTickGapSec" => opt_f64_json(state._last_tick_gap_sec),
        "lastSubstantialTickAt" => opt_i64_json(state.last_substantial_tick_at),
        "_quietSpanMs" => encode_number(state._quiet_span_ms),
        "_quietSurgeStartTs" => opt_i64_json(state._quiet_surge_start_ts),
        "_quietSurgeBuyBnb" => encode_number(state._quiet_surge_buy_bnb),
        "_quietSurgeSellBnb" => encode_number(state._quiet_surge_sell_bnb),
        "_quietExitPriceBnb" => opt_f64_json(state._quiet_exit_price_bnb),
        "_quietExitSnap" => quiet_exit_snap_json(&state._quiet_exit_snap),
        "_burstStallMs" => encode_number(state._burst_stall_ms),
        "_burstWaveStartTs" => opt_i64_json(state._burst_wave_start_ts),
        "_burstWaveBuyBnb" => encode_number(state._burst_wave_buy_bnb),
        "_burstWaveSellBnb" => encode_number(state._burst_wave_sell_bnb),
        "_burstWaveBuyN" => Value::Number(state._burst_wave_buy_n.into()),
        "_blkFlow" => blk_flow_json(&state._blk_flow),
        "_blkFlowMax" => Value::Number(state._blk_flow_max.into()),
        "_actBlockTs" => act_block_ts_json(&state._act_block_ts),
        "_walletFirstSeenTs" => i64_string_map_json(&state._wallet_first_seen_ts),
        "_relPriceTrend" => Value::Array(state._rel_price_trend.clone()),
        "_relPriceTrendLastPruned" => raw_option_json(&state._rel_price_trend_last_pruned),
        "_max5sRisePct" => encode_number(state._max5s_rise_pct),
        "_max10sDropPct" => encode_number(state._max10s_drop_pct),
        "_curBlock" => opt_i64_json(state._cur_block),
        "_curBlockClose" => opt_f64_json(state._cur_block_close),
        "_curBlockHigh" => opt_f64_json(state._cur_block_high),
        "_prevBlockClose" => opt_f64_json(state._prev_block_close),
        "_maxBlockDropPct" => opt_f64_json(state._max_block_drop_pct),
        "_maxBlockRisePct" => opt_f64_json(state._max_block_rise_pct),
        "_blockRiseRing" => Value::Array(state._block_rise_ring.clone()),
        "_blockCloseRing" => f64_list_json(&state._block_close_ring),
        "totalRouterBuyBnb" => encode_number(state.total_router_buy_bnb),
        "gmgnRouterBuyBnb" => encode_number(state.gmgn_router_buy_bnb),
        "_walletEvents" => wallet_events_json(&state._wallet_events),
        "_firstBigBuyer" => first_big_buyer_json(&state._first_big_buyer),
        "_positions" => positions_json(&state._positions),
        "_lastPositionKey" => opt_str_json(&state._last_position_key),
        // ── T4c fields ──
        "_priceSeries" => price_series_json(&state._price_series),
        "_trendRunMaxPrice" => encode_number(state._trend_run_max_price),
        "_trendPullbackN" => Value::Number(state._trend_pullback_n.into()),
        "_trendMaxPullbackPct" => encode_number(state._trend_max_pullback_pct),
        "_postPeakBuyBnb" => encode_number(state._post_peak_buy_bnb),
        "_postPeakBuyCnt" => encode_number(state._post_peak_buy_cnt),
        "_postPeakSmallBuyBnb08" => encode_number(state._post_peak_small_buy_bnb08),
        "_postPeakSmallBuyCnt10" => encode_number(state._post_peak_small_buy_cnt10),
        "_secCurrent" => sec_current_json(&state._sec_current),
        "_secCloses" => f64_list_json(&state._sec_closes),
        "_bar5mCurrent" => bar5m_current_json(&state._bar5m_current),
        "_bar5mCloses" => f64_list_json(&state._bar5m_closes),
        "_holderSeries" => holder_series_json(&state._holder_series),
        "_holderExSniperStartBlock" => opt_i64_json(state._holder_ex_sniper_start_block),
        "_holderDistinctBlocks" => Value::Number(state._holder_distinct_blocks.into()),
        "_holderEvents" => holder_events_json(&state._holder_events),
        "_holderSeriesDirty" => Value::Bool(state._holder_series_dirty),
        "_holderHistorySnapshots" => holder_history_snaps_json(&state._holder_history_snapshots),
        "_holderHistoryBlocksMap" => holder_history_map_json(&state._holder_history_blocks_map),
        "_holderHistoryDirty" => Value::Bool(state._holder_history_dirty),
        "_holderHistoryDeferred" => Value::Bool(state._holder_history_deferred),
        _ => return None,
    };
    Some(v)
}

fn decode_f64(v: &Value) -> f64 {
    to_number_value(&decode_value(v))
}

fn decode_opt_f64(v: &Value) -> Option<f64> {
    if value_is_nullish(v) {
        None
    } else {
        Some(decode_f64(v))
    }
}

fn decode_opt_i64(v: &Value) -> Option<i64> {
    if value_is_nullish(v) {
        return None;
    }
    let x = decode_f64(v);
    if x.is_finite() {
        Some(x as i64)
    } else {
        None
    }
}

fn decode_lazy_f64(v: &Value) -> Option<Option<f64>> {
    if value_is_js_undefined(v) {
        None
    } else if matches!(v, Value::Null) {
        Some(None)
    } else {
        Some(Some(decode_f64(v)))
    }
}

fn decode_lazy_i64(v: &Value) -> Option<Option<i64>> {
    if value_is_js_undefined(v) {
        None
    } else if matches!(v, Value::Null) {
        Some(None)
    } else {
        Some(Some(decode_i64(v)))
    }
}

fn decode_i64(v: &Value) -> i64 {
    let x = decode_f64(v);
    if x.is_finite() {
        x as i64
    } else {
        0
    }
}

fn decode_opt_string(v: &Value) -> Option<String> {
    if value_is_nullish(v) {
        return None;
    }
    match v {
        Value::String(s) => Some(s.clone()),
        other => Some(jsnum::to_string_value(&decode_value(other))),
    }
}

fn decode_bool(v: &Value) -> bool {
    value_truthy(v)
}

fn decode_map_f64(v: &Value) -> Option<IndexMap<String, f64>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(key, decode_f64(&val));
    }
    Some(out)
}

fn decode_wash_dirs(v: &Value) -> Option<IndexMap<String, WashDir>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        let b = val.get("b").map(decode_bool).unwrap_or(false);
        let s = val.get("s").map(decode_bool).unwrap_or(false);
        out.insert(key, WashDir { b, s });
    }
    Some(out)
}

fn decode_set_strings(v: &Value) -> Option<IndexSet<String>> {
    decode_string_set(v).map(|v| v.into_iter().collect())
}

fn decode_traded_blocks(v: &Value) -> Option<Vec<TradedBlockPrice>> {
    let arr = match v {
        Value::Array(a) => a,
        _ => return None,
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let bn = match item.get("blockNumber") {
            None => None,
            Some(x) => decode_opt_i64(x),
        };
        let ts = match item.get("ts") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        let price = match item.get("price") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.push(TradedBlockPrice {
            block_number: bn,
            ts,
            price,
        });
    }
    Some(out)
}

fn decode_price_series(v: &Value) -> Option<Vec<PriceSeriesPoint>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let bucket = match item.get("bucket") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        let price = match item.get("price") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.push(PriceSeriesPoint { bucket, price });
    }
    Some(out)
}

fn decode_holder_series(v: &Value) -> Option<Vec<HolderSeriesPoint>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let block = match item.get("block") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        let count = match item.get("count") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        out.push(HolderSeriesPoint { block, count });
    }
    Some(out)
}

fn decode_holder_events(v: &Value) -> Option<Vec<HolderEvent>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let block = match item.get("block") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        let wallet = match item.get("wallet") {
            Some(Value::String(s)) => Some(s.clone()),
            Some(x) if value_is_nullish(x) => None,
            _ => None,
        };
        let buy = item.get("buy").map(decode_bool).unwrap_or(false);
        let amt = match item.get("amt") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.push(HolderEvent {
            block,
            wallet,
            buy,
            amt,
        });
    }
    Some(out)
}

fn decode_holder_history_snaps(v: &Value) -> Option<Vec<HolderHistorySnap>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let block = match item.get("block") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        let count = match item.get("count") {
            Some(x) => decode_i64(x),
            None => 0,
        };
        let ts = match item.get("ts") {
            Some(x) => decode_opt_f64(x),
            None => None,
        };
        out.push(HolderHistorySnap { block, count, ts });
    }
    Some(out)
}

fn decode_holder_history_map(v: &Value) -> Option<IndexMap<i64, HolderHistoryBlockRec>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64(&k);
        let block = match val.get("block") {
            Some(x) => decode_i64(x),
            None => key,
        };
        let ts = match val.get("ts") {
            Some(x) => decode_opt_f64(x),
            None => None,
        };
        let mut deltas = IndexMap::new();
        if let Some(dv) = val.get("deltas") {
            if !value_is_nullish(dv) {
                let delta_entries = decode_map_entries(dv)?;
                for (dk, delta_val) in delta_entries {
                    let dk_str = match dk {
                        Value::String(s) => s,
                        other => jsnum::to_string_value(&decode_value(&other)),
                    };
                    deltas.insert(dk_str, decode_f64(&delta_val));
                }
            }
        }
        out.insert(
            key,
            HolderHistoryBlockRec {
                block,
                ts,
                deltas,
            },
        );
    }
    Some(out)
}

fn decode_sec_current(v: &Value) -> Option<SecCurrent> {
    let sec = match v.get("sec") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let close = match v.get("close") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    Some(SecCurrent { sec, close })
}

fn decode_bar5m_current(v: &Value) -> Option<Bar5mCurrent> {
    let bar = match v.get("bar") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let close = match v.get("close") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    Some(Bar5mCurrent { bar, close })
}

fn decode_fit_ticks(v: &Value) -> Option<Vec<FlapFitTick>> {
    let arr = match v {
        Value::Array(a) => a,
        _ => return None,
    };
    Some(arr.iter().map(FlapFitTick::from_json).collect())
}

/// Apply a fixture `patchTokenState` field value (JS `state[k] = v`).
pub fn patch_state_field(
    state: &mut TokenState,
    field: &str,
    value: &Value,
) -> Result<(), String> {
    if !is_allowed_state_field(field) {
        return Err(format!("[harness] patchTokenState 非白名单字段: {}", field));
    }
    match field {
        "tokenAddress" => {
            if let Some(s) = decode_opt_string(value) {
                state.token_address = s;
            }
        }
        "registered" => state.registered = decode_bool(value),
        "createdAtMs" => state.created_at_ms = decode_i64(value),
        "totalSupply" => state.total_supply = decode_f64(value),
        "name" => state.name = decode_opt_string(value),
        "symbol" => state.symbol = decode_opt_string(value),
        "creatorAddress" => state.creator_address = decode_opt_string(value),
        "createTxHash" => state.create_tx_hash = decode_opt_string(value),
        "_devSelfBuyTokens" => state._dev_self_buy_tokens = decode_f64(value),
        "_devWallets" => {
            state._dev_wallets = decode_set_strings(value).ok_or("bad $jsSet")?;
        }
        "platform" => state.platform = decode_opt_string(value),
        "graduated" => state.graduated = decode_bool(value),
        "quoteToken" => state.quote_token = decode_opt_string(value),
        "launchPriceBnb" => state.launch_price_bnb = decode_f64(value),
        "_launchFitTicks" => {
            state._launch_fit_ticks = decode_fit_ticks(value).ok_or("bad launchFitTicks")?;
        }
        "poolInflowBnb" => state.pool_inflow_bnb = decode_f64(value),
        "graduationThresholdBnb" => {
            state.graduation_threshold_bnb = decode_opt_f64(value);
        }
        "firstTickAt" => state.first_tick_at = decode_opt_i64(value),
        "firstBlockNumber" => state.first_block_number = decode_opt_i64(value),
        "lastTickAt" => state.last_tick_at = decode_opt_i64(value),
        "tickCount" => state.tick_count = decode_i64(value),
        "firstPriceBnb" => state.first_price_bnb = decode_f64(value),
        "currentPriceBnb" => state.current_price_bnb = decode_f64(value),
        "highestPriceBnb" => state.highest_price_bnb = decode_f64(value),
        "highestPriceAt" => state.highest_price_at = decode_opt_i64(value),
        "lastPriceAt" => state.last_price_at = decode_opt_i64(value),
        "lastImpliedBnbUsd" => state.last_implied_bnb_usd = decode_f64(value),
        "lastFundsBnb" => state.last_funds_bnb = decode_f64(value),
        "lastOffers" => state.last_offers = decode_f64(value),
        "_recentPrices" => {
            let arr = value.as_array().ok_or("_recentPrices not array")?;
            state._recent_prices = arr.iter().map(decode_f64).collect();
        }
        "tradeCount" => state.trade_count = decode_i64(value),
        "buyCount" => state.buy_count = decode_i64(value),
        "sellCount" => state.sell_count = decode_i64(value),
        "totalBuyBnb" => state.total_buy_bnb = decode_f64(value),
        "totalSellBnb" => state.total_sell_bnb = decode_f64(value),
        "totalBuyTokens" => state.total_buy_tokens = decode_f64(value),
        "totalSellTokens" => state.total_sell_tokens = decode_f64(value),
        "uniqueTraders" => {
            state.unique_traders = decode_set_strings(value).ok_or("bad $jsSet")?;
        }
        "_walletNetTokens" => {
            state._wallet_net_tokens = decode_map_f64(value).ok_or("bad $jsMap")?;
        }
        "_washDirs" => {
            state._wash_dirs = decode_wash_dirs(value).ok_or("bad $jsMap")?;
        }
        "holderCount" => state.holder_count = decode_i64(value),
        "_holderDustTokens" => state._holder_dust_tokens = decode_f64(value),
        "holderCountExDust" => state.holder_count_ex_dust = decode_i64(value),
        "_totalTrades" => state._total_trades = decode_i64(value),
        "_buyerAddresses" => {
            state._buyer_addresses = decode_set_strings(value).ok_or("bad $jsSet")?;
        }
        "_buyerVolume" => {
            state._buyer_volume = decode_map_f64(value).ok_or("bad $jsMap")?;
        }
        "_sellerAddresses" => {
            state._seller_addresses = decode_set_strings(value).ok_or("bad $jsSet")?;
        }
        "_sellerVolume" => {
            state._seller_volume = decode_map_f64(value).ok_or("bad $jsMap")?;
        }
        "_allHoldTokens" => state._all_hold_tokens = decode_lazy_f64(value),
        "_freshHoldTokens" => state._fresh_hold_tokens = decode_lazy_f64(value),
        "_tradedBlockPrices" => {
            state._traded_block_prices =
                decode_traded_blocks(value).ok_or("bad _tradedBlockPrices")?;
            state.traded_chain_attached = false;
        }
        "_tradedBlockCount" => state._traded_block_count = decode_i64(value),
        "_circTokens" => state._circ_tokens = decode_f64(value),
        "_relPriceBnb" => state._rel_price_bnb = decode_f64(value),
        "_relFirstPriceBnb" => state._rel_first_price_bnb = decode_f64(value),
        "_firstBuyPriceBnb" => state._first_buy_price_bnb = decode_f64(value),
        "_firstTradeAtMs" => state._first_trade_at_ms = decode_i64(value),
        "_minRelPriceBnb" => state._min_rel_price_bnb = decode_f64(value),
        "_relHighestPriceBnb" => state._rel_highest_price_bnb = decode_f64(value),
        "_relHighestAt" => state._rel_highest_at = decode_i64(value),
        "_firstBuyAt" => state._first_buy_at = decode_opt_i64(value),
        "_firstBlockBuyBnb" => state._first_block_buy_bnb = decode_f64(value),
        "_firstBlockBuyTokens" => state._first_block_buy_tokens = decode_f64(value),
        "_firstBlockBuyBnbAmount" => {
            state._first_block_buy_bnb_amount = decode_f64(value)
        }
        "_firstBlockLastRelPriceBnb" => {
            state._first_block_last_rel_price_bnb = decode_f64(value)
        }
        "_recentCumBnb" => state._recent_cum_bnb = decode_lazy_f64(value),
        "_recentCumStartTs" => state._recent_cum_start_ts = decode_lazy_i64(value),
        "_rtArrivalSeq" => state._rt_arrival_seq = decode_lazy_i64(value),
        "_bcRing" => {
            state._bc_ring = if value_is_js_undefined(value) {
                None
            } else {
                Some(value.clone())
            };
        }
        "_bcArm" => {
            state._bc_arm = if value_is_js_undefined(value) {
                None
            } else {
                Some(value.clone())
            };
        }
        "_lastChainBlock" => state._last_chain_block = decode_opt_i64(value),
        "_lastChainLogIdx" => state._last_chain_log_idx = decode_opt_i64(value),
        "dataCollectionRound" => state.data_collection_round = decode_i64(value),
        "_recentTicks" => {
            state._recent_ticks = value.as_array().cloned().ok_or("bad _recentTicks")?;
        }
        "_activityEvents" => {
            state._activity_events =
                value.as_array().cloned().ok_or("bad _activityEvents")?;
        }
        "_bundleEvents" => {
            state._bundle_events = value.as_array().cloned().ok_or("bad _bundleEvents")?;
        }
        "_blockBuyAgg" => {
            state._block_buy_agg = decode_map_entries(value).ok_or("bad _blockBuyAgg")?;
        }
        "_blockGapRing" => {
            state._block_gap_ring = decode_f64_vec(value).ok_or("bad _blockGapRing")?;
        }
        "_blockGapLast" => state._block_gap_last = decode_opt_i64(value),
        "_lastTickGapBlocks" => state._last_tick_gap_blocks = decode_opt_i64(value),
        "_maxTickGapSec" => state._max_tick_gap_sec = decode_opt_f64(value),
        "_maxTickGapAfter20TradesSec" => {
            state._max_tick_gap_after20_trades_sec = decode_opt_f64(value)
        }
        "_lastLongTickGapEndAt" => state._last_long_tick_gap_end_at = decode_opt_i64(value),
        "_lastTickGapSec" => state._last_tick_gap_sec = decode_opt_f64(value),
        "lastSubstantialTickAt" => state.last_substantial_tick_at = decode_opt_i64(value),
        "_quietSpanMs" => state._quiet_span_ms = decode_f64(value),
        "_quietSurgeStartTs" => state._quiet_surge_start_ts = decode_opt_i64(value),
        "_quietSurgeBuyBnb" => state._quiet_surge_buy_bnb = decode_f64(value),
        "_quietSurgeSellBnb" => state._quiet_surge_sell_bnb = decode_f64(value),
        "_quietExitPriceBnb" => state._quiet_exit_price_bnb = decode_opt_f64(value),
        "_quietExitSnap" => {
            state._quiet_exit_snap = if value_is_nullish(value) {
                None
            } else {
                Some(QuietExitSnap::from_encoded(value))
            };
        }
        "_burstStallMs" => state._burst_stall_ms = decode_f64(value),
        "_burstWaveStartTs" => state._burst_wave_start_ts = decode_opt_i64(value),
        "_burstWaveBuyBnb" => state._burst_wave_buy_bnb = decode_f64(value),
        "_burstWaveSellBnb" => state._burst_wave_sell_bnb = decode_f64(value),
        "_burstWaveBuyN" => state._burst_wave_buy_n = decode_i64(value),
        "_blkFlow" => {
            state._blk_flow = decode_blk_flow(value).ok_or("bad _blkFlow")?;
        }
        "_blkFlowMax" => state._blk_flow_max = decode_i64(value),
        "_actBlockTs" => {
            state._act_block_ts = if value_is_nullish(value) {
                None
            } else {
                Some(decode_i64_keyed_map(value).ok_or("bad _actBlockTs")?)
            };
        }
        "_walletFirstSeenTs" => {
            let entries = decode_map_entries(value).ok_or("bad _walletFirstSeenTs")?;
            let mut out = IndexMap::new();
            for (k, val) in entries {
                let key = match k {
                    Value::String(s) => s,
                    other => jsnum::to_string_value(&decode_value(&other)),
                };
                out.insert(key, decode_i64(&val));
            }
            state._wallet_first_seen_ts = out;
        }
        "_relPriceTrend" => {
            state._rel_price_trend =
                value.as_array().cloned().ok_or("bad _relPriceTrend")?;
        }
        "_relPriceTrendLastPruned" => {
            state._rel_price_trend_last_pruned = if value_is_nullish(value) {
                None
            } else {
                Some(value.clone())
            };
        }
        "_max5sRisePct" => state._max5s_rise_pct = decode_f64(value),
        "_max10sDropPct" => state._max10s_drop_pct = decode_f64(value),
        "_curBlock" => state._cur_block = decode_opt_i64(value),
        "_curBlockClose" => state._cur_block_close = decode_opt_f64(value),
        "_curBlockHigh" => state._cur_block_high = decode_opt_f64(value),
        "_prevBlockClose" => state._prev_block_close = decode_opt_f64(value),
        "_maxBlockDropPct" => state._max_block_drop_pct = decode_opt_f64(value),
        "_maxBlockRisePct" => state._max_block_rise_pct = decode_opt_f64(value),
        "_blockRiseRing" => {
            state._block_rise_ring =
                value.as_array().cloned().ok_or("bad _blockRiseRing")?;
        }
        "_blockCloseRing" => {
            state._block_close_ring =
                decode_f64_vec(value).ok_or("bad _blockCloseRing")?;
        }
        "totalRouterBuyBnb" => state.total_router_buy_bnb = decode_f64(value),
        "gmgnRouterBuyBnb" => state.gmgn_router_buy_bnb = decode_f64(value),
        "_walletEvents" => {
            state._wallet_events =
                decode_wallet_events(value).ok_or("bad _walletEvents")?;
        }
        "_firstBigBuyer" => {
            state._first_big_buyer = if value_is_nullish(value) {
                None
            } else {
                Some(FirstBigBuyer::from_encoded(value))
            };
        }
        "_positions" => {
            state._positions = decode_positions(value).ok_or("bad _positions")?;
        }
        "_lastPositionKey" => {
            state._last_position_key = if value_is_nullish(value) {
                None
            } else {
                decode_opt_string(value)
            };
        }
        // ── T4c fields ──
        "_priceSeries" => {
            state._price_series = decode_price_series(value).ok_or("bad _priceSeries")?;
        }
        "_trendRunMaxPrice" => state._trend_run_max_price = decode_f64(value),
        "_trendPullbackN" => state._trend_pullback_n = decode_i64(value),
        "_trendMaxPullbackPct" => state._trend_max_pullback_pct = decode_f64(value),
        "_postPeakBuyBnb" => state._post_peak_buy_bnb = decode_f64(value),
        "_postPeakBuyCnt" => state._post_peak_buy_cnt = decode_f64(value),
        "_postPeakSmallBuyBnb08" => state._post_peak_small_buy_bnb08 = decode_f64(value),
        "_postPeakSmallBuyCnt10" => state._post_peak_small_buy_cnt10 = decode_f64(value),
        "_secCurrent" => {
            state._sec_current = if value_is_nullish(value) {
                None
            } else {
                Some(decode_sec_current(value).ok_or("bad _secCurrent")?)
            };
        }
        "_secCloses" => {
            state._sec_closes = decode_f64_vec(value).ok_or("bad _secCloses")?;
        }
        "_bar5mCurrent" => {
            state._bar5m_current = if value_is_nullish(value) {
                None
            } else {
                Some(decode_bar5m_current(value).ok_or("bad _bar5mCurrent")?)
            };
        }
        "_bar5mCloses" => {
            state._bar5m_closes = decode_f64_vec(value).ok_or("bad _bar5mCloses")?;
        }
        "_holderSeries" => {
            state._holder_series = decode_holder_series(value).ok_or("bad _holderSeries")?;
        }
        "_holderExSniperStartBlock" => {
            state._holder_ex_sniper_start_block = decode_opt_i64(value)
        }
        "_holderDistinctBlocks" => state._holder_distinct_blocks = decode_i64(value),
        "_holderEvents" => {
            state._holder_events = decode_holder_events(value).ok_or("bad _holderEvents")?;
        }
        "_holderSeriesDirty" => state._holder_series_dirty = decode_bool(value),
        "_holderHistorySnapshots" => {
            state._holder_history_snapshots =
                decode_holder_history_snaps(value).ok_or("bad _holderHistorySnapshots")?;
        }
        "_holderHistoryBlocksMap" => {
            state._holder_history_blocks_map = if value_is_nullish(value) {
                None
            } else {
                Some(decode_holder_history_map(value).ok_or("bad _holderHistoryBlocksMap")?)
            };
        }
        "_holderHistoryDirty" => state._holder_history_dirty = decode_bool(value),
        "_holderHistoryDeferred" => state._holder_history_deferred = decode_bool(value),
        _ => return Err(format!("[harness] patchTokenState 非白名单字段: {}", field)),
    }
    Ok(())
}
