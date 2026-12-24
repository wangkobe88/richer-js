//! Fixture encoding helpers (codec §9.1: `$jsNumber`/`$jsUndefined`/`$jsSet`/
//! `$jsMap`) and state field snapshot/patch used by the T4a parity harness.

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{self, decode_value, encode_number, to_number_value, JsValue};
use serde_json::{Map, Value};

use crate::cls_tracks::ClsTick;
use crate::dip::{DipHighPoint, DipState, ShakeoutState};
use crate::epr::{EprChainKey, EprDequePoint, EprHeapEntry};
use crate::state::TokenState;
use crate::types::{
    Bar5mCurrent, BcRingEntry, BlkCur, BlockBuyAgg, BlockFlow, BundleBlockEntry, BundleEvent,
    BurstArmState, BuyBlockEntry, DumpBest, DumpSell, EntryPremise, EntrySmallSellBlock,
    FirstBigBuyer, FlapFitTick, FollowAnchor, HolderEvent, HolderHistoryBlockRec,
    HolderHistorySnap, HolderSeriesPoint, InflowEntity, JsField, LaunchFirstBuy, LaunchFrozen,
    MachineFlowEv, PendingBundleBlock, PendingBuyFire, PositionState, PrevBlockStat,
    PriceSeriesPoint, QuietExitSnap, RtAmountBucket, RtContrib, RtSell, SbEqSell, SecCurrent,
    SellBlockEntry, SellEvent, SlamEvent, SlowDevBuyEv, SmartPosEv, SmartPosPeak, SmartPosState,
    TimeMs, TradedBlockPrice, WalletDumpRec, WalletEvent, WashDir,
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
    // T4d fields (spec §10.3.2)
    "_earlyBuyBnb",
    "_earlyFamousBuyBnb",
    "_walletRoutedBuyBnb",
    "_smartBotBuyBnb",
    "_bigBuyerCohort",
    "bigBuyersCount",
    "bigBuyersHeldDust",
    "_gmgnBuyerSeen",
    "_gmgnBuyerProfiled",
    "_walletDump",
    "_dumpArrivalSeq",
    "_dumpBest",
    "_famousNearLaunchBuys",
    "_famousNearLaunchBuyBnb",
    "_famousLaunchZoneBuyBnb",
    "_famousLaunchZoneSellBnb",
    "_famousBigBuyLastAt",
    "_famousAnyBuyLastAt",
    "_famousSellEvents",
    "_famousSellPendAt",
    "_famousFollowMaxWallets",
    "_famousFollowAnchors",
    "_famousLifetimeBuyBnb",
    "_famousLifetimeBuyWallets",
    "_famousBuyWalletsExNotorious",
    "_famousGrpBuyWallets",
    "_famousGrpBuyBnb",
    "_famousGrpLastBuyAt",
    "_famousGrpPosNet",
    "_smartLifetimeBuyWallets",
    "_smartPosPeak",
    "_smartPosArrivalSeq",
    "_smartBigBuyLastAt",
    "_smartSellEvents",
    "_smartAnyBuyLastAt",
    "_machineFlowRing",
    "_inflowEntities",
    "_inflowEventAt",
    "_slowDevBuyRing",
    "_evenBuyBuckets",
    "_maxBuyBlockWallets",
    "_blockBuyWalletsAll",
    "_blockBuyBnbAll",
    "_maxBlockBuyTokens",
    "_maxBlockBuyBlk",
    // T4e fields (spec §12.2)
    "_walletFirstBuyTs",
    "_maxBlockBuyBnb",
    "_maxBlockBuyBnbBlk",
    "_secondBlockBuyBnb",
    "_secondBlockBuyBlk",
    "_blockFirstTsAll",
    "_blockTickCountAll",
    "_multiWalletBlockBuyers",
    "_blockBuyWalletBnbAll",
    "_smallBundle5BlockQualified",
    "_smallBundle5WalletBlockCount",
    "_maxSingleBuyTickBnb",
    "_buyAmountsAll",
    "_rtWalletBuyTok",
    "_rtWalletSellTok",
    "_rtWalletExactCount",
    "_rtAmtBook",
    "_rtTotalSells",
    "_rtExactSellCount",
    "_rtCrossExactSellCount",
    "_sbEqBnbPairCount",
    "_sbEqBnbSellCount",
    "_sbEqBnbBlockSells",
    "_sbEqBnbArrivalSeq",
    "_buyBlockCount",
    "_bundleBlockCount",
    "_buyBlocks",
    "_buyMaxBlock",
    "_buyBlockWinRing",
    "_bundle2WalletBnb",
    "_totalBuyBlockBnb",
    "_blockLiqMap",
    "_sellBlockMap",
    "_entrySmallSellBlocks",
    "_entrySmallSellBundleCandidateBlocks",
    "_entrySmallSellBundlePruneAt",
    "_walletFirstBuyBlock",
    "_blkCur",
    "_prevClosedBlkClose",
    "_prevBlockStat",
    "_sellStreakBlocks",
    "_bundleBlocks",
    "_bundleMaxBuyBlock",
    "_bundleCountingSince",
    "_entryBundleBuyClusters",
    "_entryBundlePairMinGapSec",
    "_bundleClusterTs",
    "_pendingBundleBlock",
    "_maxEqualBundleWallets",
    "_launchWindowClosed",
    "_launchFrozen",
    "_launchWalletBuys",
    "_launchFirstBuys",
    "_launchBuyBnb",
    "_launchBlkFirstTs",
    "_launchWalletSells",
    "_launchBlockSellWallets",
    "_launchBlockBuys",
    "_firstBlockBuyerBnb",
    // T4f H group (spec §9.2.2)
    "_slamRing",
    "_pendingBuyFire",
    "_boughtByPointType",
    "_entryActTotalBnb30s",
    "_entryWeakZhuangShape",
    "_entryPremise",
    "_lastExitKind",
    "_lastExitAt",
    "_rebought",
    "_lastExitWeakZhuang",
    // T4g fields (spec §9.1 #2; 42 fields, 4 postPeak already listed above)
    "_secVol",
    "_dipHighDeque",
    "_dipState",
    "_dipLastTriggerTs",
    "_shakeoutState",
    "_mmShapeBrokenSinceMs",
    "_mmShapeLastEvalMs",
    "_mmShapeStrictBrokenSinceMs",
    "_mmShapeStrictLastEvalMs",
    "_organicShapeLastMs",
    "_organicShapeLastEvalMs",
    "_eprHasPeak",
    "_eprPeakPrice",
    "_eprPeakAt",
    "_eprPeakSeq",
    "_eprPeakKey",
    "_eprPostPeakLow",
    "_eprPostPeakLowAt",
    "_eprRowSeq",
    "_eprCumBuy",
    "_eprCumSell",
    "_eprRelDeque",
    "_eprUpLegNetBnb",
    "_eprPendingWallet",
    "_eprPendingCount",
    "_eprWalletNet",
    "_eprWalletFirstBuyKey",
    "_eprWaveMembers",
    "_eprWaveBuyerCount",
    "_eprWaveStillLongCount",
    "_eprPendingHeap",
    "_clsTicks",
    "_relHighestPriceUsd",
    "_afterFirst9sPeakPriceBnb",
    "_runningMinAfterFirst9sBnb",
    "_beforeFirst9sPeakMinBnb",
    "_afterFirst9sReliableCount",
    "_lastBigTickAt",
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
                m.insert("ts".to_string(), encode_number(e.ts));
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

fn act_block_ts_json(map: &Option<IndexMap<i64, TimeMs>>) -> Value {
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
                                encode_number(*v),
                            ])
                        })
                        .collect(),
                ),
            );
            Value::Object(out)
        }
    }
}

fn f64_string_map_json(map: &IndexMap<String, TimeMs>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![
                        Value::String(k.clone()),
                        encode_number(*v),
                    ])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn positions_json(map: &IndexMap<String, PositionState>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::String(k.clone()), encode_position(v)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn jf_f64_to_json(v: &JsField<f64>) -> Option<Value> {
    match v {
        JsField::Missing => None,
        JsField::Undefined => Some(js_undefined_json()),
        JsField::Null => Some(Value::Null),
        JsField::Value(x) => Some(encode_number(*x)),
    }
}

fn jf_i64_to_json(v: &JsField<i64>) -> Option<Value> {
    match v {
        JsField::Missing => None,
        JsField::Undefined => Some(js_undefined_json()),
        JsField::Null => Some(Value::Null),
        JsField::Value(x) => Some(encode_number(*x as f64)),
    }
}

fn jf_string_to_json(v: &JsField<String>) -> Option<Value> {
    match v {
        JsField::Missing => None,
        JsField::Undefined => Some(js_undefined_json()),
        JsField::Null => Some(Value::Null),
        JsField::Value(s) => Some(Value::String(s.clone())),
    }
}

fn jf_set_to_json(v: &JsField<IndexSet<String>>) -> Option<Value> {
    match v {
        JsField::Missing => None,
        JsField::Undefined => Some(js_undefined_json()),
        JsField::Null => Some(Value::Null),
        JsField::Value(s) => Some(set_json(s)),
    }
}

fn jf_wave_groups_to_json(v: &JsField<IndexMap<String, i64>>) -> Option<Value> {
    match v {
        JsField::Missing => None,
        JsField::Undefined => Some(js_undefined_json()),
        JsField::Null => Some(Value::Null),
        JsField::Value(map) => {
            let mut m = Map::new();
            m.insert(
                "$jsMap".to_string(),
                Value::Array(
                    map.iter()
                        .map(|(k, n)| {
                            Value::Array(vec![
                                Value::String(k.clone()),
                                encode_number(*n as f64),
                            ])
                        })
                        .collect(),
                ),
            );
            Some(Value::Object(m))
        }
    }
}

/// Encode a `PositionState` to its JS camelCase object, emitting only
/// non-Missing keys (partial `patchTokenState` seeds stay untouched).
pub fn encode_position(pos: &PositionState) -> Value {
    let mut out = Map::new();
    let mut put = |name: &str, v: Option<Value>| {
        if let Some(val) = v {
            out.insert(name.to_string(), val);
        }
    };
    put("buyPriceBnb", jf_f64_to_json(&pos.buy_price_bnb));
    put("buyPriceUsd", jf_f64_to_json(&pos.buy_price_usd));
    put("buyTime", jf_f64_to_json(&pos.buy_time));
    put("buySignalAt", jf_f64_to_json(&pos.buy_signal_at));
    put(
        "buyExecutedPriceBnb",
        jf_f64_to_json(&pos.buy_executed_price_bnb),
    );
    put(
        "entryMarketCapBnb",
        jf_f64_to_json(&pos.entry_market_cap_bnb),
    );
    put(
        "entryFamousNearLaunchBuys",
        jf_f64_to_json(&pos.entry_famous_near_launch_buys),
    );
    put(
        "entryFamousNearLaunchBuyBnb",
        jf_f64_to_json(&pos.entry_famous_near_launch_buy_bnb),
    );
    put(
        "entryFamousLaunchZoneBuyBnb",
        jf_f64_to_json(&pos.entry_famous_launch_zone_buy_bnb),
    );
    put(
        "entryFamousLaunchZoneSellBnb",
        jf_f64_to_json(&pos.entry_famous_launch_zone_sell_bnb),
    );
    put(
        "entryMaxEqualBundleWallets",
        jf_f64_to_json(&pos.entry_max_equal_bundle_wallets),
    );
    put(
        "highestPriceSinceBuyBnb",
        jf_f64_to_json(&pos.highest_price_since_buy_bnb),
    );
    put(
        "highestPriceSinceBuyAt",
        jf_f64_to_json(&pos.highest_price_since_buy_at),
    );
    put(
        "mcap40TokenAgeSec",
        jf_f64_to_json(&pos.mcap40_token_age_sec),
    );
    put(
        "highestHoldersSinceBuy",
        jf_f64_to_json(&pos.highest_holders_since_buy),
    );
    put(
        "highestHoldersSinceBuyAt",
        jf_f64_to_json(&pos.highest_holders_since_buy_at),
    );
    put("peakProfitPct", jf_f64_to_json(&pos.peak_profit_pct));
    put("_fbExitWatch", jf_set_to_json(&pos._fb_exit_watch));
    put("_fbExitAt", jf_f64_to_json(&pos._fb_exit_at));
    put("_fbExitWallet", jf_string_to_json(&pos._fb_exit_wallet));
    put("_nbAnchorMs", jf_f64_to_json(&pos._nb_anchor_ms));
    put("_nbCumBnb", jf_f64_to_json(&pos._nb_cum_bnb));
    put(
        "_pwPairCountAtFill",
        jf_f64_to_json(&pos._pw_pair_count_at_fill),
    );
    put(
        "_pwRtWaveGroups",
        jf_wave_groups_to_json(&pos._pw_rt_wave_groups),
    );
    put("_pwRtWaveMax", jf_i64_to_json(&pos._pw_rt_wave_max));
    Value::Object(out)
}

fn decode_jf_f64(v: &Value) -> JsField<f64> {
    if value_is_js_undefined(v) {
        JsField::Undefined
    } else if matches!(v, Value::Null) {
        JsField::Null
    } else {
        JsField::Value(decode_f64(v))
    }
}

fn decode_position(v: &Value) -> Option<PositionState> {
    let obj = match v {
        Value::Object(m) => m,
        _ => return None,
    };
    let mut pos = PositionState::default();
    for (k, raw) in obj {
        match k.as_str() {
            "buyPriceBnb" => pos.buy_price_bnb = decode_jf_f64(raw),
            "buyPriceUsd" => pos.buy_price_usd = decode_jf_f64(raw),
            "buyTime" => pos.buy_time = decode_jf_f64(raw),
            "buySignalAt" => pos.buy_signal_at = decode_jf_f64(raw),
            "buyExecutedPriceBnb" => pos.buy_executed_price_bnb = decode_jf_f64(raw),
            "entryMarketCapBnb" => pos.entry_market_cap_bnb = decode_jf_f64(raw),
            "entryFamousNearLaunchBuys" => {
                pos.entry_famous_near_launch_buys = decode_jf_f64(raw)
            }
            "entryFamousNearLaunchBuyBnb" => {
                pos.entry_famous_near_launch_buy_bnb = decode_jf_f64(raw)
            }
            "entryFamousLaunchZoneBuyBnb" => {
                pos.entry_famous_launch_zone_buy_bnb = decode_jf_f64(raw)
            }
            "entryFamousLaunchZoneSellBnb" => {
                pos.entry_famous_launch_zone_sell_bnb = decode_jf_f64(raw)
            }
            "entryMaxEqualBundleWallets" => {
                pos.entry_max_equal_bundle_wallets = decode_jf_f64(raw)
            }
            "highestPriceSinceBuyBnb" => {
                pos.highest_price_since_buy_bnb = decode_jf_f64(raw)
            }
            "highestPriceSinceBuyAt" => {
                pos.highest_price_since_buy_at = decode_jf_f64(raw)
            }
            "mcap40TokenAgeSec" => pos.mcap40_token_age_sec = decode_jf_f64(raw),
            "highestHoldersSinceBuy" => {
                pos.highest_holders_since_buy = decode_jf_f64(raw)
            }
            "highestHoldersSinceBuyAt" => {
                pos.highest_holders_since_buy_at = decode_jf_f64(raw)
            }
            "peakProfitPct" => pos.peak_profit_pct = decode_jf_f64(raw),
            "_fbExitWatch" => {
                pos._fb_exit_watch = if value_is_js_undefined(raw) {
                    JsField::Undefined
                } else if matches!(raw, Value::Null) {
                    JsField::Null
                } else {
                    let set = decode_string_set(raw)?;
                    JsField::Value(set.into_iter().collect())
                }
            }
            "_fbExitAt" => pos._fb_exit_at = decode_jf_f64(raw),
            "_fbExitWallet" => {
                pos._fb_exit_wallet = if value_is_js_undefined(raw) {
                    JsField::Undefined
                } else if matches!(raw, Value::Null) {
                    JsField::Null
                } else {
                    JsField::Value(match raw {
                        Value::String(s) => s.clone(),
                        other => {
                            jsnum::to_string_value(&decode_value(other))
                        }
                    })
                }
            }
            "_nbAnchorMs" => pos._nb_anchor_ms = decode_jf_f64(raw),
            "_nbCumBnb" => pos._nb_cum_bnb = decode_jf_f64(raw),
            "_pwPairCountAtFill" => pos._pw_pair_count_at_fill = decode_jf_f64(raw),
            "_pwRtWaveGroups" => {
                pos._pw_rt_wave_groups = if value_is_js_undefined(raw) {
                    JsField::Undefined
                } else if matches!(raw, Value::Null) {
                    JsField::Null
                } else {
                    let entries = decode_map_entries(raw)?;
                    let mut map = IndexMap::new();
                    for (mk, mv) in entries {
                        let key = match mk {
                            Value::String(s) => s,
                            other => jsnum::to_string_value(&decode_value(&other)),
                        };
                        let x = decode_f64(&mv);
                        let n = if x.is_finite() { x as i64 } else { 0 };
                        map.insert(key, n);
                    }
                    JsField::Value(map)
                }
            }
            "_pwRtWaveMax" => {
                pos._pw_rt_wave_max = if value_is_js_undefined(raw) {
                    JsField::Undefined
                } else if matches!(raw, Value::Null) {
                    JsField::Null
                } else {
                    JsField::Value(decode_i64(raw))
                }
            }
            _ => return None,
        }
    }
    Some(pos)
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

fn decode_positions(v: &Value) -> Option<IndexMap<String, PositionState>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(key, decode_position(&val)?);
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


fn opt_time_json(v: Option<TimeMs>) -> Value {
    match v {
        Some(x) => encode_number(x),
        None => Value::Null,
    }
}

fn sell_events_json(evs: &[SellEvent]) -> Value {
    Value::Array(
        evs.iter()
            .map(|e| {
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(e.ts));
                m.insert("bnb".to_string(), encode_number(e.bnb));
                Value::Object(m)
            })
            .collect(),
    )
}

fn follow_anchors_json(arr: &[FollowAnchor]) -> Value {
    Value::Array(
        arr.iter()
            .map(|a| {
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(a.ts));
                m.insert("set".to_string(), set_json(&a.set));
                Value::Object(m)
            })
            .collect(),
    )
}

fn dump_rec_to_json(r: &WalletDumpRec) -> Value {
    let mut m = Map::new();
    m.insert("mb".to_string(), encode_number(r.mb));
    m.insert("ms".to_string(), encode_number(r.ms));
    m.insert(
        "s1".to_string(),
        match &r.s1 {
            Some(x) => x.to_encoded(),
            None => Value::Null,
        },
    );
    m.insert(
        "s2".to_string(),
        match &r.s2 {
            Some(x) => x.to_encoded(),
            None => Value::Null,
        },
    );
    Value::Object(m)
}

fn wallet_dump_json(map: &IndexMap<String, WalletDumpRec>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| Value::Array(vec![Value::String(k.clone()), dump_rec_to_json(v)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn dump_best_json(v: &Option<DumpBest>) -> Value {
    match v {
        None => Value::Null,
        Some(b) => {
            let mut m = Map::new();
            m.insert("wallet".to_string(), Value::String(b.wallet.clone()));
            m.insert("mb".to_string(), encode_number(b.mb));
            m.insert("lastSellTs".to_string(), encode_number(b.last_sell_ts));
            Value::Object(m)
        }
    }
}

fn famous_grp_sets_json(v: &Option<IndexMap<String, indexmap::IndexSet<String>>>) -> Value {
    match v {
        None => Value::Null,
        Some(m) => {
            let mut out = Map::new();
            for (k, set) in m {
                out.insert(k.clone(), set_json(set));
            }
            Value::Object(out)
        }
    }
}

fn famous_grp_bnb_json(v: &Option<IndexMap<String, f64>>) -> Value {
    match v {
        None => Value::Null,
        Some(m) => {
            let mut out = Map::new();
            for (k, x) in m {
                out.insert(k.clone(), encode_number(*x));
            }
            Value::Object(out)
        }
    }
}

fn smart_pos_state_to_json(c: &SmartPosState) -> Value {
    let mut m = Map::new();
    m.insert("net".to_string(), encode_number(c.net));
    m.insert("pk".to_string(), encode_number(c.pk));
    m.insert("pc".to_string(), encode_number(c.pc));
    m.insert("bt".to_string(), encode_number(c.bt));
    m.insert("bb".to_string(), encode_number(c.bb));
    Value::Object(m)
}

fn smart_pos_peak_to_json(p: &SmartPosPeak) -> Value {
    let mut m = Map::new();
    m.insert("base".to_string(), smart_pos_state_to_json(&p.base));
    m.insert("cur".to_string(), smart_pos_state_to_json(&p.cur));
    m.insert(
        "evs".to_string(),
        Value::Array(
            p.evs
                .iter()
                .map(|e| {
                    let mut em = Map::new();
                    em.insert("s".to_string(), encode_number(e.s));
                    em.insert("d".to_string(), encode_number(e.d));
                    em.insert("t".to_string(), encode_number(e.t));
                    em.insert("b".to_string(), encode_number(e.b));
                    Value::Object(em)
                })
                .collect(),
        ),
    );
    m.insert("lastSeq".to_string(), encode_number(p.last_seq));
    Value::Object(m)
}

fn smart_pos_peak_map_json(map: &IndexMap<String, SmartPosPeak>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| Value::Array(vec![Value::String(k.clone()), smart_pos_peak_to_json(v)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn inflow_entities_json(
    entities: &IndexMap<crate::types::JsKey, usize>,
    pool: &[InflowEntity],
) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            entities
                .iter()
                .map(|(k, idx)| {
                    let ent = pool.get(*idx);
                    Value::Array(vec![
                        k.to_encoded(),
                        match ent {
                            Some(e) => e.to_encoded(),
                            None => Value::Null,
                        },
                    ])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn machine_ring_json(arr: &[MachineFlowEv]) -> Value {
    Value::Array(
        arr.iter()
            .map(|e| {
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(e.ts));
                m.insert("b".to_string(), encode_number(e.b));
                Value::Object(m)
            })
            .collect(),
    )
}

fn slow_dev_ring_json(arr: &[SlowDevBuyEv]) -> Value {
    Value::Array(
        arr.iter()
            .map(|e| {
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(e.ts));
                m.insert(
                    "blk".to_string(),
                    match e.blk {
                        Some(b) => Value::Number(b.into()),
                        None => Value::Null,
                    },
                );
                m.insert("li".to_string(), opt_f64_json(e.li));
                m.insert("w".to_string(), Value::String(e.w.clone()));
                m.insert("bnb".to_string(), encode_number(e.bnb));
                Value::Object(m)
            })
            .collect(),
    )
}

fn even_buy_buckets_json(map: &IndexMap<String, indexmap::IndexSet<String>>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, set)| Value::Array(vec![Value::String(k.clone()), set_json(set)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn block_buy_wallets_all_json(map: &IndexMap<i64, indexmap::IndexSet<String>>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, set)| Value::Array(vec![Value::Number((*k).into()), set_json(set)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn block_buy_bnb_all_json(map: &IndexMap<i64, f64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| Value::Array(vec![Value::Number((*k).into()), encode_number(*v)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn max_buy_block_wallets_json(
    v: &Option<std::rc::Rc<std::cell::RefCell<indexmap::IndexSet<String>>>>,
) -> Value {
    match v {
        None => Value::Null,
        Some(handle) => set_json(&handle.borrow()),
    }
}


fn set_i64_json(set: &IndexSet<i64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsSet".to_string(),
        Value::Array(set.iter().map(|x| Value::Number((*x).into())).collect()),
    );
    Value::Object(m)
}

fn map_i64_f64_json(map: &IndexMap<i64, f64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::Number((*k).into()), encode_number(*v)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn map_i64_time_json(map: &IndexMap<i64, TimeMs>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::Number((*k).into()), encode_number(*v)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn map_i64_i64_json(map: &IndexMap<i64, i64>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::Number((*k).into()), Value::Number((*v).into())])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn map_i64_set_json(map: &IndexMap<i64, IndexSet<String>>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| Value::Array(vec![Value::Number((*k).into()), set_json(v)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn bundle_events_json(evs: &[BundleEvent]) -> Value {
    Value::Array(
        evs.iter()
            .map(|e| {
                if let Some(raw) = &e.raw {
                    return raw.clone();
                }
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(e.ts));
                m.insert("blk".to_string(), opt_i64_json(e.blk));
                m.insert("li".to_string(), opt_i64_json(e.li));
                m.insert("w".to_string(), Value::String(e.w.clone()));
                m.insert("bnb".to_string(), encode_number(e.bnb));
                m.insert(
                    "trader".to_string(),
                    match &e.trader {
                        Some(t) => Value::String(t.clone()),
                        None => Value::Null,
                    },
                );
                Value::Object(m)
            })
            .collect(),
    )
}

fn block_buy_agg_json(map: &IndexMap<i64, BlockBuyAgg>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, agg)| {
                    let mut obj = Map::new();
                    obj.insert("t".to_string(), encode_number(agg.t));
                    obj.insert("b".to_string(), encode_number(agg.b));
                    obj.insert("bnbB".to_string(), encode_number(agg.bnb_b));
                    obj.insert("wallets".to_string(), set_json(&agg.wallets.borrow()));
                    Value::Array(vec![Value::Number((*k).into()), Value::Object(obj)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn buy_blocks_json(map: &Option<IndexMap<i64, BuyBlockEntry>>) -> Value {
    match map {
        None => Value::Null,
        Some(mp) => {
            let mut m = Map::new();
            m.insert(
                "$jsMap".to_string(),
                Value::Array(
                    mp.iter()
                        .map(|(k, e)| {
                            let mut obj = Map::new();
                            obj.insert("bnb".to_string(), encode_number(e.bnb));
                            obj.insert("wallets".to_string(), set_json(&e.wallets));
                            obj.insert("large".to_string(), Value::Bool(e.large));
                            obj.insert("judged".to_string(), Value::Bool(e.judged));
                            obj.insert("bundle".to_string(), Value::Bool(e.bundle));
                            obj.insert("two".to_string(), Value::Bool(e.two));
                            Value::Array(vec![Value::Number((*k).into()), Value::Object(obj)])
                        })
                        .collect(),
                ),
            );
            Value::Object(m)
        }
    }
}

fn sell_block_map_json(map: &Option<IndexMap<i64, SellBlockEntry>>) -> Value {
    match map {
        None => Value::Null,
        Some(mp) => {
            let mut m = Map::new();
            m.insert(
                "$jsMap".to_string(),
                Value::Array(
                    mp.iter()
                        .map(|(k, e)| {
                            let mut obj = Map::new();
                            obj.insert("bnb".to_string(), encode_number(e.bnb));
                            obj.insert("wallets".to_string(), set_json(&e.wallets));
                            Value::Array(vec![Value::Number((*k).into()), Value::Object(obj)])
                        })
                        .collect(),
                ),
            );
            Value::Object(m)
        }
    }
}

fn entry_small_sell_blocks_json(map: &Option<IndexMap<i64, EntrySmallSellBlock>>) -> Value {
    match map {
        None => Value::Null,
        Some(mp) => {
            let mut m = Map::new();
            m.insert(
                "$jsMap".to_string(),
                Value::Array(
                    mp.iter()
                        .map(|(k, e)| {
                            let mut obj = Map::new();
                            obj.insert("bn".to_string(), Value::Number(e.bn.into()));
                            obj.insert("ts".to_string(), encode_number(e.ts));
                            obj.insert(
                                "perW".to_string(),
                                map_f64_json(&e.per_w),
                            );
                            obj.insert(
                                "qualCount".to_string(),
                                Value::Number(e.qual_count.into()),
                            );
                            Value::Array(vec![Value::Number((*k).into()), Value::Object(obj)])
                        })
                        .collect(),
                ),
            );
            Value::Object(m)
        }
    }
}

fn blk_cur_json(cur: &Option<BlkCur>) -> Value {
    match cur {
        None => Value::Null,
        Some(c) => {
            let mut m = Map::new();
            m.insert("bn".to_string(), Value::Number(c.bn.into()));
            m.insert("buyBnb".to_string(), encode_number(c.buy_bnb));
            m.insert("sellBnb".to_string(), encode_number(c.sell_bnb));
            m.insert("buyTrades".to_string(), Value::Number(c.buy_trades.into()));
            m.insert("sellTrades".to_string(), Value::Number(c.sell_trades.into()));
            m.insert(
                "relClose".to_string(),
                match c.rel_close {
                    Some(v) => encode_number(v),
                    None => Value::Null,
                },
            );
            m.insert("relLogIdx".to_string(), opt_i64_json(c.rel_log_idx));
            m.insert(
                "lastTs".to_string(),
                match c.last_ts {
                    Some(v) => encode_number(v),
                    None => Value::Null,
                },
            );
            Value::Object(m)
        }
    }
}

fn prev_block_stat_json(st: &Option<PrevBlockStat>) -> Value {
    match st {
        None => Value::Null,
        Some(s) => {
            let mut m = Map::new();
            m.insert("bn".to_string(), Value::Number(s.bn.into()));
            m.insert(
                "sellSharePct".to_string(),
                match s.sell_share_pct {
                    Some(v) => encode_number(v),
                    None => Value::Null,
                },
            );
            m.insert(
                "chgPct".to_string(),
                match s.chg_pct {
                    Some(v) => encode_number(v),
                    None => Value::Null,
                },
            );
            m.insert(
                "sellStreakBlocks".to_string(),
                Value::Number(s.sell_streak_blocks.into()),
            );
            Value::Object(m)
        }
    }
}

fn bundle_blocks_json(map: &Option<IndexMap<i64, BundleBlockEntry>>) -> Value {
    match map {
        None => Value::Null,
        Some(mp) => {
            let mut m = Map::new();
            m.insert(
                "$jsMap".to_string(),
                Value::Array(
                    mp.iter()
                        .map(|(k, e)| {
                            let mut obj = Map::new();
                            obj.insert("firstTs".to_string(), encode_number(e.first_ts));
                            obj.insert("wallets".to_string(), set_json(&e.wallets));
                            obj.insert("total".to_string(), encode_number(e.total));
                            obj.insert("counted".to_string(), Value::Bool(e.counted));
                            Value::Array(vec![Value::Number((*k).into()), Value::Object(obj)])
                        })
                        .collect(),
                ),
            );
            Value::Object(m)
        }
    }
}

fn pending_bundle_block_json(pb: &Option<PendingBundleBlock>) -> Value {
    match pb {
        None => Value::Null,
        Some(p) => {
            let mut buckets = Map::new();
            buckets.insert(
                "$jsMap".to_string(),
                Value::Array(
                    p.buckets
                        .iter()
                        .map(|(k, s)| Value::Array(vec![Value::String(k.clone()), set_json(s)]))
                        .collect(),
                ),
            );
            let mut m = Map::new();
            m.insert("block".to_string(), Value::Number(p.block.into()));
            m.insert("buckets".to_string(), Value::Object(buckets));
            Value::Object(m)
        }
    }
}

fn launch_first_buy_json(e: &LaunchFirstBuy) -> Value {
    let mut m = Map::new();
    m.insert("ts".to_string(), encode_number(e.ts));
    m.insert("blk".to_string(), opt_i64_json(e.blk));
    m.insert("li".to_string(), opt_i64_json(e.li));
    m.insert("w".to_string(), Value::String(e.w.clone()));
    m.insert("bnb".to_string(), encode_number(e.bnb));
    m.insert(
        "trader".to_string(),
        match &e.trader {
            Some(t) => Value::String(t.clone()),
            None => Value::Null,
        },
    );
    Value::Object(m)
}

fn launch_first_buys_json(map: &IndexMap<String, LaunchFirstBuy>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, e)| Value::Array(vec![Value::String(k.clone()), launch_first_buy_json(e)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

fn launch_frozen_json(v: &Option<LaunchFrozen>) -> Value {
    match v {
        None => Value::Null,
        Some(l) => {
            let mut m = Map::new();
            m.insert(
                "launchBundleClusterSize".to_string(),
                Value::Number(l.launch_bundle_cluster_size.into()),
            );
            m.insert(
                "launchBundleClusterSharePct".to_string(),
                encode_number(l.launch_bundle_cluster_share_pct),
            );
            m.insert(
                "launchEqualClusterWallets".to_string(),
                Value::Number(l.launch_equal_cluster_wallets.into()),
            );
            m.insert(
                "launchEqualClusterBnb".to_string(),
                encode_number(l.launch_equal_cluster_bnb),
            );
            m.insert(
                "launchFirstBlockWallets".to_string(),
                Value::Number(l.launch_first_block_wallets.into()),
            );
            m.insert(
                "launchFirstWaveWallets".to_string(),
                Value::Number(l.launch_first_wave_wallets.into()),
            );
            m.insert(
                "launchBigBuyBnb".to_string(),
                encode_number(l.launch_big_buy_bnb),
            );
            m.insert(
                "launchSellBundleClusterSize".to_string(),
                Value::Number(l.launch_sell_bundle_cluster_size.into()),
            );
            m.insert(
                "launchBuyBundleWaves".to_string(),
                Value::Number(l.launch_buy_bundle_waves.into()),
            );
            m.insert(
                "launchBuyBundleDominancePct".to_string(),
                encode_number(l.launch_buy_bundle_dominance_pct),
            );
            m.insert(
                "launchBundleWaveMinWallets".to_string(),
                Value::Number(l.launch_bundle_wave_min_wallets.into()),
            );
            m.insert(
                "launchBundleWaveMaxBnb".to_string(),
                encode_number(l.launch_bundle_wave_max_bnb),
            );
            m.insert(
                "launchBundleWaveMaxWalletBnb".to_string(),
                encode_number(l.launch_bundle_wave_max_wallet_bnb),
            );
            m.insert(
                "launchFirstSecondBuyBnb".to_string(),
                encode_number(l.launch_first_second_buy_bnb),
            );
            m.insert(
                "launchPostFirstSecondMaxWalletBuyBnb".to_string(),
                encode_number(l.launch_post_first_second_max_wallet_buy_bnb),
            );
            Value::Object(m)
        }
    }
}

fn rt_amt_book_json(map: &IndexMap<String, RtAmountBucket>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, b)| {
                    let mut obj = Map::new();
                    obj.insert("buyMin".to_string(), map_f64_json(&b.buy_min));
                    obj.insert(
                        "sells".to_string(),
                        Value::Array(
                            b.sells
                                .iter()
                                .map(|sl| {
                                    let mut sm = Map::new();
                                    sm.insert("w".to_string(), Value::String(sl.w.clone()));
                                    sm.insert("ord".to_string(), encode_number(sl.ord));
                                    Value::Object(sm)
                                })
                                .collect(),
                        ),
                    );
                    let mut c = Map::new();
                    c.insert("same".to_string(), Value::Number(b.c.same.into()));
                    c.insert("cross".to_string(), Value::Number(b.c.cross.into()));
                    c.insert("exact".to_string(), Value::Number(b.c.exact.into()));
                    obj.insert("c".to_string(), Value::Object(c));
                    obj.insert("min1".to_string(), encode_number(b.min1));
                    obj.insert("min2".to_string(), encode_number(b.min2));
                    obj.insert(
                        "w1".to_string(),
                        match &b.w1 {
                            Some(w) => Value::String(w.clone()),
                            None => Value::Null,
                        },
                    );
                    obj.insert("maxSellOrd".to_string(), encode_number(b.max_sell_ord));
                    Value::Array(vec![Value::String(k.clone()), Value::Object(obj)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn sb_eq_sells_json(map: &IndexMap<i64, Vec<SbEqSell>>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, arr)| {
                    let rows: Vec<Value> = arr
                        .iter()
                        .map(|s| {
                            let mut sm = Map::new();
                            sm.insert("li".to_string(), encode_number(s.li));
                            sm.insert("bnb".to_string(), encode_number(s.bnb));
                            sm.insert("used".to_string(), Value::Bool(s.used));
                            Value::Object(sm)
                        })
                        .collect();
                    Value::Array(vec![Value::Number((*k).into()), Value::Array(rows)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn block_buy_wallet_bnb_all_json(map: &IndexMap<i64, IndexMap<String, f64>>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, inner)| {
                    Value::Array(vec![Value::Number((*k).into()), map_f64_json(inner)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn launch_block_buys_json(map: &IndexMap<i64, IndexMap<String, f64>>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, inner)| {
                    Value::Array(vec![Value::Number((*k).into()), map_f64_json(inner)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn map_time_string_json(map: &IndexMap<String, TimeMs>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| Value::Array(vec![Value::String(k.clone()), encode_number(*v)]))
                .collect(),
        ),
    );
    Value::Object(m)
}

/// Encode a whitelisted state field to fixture JSON form.
pub fn encode_state_field(state: &TokenState, field: &str) -> Option<Value> {
    let v = match field {
        "tokenAddress" => Value::String(state.token_address.clone()),
        "registered" => Value::Bool(state.registered),
        "createdAtMs" => {
            if state.created_at_ms_null {
                Value::Null
            } else {
                encode_number(state.created_at_ms)
            }
        }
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
        "firstTickAt" => opt_time_json(state.first_tick_at),
        "firstBlockNumber" => opt_i64_json(state.first_block_number),
        "lastTickAt" => opt_time_json(state.last_tick_at),
        "tickCount" => Value::Number(state.tick_count.into()),
        "firstPriceBnb" => encode_number(state.first_price_bnb),
        "currentPriceBnb" => encode_number(state.current_price_bnb),
        "highestPriceBnb" => encode_number(state.highest_price_bnb),
        "highestPriceAt" => opt_time_json(state.highest_price_at),
        "lastPriceAt" => opt_time_json(state.last_price_at),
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
        "_firstTradeAtMs" => encode_number(state._first_trade_at_ms),
        "_minRelPriceBnb" => encode_number(state._min_rel_price_bnb),
        "_relHighestPriceBnb" => encode_number(state._rel_highest_price_bnb),
        "_relHighestAt" => encode_number(state._rel_highest_at),
        "_firstBuyAt" => opt_time_json(state._first_buy_at),
        "_firstBlockBuyBnb" => encode_number(state._first_block_buy_bnb),
        "_firstBlockBuyTokens" => encode_number(state._first_block_buy_tokens),
        "_firstBlockBuyBnbAmount" => encode_number(state._first_block_buy_bnb_amount),
        "_firstBlockLastRelPriceBnb" => encode_number(state._first_block_last_rel_price_bnb),
        "_recentCumBnb" => match state._recent_cum_bnb {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(x)) => encode_number(x),
        },
        "_recentCumStartTs" => encode_lazy_f64(state._recent_cum_start_ts),
        "_rtArrivalSeq" => match state._rt_arrival_seq {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(x)) => Value::Number(x.into()),
        },
        "_bcRing" => match &state._bc_ring {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(ring)) => Value::Array(ring.iter().map(|e| e.to_json()).collect()),
        },
        "_bcArm" => match &state._bc_arm {
            None => js_undefined_json(),
            Some(None) => Value::Null,
            Some(Some(arm)) => arm.to_json(),
        },
        "_lastChainBlock" => opt_i64_json(state._last_chain_block),
        "_lastChainLogIdx" => opt_i64_json(state._last_chain_log_idx),
        "dataCollectionRound" => Value::Number(state.data_collection_round.into()),
        "_recentTicks" => Value::Array(state._recent_ticks.clone()),
        "_activityEvents" => Value::Array(state._activity_events.clone()),
        "_bundleEvents" => bundle_events_json(&state._bundle_events),
        "_blockBuyAgg" => block_buy_agg_json(&state._block_buy_agg),
        // ── T4b fields ──
        "_blockGapRing" => f64_list_json(&state._block_gap_ring),
        "_blockGapLast" => opt_i64_json(state._block_gap_last),
        "_lastTickGapBlocks" => opt_i64_json(state._last_tick_gap_blocks),
        "_maxTickGapSec" => opt_f64_json(state._max_tick_gap_sec),
        "_maxTickGapAfter20TradesSec" => opt_f64_json(state._max_tick_gap_after20_trades_sec),
        "_lastLongTickGapEndAt" => opt_time_json(state._last_long_tick_gap_end_at),
        "_lastTickGapSec" => opt_f64_json(state._last_tick_gap_sec),
        "lastSubstantialTickAt" => opt_time_json(state.last_substantial_tick_at),
        "_quietSpanMs" => encode_number(state._quiet_span_ms),
        "_quietSurgeStartTs" => opt_time_json(state._quiet_surge_start_ts),
        "_quietSurgeBuyBnb" => encode_number(state._quiet_surge_buy_bnb),
        "_quietSurgeSellBnb" => encode_number(state._quiet_surge_sell_bnb),
        "_quietExitPriceBnb" => opt_f64_json(state._quiet_exit_price_bnb),
        "_quietExitSnap" => quiet_exit_snap_json(&state._quiet_exit_snap),
        "_burstStallMs" => encode_number(state._burst_stall_ms),
        "_burstWaveStartTs" => opt_time_json(state._burst_wave_start_ts),
        "_burstWaveBuyBnb" => encode_number(state._burst_wave_buy_bnb),
        "_burstWaveSellBnb" => encode_number(state._burst_wave_sell_bnb),
        "_burstWaveBuyN" => Value::Number(state._burst_wave_buy_n.into()),
        "_blkFlow" => blk_flow_json(&state._blk_flow),
        "_blkFlowMax" => Value::Number(state._blk_flow_max.into()),
        "_actBlockTs" => act_block_ts_json(&state._act_block_ts),
        "_walletFirstSeenTs" => f64_string_map_json(&state._wallet_first_seen_ts),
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
        // ── T4d fields ──
        "_earlyBuyBnb" => encode_number(state._early_buy_bnb),
        "_earlyFamousBuyBnb" => encode_number(state._early_famous_buy_bnb),
        "_walletRoutedBuyBnb" => map_f64_json(&state._wallet_routed_buy_bnb),
        "_smartBotBuyBnb" => map_f64_json(&state._smart_bot_buy_bnb),
        "_bigBuyerCohort" => set_json(&state._big_buyer_cohort),
        "bigBuyersCount" => Value::Number(state.big_buyers_count.into()),
        "bigBuyersHeldDust" => Value::Number(state.big_buyers_held_dust.into()),
        "_gmgnBuyerSeen" => set_json(&state._gmgn_buyer_seen),
        "_gmgnBuyerProfiled" => Value::Number(state._gmgn_buyer_profiled.into()),
        "_walletDump" => wallet_dump_json(&state._wallet_dump),
        "_dumpArrivalSeq" => Value::Number(state._dump_arrival_seq.into()),
        "_dumpBest" => dump_best_json(&state._dump_best),
        "_famousNearLaunchBuys" => Value::Number(state._famous_near_launch_buys.into()),
        "_famousNearLaunchBuyBnb" => encode_number(state._famous_near_launch_buy_bnb),
        "_famousLaunchZoneBuyBnb" => encode_number(state._famous_launch_zone_buy_bnb),
        "_famousLaunchZoneSellBnb" => encode_number(state._famous_launch_zone_sell_bnb),
        "_famousBigBuyLastAt" => opt_time_json(state._famous_big_buy_last_at),
        "_famousAnyBuyLastAt" => opt_time_json(state._famous_any_buy_last_at),
        "_famousSellEvents" => sell_events_json(&state._famous_sell_events),
        "_famousSellPendAt" => opt_time_json(state._famous_sell_pend_at),
        "_famousFollowMaxWallets" => Value::Number(state._famous_follow_max_wallets.into()),
        "_famousFollowAnchors" => follow_anchors_json(&state._famous_follow_anchors),
        "_famousLifetimeBuyBnb" => encode_number(state._famous_lifetime_buy_bnb),
        "_famousLifetimeBuyWallets" => set_json(&state._famous_lifetime_buy_wallets),
        "_famousBuyWalletsExNotorious" => set_json(&state._famous_buy_wallets_ex_notorious),
        "_famousGrpBuyWallets" => famous_grp_sets_json(&state._famous_grp_buy_wallets),
        "_famousGrpBuyBnb" => famous_grp_bnb_json(&state._famous_grp_buy_bnb),
        "_famousGrpLastBuyAt" => famous_grp_bnb_json(&state._famous_grp_last_buy_at),
        "_famousGrpPosNet" => famous_grp_bnb_json(&state._famous_grp_pos_net),
        "_smartLifetimeBuyWallets" => set_json(&state._smart_lifetime_buy_wallets),
        "_smartPosPeak" => smart_pos_peak_map_json(&state._smart_pos_peak),
        "_smartPosArrivalSeq" => Value::Number(state._smart_pos_arrival_seq.into()),
        "_smartBigBuyLastAt" => opt_time_json(state._smart_big_buy_last_at),
        "_smartSellEvents" => sell_events_json(&state._smart_sell_events),
        "_smartAnyBuyLastAt" => opt_time_json(state._smart_any_buy_last_at),
        "_machineFlowRing" => machine_ring_json(&state._machine_flow_ring),
        "_inflowEntities" => inflow_entities_json(&state._inflow_entities, &state._inflow_entity_pool),
        "_inflowEventAt" => opt_time_json(state._inflow_event_at),
        "_slowDevBuyRing" => slow_dev_ring_json(&state._slow_dev_buy_ring),
        "_evenBuyBuckets" => even_buy_buckets_json(&state._even_buy_buckets),
        "_maxBuyBlockWallets" => max_buy_block_wallets_json(&state._max_buy_block_wallets),
        "_blockBuyWalletsAll" => block_buy_wallets_all_json(&state._block_buy_wallets_all),
        "_blockBuyBnbAll" => block_buy_bnb_all_json(&state._block_buy_bnb_all),
        "_maxBlockBuyTokens" => encode_number(state._max_block_buy_tokens),
        "_maxBlockBuyBlk" => opt_i64_json(state._max_block_buy_blk),
        // ── T4e fields ──
        "_walletFirstBuyTs" => map_time_string_json(&state._wallet_first_buy_ts),
        "_maxBlockBuyBnb" => encode_number(state._max_block_buy_bnb),
        "_maxBlockBuyBnbBlk" => opt_i64_json(state._max_block_buy_bnb_blk),
        "_secondBlockBuyBnb" => encode_number(state._second_block_buy_bnb),
        "_secondBlockBuyBlk" => opt_i64_json(state._second_block_buy_blk),
        "_blockFirstTsAll" => map_i64_time_json(&state._block_first_ts_all),
        "_blockTickCountAll" => map_i64_i64_json(&state._block_tick_count_all),
        "_multiWalletBlockBuyers" => set_json(&state._multi_wallet_block_buyers),
        "_blockBuyWalletBnbAll" => block_buy_wallet_bnb_all_json(&state._block_buy_wallet_bnb_all),
        "_smallBundle5BlockQualified" => match &state._small_bundle5_block_qualified {
            None => Value::Null,
            Some(s) => set_i64_json(s),
        },
        "_smallBundle5WalletBlockCount" => match &state._small_bundle5_wallet_block_count {
            None => Value::Null,
            Some(mp) => {
                let mut m = Map::new();
                m.insert(
                    "$jsMap".to_string(),
                    Value::Array(
                        mp.iter()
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
        },
        "_maxSingleBuyTickBnb" => encode_number(state._max_single_buy_tick_bnb),
        "_buyAmountsAll" => Value::Array(state._buy_amounts_all.iter().map(|v| encode_number(*v)).collect()),
        "_rtWalletBuyTok" => map_f64_json(&state._rt_wallet_buy_tok),
        "_rtWalletSellTok" => map_f64_json(&state._rt_wallet_sell_tok),
        "_rtWalletExactCount" => Value::Number(state._rt_wallet_exact_count.into()),
        "_rtAmtBook" => rt_amt_book_json(&state._rt_amt_book),
        "_rtTotalSells" => Value::Number(state._rt_total_sells.into()),
        "_rtExactSellCount" => Value::Number(state._rt_exact_sell_count.into()),
        "_rtCrossExactSellCount" => Value::Number(state._rt_cross_exact_sell_count.into()),
        "_sbEqBnbPairCount" => Value::Number(state._sb_eq_bnb_pair_count.into()),
        "_sbEqBnbSellCount" => Value::Number(state._sb_eq_bnb_sell_count.into()),
        "_sbEqBnbBlockSells" => sb_eq_sells_json(&state._sb_eq_bnb_block_sells),
        "_sbEqBnbArrivalSeq" => Value::Number(state._sb_eq_bnb_arrival_seq.into()),
        "_buyBlockCount" => Value::Number(state._buy_block_count.into()),
        "_bundleBlockCount" => Value::Number(state._bundle_block_count.into()),
        "_buyBlocks" => buy_blocks_json(&state._buy_blocks),
        "_buyMaxBlock" => opt_i64_json(state._buy_max_block),
        "_buyBlockWinRing" => match &state._buy_block_win_ring {
            None => Value::Null,
            Some(r) => Value::Array(r.iter().map(|v| Value::Number((*v).into())).collect()),
        },
        "_bundle2WalletBnb" => encode_number(state._bundle2_wallet_bnb),
        "_totalBuyBlockBnb" => encode_number(state._total_buy_block_bnb),
        "_blockLiqMap" => match &state._block_liq_map {
            None => Value::Null,
            Some(mp) => map_i64_f64_json(mp),
        },
        "_sellBlockMap" => sell_block_map_json(&state._sell_block_map),
        "_entrySmallSellBlocks" => entry_small_sell_blocks_json(&state._entry_small_sell_blocks),
        "_entrySmallSellBundleCandidateBlocks" => match &state._entry_small_sell_bundle_candidate_blocks {
            None => Value::Null,
            Some(s) => set_i64_json(s),
        },
        "_entrySmallSellBundlePruneAt" => encode_number(state._entry_small_sell_bundle_prune_at),
        "_walletFirstBuyBlock" => match &state._wallet_first_buy_block {
            None => Value::Null,
            Some(mp) => {
                let mut m = Map::new();
                m.insert(
                    "$jsMap".to_string(),
                    Value::Array(
                        mp.iter()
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
        },
        "_blkCur" => blk_cur_json(&state._blk_cur),
        "_prevClosedBlkClose" => opt_f64_json(state._prev_closed_blk_close),
        "_prevBlockStat" => prev_block_stat_json(&state._prev_block_stat),
        "_sellStreakBlocks" => Value::Number(state._sell_streak_blocks.into()),
        "_bundleBlocks" => bundle_blocks_json(&state._bundle_blocks),
        "_bundleMaxBuyBlock" => opt_i64_json(state._bundle_max_buy_block),
        "_bundleCountingSince" => opt_time_json(state._bundle_counting_since),
        "_entryBundleBuyClusters" => Value::Number(state._entry_bundle_buy_clusters.into()),
        "_entryBundlePairMinGapSec" => opt_f64_json(state._entry_bundle_pair_min_gap_sec),
        "_bundleClusterTs" => match &state._bundle_cluster_ts {
            None => Value::Null,
            Some(v) => v.clone(),
        },
        "_pendingBundleBlock" => pending_bundle_block_json(&state._pending_bundle_block),
        "_maxEqualBundleWallets" => Value::Number(state._max_equal_bundle_wallets.into()),
        "_launchWindowClosed" => Value::Bool(state._launch_window_closed),
        "_launchFrozen" => launch_frozen_json(&state._launch_frozen),
        "_launchWalletBuys" => map_f64_json(&state._launch_wallet_buys),
        "_launchFirstBuys" => launch_first_buys_json(&state._launch_first_buys),
        "_launchBuyBnb" => encode_number(state._launch_buy_bnb),
        "_launchBlkFirstTs" => map_i64_time_json(&state._launch_blk_first_ts),
        "_launchWalletSells" => map_f64_json(&state._launch_wallet_sells),
        "_launchBlockSellWallets" => map_i64_set_json(&state._launch_block_sell_wallets),
        "_launchBlockBuys" => launch_block_buys_json(&state._launch_block_buys),
        "_firstBlockBuyerBnb" => map_f64_json(&state._first_block_buyer_bnb),
        // ── T4f H group ──
        "_slamRing" => match &state._slam_ring {
            None => Value::Null,
            Some(ring) => Value::Array(ring.iter().map(|e| e.to_json()).collect()),
        },
        "_pendingBuyFire" => match &state._pending_buy_fire {
            None => Value::Null,
            Some(p) => p.to_json(),
        },
        "_boughtByPointType" => opt_str_json(&state._bought_by_point_type),
        "_entryActTotalBnb30s" => opt_f64_json(state._entry_act_total_bnb30s),
        "_entryWeakZhuangShape" => opt_i64_json(state._entry_weak_zhuang_shape),
        "_entryPremise" => match &state._entry_premise {
            None => Value::Null,
            Some(p) => p.to_json(),
        },
        "_lastExitKind" => opt_str_json(&state._last_exit_kind),
        "_lastExitAt" => opt_time_json(state._last_exit_at),
        "_rebought" => opt_i64_json(state._rebought),
        "_lastExitWeakZhuang" => opt_i64_json(state._last_exit_weak_zhuang),
        // ── T4g fields ──
        "_secVol" => Value::Array(
            state
                ._sec_vol
                .iter()
                .map(|v| match v {
                    Some(x) => encode_number(*x),
                    None => Value::Null,
                })
                .collect(),
        ),
        "_dipHighDeque" => dip_high_deque_json(&state._dip_high_deque),
        "_dipState" => match &state._dip_state {
            None => Value::Null,
            Some(d) => dip_state_json(d),
        },
        "_dipLastTriggerTs" => opt_time_json(state._dip_last_trigger_ts),
        "_shakeoutState" => match &state._shakeout_state {
            None => Value::Null,
            Some(s) => shakeout_state_json(s),
        },
        "_mmShapeBrokenSinceMs" => opt_time_json(state._mm_shape_broken_since_ms),
        "_mmShapeLastEvalMs" => opt_time_json(state._mm_shape_last_eval_ms),
        "_mmShapeStrictBrokenSinceMs" => opt_time_json(state._mm_shape_strict_broken_since_ms),
        "_mmShapeStrictLastEvalMs" => opt_time_json(state._mm_shape_strict_last_eval_ms),
        "_organicShapeLastMs" => opt_time_json(state._organic_shape_last_ms),
        "_organicShapeLastEvalMs" => opt_time_json(state._organic_shape_last_eval_ms),
        "_eprHasPeak" => Value::Bool(state._epr_has_peak),
        "_eprPeakPrice" => encode_number(state._epr_peak_price),
        "_eprPeakAt" => encode_number(state._epr_peak_at),
        "_eprPeakSeq" => Value::Number(state._epr_peak_seq.into()),
        "_eprPeakKey" => match &state._epr_peak_key {
            None => Value::Null,
            Some(k) => encode_epr_chain_key(k),
        },
        "_eprPostPeakLow" => encode_number(state._epr_post_peak_low),
        "_eprPostPeakLowAt" => encode_number(state._epr_post_peak_low_at),
        "_eprRowSeq" => Value::Number(state._epr_row_seq.into()),
        "_eprCumBuy" => encode_number(state._epr_cum_buy),
        "_eprCumSell" => encode_number(state._epr_cum_sell),
        "_eprRelDeque" => Value::Array(
            state
                ._epr_rel_deque
                .iter()
                .map(encode_epr_deque_point)
                .collect(),
        ),
        "_eprUpLegNetBnb" => opt_f64_json(state._epr_up_leg_net_bnb),
        "_eprPendingWallet" => map_string_i64_json(&state._epr_pending_wallet),
        "_eprPendingCount" => Value::Number(state._epr_pending_count.into()),
        "_eprWalletNet" => map_f64_json(&state._epr_wallet_net),
        "_eprWalletFirstBuyKey" => map_string_chain_key_json(&state._epr_wallet_first_buy_key),
        "_eprWaveMembers" => set_json(&state._epr_wave_members),
        "_eprWaveBuyerCount" => Value::Number(state._epr_wave_buyer_count.into()),
        "_eprWaveStillLongCount" => Value::Number(state._epr_wave_still_long_count.into()),
        "_eprPendingHeap" => Value::Array(
            state
                ._epr_pending_heap
                .iter()
                .map(encode_epr_heap_entry)
                .collect(),
        ),
        "_clsTicks" => cls_ticks_json(&state._cls_ticks),
        "_relHighestPriceUsd" => encode_number(state._rel_highest_price_usd),
        "_afterFirst9sPeakPriceBnb" => encode_number(state._after_first9s_peak_price_bnb),
        "_runningMinAfterFirst9sBnb" => encode_number(state._running_min_after_first9s_bnb),
        "_beforeFirst9sPeakMinBnb" => encode_number(state._before_first9s_peak_min_bnb),
        "_afterFirst9sReliableCount" => Value::Number(state._after_first9s_reliable_count.into()),
        "_lastBigTickAt" => opt_time_json(state._last_big_tick_at),
        _ => return None,
    };
    Some(v)
}

fn dip_high_deque_json(arr: &[DipHighPoint]) -> Value {
    Value::Array(
        arr.iter()
            .map(|p| {
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(p.ts));
                m.insert("price".to_string(), encode_number(p.price));
                Value::Object(m)
            })
            .collect(),
    )
}

fn dip_state_json(d: &DipState) -> Value {
    let mut m = Map::new();
    m.insert("trigTs".to_string(), encode_number(d.trig_ts));
    m.insert("preHighPrice".to_string(), encode_number(d.pre_high_price));
    m.insert("dropPct".to_string(), encode_number(d.drop_pct));
    m.insert("troughPrice".to_string(), encode_number(d.trough_price));
    m.insert("reboundPct".to_string(), encode_number(d.rebound_pct));
    Value::Object(m)
}

fn shakeout_state_json(s: &ShakeoutState) -> Value {
    let mut m = Map::new();
    m.insert("trigTs".to_string(), encode_number(s.trig_ts));
    m.insert("preHighPrice".to_string(), encode_number(s.pre_high_price));
    m.insert("reclaimedAt".to_string(), opt_f64_json(s.reclaimed_at));
    m.insert("holdUntil".to_string(), opt_f64_json(s.hold_until));
    m.insert("lastPrice".to_string(), encode_number(s.last_price));
    Value::Object(m)
}

fn encode_epr_chain_key(k: &EprChainKey) -> Value {
    let mut m = Map::new();
    m.insert("bn".to_string(), opt_f64_json(k.bn));
    m.insert("li".to_string(), opt_f64_json(k.li));
    m.insert("ts".to_string(), encode_number(k.ts));
    m.insert("seq".to_string(), Value::Number(k.seq.into()));
    Value::Object(m)
}

fn encode_epr_deque_point(p: &EprDequePoint) -> Value {
    let mut m = Map::new();
    m.insert("ts".to_string(), encode_number(p.ts));
    m.insert("price".to_string(), encode_number(p.price));
    m.insert("seq".to_string(), Value::Number(p.seq.into()));
    m.insert(
        "cumBuyBefore".to_string(),
        encode_number(p.cum_buy_before),
    );
    m.insert(
        "cumSellBefore".to_string(),
        encode_number(p.cum_sell_before),
    );
    m.insert("key".to_string(), encode_epr_chain_key(&p.key));
    Value::Object(m)
}

fn encode_epr_heap_entry(e: &EprHeapEntry) -> Value {
    let mut m = Map::new();
    m.insert("w".to_string(), Value::String(e.w.clone()));
    m.insert("key".to_string(), encode_epr_chain_key(&e.key));
    Value::Object(m)
}

fn map_string_i64_json(map: &IndexMap<String, i64>) -> Value {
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

fn map_string_chain_key_json(map: &IndexMap<String, EprChainKey>) -> Value {
    let mut m = Map::new();
    m.insert(
        "$jsMap".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![Value::String(k.clone()), encode_epr_chain_key(v)])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn cls_ticks_json(ticks: &[ClsTick]) -> Value {
    Value::Array(
        ticks
            .iter()
            .map(|t| {
                let mut m = Map::new();
                m.insert("ts".to_string(), encode_number(t.ts));
                m.insert("isBuy".to_string(), Value::Bool(t.is_buy));
                m.insert("bnbAmount".to_string(), encode_number(t.bnb_amount));
                m.insert("priceBnb".to_string(), encode_number(t.price_bnb));
                m.insert("priceUsd".to_string(), opt_f64_json(t.price_usd));
                m.insert("blockNumber".to_string(), opt_i64_json(t.block_number));
                m.insert("priceReliable".to_string(), Value::Bool(t.price_reliable));
                Value::Object(m)
            })
            .collect(),
    )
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
            Some(x) => decode_f64(x),
            None => 0.0,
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


fn decode_object_or_map_entries(v: &Value) -> Option<Vec<(Value, Value)>> {
    if let Some(entries) = decode_map_entries(v) {
        return Some(entries);
    }
    match v {
        Value::Object(m) => Some(
            m.iter()
                .map(|(k, val)| (Value::String(k.clone()), val.clone()))
                .collect(),
        ),
        _ => None,
    }
}

fn decode_sell_events(v: &Value) -> Option<Vec<SellEvent>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let ts = match item.get("ts") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let bnb = match item.get("bnb") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.push(SellEvent { ts, bnb });
    }
    Some(out)
}

fn decode_follow_anchors(v: &Value) -> Option<Vec<FollowAnchor>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let ts = match item.get("ts") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let set = match item.get("set") {
            Some(x) => decode_set_strings(x).map(|vs| vs.into_iter().collect()).unwrap_or_default(),
            None => indexmap::IndexSet::new(),
        };
        out.push(FollowAnchor { ts, set });
    }
    Some(out)
}

fn decode_wallet_dump(v: &Value) -> Option<IndexMap<String, WalletDumpRec>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        let mb = match val.get("mb") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let ms = match val.get("ms") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let s1 = match val.get("s1") {
            Some(x) if !value_is_nullish(x) => Some(DumpSell::from_encoded(x)),
            _ => None,
        };
        let s2 = match val.get("s2") {
            Some(x) if !value_is_nullish(x) => Some(DumpSell::from_encoded(x)),
            _ => None,
        };
        out.insert(key, WalletDumpRec { mb, ms, s1, s2 });
    }
    Some(out)
}

fn decode_dump_best(v: &Value) -> Option<DumpBest> {
    if value_is_nullish(v) {
        return None;
    }
    let wallet = match v.get("wallet") {
        Some(Value::String(s)) => s.clone(),
        Some(x) => jsnum::to_string_value(&decode_value(x)),
        None => String::new(),
    };
    let mb = match v.get("mb") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let last_sell_ts = match v.get("lastSellTs") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    Some(DumpBest {
        wallet,
        mb,
        last_sell_ts,
    })
}

fn decode_famous_grp_sets(v: &Value) -> Option<Option<IndexMap<String, indexmap::IndexSet<String>>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_object_or_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        let set = decode_set_strings(&val).map(|vs| vs.into_iter().collect())?;
        out.insert(key, set);
    }
    Some(Some(out))
}

fn decode_famous_grp_f64(v: &Value) -> Option<Option<IndexMap<String, f64>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_object_or_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        if value_is_nullish(&val) {
            continue;
        }
        out.insert(key, decode_f64(&val));
    }
    Some(Some(out))
}

fn decode_famous_grp_time(v: &Value) -> Option<Option<IndexMap<String, TimeMs>>> {
    decode_famous_grp_f64(v).map(|m| m.map(|m| m.into_iter().collect()))
}

fn decode_smart_pos_state(v: &Value) -> SmartPosState {
    let get = |k: &str| match v.get(k) {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    SmartPosState {
        net: get("net"),
        pk: get("pk"),
        pc: get("pc"),
        bt: get("bt"),
        bb: get("bb"),
    }
}

fn decode_smart_pos_peak(v: &Value) -> SmartPosPeak {
    let base = match v.get("base") {
        Some(x) if !value_is_nullish(x) => decode_smart_pos_state(x),
        _ => SmartPosState::default(),
    };
    let cur = match v.get("cur") {
        Some(x) if !value_is_nullish(x) => decode_smart_pos_state(x),
        _ => SmartPosState::default(),
    };
    let mut evs = Vec::new();
    if let Some(Value::Array(arr)) = v.get("evs") {
        for item in arr {
            let get = |k: &str| match item.get(k) {
                Some(x) => decode_f64(x),
                None => f64::NAN,
            };
            evs.push(SmartPosEv {
                s: get("s"),
                d: get("d"),
                t: get("t"),
                b: get("b"),
            });
        }
    }
    let last_seq = match v.get("lastSeq") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    SmartPosPeak {
        base,
        cur,
        evs,
        last_seq,
    }
}

fn decode_smart_pos_peak_map(v: &Value) -> Option<IndexMap<String, SmartPosPeak>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(key, decode_smart_pos_peak(&val));
    }
    Some(out)
}

fn decode_slow_dev_ring(v: &Value) -> Option<Vec<SlowDevBuyEv>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let ts = match item.get("ts") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let blk = match item.get("blk") {
            Some(x) => decode_opt_i64(x),
            None => None,
        };
        let li = match item.get("li") {
            Some(x) => decode_opt_f64(x),
            None => None,
        };
        let w = match item.get("w") {
            Some(Value::String(s)) => s.clone(),
            Some(x) => jsnum::to_string_value(&decode_value(x)),
            None => String::new(),
        };
        let bnb = match item.get("bnb") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.push(SlowDevBuyEv {
            ts,
            blk,
            li,
            w,
            bnb,
        });
    }
    Some(out)
}

fn decode_machine_ring(v: &Value) -> Option<Vec<MachineFlowEv>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let ts = match item.get("ts") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let b = match item.get("b") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        out.push(MachineFlowEv { ts, b });
    }
    Some(out)
}

fn decode_even_buy_buckets(v: &Value) -> Option<IndexMap<String, indexmap::IndexSet<String>>> {
    let entries = decode_object_or_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        let set = decode_set_strings(&val)?.into_iter().collect();
        out.insert(key, set);
    }
    Some(out)
}

fn decode_block_buy_wallets_all(v: &Value) -> Option<IndexMap<i64, indexmap::IndexSet<String>>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let set = decode_set_strings(&val)?.into_iter().collect();
        out.insert(key, set);
    }
    Some(out)
}

fn decode_block_buy_bnb_all(v: &Value) -> Option<IndexMap<i64, f64>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        out.insert(key, decode_f64(&val));
    }
    Some(out)
}


fn decode_inflow_entities(
    v: &Value,
    pool: &mut Vec<InflowEntity>,
) -> Option<IndexMap<crate::types::JsKey, usize>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    pool.clear();
    for (k, val) in entries {
        let key = crate::types::JsKey::from_value(&k);
        let ent = InflowEntity::from_encoded(&val);
        let idx = pool.len();
        pool.push(ent);
        out.insert(key, idx);
    }
    Some(out)
}


fn obj_f64(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    }
}

fn obj_opt_f64(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        None => None,
        Some(x) => decode_opt_f64(x),
    }
}

fn obj_opt_i64(v: &Value, key: &str) -> Option<i64> {
    match v.get(key) {
        None => None,
        Some(x) => decode_opt_i64(x),
    }
}

fn obj_i64(v: &Value, key: &str) -> i64 {
    match v.get(key) {
        Some(x) => decode_i64(x),
        None => 0,
    }
}

fn obj_string(v: &Value, key: &str) -> Option<String> {
    match v.get(key) {
        Some(Value::String(s)) => Some(s.clone()),
        Some(x) if value_is_nullish(x) => None,
        Some(x) => Some(jsnum::to_string_value(&decode_value(x))),
        None => None,
    }
}

fn decode_num_array(v: &Value) -> Option<Vec<f64>> {
    let arr = v.as_array()?;
    Some(arr.iter().map(decode_f64).collect())
}

fn decode_i64_set(v: &Value) -> Option<IndexSet<i64>> {
    let arr = match v {
        Value::Array(a) => a,
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsSet") => {
            match m.get("$jsSet") {
                Some(Value::Array(a)) => a,
                _ => return None,
            }
        }
        _ => return None,
    };
    Some(arr.iter().map(decode_i64).collect())
}

fn decode_string_f64_map_entries(v: &Value) -> Option<IndexMap<String, f64>> {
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

fn decode_i64_f64_map(v: &Value) -> Option<IndexMap<i64, f64>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        out.insert(key, decode_f64(&val));
    }
    Some(out)
}

fn decode_i64_i64_map(v: &Value) -> Option<IndexMap<i64, i64>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        out.insert(key, decode_i64(&val));
    }
    Some(out)
}

fn decode_i64_set_map(v: &Value) -> Option<IndexMap<i64, IndexSet<String>>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let set: IndexSet<String> = decode_string_set(&val)?.into_iter().collect();
        out.insert(key, set);
    }
    Some(out)
}

fn decode_i64_f64map_map(v: &Value) -> Option<IndexMap<i64, IndexMap<String, f64>>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let inner = decode_string_f64_map_entries(&val)?;
        out.insert(key, inner);
    }
    Some(out)
}

fn decode_bundle_events(v: &Value) -> Option<Vec<BundleEvent>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for row in arr {
        out.push(BundleEvent {
            ts: obj_f64(row, "ts"),
            blk: obj_opt_i64(row, "blk"),
            li: obj_opt_i64(row, "li"),
            w: obj_string(row, "w").unwrap_or_default(),
            bnb: obj_f64(row, "bnb"),
            trader: obj_string(row, "trader"),
            raw: Some(row.clone()),
        });
    }
    Some(out)
}

fn decode_block_buy_agg(v: &Value) -> Option<IndexMap<i64, BlockBuyAgg>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let wallets = decode_string_set(val.get("wallets").unwrap_or(&Value::Null))
            .map(|v| v.into_iter().collect::<IndexSet<String>>())
            .unwrap_or_default();
        out.insert(
            key,
            BlockBuyAgg {
                t: obj_f64(&val, "t"),
                b: obj_f64(&val, "b"),
                bnb_b: obj_f64(&val, "bnbB"),
                wallets: std::rc::Rc::new(std::cell::RefCell::new(wallets)),
            },
        );
    }
    Some(out)
}

fn decode_max_buy_block_wallets_owned(
    v: &Value,
) -> Option<Option<std::rc::Rc<std::cell::RefCell<IndexSet<String>>>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let set: IndexSet<String> = decode_string_set(v)?.into_iter().collect();
    Some(Some(std::rc::Rc::new(std::cell::RefCell::new(set))))
}

fn decode_buy_blocks(v: &Value) -> Option<Option<IndexMap<i64, BuyBlockEntry>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let wallets: IndexSet<String> = decode_string_set(val.get("wallets").unwrap_or(&Value::Null))
            .map(|v| v.into_iter().collect())
            .unwrap_or_default();
        out.insert(
            key,
            BuyBlockEntry {
                bnb: obj_f64(&val, "bnb"),
                wallets,
                large: val.get("large").map(decode_bool).unwrap_or(false),
                judged: val.get("judged").map(decode_bool).unwrap_or(false),
                bundle: val.get("bundle").map(decode_bool).unwrap_or(false),
                two: val.get("two").map(decode_bool).unwrap_or(false),
            },
        );
    }
    Some(Some(out))
}

fn decode_sell_block_map(v: &Value) -> Option<Option<IndexMap<i64, SellBlockEntry>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let wallets: IndexSet<String> = decode_string_set(val.get("wallets").unwrap_or(&Value::Null))
            .map(|v| v.into_iter().collect())
            .unwrap_or_default();
        out.insert(
            key,
            SellBlockEntry {
                bnb: obj_f64(&val, "bnb"),
                wallets,
            },
        );
    }
    Some(Some(out))
}

fn decode_entry_small_sell_blocks(v: &Value) -> Option<Option<IndexMap<i64, EntrySmallSellBlock>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let per_w = val
            .get("perW")
            .and_then(|x| decode_string_f64_map_entries(x))
            .unwrap_or_default();
        out.insert(
            key,
            EntrySmallSellBlock {
                bn: match val.get("bn") {
                    Some(x) => decode_i64(x),
                    None => key,
                },
                ts: obj_f64(&val, "ts"),
                per_w,
                qual_count: obj_i64(&val, "qualCount"),
            },
        );
    }
    Some(Some(out))
}

fn decode_opt_i64_set(v: &Value) -> Option<Option<IndexSet<i64>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    Some(Some(decode_i64_set(v)?))
}

fn decode_opt_str_i64_map(v: &Value) -> Option<Option<IndexMap<String, i64>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(key, decode_i64(&val));
    }
    Some(Some(out))
}

fn decode_small_bundle_wallet_counts(v: &Value) -> Option<Option<IndexMap<String, i64>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(key, decode_i64(&val));
    }
    Some(Some(out))
}

fn decode_rt_amt_book(v: &Value) -> Option<IndexMap<String, RtAmountBucket>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        let buy_min = val
            .get("buyMin")
            .and_then(|x| decode_string_f64_map_entries(x))
            .unwrap_or_default();
        let mut sells = Vec::new();
        if let Some(Value::Array(arr)) = val.get("sells") {
            for row in arr {
                sells.push(RtSell {
                    w: obj_string(row, "w").unwrap_or_default(),
                    ord: obj_f64(row, "ord"),
                });
            }
        }
        let c = match val.get("c") {
            Some(cm) => RtContrib {
                same: obj_i64(cm, "same"),
                cross: obj_i64(cm, "cross"),
                exact: obj_i64(cm, "exact"),
            },
            None => RtContrib {
                same: 0,
                cross: 0,
                exact: 0,
            },
        };
        out.insert(
            key,
            RtAmountBucket {
                buy_min,
                sells,
                c,
                min1: match val.get("min1") {
                    Some(x) => decode_f64(x),
                    None => f64::INFINITY,
                },
                min2: match val.get("min2") {
                    Some(x) => decode_f64(x),
                    None => f64::INFINITY,
                },
                w1: obj_string(&val, "w1"),
                max_sell_ord: match val.get("maxSellOrd") {
                    Some(x) => decode_f64(x),
                    None => f64::NEG_INFINITY,
                },
            },
        );
    }
    Some(out)
}

fn decode_sb_eq_block_sells(v: &Value) -> Option<IndexMap<i64, Vec<SbEqSell>>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let mut rows = Vec::new();
        if let Some(arr) = val.as_array() {
            for row in arr {
                rows.push(SbEqSell {
                    li: obj_f64(row, "li"),
                    bnb: obj_f64(row, "bnb"),
                    used: row.get("used").map(decode_bool).unwrap_or(false),
                });
            }
        }
        out.insert(key, rows);
    }
    Some(out)
}

fn decode_bundle_blocks(v: &Value) -> Option<Option<IndexMap<i64, BundleBlockEntry>>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = decode_i64_map_key(&k)?;
        let wallets: IndexSet<String> = decode_string_set(val.get("wallets").unwrap_or(&Value::Null))
            .map(|v| v.into_iter().collect())
            .unwrap_or_default();
        out.insert(
            key,
            BundleBlockEntry {
                first_ts: obj_f64(&val, "firstTs"),
                wallets,
                total: obj_f64(&val, "total"),
                counted: val.get("counted").map(decode_bool).unwrap_or(false),
            },
        );
    }
    Some(Some(out))
}

fn decode_blk_cur(v: &Value) -> Option<Option<BlkCur>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    Some(Some(BlkCur {
        bn: obj_i64(v, "bn"),
        buy_bnb: obj_f64(v, "buyBnb"),
        sell_bnb: obj_f64(v, "sellBnb"),
        buy_trades: obj_i64(v, "buyTrades"),
        sell_trades: obj_i64(v, "sellTrades"),
        rel_close: obj_opt_f64(v, "relClose"),
        rel_log_idx: obj_opt_i64(v, "relLogIdx"),
        last_ts: obj_opt_f64(v, "lastTs"),
    }))
}

fn decode_prev_block_stat(v: &Value) -> Option<Option<PrevBlockStat>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    Some(Some(PrevBlockStat {
        bn: obj_i64(v, "bn"),
        sell_share_pct: obj_opt_f64(v, "sellSharePct"),
        chg_pct: obj_opt_f64(v, "chgPct"),
        sell_streak_blocks: obj_i64(v, "sellStreakBlocks"),
    }))
}

fn decode_pending_bundle_block(v: &Value) -> Option<Option<PendingBundleBlock>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    let block = obj_i64(v, "block");
    let mut buckets = IndexMap::new();
    if let Some(bv) = v.get("buckets") {
        if let Some(entries) = decode_map_entries(bv) {
            for (k, val) in entries {
                let key = match k {
                    Value::String(s) => s,
                    other => jsnum::to_string_value(&decode_value(&other)),
                };
                let set: IndexSet<String> = decode_string_set(&val)
                    .map(|v| v.into_iter().collect())
                    .unwrap_or_default();
                buckets.insert(key, set);
            }
        }
    }
    Some(Some(PendingBundleBlock { block, buckets }))
}

fn decode_launch_first_buys(v: &Value) -> Option<IndexMap<String, LaunchFirstBuy>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        let key = match k {
            Value::String(s) => s,
            other => jsnum::to_string_value(&decode_value(&other)),
        };
        out.insert(
            key,
            LaunchFirstBuy {
                ts: obj_f64(&val, "ts"),
                blk: obj_opt_i64(&val, "blk"),
                li: obj_opt_i64(&val, "li"),
                w: obj_string(&val, "w").unwrap_or_default(),
                bnb: obj_f64(&val, "bnb"),
                trader: obj_string(&val, "trader"),
            },
        );
    }
    Some(out)
}

fn decode_launch_frozen(v: &Value) -> Option<Option<LaunchFrozen>> {
    if value_is_nullish(v) {
        return Some(None);
    }
    Some(Some(LaunchFrozen {
        launch_bundle_cluster_size: obj_i64(v, "launchBundleClusterSize"),
        launch_bundle_cluster_share_pct: obj_f64(v, "launchBundleClusterSharePct"),
        launch_equal_cluster_wallets: obj_i64(v, "launchEqualClusterWallets"),
        launch_equal_cluster_bnb: obj_f64(v, "launchEqualClusterBnb"),
        launch_first_block_wallets: obj_i64(v, "launchFirstBlockWallets"),
        launch_first_wave_wallets: obj_i64(v, "launchFirstWaveWallets"),
        launch_big_buy_bnb: obj_f64(v, "launchBigBuyBnb"),
        launch_sell_bundle_cluster_size: obj_i64(v, "launchSellBundleClusterSize"),
        launch_buy_bundle_waves: obj_i64(v, "launchBuyBundleWaves"),
        launch_buy_bundle_dominance_pct: obj_f64(v, "launchBuyBundleDominancePct"),
        launch_bundle_wave_min_wallets: obj_i64(v, "launchBundleWaveMinWallets"),
        launch_bundle_wave_max_bnb: obj_f64(v, "launchBundleWaveMaxBnb"),
        launch_bundle_wave_max_wallet_bnb: obj_f64(v, "launchBundleWaveMaxWalletBnb"),
        launch_first_second_buy_bnb: obj_f64(v, "launchFirstSecondBuyBnb"),
        launch_post_first_second_max_wallet_buy_bnb: obj_f64(
            v,
            "launchPostFirstSecondMaxWalletBuyBnb",
        ),
    }))
}


/// Apply a fixture `patchTokenState` field value (JS `state[k] = v`).
fn decode_bc_ring(v: &Value) -> Option<Vec<BcRingEntry>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = match item {
            Value::Object(m) => m,
            _ => return None,
        };
        let num = |key: &str| -> JsField<f64> {
            match obj.get(key) {
                None => JsField::Missing,
                Some(x) if value_is_js_undefined(x) => JsField::Undefined,
                Some(Value::Null) => JsField::Null,
                Some(x) => JsField::Value(decode_f64(x)),
            }
        };
        let st = |key: &str| -> JsField<String> {
            match obj.get(key) {
                None => JsField::Missing,
                Some(x) if value_is_js_undefined(x) => JsField::Undefined,
                Some(Value::Null) => JsField::Null,
                Some(Value::String(s)) => JsField::Value(s.clone()),
                Some(other) => {
                    JsField::Value(jsnum::to_string_value(&decode_value(other)))
                }
            }
        };
        out.push(BcRingEntry {
            ms: num("ms"),
            side: st("side"),
            w: st("w"),
            bnb: num("bnb"),
        });
    }
    Some(out)
}

fn decode_bc_arm(v: &Value) -> Result<Option<Option<BurstArmState>>, String> {
    if value_is_js_undefined(v) {
        return Ok(None);
    }
    if matches!(v, Value::Null) {
        return Ok(Some(None));
    }
    let obj = match v {
        Value::Object(m) => m,
        _ => return Err("bad _bcArm".to_string()),
    };
    let t0_ms = match obj.get("t0Ms") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let (own_wallets, as_set): (IndexSet<String>, bool) = match obj.get("ownWallets") {
        None | Some(Value::Null) => (IndexSet::new(), false),
        Some(x) if value_is_js_undefined(x) => (IndexSet::new(), false),
        Some(x) => {
            let is_set = matches!(x, Value::Object(m) if m.len() == 1 && m.contains_key("$jsSet"));
            let set = decode_string_set(x)
                .ok_or("bad _bcArm ownWallets")?
                .into_iter()
                .collect();
            (set, is_set)
        }
    };
    Ok(Some(Some(BurstArmState {
        t0_ms,
        own_wallets,
        own_wallets_as_set: as_set,
    })))
}

fn decode_slam_ring(v: &Value) -> Option<Vec<SlamEvent>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = match item {
            Value::Object(m) => m,
            _ => return None,
        };
        let ts = match obj.get("ts") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let bn = match obj.get("bn") {
            None | Some(Value::Null) => None,
            Some(x) if value_is_js_undefined(x) => None,
            Some(x) => {
                let n = decode_f64(x);
                if n.is_finite() {
                    Some(n as i64)
                } else {
                    None
                }
            }
        };
        let li = match obj.get("li") {
            None | Some(Value::Null) => None,
            Some(x) if value_is_js_undefined(x) => None,
            Some(x) => {
                let n = decode_f64(x);
                if n.is_finite() {
                    Some(n as i64)
                } else {
                    None
                }
            }
        };
        let buy = match obj.get("buy") {
            None => false,
            Some(Value::Null) => false,
            Some(x) if value_is_js_undefined(x) => false,
            Some(x) => value_truthy(x),
        };
        let bnb = match obj.get("bnb") {
            Some(x) => decode_f64(x),
            None => f64::NAN,
        };
        let w = match obj.get("w") {
            None | Some(Value::Null) => None,
            Some(x) if value_is_js_undefined(x) => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => Some(jsnum::to_string_value(&decode_value(other))),
        };
        let p = match obj.get("p") {
            None | Some(Value::Null) => None,
            Some(x) if value_is_js_undefined(x) => None,
            Some(x) => Some(decode_f64(x)),
        };
        out.push(SlamEvent {
            ts,
            bn,
            li,
            buy,
            bnb,
            w,
            p,
        });
    }
    Some(out)
}

fn decode_pending_buy_fire(v: &Value) -> Option<PendingBuyFire> {
    let obj = match v {
        Value::Object(m) => m,
        _ => return None,
    };
    let peak_any_bnb = match obj.get("peakAnyBnb") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let peak_any_at = match obj.get("peakAnyAt") {
        None | Some(Value::Null) => None,
        Some(x) if value_is_js_undefined(x) => None,
        Some(x) => Some(decode_f64(x)),
    };
    let peak_rel_bnb = match obj.get("peakRelBnb") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    Some(PendingBuyFire {
        peak_any_bnb,
        peak_any_at,
        peak_rel_bnb,
    })
}

fn decode_entry_premise(v: &Value) -> Option<EntryPremise> {
    let obj = match v {
        Value::Object(m) => m,
        _ => return None,
    };
    let confirm_type_id = match obj.get("confirmTypeId") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(x) if value_is_js_undefined(x) => String::new(),
        Some(other) => jsnum::to_string_value(&decode_value(other)),
    };
    let since_ms = match obj.get("sinceMs") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let timeout_ms = match obj.get("timeoutMs") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let confirm_gate = match obj.get("confirmGate") {
        Some(Value::Bool(b)) => *b,
        None | Some(Value::Null) => true,
        Some(x) if value_is_js_undefined(x) => true,
        Some(x) => value_truthy(x),
    };
    let confirm_condition = match obj.get("confirmCondition") {
        None | Some(Value::Null) => None,
        Some(x) if value_is_js_undefined(x) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other) => Some(jsnum::to_string_value(&decode_value(other))),
    };
    let flag = |key: &str| -> bool {
        match obj.get(key) {
            Some(Value::Bool(b)) => *b,
            Some(Value::Null) | None => false,
            Some(x) if value_is_js_undefined(x) => false,
            Some(x) => value_truthy(x),
        }
    };
    let confirmed_at_ms = match obj.get("confirmedAtMs") {
        None | Some(Value::Null) => None,
        Some(x) if value_is_js_undefined(x) => None,
        Some(x) => Some(decode_f64(x)),
    };
    Some(EntryPremise {
        confirm_type_id,
        since_ms,
        timeout_ms,
        confirm_gate,
        confirm_condition,
        failed: flag("failed"),
        confirmed: flag("confirmed"),
        confirmed_at_ms,
        checking: flag("checking"),
    })
}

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
            // JS `state.tokenAddress = null` clears the truthy address.
            state.token_address = decode_opt_string(value).unwrap_or_default();
        }
        "registered" => state.registered = decode_bool(value),
        "createdAtMs" => {
            if matches!(value, Value::Null) {
                state.created_at_ms_null = true;
                state.created_at_ms = 0.0;
            } else {
                state.created_at_ms_null = false;
                state.created_at_ms = decode_f64(value);
            }
        }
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
        "firstTickAt" => state.first_tick_at = decode_opt_f64(value),
        "firstBlockNumber" => state.first_block_number = decode_opt_i64(value),
        "lastTickAt" => state.last_tick_at = decode_opt_f64(value),
        "tickCount" => state.tick_count = decode_i64(value),
        "firstPriceBnb" => state.first_price_bnb = decode_f64(value),
        "currentPriceBnb" => state.current_price_bnb = decode_f64(value),
        "highestPriceBnb" => state.highest_price_bnb = decode_f64(value),
        "highestPriceAt" => state.highest_price_at = decode_opt_f64(value),
        "lastPriceAt" => state.last_price_at = decode_opt_f64(value),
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
        "_firstTradeAtMs" => state._first_trade_at_ms = decode_f64(value),
        "_minRelPriceBnb" => state._min_rel_price_bnb = decode_f64(value),
        "_relHighestPriceBnb" => state._rel_highest_price_bnb = decode_f64(value),
        "_relHighestAt" => state._rel_highest_at = decode_f64(value),
        "_firstBuyAt" => state._first_buy_at = decode_opt_f64(value),
        "_firstBlockBuyBnb" => state._first_block_buy_bnb = decode_f64(value),
        "_firstBlockBuyTokens" => state._first_block_buy_tokens = decode_f64(value),
        "_firstBlockBuyBnbAmount" => {
            state._first_block_buy_bnb_amount = decode_f64(value)
        }
        "_firstBlockLastRelPriceBnb" => {
            state._first_block_last_rel_price_bnb = decode_f64(value)
        }
        "_recentCumBnb" => state._recent_cum_bnb = decode_lazy_f64(value),
        "_recentCumStartTs" => state._recent_cum_start_ts = decode_lazy_f64(value),
        "_rtArrivalSeq" => state._rt_arrival_seq = decode_lazy_i64(value),
        "_bcRing" => {
            state._bc_ring = if value_is_js_undefined(value) {
                None
            } else if matches!(value, Value::Null) {
                Some(None)
            } else {
                Some(Some(decode_bc_ring(value).ok_or("bad _bcRing")?))
            };
        }
        "_bcArm" => {
            state._bc_arm = decode_bc_arm(value)?;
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
            state._bundle_events = decode_bundle_events(value).ok_or("bad _bundleEvents")?;
        }
        "_blockBuyAgg" => {
            state._block_buy_agg = decode_block_buy_agg(value).ok_or("bad _blockBuyAgg")?;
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
        "_lastLongTickGapEndAt" => state._last_long_tick_gap_end_at = decode_opt_f64(value),
        "_lastTickGapSec" => state._last_tick_gap_sec = decode_opt_f64(value),
        "lastSubstantialTickAt" => state.last_substantial_tick_at = decode_opt_f64(value),
        "_quietSpanMs" => state._quiet_span_ms = decode_f64(value),
        "_quietSurgeStartTs" => state._quiet_surge_start_ts = decode_opt_f64(value),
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
        "_burstWaveStartTs" => state._burst_wave_start_ts = decode_opt_f64(value),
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
                let entries = decode_map_entries(value).ok_or("bad _actBlockTs")?;
                let mut out = IndexMap::new();
                for (k, val) in entries {
                    let key = decode_i64_map_key(&k).ok_or("bad _actBlockTs")?;
                    out.insert(key, decode_f64(&val));
                }
                Some(out)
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
                out.insert(key, decode_f64(&val));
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
        // ── T4d fields ──
        "_earlyBuyBnb" => state._early_buy_bnb = decode_f64(value),
        "_earlyFamousBuyBnb" => state._early_famous_buy_bnb = decode_f64(value),
        "_walletRoutedBuyBnb" => {
            state._wallet_routed_buy_bnb = decode_map_f64(value).ok_or("bad _walletRoutedBuyBnb")?
        }
        "_smartBotBuyBnb" => {
            state._smart_bot_buy_bnb = decode_map_f64(value).ok_or("bad _smartBotBuyBnb")?
        }
        "_bigBuyerCohort" => {
            state._big_buyer_cohort = decode_set_strings(value)
                .ok_or("bad _bigBuyerCohort")?
                .into_iter()
                .collect()
        }
        "bigBuyersCount" => state.big_buyers_count = decode_i64(value),
        "bigBuyersHeldDust" => state.big_buyers_held_dust = decode_i64(value),
        "_gmgnBuyerSeen" => {
            state._gmgn_buyer_seen = decode_set_strings(value)
                .ok_or("bad _gmgnBuyerSeen")?
                .into_iter()
                .collect()
        }
        "_gmgnBuyerProfiled" => state._gmgn_buyer_profiled = decode_i64(value),
        "_walletDump" => {
            state._wallet_dump = decode_wallet_dump(value).ok_or("bad _walletDump")?
        }
        "_dumpArrivalSeq" => state._dump_arrival_seq = decode_i64(value),
        "_dumpBest" => state._dump_best = decode_dump_best(value),
        "_famousNearLaunchBuys" => state._famous_near_launch_buys = decode_i64(value),
        "_famousNearLaunchBuyBnb" => state._famous_near_launch_buy_bnb = decode_f64(value),
        "_famousLaunchZoneBuyBnb" => state._famous_launch_zone_buy_bnb = decode_f64(value),
        "_famousLaunchZoneSellBnb" => state._famous_launch_zone_sell_bnb = decode_f64(value),
        "_famousBigBuyLastAt" => state._famous_big_buy_last_at = decode_opt_f64(value),
        "_famousAnyBuyLastAt" => state._famous_any_buy_last_at = decode_opt_f64(value),
        "_famousSellEvents" => {
            state._famous_sell_events = decode_sell_events(value).ok_or("bad _famousSellEvents")?
        }
        "_famousSellPendAt" => state._famous_sell_pend_at = decode_opt_f64(value),
        "_famousFollowMaxWallets" => state._famous_follow_max_wallets = decode_i64(value),
        "_famousFollowAnchors" => {
            state._famous_follow_anchors =
                decode_follow_anchors(value).ok_or("bad _famousFollowAnchors")?
        }
        "_famousLifetimeBuyBnb" => state._famous_lifetime_buy_bnb = decode_f64(value),
        "_famousLifetimeBuyWallets" => {
            state._famous_lifetime_buy_wallets = decode_set_strings(value)
                .ok_or("bad _famousLifetimeBuyWallets")?
                .into_iter()
                .collect()
        }
        "_famousBuyWalletsExNotorious" => {
            state._famous_buy_wallets_ex_notorious = decode_set_strings(value)
                .ok_or("bad _famousBuyWalletsExNotorious")?
                .into_iter()
                .collect()
        }
        "_famousGrpBuyWallets" => {
            state._famous_grp_buy_wallets =
                decode_famous_grp_sets(value).ok_or("bad _famousGrpBuyWallets")?
        }
        "_famousGrpBuyBnb" => {
            state._famous_grp_buy_bnb =
                decode_famous_grp_f64(value).ok_or("bad _famousGrpBuyBnb")?
        }
        "_famousGrpLastBuyAt" => {
            state._famous_grp_last_buy_at =
                decode_famous_grp_time(value).ok_or("bad _famousGrpLastBuyAt")?
        }
        "_famousGrpPosNet" => {
            state._famous_grp_pos_net =
                decode_famous_grp_f64(value).ok_or("bad _famousGrpPosNet")?
        }
        "_smartLifetimeBuyWallets" => {
            state._smart_lifetime_buy_wallets = decode_set_strings(value)
                .ok_or("bad _smartLifetimeBuyWallets")?
                .into_iter()
                .collect()
        }
        "_smartPosPeak" => {
            state._smart_pos_peak =
                decode_smart_pos_peak_map(value).ok_or("bad _smartPosPeak")?
        }
        "_smartPosArrivalSeq" => state._smart_pos_arrival_seq = decode_i64(value),
        "_smartBigBuyLastAt" => state._smart_big_buy_last_at = decode_opt_f64(value),
        "_smartSellEvents" => {
            state._smart_sell_events = decode_sell_events(value).ok_or("bad _smartSellEvents")?
        }
        "_smartAnyBuyLastAt" => state._smart_any_buy_last_at = decode_opt_f64(value),
        "_machineFlowRing" => {
            state._machine_flow_ring =
                decode_machine_ring(value).ok_or("bad _machineFlowRing")?
        }
        "_inflowEntities" => {
            let mut pool = Vec::new();
            let map = decode_inflow_entities(value, &mut pool)
                .ok_or("bad _inflowEntities")?;
            state._inflow_entities = map;
            state._inflow_entity_pool = pool;
        }
        "_inflowEventAt" => state._inflow_event_at = decode_opt_f64(value),
        "_slowDevBuyRing" => {
            state._slow_dev_buy_ring =
                decode_slow_dev_ring(value).ok_or("bad _slowDevBuyRing")?
        }
        "_evenBuyBuckets" => {
            state._even_buy_buckets =
                decode_even_buy_buckets(value).ok_or("bad _evenBuyBuckets")?
        }
        "_maxBuyBlockWallets" => {
            state._max_buy_block_wallets = decode_max_buy_block_wallets_owned(value)
                .ok_or("bad _maxBuyBlockWallets")?
        }
        "_blockBuyWalletsAll" => {
            state._block_buy_wallets_all =
                decode_block_buy_wallets_all(value).ok_or("bad _blockBuyWalletsAll")?
        }
        "_blockBuyBnbAll" => {
            state._block_buy_bnb_all =
                decode_block_buy_bnb_all(value).ok_or("bad _blockBuyBnbAll")?
        }
        "_maxBlockBuyTokens" => state._max_block_buy_tokens = decode_f64(value),
        "_maxBlockBuyBlk" => state._max_block_buy_blk = decode_opt_i64(value),
        // ── T4e fields ──
        "_walletFirstBuyTs" => {
            state._wallet_first_buy_ts = decode_string_f64_map_entries(value)
                .ok_or("bad _walletFirstBuyTs")?
        }
        "_maxBlockBuyBnb" => state._max_block_buy_bnb = decode_f64(value),
        "_maxBlockBuyBnbBlk" => state._max_block_buy_bnb_blk = decode_opt_i64(value),
        "_secondBlockBuyBnb" => state._second_block_buy_bnb = decode_f64(value),
        "_secondBlockBuyBlk" => state._second_block_buy_blk = decode_opt_i64(value),
        "_blockFirstTsAll" => {
            state._block_first_ts_all = decode_i64_f64_map(value).ok_or("bad _blockFirstTsAll")?
        }
        "_blockTickCountAll" => {
            state._block_tick_count_all = decode_i64_i64_map(value).ok_or("bad _blockTickCountAll")?
        }
        "_multiWalletBlockBuyers" => {
            state._multi_wallet_block_buyers = decode_string_set(value)
                .ok_or("bad _multiWalletBlockBuyers")?
                .into_iter()
                .collect()
        }
        "_blockBuyWalletBnbAll" => {
            state._block_buy_wallet_bnb_all =
                decode_i64_f64map_map(value).ok_or("bad _blockBuyWalletBnbAll")?
        }
        "_smallBundle5BlockQualified" => {
            state._small_bundle5_block_qualified = decode_opt_i64_set(value).ok_or("bad _smallBundle5BlockQualified")?
        }
        "_smallBundle5WalletBlockCount" => {
            state._small_bundle5_wallet_block_count =
                decode_small_bundle_wallet_counts(value).ok_or("bad _smallBundle5WalletBlockCount")?
        }
        "_maxSingleBuyTickBnb" => state._max_single_buy_tick_bnb = decode_f64(value),
        "_buyAmountsAll" => {
            state._buy_amounts_all = decode_f64_vec(value).ok_or("bad _buyAmountsAll")?
        }
        "_rtWalletBuyTok" => {
            state._rt_wallet_buy_tok =
                decode_string_f64_map_entries(value).ok_or("bad _rtWalletBuyTok")?
        }
        "_rtWalletSellTok" => {
            state._rt_wallet_sell_tok =
                decode_string_f64_map_entries(value).ok_or("bad _rtWalletSellTok")?
        }
        "_rtWalletExactCount" => state._rt_wallet_exact_count = decode_i64(value),
        "_rtAmtBook" => state._rt_amt_book = decode_rt_amt_book(value).ok_or("bad _rtAmtBook")?,
        "_rtTotalSells" => state._rt_total_sells = decode_i64(value),
        "_rtExactSellCount" => state._rt_exact_sell_count = decode_i64(value),
        "_rtCrossExactSellCount" => state._rt_cross_exact_sell_count = decode_i64(value),
        "_sbEqBnbPairCount" => state._sb_eq_bnb_pair_count = decode_i64(value),
        "_sbEqBnbSellCount" => state._sb_eq_bnb_sell_count = decode_i64(value),
        "_sbEqBnbBlockSells" => {
            state._sb_eq_bnb_block_sells =
                decode_sb_eq_block_sells(value).ok_or("bad _sbEqBnbBlockSells")?
        }
        "_sbEqBnbArrivalSeq" => state._sb_eq_bnb_arrival_seq = decode_i64(value),
        "_buyBlockCount" => state._buy_block_count = decode_i64(value),
        "_bundleBlockCount" => state._bundle_block_count = decode_i64(value),
        "_buyBlocks" => {
            state._buy_blocks = decode_buy_blocks(value).ok_or("bad _buyBlocks")?
        }
        "_buyMaxBlock" => state._buy_max_block = decode_opt_i64(value),
        "_buyBlockWinRing" => {
            state._buy_block_win_ring = if value_is_nullish(value) {
                None
            } else {
                Some(
                    decode_num_array(value)
                        .ok_or("bad _buyBlockWinRing")?
                        .into_iter()
                        .map(|x| x as i64)
                        .collect(),
                )
            }
        }
        "_bundle2WalletBnb" => state._bundle2_wallet_bnb = decode_f64(value),
        "_totalBuyBlockBnb" => state._total_buy_block_bnb = decode_f64(value),
        "_blockLiqMap" => {
            state._block_liq_map = if value_is_nullish(value) {
                None
            } else {
                Some(decode_i64_f64_map(value).ok_or("bad _blockLiqMap")?)
            }
        }
        "_sellBlockMap" => {
            state._sell_block_map = decode_sell_block_map(value).ok_or("bad _sellBlockMap")?
        }
        "_entrySmallSellBlocks" => {
            state._entry_small_sell_blocks =
                decode_entry_small_sell_blocks(value).ok_or("bad _entrySmallSellBlocks")?
        }
        "_entrySmallSellBundleCandidateBlocks" => {
            state._entry_small_sell_bundle_candidate_blocks =
                decode_opt_i64_set(value).ok_or("bad _entrySmallSellBundleCandidateBlocks")?
        }
        "_entrySmallSellBundlePruneAt" => {
            state._entry_small_sell_bundle_prune_at = decode_f64(value)
        }
        "_walletFirstBuyBlock" => {
            state._wallet_first_buy_block = if value_is_nullish(value) {
                None
            } else {
                Some(decode_opt_str_i64_map(value).ok_or("bad _walletFirstBuyBlock")?.unwrap_or_default())
            }
        }
        "_blkCur" => state._blk_cur = decode_blk_cur(value).ok_or("bad _blkCur")?,
        "_prevClosedBlkClose" => state._prev_closed_blk_close = decode_opt_f64(value),
        "_prevBlockStat" => {
            state._prev_block_stat = decode_prev_block_stat(value).ok_or("bad _prevBlockStat")?
        }
        "_sellStreakBlocks" => state._sell_streak_blocks = decode_i64(value),
        "_bundleBlocks" => {
            state._bundle_blocks = decode_bundle_blocks(value).ok_or("bad _bundleBlocks")?
        }
        "_bundleMaxBuyBlock" => state._bundle_max_buy_block = decode_opt_i64(value),
        "_bundleCountingSince" => state._bundle_counting_since = decode_opt_f64(value),
        "_entryBundleBuyClusters" => state._entry_bundle_buy_clusters = decode_i64(value),
        "_entryBundlePairMinGapSec" => {
            state._entry_bundle_pair_min_gap_sec = decode_opt_f64(value)
        }
        "_bundleClusterTs" => {
            state._bundle_cluster_ts = if value_is_nullish(value) {
                None
            } else {
                Some(value.clone())
            }
        }
        "_pendingBundleBlock" => {
            state._pending_bundle_block =
                decode_pending_bundle_block(value).ok_or("bad _pendingBundleBlock")?
        }
        "_maxEqualBundleWallets" => state._max_equal_bundle_wallets = decode_i64(value),
        "_launchWindowClosed" => state._launch_window_closed = decode_bool(value),
        "_launchFrozen" => {
            state._launch_frozen = decode_launch_frozen(value).ok_or("bad _launchFrozen")?
        }
        "_launchWalletBuys" => {
            state._launch_wallet_buys =
                decode_string_f64_map_entries(value).ok_or("bad _launchWalletBuys")?
        }
        "_launchFirstBuys" => {
            state._launch_first_buys =
                decode_launch_first_buys(value).ok_or("bad _launchFirstBuys")?
        }
        "_launchBuyBnb" => state._launch_buy_bnb = decode_f64(value),
        "_launchBlkFirstTs" => {
            state._launch_blk_first_ts =
                decode_i64_f64_map(value).ok_or("bad _launchBlkFirstTs")?
        }
        "_launchWalletSells" => {
            state._launch_wallet_sells =
                decode_string_f64_map_entries(value).ok_or("bad _launchWalletSells")?
        }
        "_launchBlockSellWallets" => {
            state._launch_block_sell_wallets =
                decode_i64_set_map(value).ok_or("bad _launchBlockSellWallets")?
        }
        "_launchBlockBuys" => {
            state._launch_block_buys =
                decode_i64_f64map_map(value).ok_or("bad _launchBlockBuys")?
        }
        "_firstBlockBuyerBnb" => {
            state._first_block_buyer_bnb =
                decode_string_f64_map_entries(value).ok_or("bad _firstBlockBuyerBnb")?
        }
        // ── T4f H group ──
        "_slamRing" => {
            state._slam_ring = if value_is_nullish(value) {
                None
            } else {
                Some(decode_slam_ring(value).ok_or("bad _slamRing")?)
            };
        }
        "_pendingBuyFire" => {
            state._pending_buy_fire = if value_is_nullish(value) {
                None
            } else {
                Some(decode_pending_buy_fire(value).ok_or("bad _pendingBuyFire")?)
            };
        }
        "_boughtByPointType" => state._bought_by_point_type = decode_opt_string(value),
        "_entryActTotalBnb30s" => state._entry_act_total_bnb30s = decode_opt_f64(value),
        "_entryWeakZhuangShape" => state._entry_weak_zhuang_shape = decode_opt_i64(value),
        "_entryPremise" => {
            state._entry_premise = if value_is_nullish(value) {
                None
            } else {
                Some(decode_entry_premise(value).ok_or("bad _entryPremise")?)
            };
        }
        "_lastExitKind" => state._last_exit_kind = decode_opt_string(value),
        "_lastExitAt" => state._last_exit_at = decode_opt_f64(value),
        "_rebought" => state._rebought = decode_opt_i64(value),
        "_lastExitWeakZhuang" => state._last_exit_weak_zhuang = decode_opt_i64(value),
        // ── T4g fields ──
        "_secVol" => {
            let arr = value.as_array().ok_or("bad _secVol")?;
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                if value_is_nullish(item) {
                    out.push(None);
                } else {
                    out.push(Some(decode_f64(item)));
                }
            }
            state._sec_vol = out;
        }
        "_dipHighDeque" => {
            state._dip_high_deque = decode_dip_high_deque(value).ok_or("bad _dipHighDeque")?;
        }
        "_dipState" => {
            state._dip_state = if matches!(value, Value::Null) || value_is_js_undefined(value) {
                None
            } else {
                Some(decode_dip_state(value).ok_or("bad _dipState")?)
            };
        }
        "_dipLastTriggerTs" => state._dip_last_trigger_ts = decode_opt_f64(value),
        "_shakeoutState" => {
            state._shakeout_state = if matches!(value, Value::Null) || value_is_js_undefined(value) {
                None
            } else {
                Some(decode_shakeout_state(value).ok_or("bad _shakeoutState")?)
            };
        }
        "_mmShapeBrokenSinceMs" => state._mm_shape_broken_since_ms = decode_opt_f64(value),
        "_mmShapeLastEvalMs" => state._mm_shape_last_eval_ms = decode_opt_f64(value),
        "_mmShapeStrictBrokenSinceMs" => {
            state._mm_shape_strict_broken_since_ms = decode_opt_f64(value)
        }
        "_mmShapeStrictLastEvalMs" => {
            state._mm_shape_strict_last_eval_ms = decode_opt_f64(value)
        }
        "_organicShapeLastMs" => state._organic_shape_last_ms = decode_opt_f64(value),
        "_organicShapeLastEvalMs" => state._organic_shape_last_eval_ms = decode_opt_f64(value),
        "_eprHasPeak" => state._epr_has_peak = decode_bool(value),
        "_eprPeakPrice" => state._epr_peak_price = decode_f64(value),
        "_eprPeakAt" => state._epr_peak_at = decode_f64(value),
        "_eprPeakSeq" => state._epr_peak_seq = decode_i64(value),
        "_eprPeakKey" => {
            state._epr_peak_key = if matches!(value, Value::Null) || value_is_js_undefined(value) {
                None
            } else {
                Some(decode_epr_chain_key(value).ok_or("bad _eprPeakKey")?)
            };
        }
        "_eprPostPeakLow" => state._epr_post_peak_low = decode_f64(value),
        "_eprPostPeakLowAt" => state._epr_post_peak_low_at = decode_f64(value),
        "_eprRowSeq" => state._epr_row_seq = decode_i64(value),
        "_eprCumBuy" => state._epr_cum_buy = decode_f64(value),
        "_eprCumSell" => state._epr_cum_sell = decode_f64(value),
        "_eprRelDeque" => {
            state._epr_rel_deque = decode_epr_rel_deque(value).ok_or("bad _eprRelDeque")?;
        }
        "_eprUpLegNetBnb" => state._epr_up_leg_net_bnb = decode_opt_f64(value),
        "_eprPendingWallet" => {
            state._epr_pending_wallet =
                decode_map_string_i64(value).ok_or("bad _eprPendingWallet")?;
        }
        "_eprPendingCount" => state._epr_pending_count = decode_i64(value),
        "_eprWalletNet" => {
            state._epr_wallet_net = decode_map_f64(value).ok_or("bad _eprWalletNet")?;
        }
        "_eprWalletFirstBuyKey" => {
            state._epr_wallet_first_buy_key =
                decode_map_string_chain_key(value).ok_or("bad _eprWalletFirstBuyKey")?;
        }
        "_eprWaveMembers" => {
            state._epr_wave_members = decode_set_strings(value).ok_or("bad $jsSet")?;
        }
        "_eprWaveBuyerCount" => state._epr_wave_buyer_count = decode_i64(value),
        "_eprWaveStillLongCount" => state._epr_wave_still_long_count = decode_i64(value),
        "_eprPendingHeap" => {
            state._epr_pending_heap = decode_epr_heap(value).ok_or("bad _eprPendingHeap")?;
        }
        "_clsTicks" => {
            state._cls_ticks = decode_cls_ticks(value).ok_or("bad _clsTicks")?;
        }
        "_relHighestPriceUsd" => state._rel_highest_price_usd = decode_f64(value),
        "_afterFirst9sPeakPriceBnb" => {
            state._after_first9s_peak_price_bnb = decode_f64(value)
        }
        "_runningMinAfterFirst9sBnb" => {
            state._running_min_after_first9s_bnb = decode_f64(value)
        }
        "_beforeFirst9sPeakMinBnb" => {
            state._before_first9s_peak_min_bnb = decode_f64(value)
        }
        "_afterFirst9sReliableCount" => {
            state._after_first9s_reliable_count = decode_i64(value)
        }
        "_lastBigTickAt" => state._last_big_tick_at = decode_opt_f64(value),
        _ => return Err(format!("[harness] patchTokenState 非白名单字段: {}", field)),
    }
    Ok(())
}

fn str_key(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => jsnum::to_string_value(&decode_value(other)),
    }
}

fn decode_dip_high_deque(v: &Value) -> Option<Vec<DipHighPoint>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        let ts = obj.get("ts")?;
        let price = obj.get("price")?;
        out.push(DipHighPoint {
            ts: decode_f64(ts),
            price: decode_f64(price),
        });
    }
    Some(out)
}

fn decode_dip_state(v: &Value) -> Option<DipState> {
    let obj = v.as_object()?;
    Some(DipState {
        trig_ts: decode_f64(obj.get("trigTs")?),
        pre_high_price: decode_f64(obj.get("preHighPrice")?),
        drop_pct: decode_f64(obj.get("dropPct")?),
        trough_price: decode_f64(obj.get("troughPrice")?),
        rebound_pct: decode_f64(obj.get("reboundPct")?),
    })
}

fn decode_shakeout_state(v: &Value) -> Option<ShakeoutState> {
    let obj = v.as_object()?;
    Some(ShakeoutState {
        trig_ts: decode_f64(obj.get("trigTs")?),
        pre_high_price: decode_f64(obj.get("preHighPrice")?),
        reclaimed_at: obj.get("reclaimedAt").and_then(decode_opt_f64),
        hold_until: obj.get("holdUntil").and_then(decode_opt_f64),
        last_price: decode_f64(obj.get("lastPrice")?),
    })
}

fn decode_epr_chain_key(v: &Value) -> Option<EprChainKey> {
    let obj = v.as_object()?;
    let bn = match obj.get("bn") {
        None => None,
        Some(x) if value_is_nullish(x) => None,
        Some(x) => Some(decode_f64(x)),
    };
    let li = match obj.get("li") {
        None => None,
        Some(x) if value_is_nullish(x) => None,
        Some(x) => Some(decode_f64(x)),
    };
    let ts = match obj.get("ts") {
        Some(x) => decode_f64(x),
        None => f64::NAN,
    };
    let seq = match obj.get("seq") {
        Some(x) => decode_i64(x),
        None => 0,
    };
    Some(EprChainKey { bn, li, ts, seq })
}

fn decode_epr_rel_deque(v: &Value) -> Option<Vec<EprDequePoint>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        out.push(EprDequePoint {
            ts: decode_f64(obj.get("ts")?),
            price: decode_f64(obj.get("price")?),
            seq: decode_i64(obj.get("seq")?),
            cum_buy_before: decode_f64(obj.get("cumBuyBefore")?),
            cum_sell_before: decode_f64(obj.get("cumSellBefore")?),
            key: decode_epr_chain_key(obj.get("key")?)?,
        });
    }
    Some(out)
}

fn decode_map_string_i64(v: &Value) -> Option<IndexMap<String, i64>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        out.insert(str_key(&k), decode_i64(&val));
    }
    Some(out)
}

fn decode_map_string_chain_key(v: &Value) -> Option<IndexMap<String, EprChainKey>> {
    let entries = decode_map_entries(v)?;
    let mut out = IndexMap::new();
    for (k, val) in entries {
        out.insert(str_key(&k), decode_epr_chain_key(&val)?);
    }
    Some(out)
}

fn decode_epr_heap(v: &Value) -> Option<Vec<EprHeapEntry>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        let w = str_key(obj.get("w")?);
        let key = decode_epr_chain_key(obj.get("key")?)?;
        out.push(EprHeapEntry { w, key });
    }
    Some(out)
}

fn decode_cls_ticks(v: &Value) -> Option<Vec<ClsTick>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        out.push(ClsTick {
            ts: decode_f64(obj.get("ts")?),
            is_buy: obj.get("isBuy").map(decode_bool).unwrap_or(false),
            bnb_amount: obj.get("bnbAmount").map(decode_f64).unwrap_or(0.0),
            price_bnb: obj.get("priceBnb").map(decode_f64).unwrap_or(0.0),
            price_usd: obj.get("priceUsd").and_then(decode_opt_f64),
            block_number: obj.get("blockNumber").and_then(decode_opt_i64),
            price_reliable: obj
                .get("priceReliable")
                .map(decode_bool)
                .unwrap_or(false),
        });
    }
    Some(out)
}
