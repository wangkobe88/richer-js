//! Public input/output types for the M1-T4a richer-fa slice.

use std::fmt;

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{self, JsValue};
use serde_json::Value;

use crate::util::{
    js_or_zero, value_is_nullish, value_strict_number_opt, value_string_opt, value_to_opt_f64,
    value_to_opt_i64,
};

/// Unified millisecond timestamp type (JS number); never truncate to integers.
pub type TimeMs = f64;

/// T4a 38 factor keys (spec §1.1, insertion order = spec table order).
pub const T4A_KEYS: [&str; 38] = [
    "platform",
    "age",
    "tokenAgeSec",
    "sinceFirstTradeSec",
    "currentPrice",
    "currentPriceBnb",
    "firstPrice",
    "firstPriceBnb",
    "highestPrice",
    "highestPriceTimestamp",
    "drawdownFromHighest",
    "earlyReturn",
    "riseSpeed",
    "collectionPrice",
    "launchPrice",
    "marketCap",
    "fdv",
    "txVolumeU24h",
    "tvl",
    "tradeCount",
    "buyCount",
    "sellCount",
    "uniqueTraderCount",
    "buyVolumeBnb",
    "buyWallets",
    "lifetimeBuyVolumeBnb",
    "lifetimeTradeVolumeBnb",
    "freshWalletHoldPct",
    "holders",
    "holdersExDust",
    "holdersExSybil",
    "graduationProgress",
    "tweetAuthorType",
    "dataCollectionRound",
    "buyCountRatioPct",
    "washWalletCount",
    "sinceLaunchTrades",
    "tradesPerSecSinceLaunch",
];

/// M1-T4b 82 factor keys (spec §1.1, fixed order).
pub const T4B_KEYS: [&str; 82] = [
    "actAvgTradeBnb",
    "actBuyBnb",
    "actBuyers",
    "actNetBnb",
    "actNewTraders",
    "actNewTradersRatio",
    "actSellBnb",
    "actSellers",
    "actTotalBnb",
    "actTotalBnb15s",
    "actTotalBnb300s",
    "actTotalBnb30s",
    "actTotalBnb60Ex15",
    "actTotalBnb60Ex15Buy",
    "actTotalBnb60s",
    "actTotalBnb90Ex60",
    "actTotalBnb90Ex60Buy",
    "actTotalBnb90s",
    "actTraders",
    "actTradersPerBnb",
    "actTrades",
    "actTradesPerSec",
    "actTradesPerSec30s",
    "anchor15sMaxBuyBnb",
    "anchorTickIsBuy",
    "buyTickBnb",
    "tailBuyBnb4s",
    "tailBuyBnb6s",
    "splitBuyBnb90",
    "splitBuySharePct90",
    "splitBuyWallets90",
    "quietExitBigBuyers",
    "quietExitEndWithSell",
    "quietExitLatchHoldPct",
    "quietExitOthersBuyBnb",
    "quietExitTailBuyBnbEx",
    "quietExitVsLaunchPct",
    "quietSpanMs",
    "quietSurgeBuyBnb",
    "quietSurgeSec",
    "quietSurgeSellBnb",
    "burstStallMs",
    "burstWaveBuyBnb",
    "burstWaveBuyN",
    "burstWaveSec",
    "burstWaveSellBnb",
    "idleSecSinceLastSubstantialTick",
    "idleSecSinceLastTick",
    "maxTickGapAfter20TradesSec",
    "maxTickGapSec",
    "prevTickGapBlocks",
    "prevTickGapSec",
    "secSinceLastLongTickGap",
    "tradedBlkWin30s",
    "tradedBlkWin60s",
    "buyCount60s",
    "tinyBuySharePct60s",
    "crowdWallets30s",
    "tradesNetBuyRatioLongWin",
    "tradesNetBuyRatioShortWin",
    "tradesNetBuyShortWinBnb",
    "blkNetBuyRatioPct",
    "tradesRouterPct",
    "gmgnRouterBuySharePct",
    "maxBlockDropPct",
    "maxBlockRisePct",
    "recentMaxBlockRisePct",
    "recentBlockDropPct",
    "max5sRisePct",
    "max10sDropPct",
    "chg3Pct",
    "chg5Pct",
    "chg10Pct",
    "chg30Pct",
    "chg60Pct",
    "chg300Pct",
    "priceMa60SlopePct",
    "reboundFromLow5sPct",
    "crashSpeedPctPerSec",
    "risePct5m",
    "riseVel5m",
    "priceBackToAlmostLaunch",
];

/// M1-T4c 80 factor keys (spec §1.1, fixed order).
pub const T4C_KEYS: [&str; 80] = [
    "athVsFloorPct",
    "athVsLaunchPct",
    "currentVsFloorPct",
    "currentVsLaunchPct",
    "launchConstVsPct",
    "launchMinVsFloorPct",
    "minVsFirstPricePct",
    "mcapFromPeakPct",
    "launchMaxPullbackPct",
    "launchPullbackN",
    "minMcap180s",
    "minMcap300s",
    "minCurVs180sPct",
    "minCurVs300sPct",
    "relTrades180s",
    "relTrades60s",
    "priceVsMean180Pct",
    "trendCV",
    "trendConsecutiveDowns",
    "trendDataPoints",
    "trendDrawdownFromWindowHigh",
    "trendMedianUp",
    "trendPriceUp",
    "trendRecentDownCount",
    "trendRecentDownRatio",
    "trendRiseRatio",
    "trendSlope",
    "trendStrengthScore",
    "trendTotalReturn",
    "holderTrendCV",
    "holderTrendConsecutiveDecreases",
    "holderTrendDataPoints",
    "holderTrendDataPointsExSniper",
    "holderTrendGrowthRatio",
    "holderTrendHolderCountUp",
    "holderTrendMedianUp",
    "holderTrendRecent4RiseCount",
    "holderTrendRecentDecreaseCount",
    "holderTrendRecentDecreaseRatio",
    "holderTrendRiseRatio",
    "holderTrendSlope",
    "holderTrendSlopeExSniper",
    "holderTrendStrengthScore",
    "holderFastDrawdownAbs",
    "holderFastDrawdownDropBlocks",
    "holderFastDrawdownHit",
    "holderFastDrawdownReboundJump",
    "holderFastDrawdownRecoveryBlocks",
    "holderFastDrawdownRecoveryMs",
    "holderRecent4BlockNetChange",
    "rsi14Sec",
    "rsi9Bar5mRt",
    "riseConcentrationEndPct",
    "riseConcentrationPct",
    "riseLegAmplPct",
    "riseLegSec",
    "riseLegStartVsFirstPct",
    "riseLegTailJumpSharePct",
    "surgeStartSec",
    "swingDirSwitchN",
    "tradedBlkConcPct",
    "fallLegDepthPct",
    "fallLegDepthPctAfterEntry",
    "fallLegDepthPctFlex",
    "fallLegDepthPctFlexAfterEntry",
    "fallLegMaxDrop3sPct",
    "fallLegSec",
    "fallLegSecAfterEntry",
    "fallLegSecFlex",
    "fallLegSecFlexAfterEntry",
    "legGapRatioPct",
    "legMaxGapSec",
    "legPostGapBuyBnb",
    "legPreGapBuyBnb",
    "legPrePostBuyRatioPct",
    "tradedBlkChg10Pct",
    "tradedBlkChg20Pct",
    "tradedBlkChg5Pct",
    "tradedBlkCount",
    "minMaxBlockSpan",
];

/// M1-T4d 75 factor keys (spec §1.1, fixed order).
pub const T4D_KEYS: [&str; 75] = [
    "top1HolderCircPct",
    "top1HolderSupplyPct",
    "top2HolderCircPct",
    "top2HolderSupplyPct",
    "top3HolderShare",
    "top5HolderShare",
    "maxBlockBuyCircPct",
    "maxBlockBuyWallets",
    "postSweepMedBlockBuyBnb",
    "bigHolderPresent",
    "bigHolderShare",
    "bigHolderTotal",
    "counterpartyOverlapRate",
    "counterpartyOverlapVolume",
    "sniperHolderShare",
    "smartBotCount",
    "gmgnUserPct",
    "gmgnProfiledBuyerPct",
    "maxCopyWalletHolderCircPct",
    "famousBuySharePct",
    "famousCopyWalletCircPct",
    "famousCopyWalletSupplyPct",
    "famousEarlyBuySharePct",
    "famousFollowSlotMaxWallets",
    "famousHoldSharePct",
    "famousLifetimeBuyBnb",
    "famousLifetimeBuyN",
    "famousParticipantWallets",
    "famousSellPendingSec",
    "sinceLastFamousAnyBuySec",
    "sinceLastFamousBigBuySec",
    "recentFamousSellBnb",
    "famousHolderBuyBnb",
    "famousHolderBuyN",
    "famousHolderHoldSharePct",
    "famousHolderSinceBuySec",
    "famousPartialBuyBnb",
    "famousPartialBuyN",
    "famousPartialHoldSharePct",
    "famousPartialSinceBuySec",
    "famousScalperBuyBnb",
    "famousScalperBuyN",
    "famousScalperHoldSharePct",
    "famousScalperSinceBuySec",
    "famousSwingBuyBnb",
    "famousSwingBuyN",
    "famousSwingHoldSharePct",
    "famousSwingSinceBuySec",
    "smartBigPosRemainPct",
    "smartBigPosWallets",
    "smartCopyWalletCircPct",
    "smartLifetimeBuyN",
    "sinceLastSmartAnyBuySec",
    "sinceLastSmartBigBuySec",
    "recentSmartSellBnb",
    "notoriousWalletCircPct",
    "notoriousWalletSupplyPct",
    "cheatCrewBuyBnb",
    "cheatCrewWallets",
    "sybilClusterHolderCircPct",
    "buyVolumeBnbExSybil",
    "devHoldSupplyPct",
    "devSelfBuySupplyPct",
    "dumpingBuyerLastSellSec",
    "dumpingBuyerMaxBuyBnb",
    "firstBigBuyerHoldPct",
    "machineNetBuy180",
    "smartInflowReady",
    "gmgnEntryChecked",
    "gmgnEntryPresent",
    "gmgnEntryRenownedWallets",
    "gmgnEntrySmartWallets",
    "gmgnEntryWhaleWallets",
    "bigBuyersCount",
    "bigBuyersHeldDust",
];

pub const SWEEP_BLOCK_FACTOR_KEYS: [&str; 2] =
    ["maxBlockBuyWallets", "postSweepMedBlockBuyBnb"];

pub const BIG_HOLDER_FACTOR_KEYS: [&str; 3] =
    ["bigHolderPresent", "bigHolderTotal", "bigHolderShare"];

pub const COUNTERPARTY_FACTOR_KEYS: [&str; 2] =
    ["counterpartyOverlapRate", "counterpartyOverlapVolume"];

pub const FAMOUS_GROUP_FACTOR_KEYS: [&str; 16] = [
    "famousScalperBuyN",
    "famousScalperBuyBnb",
    "famousScalperHoldSharePct",
    "famousScalperSinceBuySec",
    "famousSwingBuyN",
    "famousSwingBuyBnb",
    "famousSwingHoldSharePct",
    "famousSwingSinceBuySec",
    "famousHolderBuyN",
    "famousHolderBuyBnb",
    "famousHolderHoldSharePct",
    "famousHolderSinceBuySec",
    "famousPartialBuyN",
    "famousPartialBuyBnb",
    "famousPartialHoldSharePct",
    "famousPartialSinceBuySec",
];

pub const SYBIL_FACTOR_KEYS: [&str; 3] = [
    "sybilClusterHolderCircPct",
    "holdersExSybil",
    "buyVolumeBnbExSybil",
];

pub const BUNDLE_CLUSTER_FACTOR_KEYS: [&str; 12] = [
    "bundleClusterSize",
    "bundleClusterSharePct",
    "bundleClusterAmountRatio",
    "bundleClusterEvenGap",
    "bundleClusterSameTrader",
    "maxBlockBuyCircPct",
    "bundleClusterHoldCircPct",
    "top2BundleClusterHoldCircPct",
    "top3BundleClusterHoldCircPct",
    "evenClusterHoldCircPct",
    "evenClusterWallets",
    "evenClusterGroups",
];

pub const CIRC_DEN_FACTOR_KEYS: [&str; 38] = [
    "top1HolderCircPct",
    "top2HolderCircPct",
    "maxCopyWalletHolderCircPct",
    "notoriousWalletCircPct",
    "notoriousWalletSupplyPct",
    "famousCopyWalletCircPct",
    "famousCopyWalletSupplyPct",
    "famousHoldSharePct",
    "smartCopyWalletCircPct",
    "sybilClusterHolderCircPct",
    "bundleClusterSize",
    "bundleClusterSharePct",
    "bundleClusterAmountRatio",
    "bundleClusterEvenGap",
    "bundleClusterSameTrader",
    "maxBlockBuyCircPct",
    "bundleClusterHoldCircPct",
    "top2BundleClusterHoldCircPct",
    "top3BundleClusterHoldCircPct",
    "evenClusterHoldCircPct",
    "evenClusterWallets",
    "evenClusterGroups",
    "famousScalperBuyN",
    "famousScalperBuyBnb",
    "famousScalperHoldSharePct",
    "famousScalperSinceBuySec",
    "famousSwingBuyN",
    "famousSwingBuyBnb",
    "famousSwingHoldSharePct",
    "famousSwingSinceBuySec",
    "famousHolderBuyN",
    "famousHolderBuyBnb",
    "famousHolderHoldSharePct",
    "famousHolderSinceBuySec",
    "famousPartialBuyN",
    "famousPartialBuyBnb",
    "famousPartialHoldSharePct",
    "famousPartialSinceBuySec",
];

/// T4d keys in JS `_SUBSET_FAST_KEY_LIST` (23 keys; T4i subset face).
pub const SUBSET_FAST_T4D_KEYS: [&str; 23] = [
    "top1HolderSupplyPct",
    "top2HolderCircPct",
    "maxBlockBuyCircPct",
    "maxBlockBuyWallets",
    "postSweepMedBlockBuyBnb",
    "famousBuySharePct",
    "famousCopyWalletCircPct",
    "famousEarlyBuySharePct",
    "famousFollowSlotMaxWallets",
    "famousHoldSharePct",
    "famousLifetimeBuyBnb",
    "famousLifetimeBuyN",
    "famousParticipantWallets",
    "sinceLastFamousBigBuySec",
    "recentFamousSellBnb",
    "smartLifetimeBuyN",
    "notoriousWalletCircPct",
    "notoriousWalletSupplyPct",
    "cheatCrewBuyBnb",
    "devHoldSupplyPct",
    "devSelfBuySupplyPct",
    "bigBuyersCount",
    "bigBuyersHeldDust",
];

/// M1-T4e 81 factor keys (spec §1.1, slice order).
pub const T4E_KEYS: [&str; 81] = [
    "launchBigBuyBnb",
    "launchBundleClusterSharePct",
    "launchBundleClusterSize",
    "launchBundleWaveMaxBnb",
    "launchBundleWaveMaxWalletBnb",
    "launchBundleWaveMinWallets",
    "launchBuyBundleDominancePct",
    "launchBuyBundleWaves",
    "launchEqualClusterBnb",
    "launchEqualClusterWallets",
    "launchFirstBlockWallets",
    "launchFirstSecondBuyBnb",
    "launchFirstWaveWallets",
    "launchPostFirstSecondMaxWalletBuyBnb",
    "launchSellBundleClusterSize",
    "bundle2WalletBnbSharePct",
    "bundle2WalletBnbShareWin32Pct",
    "bundle2WalletBnbShareWinPct",
    "bundle4WalletBuyerSharePct",
    "bundle4WalletPerWalletMedianBnb",
    "bundleBlockDensityPct",
    "bundleClusterAmountRatio",
    "bundleClusterEvenGap",
    "bundleClusterHoldCircPct",
    "bundleClusterSameTrader",
    "bundleClusterSharePct",
    "bundleClusterSize",
    "maxBlockBuyBnb",
    "top2BlockBuyBnb",
    "evenClusterGroups",
    "evenClusterHoldCircPct",
    "evenClusterWallets",
    "top2BundleClusterHoldCircPct",
    "top3BundleClusterHoldCircPct",
    "firstBlockBuyAmountSharePct",
    "firstBlockBuyMaxWalletBnb",
    "firstBlockBuyShare",
    "firstBlockBuySupplyPct",
    "firstBlockBuyTotalBnb",
    "firstBlockRiseFromLaunchPct",
    "microBundleBlockCount",
    "microBundleBlockStreak",
    "smallBundle5WalletBuyerSharePct",
    "maxSingleBuyTickBnb",
    "singleSellerBlockSellBnb",
    "sbEqBnbPairCount",
    "sbEqBnbPairSellSharePct",
    "exactRoundTripSellSharePct",
    "exactRoundTripWalletSharePct",
    "crossWalletExactSellCount",
    "entryBundleBuyClusters",
    "entryBundlePairGapSec",
    "buyAmountCoreCount",
    "buyAmountCoreRatio",
    "bundledAvgTradeBnb300",
    "bundledEffBuyers300",
    "buyVolumeBnbSinceFirstBigBuy05",
    "buyVolumeBnbSinceFirstBigBuy08",
    "tokenAgeSecSinceFirstBigBuy05",
    "tokenAgeSecSinceFirstBigBuy08",
    "tradedBlkCountSinceFirstBigBuy05",
    "tradedBlkCountSinceFirstBigBuy08",
    "tradesPerSecSinceFirstBigBuy05",
    "tradesPerSecSinceFirstBigBuy08",
    "minMaxBlockSpanSinceFirstBigBuy05",
    "minMaxBlockSpanSinceFirstBigBuy08",
    "launchToFirstBigBuy05Sec",
    "launchToFirstBigBuy08Sec",
    "curBlockBuyBnb",
    "curBlockChgPct",
    "curBlockSellBundleDump",
    "curBlockSellSharePct",
    "curBlockTotalBnb",
    "peakMcapBnb",
    "prevBlockChgPct",
    "prevBlockSellSharePct",
    "sellStreakBlocks",
    "blockGapLe1Pct16",
    "blockGapLe1Pct64",
    "blockLiquidityCv",
    "blockLiquidityMedBnb",
];

/// M1-T4f 36 factor keys (spec §1.1, fixed order).
pub const T4F_KEYS: [&str; 36] = [
    "buyPrice",
    "buyPriceBnb",
    "buySignalAt",
    "buyExecutedAt",
    "buyExecutedPriceBnb",
    "holdDuration",
    "realHoldDuration",
    "profitPercent",
    "highestPriceSinceLastBuy",
    "drawdownFromHighestSinceLastBuy",
    "peakMarketCapSinceLastBuy",
    "entryMarketCap",
    "highestHolderCountSinceLastBuy",
    "holderDrawdownFromHighestSinceLastBuy",
    "peakProfitPct",
    "secSincePeak",
    "mcapPeakBnb",
    "secSinceMcapPeak",
    "mcapRiseHalfSec",
    "tokenAgeAtMcap40Sec",
    "sinceEntryEqualBundleWallets",
    "sinceEntryFamousLaunchZoneBuyBnb",
    "sinceEntryFamousLaunchZoneNetBnb",
    "sinceEntryFamousLaunchZoneSellBnb",
    "sinceEntryFamousNearLaunchBuyBnb",
    "sinceEntryFamousNearLaunchBuys",
    "secSinceEntrySmallSellBundle",
    "entrySmallSellBundleWallets",
    "entryActTotalBnb30s",
    "entryWeakZhuangShape",
    "entryPremiseFailed",
    "boughtByPointType",
    "lastExitKind",
    "secSinceLastExit",
    "lastExitWeakZhuang",
    "rebought",
];

/// sha256(sorted(T4F_KEYS).join("\n")) (spec §0.1).
pub const T4F_KEY_HASH: &str = "212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7";

/// M1-T4g 31 factor keys (spec §1.1, fixed order).
pub const T4G_KEYS: [&str; 31] = [
    "dipActive",
    "dipPreHighMcap",
    "dipReboundPct",
    "dipTriggerDropPct",
    "shakeoutReclaim",
    "mmShapeBrokenSec",
    "mmShapeBrokenStrictSec",
    "secSinceOrganicShape",
    "postPeakBuyBnb",
    "postPeakLiqPct",
    "postPeakLowAgeSec",
    "postPeakSmallBuyShareBnbPct",
    "postPeakSmallBuyShareCntPct",
    "reboundFromPostPeakLowPct",
    "maxDrawdownFromPeakPct",
    "upLegNetBnb",
    "waveBuyerStillLongPct",
    "marketActiveBuyers10m",
    "marketActiveSellers10m",
    "marketActiveWallets10m",
    "marketAvgTradeBnb10m",
    "marketBnbPerWallet10m",
    "marketBuyBnb10m",
    "marketDeathRate30m",
    "marketFlowBsRatio10m",
    "marketNewbornCount1h",
    "marketRocketRate30m",
    "marketSellBnb10m",
    "marketTotalBnb10m",
    "marketTradeCount10m",
    "marketYoungMeanRet30m",
];

/// sha256(sorted(T4G_KEYS).join("\n")) (spec §0.1).
pub const T4G_KEY_HASH: &str = "90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf";

/// M1-T4h 67 factor keys (spec §1.2 fixed numbering; injection projections).
/// Cross-slice keys excluded per Lead ruling: `gmgnEntry*` 5 keys belong to
/// T4d; `priceBackToAlmostLaunch` belongs to T4b.
pub const T4H_KEYS: [&str; 67] = [
    "cheatAbnormalBehaviorRatio",
    "cheatActivityLevel",
    "cheatAmountTiering",
    "cheatAnchorBuySellRatio",
    "cheatBlocked",
    "cheatBundledDominance",
    "cheatBurstMaxGapSec",
    "cheatBurstSpikeConcentration",
    "cheatBurstWaveBuyBnb",
    "cheatBurstWaveWallets",
    "cheatBuyerWalletCount",
    "cheatClusterHoldSupplyPct",
    "cheatCoordinatedSellBack",
    "cheatCreatorFrontRun",
    "cheatCreatorPeakHoldSupplyPct",
    "cheatEqualAmountSplit",
    "cheatEqualBandHoldCircPct",
    "cheatEqualBandHoldPct",
    "cheatExactEqualBlockBuyPct",
    "cheatGrade",
    "cheatHoldingsBalance",
    "cheatInsiderSellBuyPct",
    "cheatInsiderSellPct",
    "cheatInsiderSellWallets",
    "cheatInsiderSupplyCodeLevel",
    "cheatInsiderSupplySell",
    "cheatMaxBlockBuyCount",
    "cheatMaxBlockBuyPct",
    "cheatMaxBlockPreGapSec",
    "cheatNoBuySellPct",
    "cheatNoBuySellVolumePctExCreator",
    "cheatNoBuySellWalletsExCreator",
    "cheatRouterEntryBuyPct",
    "cheatSameAmountWalletPct",
    "cheatSameBlockBuyWave",
    "cheatSameBlockHoldCircPct",
    "cheatSameBlockHoldPct",
    "cheatSellDispersion",
    "cheatSlowGrindPump",
    "cheatSpikeBuyPctInBurst",
    "cheatSpikeHoldPctAll",
    "cheatStallBurstWave",
    "cheatStrongBackerPressure",
    "cheatStrongbackerLike",
    "cheatT1PlusClusterSupplyPct",
    "cheatTop1HoldCircPct",
    "cheatTop1HoldSupplyPct",
    "cheatTop1Top2FirstBuyGapSec",
    "cheatTop1Top2HoldSupplyPct",
    "cheatTop2HoldSupplyPct",
    "cheatUnhealthyGrades",
    "cheatWashPair",
    "cheatWashPairBuyPct",
    "cheatWashPairCodeLevel",
    "cheatWashPairCount",
    "cheatWashPairSellPct",
    "preCheatResult",
    "bpHolderConcentration",
    "factorPreBuyBlocked",
    "factorPreBuyReason",
    "narrativeCategory",
    "narrativeRating",
    "narrativeRetryDue",
    "narrativeRounds",
    "narrativeSuperIp",
    "narrativeSuperIpSlogan",
    "issuerAccountState",
];

/// sha256(sorted(T4H_KEYS).join("\n")) (spec §0.1).
pub const T4H_KEY_HASH: &str = "8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00";

/// T4g keys present in the JS `_SUBSET_FAST_KEY_LIST` (25 keys; T4i subset face).
pub const SUBSET_FAST_T4G_KEYS: [&str; 25] = [
    "dipActive",
    "dipPreHighMcap",
    "dipReboundPct",
    "dipTriggerDropPct",
    "shakeoutReclaim",
    "postPeakLowAgeSec",
    "reboundFromPostPeakLowPct",
    "maxDrawdownFromPeakPct",
    "upLegNetBnb",
    "waveBuyerStillLongPct",
    "marketActiveBuyers10m",
    "marketActiveSellers10m",
    "marketActiveWallets10m",
    "marketAvgTradeBnb10m",
    "marketBnbPerWallet10m",
    "marketBuyBnb10m",
    "marketDeathRate30m",
    "marketFlowBsRatio10m",
    "marketNewbornCount1h",
    "marketRocketRate30m",
    "marketSellBnb10m",
    "marketTotalBnb10m",
    "marketTradeCount10m",
    "marketYoungMeanRet30m",
    "secSinceOrganicShape",
];

/// T4f keys present in JS `_SUBSET_FAST_KEY_LIST` (7 latch keys; T4i owns the
/// full fast-list maintenance, the subset projection path uses this for the
/// T4f surface so `build_trigger_factor_map` matches JS).
pub const SUBSET_FAST_T4F_KEYS: [&str; 7] = [
    "boughtByPointType",
    "entryActTotalBnb30s",
    "entryWeakZhuangShape",
    "lastExitKind",
    "lastExitWeakZhuang",
    "rebought",
    "secSinceLastExit",
];

pub const LAUNCH_BUNDLE_FACTOR_KEYS: [&str; 15] = [
    "launchBundleClusterSize",
    "launchBundleClusterSharePct",
    "launchEqualClusterWallets",
    "launchEqualClusterBnb",
    "launchFirstBlockWallets",
    "launchFirstWaveWallets",
    "launchBigBuyBnb",
    "launchSellBundleClusterSize",
    "launchBuyBundleWaves",
    "launchBuyBundleDominancePct",
    "launchBundleWaveMinWallets",
    "launchBundleWaveMaxBnb",
    "launchBundleWaveMaxWalletBnb",
    "launchFirstSecondBuyBnb",
    "launchPostFirstSecondMaxWalletBuyBnb",
];

pub const BUNDLED_AVG_FACTOR_KEYS: [&str; 2] = ["bundledAvgTradeBnb300", "bundledEffBuyers300"];

pub const CUR_BLOCK_FACTOR_KEYS: [&str; 5] = [
    "curBlockChgPct",
    "curBlockTotalBnb",
    "curBlockSellSharePct",
    "curBlockSellBundleDump",
    "curBlockBuyBnb",
];

pub const SELLPOINT_BLOCK_EXTRA_KEYS: [&str; 4] = [
    "peakMcapBnb",
    "prevBlockSellSharePct",
    "prevBlockChgPct",
    "sellStreakBlocks",
];

pub const FIRST_BIG_BUY_FACTOR_KEYS: [&str; 12] = [
    "tokenAgeSecSinceFirstBigBuy05",
    "tradedBlkCountSinceFirstBigBuy05",
    "tradesPerSecSinceFirstBigBuy05",
    "minMaxBlockSpanSinceFirstBigBuy05",
    "launchToFirstBigBuy05Sec",
    "buyVolumeBnbSinceFirstBigBuy05",
    "tokenAgeSecSinceFirstBigBuy08",
    "tradedBlkCountSinceFirstBigBuy08",
    "tradesPerSecSinceFirstBigBuy08",
    "minMaxBlockSpanSinceFirstBigBuy08",
    "launchToFirstBigBuy08Sec",
    "buyVolumeBnbSinceFirstBigBuy08",
];

/// T4e keys in JS `_SUBSET_FAST_KEY_LIST` (32 keys; T4i subset face).
pub const SUBSET_FAST_T4E_KEYS: [&str; 32] = [
    "blockGapLe1Pct16",
    "blockGapLe1Pct64",
    "blockLiquidityCv",
    "blockLiquidityMedBnb",
    "bundle2WalletBnbSharePct",
    "bundle2WalletBnbShareWin32Pct",
    "bundle2WalletBnbShareWinPct",
    "bundleBlockDensityPct",
    "curBlockBuyBnb",
    "curBlockChgPct",
    "curBlockSellBundleDump",
    "curBlockSellSharePct",
    "curBlockTotalBnb",
    "entryBundleBuyClusters",
    "entryBundlePairGapSec",
    "firstBlockBuyAmountSharePct",
    "firstBlockBuyShare",
    "firstBlockBuySupplyPct",
    "firstBlockRiseFromLaunchPct",
    "launchBundleClusterSharePct",
    "launchBundleClusterSize",
    "launchBuyBundleDominancePct",
    "launchBuyBundleWaves",
    "launchFirstBlockWallets",
    "launchFirstWaveWallets",
    "launchSellBundleClusterSize",
    "maxBlockBuyBnb",
    "peakMcapBnb",
    "prevBlockChgPct",
    "prevBlockSellSharePct",
    "sellStreakBlocks",
    "top2BlockBuyBnb",
];

/// JS `_TREND_FACTOR_KEYS` (12 keys; T4c trend group).
pub const T4C_TREND_FACTOR_KEYS: [&str; 12] = [
    "trendDataPoints",
    "trendTotalReturn",
    "trendRiseRatio",
    "trendCV",
    "trendRecentDownCount",
    "trendRecentDownRatio",
    "trendConsecutiveDowns",
    "trendDrawdownFromWindowHigh",
    "trendPriceUp",
    "trendMedianUp",
    "trendSlope",
    "trendStrengthScore",
];

/// JS `_HOLDER_TREND_FACTOR_KEYS` (14 keys).
pub const T4C_HOLDER_TREND_FACTOR_KEYS: [&str; 14] = [
    "holderTrendDataPoints",
    "holderTrendGrowthRatio",
    "holderTrendRiseRatio",
    "holderTrendCV",
    "holderTrendRecentDecreaseCount",
    "holderTrendRecentDecreaseRatio",
    "holderTrendConsecutiveDecreases",
    "holderTrendHolderCountUp",
    "holderTrendMedianUp",
    "holderTrendSlope",
    "holderTrendStrengthScore",
    "holderTrendDataPointsExSniper",
    "holderTrendSlopeExSniper",
    "holderTrendRecent4RiseCount",
];

/// JS `HOLDER_HISTORY_FACTOR_KEYS` (7 keys).
pub const T4C_HOLDER_HISTORY_FACTOR_KEYS: [&str; 7] = [
    "holderRecent4BlockNetChange",
    "holderFastDrawdownHit",
    "holderFastDrawdownAbs",
    "holderFastDrawdownDropBlocks",
    "holderFastDrawdownRecoveryBlocks",
    "holderFastDrawdownRecoveryMs",
    "holderFastDrawdownReboundJump",
];

/// JS `_FLEX_FALL_FACTOR_KEYS` (4 keys).
pub const T4C_FLEX_FALL_FACTOR_KEYS: [&str; 4] = [
    "fallLegSecFlex",
    "fallLegDepthPctFlex",
    "fallLegSecFlexAfterEntry",
    "fallLegDepthPctFlexAfterEntry",
];

/// JS `_TREND_COG_FACTOR_KEYS` (21 keys).
pub const T4C_TREND_COG_FACTOR_KEYS: [&str; 21] = [
    "riseLegSec",
    "surgeStartSec",
    "riseLegAmplPct",
    "riseConcentrationPct",
    "riseConcentrationEndPct",
    "launchPullbackN",
    "launchMaxPullbackPct",
    "riseLegStartVsFirstPct",
    "riseLegTailJumpSharePct",
    "swingDirSwitchN",
    "tradedBlkConcPct",
    "fallLegSec",
    "fallLegDepthPct",
    "fallLegSecAfterEntry",
    "fallLegDepthPctAfterEntry",
    "fallLegMaxDrop3sPct",
    "legMaxGapSec",
    "legGapRatioPct",
    "legPreGapBuyBnb",
    "legPostGapBuyBnb",
    "legPrePostBuyRatioPct",
];

/// JS `_WINDOW_FLOOR_FACTOR_KEYS` (7 keys).
pub const T4C_WINDOW_FLOOR_FACTOR_KEYS: [&str; 7] = [
    "minMcap180s",
    "minCurVs180sPct",
    "minMcap300s",
    "minCurVs300sPct",
    "relTrades180s",
    "relTrades60s",
    "priceVsMean180Pct",
];

/// JS `_RSI_FACTOR_KEYS` (2 keys).
pub const T4C_RSI_FACTOR_KEYS: [&str; 2] = ["rsi14Sec", "rsi9Bar5mRt"];

/// JS `_ACTIVITY_FACTOR_KEYS` (31 keys).
pub const ACTIVITY_FACTOR_KEYS: [&str; 31] = [
    "actBuyBnb",
    "actSellBnb",
    "actNetBnb",
    "actTotalBnb",
    "actTotalBnb15s",
    "actTotalBnb30s",
    "actTotalBnb60s",
    "actTotalBnb60Ex15",
    "actTotalBnb90s",
    "actTotalBnb90Ex60",
    "actTotalBnb60Ex15Buy",
    "actTotalBnb90Ex60Buy",
    "splitBuyBnb90",
    "splitBuyWallets90",
    "splitBuySharePct90",
    "actTotalBnb300s",
    "anchorTickIsBuy",
    "anchor15sMaxBuyBnb",
    "buyTickBnb",
    "actTrades",
    "actTraders",
    "actBuyers",
    "actSellers",
    "actNewTraders",
    "actTradersPerBnb",
    "actNewTradersRatio",
    "actAvgTradeBnb",
    "actTradesPerSec",
    "actTradesPerSec30s",
    "tailBuyBnb4s",
    "tailBuyBnb6s",
];

pub const TINY_BUY_CROWD_FACTOR_KEYS: [&str; 2] = ["buyCount60s", "tinyBuySharePct60s"];

pub const NET_BUY_WIN_FACTOR_KEYS: [&str; 3] = [
    "tradesNetBuyRatioShortWin",
    "tradesNetBuyShortWinBnb",
    "tradesNetBuyRatioLongWin",
];

pub const SCAN_RECENT_FACTOR_KEYS: [&str; 3] = [
    "crashSpeedPctPerSec",
    "risePct5m",
    "riseVel5m",
];

/// T4b keys in JS `_SUBSET_FAST_KEY_LIST` (36 keys; T4i face).
pub const SUBSET_FAST_T4B_KEYS: [&str; 36] = [
    "actTotalBnb",
    "actTotalBnb15s",
    "actTotalBnb300s",
    "actTotalBnb30s",
    "actTotalBnb60Ex15",
    "actTotalBnb60Ex15Buy",
    "actTotalBnb60s",
    "actTotalBnb90Ex60Buy",
    "actTotalBnb90s",
    "actTradesPerSec",
    "actTradesPerSec30s",
    "anchor15sMaxBuyBnb",
    "anchorTickIsBuy",
    "buyTickBnb",
    "quietExitBigBuyers",
    "quietExitEndWithSell",
    "quietExitLatchHoldPct",
    "quietExitOthersBuyBnb",
    "quietExitTailBuyBnbEx",
    "quietExitVsLaunchPct",
    "quietSpanMs",
    "quietSurgeBuyBnb",
    "quietSurgeSec",
    "quietSurgeSellBnb",
    "maxTickGapSec",
    "tradedBlkWin30s",
    "tradedBlkWin60s",
    "tradesRouterPct",
    "gmgnRouterBuySharePct",
    "maxBlockDropPct",
    "max5sRisePct",
    "max10sDropPct",
    "chg5Pct",
    "chg10Pct",
    "chg30Pct",
    "priceMa60SlopePct",
];

/// Explicit gradual trend/holderTrend keys always merged by `getFactorKeys`.
pub const GRADUAL_KEYS: [&str; 23] = [
    "trendTotalReturn",
    "trendRiseRatio",
    "trendCV",
    "trendRecentDownCount",
    "trendRecentDownRatio",
    "trendConsecutiveDowns",
    "trendDrawdownFromWindowHigh",
    "trendPriceUp",
    "trendMedianUp",
    "trendSlope",
    "trendStrengthScore",
    "holderTrendGrowthRatio",
    "holderTrendRiseRatio",
    "holderTrendCV",
    "holderTrendRecentDecreaseCount",
    "holderTrendRecentDecreaseRatio",
    "holderTrendConsecutiveDecreases",
    "holderTrendHolderCountUp",
    "holderTrendMedianUp",
    "holderTrendSlope",
    "holderTrendStrengthScore",
    "holderTrendSlopeExSniper",
    "holderTrendRecent4RiseCount",
];

/// JS error equivalent for `applyWalletTick` without state (`$jsThrow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FaError {
    WalletTickWithoutState { token: String },
    BundleBlockMissing { token: String, block: i64 },
    UnsupportedNeededKeys,
    UnknownStateField(String),
    /// JS `TypeError` equivalent (message verbatim from the JS throw).
    JsTypeError { message: String },
}

impl FaError {
    pub fn name(&self) -> &'static str {
        match self {
            FaError::JsTypeError { .. } => "TypeError",
            _ => "Error",
        }
    }

    pub fn message(&self) -> String {
        match self {
            FaError::WalletTickWithoutState { token } => format!(
                "[FA] applyWalletTick: token {} 无 state——价格段必须先行（processTick deferWallet）",
                token
            ),
            FaError::BundleBlockMissing { token, block } => format!(
                "[FA] 捆绑拉盘簇：钱包段先于价格段登记（token {} 块 {} 不在块表）——两阶段喂食契约被破坏",
                token, block
            ),
            FaError::UnsupportedNeededKeys => {
                "buildTriggerFactorMap(neededKeys != null) is implemented in M1-T4i".to_string()
            }
            FaError::UnknownStateField(f) => format!("unknown state field: {}", f),
            FaError::JsTypeError { message } => message.clone(),
        }
    }
}

impl fmt::Display for FaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for FaError {}

/// Tick input shape. Numeric fields that JS reads via `x || 0` are normalized
/// at construction (`price_bnb`, `bnb_amount`, `token_amount`); optional raw
/// fields keep missing/null as `None` and `NaN` as `Some(NaN)`.
#[derive(Debug, Clone, Default)]
pub struct FaTick {
    pub token_address: String,
    pub trade_type: Option<JsValue>,
    pub trader_address: Option<String>,
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub offers: Option<f64>,
    pub funds_bnb: Option<f64>,
    pub block_number: Option<i64>,
    pub timestamp: Option<TimeMs>,
    pub tx_hash: Option<String>,
    pub log_index: Option<i64>,
    pub platform: Option<String>,
    pub quote_token: Option<String>,
    pub price_outlier: Option<bool>,
    pub price_accepted: Option<bool>,
    /// T4e: `_roundTripNoteTick` post-fill rt wave event timestamp (finite number only).
    pub vt: Option<TimeMs>,
}

impl FaTick {
    pub fn from_json(v: &Value) -> Self {
        let get = |k: &str| v.get(k);
        let raw_or_zero = |k: &str| -> f64 {
            let x = value_to_opt_f64(get(k)).unwrap_or(0.0);
            js_or_zero(x)
        };
        FaTick {
            token_address: match get("token_address") {
                Some(Value::String(s)) => s.clone(),
                _ => String::new(),
            },
            trade_type: get("trade_type").map(jsnum::decode_value),
            trader_address: value_string_opt(get("trader_address")),
            sender_address: value_string_opt(get("sender_address")),
            price_bnb: raw_or_zero("price_bnb"),
            price_usd: value_to_opt_f64(get("price_usd")),
            bnb_amount: raw_or_zero("bnb_amount"),
            token_amount: raw_or_zero("token_amount"),
            offers: value_to_opt_f64(get("offers")),
            funds_bnb: value_to_opt_f64(get("funds_bnb")),
            block_number: value_to_opt_i64(get("block_number")),
            timestamp: value_to_opt_f64(get("timestamp")),
            tx_hash: value_string_opt(get("tx_hash")),
            log_index: value_to_opt_i64(get("log_index")),
            platform: value_string_opt(get("platform")),
            quote_token: value_string_opt(get("quote_token")),
            price_outlier: match get("price_outlier") {
                Some(Value::Bool(b)) => Some(*b),
                _ => None,
            },
            price_accepted: match get("price_accepted") {
                Some(Value::Bool(b)) => Some(*b),
                _ => None,
            },
            vt: value_strict_number_opt(get("vt")).filter(|x| x.is_finite()),
        }
    }

    /// JS `tick.price_usd || null` for the event payload.
    pub fn event_price_usd(&self) -> Option<f64> {
        self.price_usd.filter(|v| !v.is_nan() && *v != 0.0)
    }

    /// JS `tick.trade_type === 'buy'`.
    pub fn is_buy(&self) -> bool {
        matches!(&self.trade_type, Some(JsValue::Str(s)) if s == "buy")
    }

    /// JS `tick.tx_hash || null`.
    pub fn event_tx_hash(&self) -> Option<String> {
        self.tx_hash
            .as_ref()
            .filter(|s| !s.is_empty())
            .cloned()
    }
}

/// `registerToken` info payload (typed subset of spec §2.1).
#[derive(Debug, Clone, Default)]
pub struct TokenInfo {
    pub created_at_ms: Option<TimeMs>,
    pub total_supply: Option<f64>,
    pub name: Option<String>,
    pub symbol: Option<String>,
    pub creator_address: Option<String>,
    pub create_tx_hash: Option<String>,
    pub platform: Option<String>,
    pub launch_price_bnb: Option<f64>,
    pub graduation_threshold_bnb: Option<f64>,
}

impl TokenInfo {
    pub fn from_json(v: Option<&Value>) -> Self {
        let obj = match v {
            Some(Value::Object(m)) => Some(m),
            _ => None,
        };
        let get = |k: &str| obj.and_then(|m| m.get(k));
        TokenInfo {
            created_at_ms: value_to_opt_f64(get("createdAtMs")),
            total_supply: value_to_opt_f64(get("totalSupply")),
            name: value_string_opt(get("name")),
            symbol: value_string_opt(get("symbol")),
            creator_address: value_string_opt(get("creatorAddress")),
            create_tx_hash: value_string_opt(get("createTxHash")),
            platform: value_string_opt(get("platform")),
            launch_price_bnb: value_strict_number_opt(get("launchPriceBnb")),
            graduation_threshold_bnb: value_strict_number_opt(get("graduationThresholdBnb")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessOptions {
    pub emit_factors: bool,
    pub defer_wallet: bool,
}

impl Default for ProcessOptions {
    fn default() -> Self {
        Self::js_default()
    }
}

impl ProcessOptions {
    /// JS defaults: `emitFactors !== false` -> true, `deferWallet === true` -> false.
    pub fn js_default() -> Self {
        Self {
            emit_factors: true,
            defer_wallet: false,
        }
    }

    pub fn from_json(v: Option<&Value>) -> Self {
        let obj = match v {
            Some(Value::Object(m)) => Some(m),
            _ => None,
        };
        let emit_factors = !matches!(
            obj.and_then(|m| m.get("emitFactors")),
            Some(Value::Bool(false))
        );
        let defer_wallet = matches!(
            obj.and_then(|m| m.get("deferWallet")),
            Some(Value::Bool(true))
        );
        Self {
            emit_factors,
            defer_wallet,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum FactorValue {
    Number(f64),
    Bool(bool),
    Str(&'static str),
    StrOwned(String),
    Null,
    /// JS `undefined` value (e.g. gmgnEntry snapshot missing field); encoded
    /// as `{"$jsUndefined":true}` and distinct from `Null`.
    Undefined,
}

impl FactorValue {
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            FactorValue::Number(x) => Some(*x),
            _ => None,
        }
    }

    pub fn is_null(&self) -> bool {
        matches!(self, FactorValue::Null)
    }

    pub fn is_undefined(&self) -> bool {
        matches!(self, FactorValue::Undefined)
    }

    /// Encode for fixture parity output (same rules as `FactorMap::to_json`).
    pub fn to_json(&self) -> Value {
        match self {
            FactorValue::Number(x) => jsnum::encode_number(*x),
            FactorValue::Bool(b) => Value::Bool(*b),
            FactorValue::Str(s) => Value::String((*s).to_string()),
            FactorValue::StrOwned(s) => Value::String(s.clone()),
            FactorValue::Null => Value::Null,
            FactorValue::Undefined => jsnum::encode_value(&JsValue::Undefined),
        }
    }
}

/// Static-borrowed factor key (`Cow` so dynamic keys remain possible without
/// forcing an allocation for every literal key on the hot path).
pub type FactorKey = std::borrow::Cow<'static, str>;
pub type FactorFields = IndexMap<FactorKey, FactorValue, crate::util::FnvBuildHasher>;

/// Ordered factor map: insertion order mirrors JS object emission order.
#[derive(Debug, Clone, Default)]
pub struct FactorMap {
    pub fields: FactorFields,
}

impl FactorMap {
    pub fn new() -> Self {
        Self {
            fields: IndexMap::with_hasher(Default::default()),
        }
    }

    pub fn with_capacity(cap: usize) -> Self {
        Self {
            fields: IndexMap::with_capacity_and_hasher(cap, Default::default()),
        }
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.fields.contains_key(key)
    }

    pub fn insert_number(&mut self, key: &'static str, value: f64) {
        self.fields.insert(FactorKey::Borrowed(key), FactorValue::Number(value));
    }

    pub fn insert_bool(&mut self, key: &'static str, value: bool) {
        self.fields.insert(FactorKey::Borrowed(key), FactorValue::Bool(value));
    }

    pub fn insert_null(&mut self, key: &'static str) {
        self.fields.insert(FactorKey::Borrowed(key), FactorValue::Null);
    }

    pub fn insert_undefined(&mut self, key: &'static str) {
        self.fields
            .insert(FactorKey::Borrowed(key), FactorValue::Undefined);
    }

    pub fn insert_str(&mut self, key: &'static str, value: &'static str) {
        self.fields
            .insert(FactorKey::Borrowed(key), FactorValue::Str(value));
    }

    pub fn insert_string(&mut self, key: &'static str, value: String) {
        self.fields
            .insert(FactorKey::Borrowed(key), FactorValue::StrOwned(value));
    }

    pub fn get(&self, key: &str) -> Option<&FactorValue> {
        self.fields.get(key)
    }

    pub fn keys(&self) -> impl Iterator<Item = &FactorKey> {
        self.fields.keys()
    }

    pub fn len(&self) -> usize {
        self.fields.len()
    }

    pub fn is_empty(&self) -> bool {
        self.fields.is_empty()
    }

    /// Encode for fixture parity output.
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        for (k, v) in &self.fields {
            let enc = match v {
                FactorValue::Number(x) => jsnum::encode_number(*x),
                FactorValue::Bool(b) => Value::Bool(*b),
                FactorValue::Str(s) => Value::String((*s).to_string()),
                FactorValue::StrOwned(s) => Value::String(s.clone()),
                FactorValue::Null => Value::Null,
                FactorValue::Undefined => jsnum::encode_value(&JsValue::Undefined),
            };
            out.insert(k.as_ref().to_string(), enc);
        }
        Value::Object(out)
    }
}

/// `processTick` return value.
#[derive(Debug, Clone)]
pub struct ProcessResult {
    pub factors: Option<FactorMap>,
    pub price_accepted: bool,
    pub price_outlier: bool,
}

/// Tick payload of a `factorsUpdated` event.
#[derive(Debug, Clone)]
pub struct EventTick {
    pub token_address: String,
    pub trade_type: Option<JsValue>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub block_number: Option<i64>,
    pub timestamp: TimeMs,
    pub tx_hash: Option<String>,
    pub log_index: Option<i64>,
}

impl EventTick {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "token_address".to_string(),
            Value::String(self.token_address.clone()),
        );
        m.insert(
            "trade_type".to_string(),
            match &self.trade_type {
                Some(v) => jsnum::encode_value(v),
                None => jsnum::encode_value(&JsValue::Undefined),
            },
        );
        m.insert("price_bnb".to_string(), jsnum::encode_number(self.price_bnb));
        m.insert(
            "price_usd".to_string(),
            match self.price_usd {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        m.insert(
            "block_number".to_string(),
            match self.block_number {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        m.insert(
            "timestamp".to_string(),
            jsnum::encode_number(self.timestamp),
        );
        m.insert(
            "tx_hash".to_string(),
            match &self.tx_hash {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            },
        );
        m.insert(
            "log_index".to_string(),
            match self.log_index {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct FactorsUpdatedEvent {
    pub token_address: String,
    pub factors: FactorMap,
    pub tick: EventTick,
}

/// Tick entry stored in `state._launchFitTicks` and passed to `_fitFlapP0`.
/// Each field keeps its original JS value (missing -> undefined, null -> null,
/// numbers/strings as-is) so fingerprint stringification and fit coercion match
/// JS `t.trade_type + ',' + t.bnb_amount + ...`.
#[derive(Debug, Clone)]
pub struct FlapFitTick {
    pub trade_type: JsValue,
    pub bnb_amount: JsValue,
    pub token_amount: JsValue,
    pub price_bnb: JsValue,
    /// Original encoded JSON object for patch/snapshot round-trips (keeps
    /// missing own keys distinct from explicit `$jsUndefined`).
    pub(crate) raw_json: Option<Value>,
}

impl FlapFitTick {
    pub fn from_json(v: &Value) -> Self {
        let get = |k: &str| match v.get(k) {
            Some(val) => jsnum::decode_value(val),
            None => JsValue::Undefined,
        };
        Self {
            trade_type: get("trade_type"),
            bnb_amount: get("bnb_amount"),
            token_amount: get("token_amount"),
            price_bnb: get("price_bnb"),
            raw_json: Some(v.clone()),
        }
    }

    /// Convenience constructor for processTick-produced ticks.
    pub fn new(
        trade_type: Option<&str>,
        bnb_amount: f64,
        token_amount: f64,
        price_bnb: f64,
    ) -> Self {
        Self {
            trade_type: match trade_type {
                Some(s) => JsValue::Str(s.to_string()),
                None => JsValue::Undefined,
            },
            bnb_amount: JsValue::Number(bnb_amount),
            token_amount: JsValue::Number(token_amount),
            price_bnb: JsValue::Number(price_bnb),
            raw_json: None,
        }
    }

    /// Constructor preserving arbitrary JS values (used by processTick where
    /// `tick.trade_type` may be null/missing/string/other).
    pub fn from_js_values(
        trade_type: JsValue,
        bnb_amount: f64,
        token_amount: f64,
        price_bnb: f64,
    ) -> Self {
        Self {
            trade_type,
            bnb_amount: JsValue::Number(bnb_amount),
            token_amount: JsValue::Number(token_amount),
            price_bnb: JsValue::Number(price_bnb),
            raw_json: None,
        }
    }

    pub fn is_buy(&self) -> bool {
        matches!(&self.trade_type, JsValue::Str(s) if s == "buy")
    }

    pub fn to_js_value(&self) -> JsValue {
        JsValue::Object(vec![
            ("trade_type".to_string(), self.trade_type.clone()),
            ("bnb_amount".to_string(), self.bnb_amount.clone()),
            ("token_amount".to_string(), self.token_amount.clone()),
            ("price_bnb".to_string(), self.price_bnb.clone()),
        ])
    }

    /// Fixture-encoded object for state snapshots: raw patch roundtrip when
    /// available, otherwise encode the four JS fields.
    pub fn to_json_encoded(&self) -> Value {
        if let Some(raw) = &self.raw_json {
            return raw.clone();
        }
        let mut m = serde_json::Map::new();
        m.insert(
            "trade_type".to_string(),
            jsnum::encode_value(&self.trade_type),
        );
        m.insert("bnb_amount".to_string(), jsnum::encode_value(&self.bnb_amount));
        m.insert(
            "token_amount".to_string(),
            jsnum::encode_value(&self.token_amount),
        );
        m.insert("price_bnb".to_string(), jsnum::encode_value(&self.price_bnb));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TradedBlockPrice {
    pub block_number: Option<i64>,
    pub ts: TimeMs,
    pub price: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WashDir {
    pub b: bool,
    pub s: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct LifetimeVolume {
    pub buy: f64,
    pub sell: f64,
}

/// Stats counters. `chain_late_ticks` / `wallet_deferred_applied` are dynamic
/// JS keys: absent until first occurrence (`None` -> omitted in JSON).
#[derive(Debug, Clone, Default)]
pub struct Stats {
    pub ticks_processed: i64,
    pub prices_accepted: i64,
    pub prices_rejected_outlier: i64,
    pub factors_emitted: i64,
    pub tokens_registered: i64,
    pub pruned_tokens: i64,
    pub chain_late_ticks: Option<i64>,
    pub wallet_deferred_applied: Option<i64>,
}

impl Stats {
    pub fn to_json(&self, tracked_tokens: usize) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "ticksProcessed".to_string(),
            Value::Number(self.ticks_processed.into()),
        );
        m.insert(
            "pricesAccepted".to_string(),
            Value::Number(self.prices_accepted.into()),
        );
        m.insert(
            "pricesRejectedOutlier".to_string(),
            Value::Number(self.prices_rejected_outlier.into()),
        );
        m.insert(
            "factorsEmitted".to_string(),
            Value::Number(self.factors_emitted.into()),
        );
        m.insert(
            "tokensRegistered".to_string(),
            Value::Number(self.tokens_registered.into()),
        );
        m.insert(
            "prunedTokens".to_string(),
            Value::Number(self.pruned_tokens.into()),
        );
        if let Some(v) = self.chain_late_ticks {
            m.insert("chainLateTicks".to_string(), Value::Number(v.into()));
        }
        if let Some(v) = self.wallet_deferred_applied {
            m.insert(
                "walletDeferredApplied".to_string(),
                Value::Number(v.into()),
            );
        }
        m.insert(
            "trackedTokens".to_string(),
            Value::Number((tracked_tokens as i64).into()),
        );
        Value::Object(m)
    }
}

// ───────────────────────── M1-T4f types ─────────────────────────

/// Four-state JS property slot (missing key / present undefined / present null /
/// value). `Missing` is never emitted by `getTokenState`; partial `_positions`
/// seeds only encode non-Missing keys.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum JsField<T> {
    Missing,
    Undefined,
    Null,
    Value(T),
}

impl<T> Default for JsField<T> {
    fn default() -> Self {
        JsField::Missing
    }
}

impl<T> JsField<T> {
    pub fn is_missing(&self) -> bool {
        matches!(self, JsField::Missing)
    }
    pub fn is_undefined(&self) -> bool {
        matches!(self, JsField::Undefined)
    }
    pub fn is_null(&self) -> bool {
        matches!(self, JsField::Null)
    }
    /// JS `x == null` (missing/undefined/null all nullish).
    pub fn is_nullish(&self) -> bool {
        matches!(
            self,
            JsField::Missing | JsField::Undefined | JsField::Null
        )
    }
    pub fn value(&self) -> Option<&T> {
        match self {
            JsField::Value(v) => Some(v),
            _ => None,
        }
    }
    pub fn nullish_value(&self) -> Option<&T> {
        match self {
            JsField::Value(v) => Some(v),
            _ => None,
        }
    }
}

impl JsField<f64> {
    /// Arithmetic / relational read: undefined -> NaN, null -> +0.
    pub fn cmp_num(&self) -> f64 {
        match self {
            JsField::Missing | JsField::Undefined => f64::NAN,
            JsField::Null => 0.0,
            JsField::Value(v) => *v,
        }
    }
    /// JS truthiness (`0`, `-0`, `NaN`, nullish are falsy).
    pub fn truthy(&self) -> bool {
        match self {
            JsField::Value(v) => crate::util::js_truthy_f64(*v),
            _ => false,
        }
    }
    /// JS `x || 0`.
    pub fn or_zero(&self) -> f64 {
        match self {
            JsField::Value(v) => crate::util::js_or_zero(*v),
            _ => 0.0,
        }
    }
    /// JS `x || null` (falsy -> None).
    pub fn or_null(&self) -> Option<f64> {
        match self {
            JsField::Value(v) if crate::util::js_truthy_f64(*v) => Some(*v),
            _ => None,
        }
    }
}

impl JsField<i64> {
    /// JS `x || 0`.
    pub fn or_zero_i64(&self) -> i64 {
        match self {
            JsField::Value(v) if *v != 0 => *v,
            _ => 0,
        }
    }
    pub fn truthy_i64(&self) -> bool {
        match self {
            JsField::Value(v) => *v != 0,
            _ => false,
        }
    }
}

impl JsField<String> {
    /// Direct JS read of a string property (undefined/null preserved).
    pub fn as_factor_value(&self) -> FactorValue {
        match self {
            JsField::Missing | JsField::Undefined => FactorValue::Undefined,
            JsField::Null => FactorValue::Null,
            JsField::Value(s) => FactorValue::StrOwned(s.clone()),
        }
    }
}

/// JS `BuyState` input (missing fields = `None`).
#[derive(Debug, Clone, Default)]
pub struct BuyState {
    pub buy_price_bnb: Option<f64>,
    pub buy_price_usd: Option<f64>,
    pub buy_time: Option<TimeMs>,
    pub buy_signal_at: Option<TimeMs>,
    pub buy_executed_price_bnb: Option<f64>,
}

/// JS `state._entryPremise` object.
#[derive(Debug, Clone, PartialEq)]
pub struct EntryPremise {
    pub confirm_type_id: String,
    pub since_ms: TimeMs,
    pub timeout_ms: f64,
    pub confirm_gate: bool,
    pub confirm_condition: Option<String>,
    pub failed: bool,
    pub confirmed: bool,
    pub confirmed_at_ms: Option<TimeMs>,
    pub checking: bool,
}

impl EntryPremise {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "confirmTypeId".to_string(),
            Value::String(self.confirm_type_id.clone()),
        );
        m.insert("sinceMs".to_string(), jsnum::encode_number(self.since_ms));
        m.insert(
            "timeoutMs".to_string(),
            jsnum::encode_number(self.timeout_ms),
        );
        m.insert("confirmGate".to_string(), Value::Bool(self.confirm_gate));
        m.insert(
            "confirmCondition".to_string(),
            match &self.confirm_condition {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            },
        );
        m.insert("failed".to_string(), Value::Bool(self.failed));
        m.insert("confirmed".to_string(), Value::Bool(self.confirmed));
        m.insert(
            "confirmedAtMs".to_string(),
            match self.confirmed_at_ms {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        m.insert("checking".to_string(), Value::Bool(self.checking));
        Value::Object(m)
    }
}

/// `setEntryPremise` input shape (Option = missing/invalid; validated in
/// `set_entry_premise`). `confirm_condition_invalid` carries JS non-string
/// non-nullish `confirmCondition` values which the typed API cannot express.
#[derive(Debug, Clone, Default)]
pub struct EntryPremiseInput {
    pub confirm_type_id: Option<String>,
    pub since_ms: Option<TimeMs>,
    pub timeout_ms: Option<f64>,
    pub confirm_gate: Option<bool>,
    pub confirm_condition: Option<String>,
    pub confirm_condition_invalid: bool,
}

/// JS `setEntryPremise(token, premise)` argument.
#[derive(Debug, Clone)]
pub enum PremiseArg {
    Clear,
    Set(EntryPremiseInput),
}

/// JS `state._pendingBuyFire`.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingBuyFire {
    pub peak_any_bnb: f64,
    pub peak_any_at: Option<TimeMs>,
    pub peak_rel_bnb: f64,
}

impl PendingBuyFire {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "peakAnyBnb".to_string(),
            jsnum::encode_number(self.peak_any_bnb),
        );
        m.insert(
            "peakAnyAt".to_string(),
            match self.peak_any_at {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        m.insert(
            "peakRelBnb".to_string(),
            jsnum::encode_number(self.peak_rel_bnb),
        );
        Value::Object(m)
    }
}

/// JS `_slamRing` event entry.
#[derive(Debug, Clone, PartialEq)]
pub struct SlamEvent {
    pub ts: TimeMs,
    pub bn: Option<i64>,
    pub li: Option<i64>,
    pub buy: bool,
    pub bnb: f64,
    pub w: Option<String>,
    pub p: Option<f64>,
}

impl SlamEvent {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("ts".to_string(), jsnum::encode_number(self.ts));
        m.insert(
            "bn".to_string(),
            match self.bn {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        m.insert(
            "li".to_string(),
            match self.li {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        m.insert("buy".to_string(), Value::Bool(self.buy));
        m.insert("bnb".to_string(), jsnum::encode_number(self.bnb));
        m.insert(
            "w".to_string(),
            match &self.w {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            },
        );
        m.insert(
            "p".to_string(),
            match self.p {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        Value::Object(m)
    }
}

/// `getSlamNoCoverExit` result shape.
#[derive(Debug, Clone, PartialEq)]
pub struct SlamHit {
    pub hit_ms: TimeMs,
    pub hit_bn: Option<i64>,
    pub hit_li: Option<i64>,
    pub price: f64,
    pub sell_bnb: f64,
    pub top_seller_bnb: f64,
    pub drop_pct: f64,
    pub vol_before: f64,
    pub cum_buy_bnb: f64,
    pub cover: f64,
    pub delay_ms: TimeMs,
    pub slam_block: Option<i64>,
}

impl SlamHit {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("hitMs".to_string(), jsnum::encode_number(self.hit_ms));
        m.insert(
            "hitBn".to_string(),
            match self.hit_bn {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        m.insert(
            "hitLi".to_string(),
            match self.hit_li {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        m.insert("price".to_string(), jsnum::encode_number(self.price));
        m.insert(
            "sellBnb".to_string(),
            jsnum::encode_number(self.sell_bnb),
        );
        m.insert(
            "topSellerBnb".to_string(),
            jsnum::encode_number(self.top_seller_bnb),
        );
        m.insert("dropPct".to_string(), jsnum::encode_number(self.drop_pct));
        m.insert(
            "volBefore".to_string(),
            jsnum::encode_number(self.vol_before),
        );
        m.insert(
            "cumBuyBnb".to_string(),
            jsnum::encode_number(self.cum_buy_bnb),
        );
        m.insert("cover".to_string(), jsnum::encode_number(self.cover));
        m.insert("delayMs".to_string(), jsnum::encode_number(self.delay_ms));
        m.insert(
            "slamBlock".to_string(),
            match self.slam_block {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        Value::Object(m)
    }
}

/// JS `_bcRing` entry (raw wallet case, `w` nullable). Fields use `JsField`
/// so raw `patchTokenState` entries keep their original key set / null /
/// undefined / value shape; runtime push writes all four as `Value`/`Null`.
#[derive(Debug, Clone, PartialEq)]
pub struct BcRingEntry {
    pub ms: JsField<f64>,
    pub side: JsField<String>,
    pub w: JsField<String>,
    pub bnb: JsField<f64>,
}

impl BcRingEntry {
    pub fn runtime(ms: TimeMs, side: &str, w: Option<&str>, bnb: f64) -> Self {
        Self {
            ms: JsField::Value(ms),
            side: JsField::Value(side.to_string()),
            w: match w {
                Some(s) => JsField::Value(s.to_string()),
                None => JsField::Null,
            },
            bnb: JsField::Value(bnb),
        }
    }

    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        let mut put = |name: &str, v: Option<Value>| {
            if let Some(val) = v {
                m.insert(name.to_string(), val);
            }
        };
        let num = |f: &JsField<f64>| -> Option<Value> {
            match f {
                JsField::Missing => None,
                JsField::Undefined => Some(jsnum::encode_value(&JsValue::Undefined)),
                JsField::Null => Some(Value::Null),
                JsField::Value(x) => Some(jsnum::encode_number(*x)),
            }
        };
        let st = |f: &JsField<String>| -> Option<Value> {
            match f {
                JsField::Missing => None,
                JsField::Undefined => Some(jsnum::encode_value(&JsValue::Undefined)),
                JsField::Null => Some(Value::Null),
                JsField::Value(s) => Some(Value::String(s.clone())),
            }
        };
        put("ms", num(&self.ms));
        put("side", st(&self.side));
        put("w", st(&self.w));
        put("bnb", num(&self.bnb));
        Value::Object(m)
    }
}

/// JS `state._bcArm` object (`ownWallets` insertion-ordered Set).
#[derive(Debug, Clone, PartialEq)]
pub struct BurstArmState {
    pub t0_ms: TimeMs,
    pub own_wallets: IndexSet<String>,
    /// True when the arm's ownWallets is a JS Set (`armBurstCooldown`); a
    /// raw-patched plain array stays an array in state snapshots.
    pub own_wallets_as_set: bool,
}

impl BurstArmState {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("t0Ms".to_string(), jsnum::encode_number(self.t0_ms));
        let arr: Vec<Value> = self
            .own_wallets
            .iter()
            .map(|s| Value::String(s.clone()))
            .collect();
        if self.own_wallets_as_set {
            let mut set = serde_json::Map::new();
            set.insert("$jsSet".to_string(), Value::Array(arr));
            m.insert("ownWallets".to_string(), Value::Object(set));
        } else {
            m.insert("ownWallets".to_string(), Value::Array(arr));
        }
        Value::Object(m)
    }
}

/// `getPostFillRtWaveStats` third argument three-state number.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum JsOptF64 {
    Undefined,
    Null,
    Number(f64),
}

/// T4f `_positions` entry (JS `pos` literal; all 25 fields).
#[derive(Debug, Clone, Default)]
pub struct PositionState {
    pub buy_price_bnb: JsField<f64>,
    pub buy_price_usd: JsField<f64>,
    pub buy_time: JsField<TimeMs>,
    pub buy_signal_at: JsField<TimeMs>,
    pub buy_executed_price_bnb: JsField<f64>,
    pub entry_market_cap_bnb: JsField<f64>,
    pub entry_famous_near_launch_buys: JsField<f64>,
    pub entry_famous_near_launch_buy_bnb: JsField<f64>,
    pub entry_famous_launch_zone_buy_bnb: JsField<f64>,
    pub entry_famous_launch_zone_sell_bnb: JsField<f64>,
    pub entry_max_equal_bundle_wallets: JsField<f64>,
    pub highest_price_since_buy_bnb: JsField<f64>,
    pub highest_price_since_buy_at: JsField<TimeMs>,
    pub mcap40_token_age_sec: JsField<f64>,
    pub highest_holders_since_buy: JsField<f64>,
    pub highest_holders_since_buy_at: JsField<TimeMs>,
    pub peak_profit_pct: JsField<f64>,
    pub _fb_exit_watch: JsField<IndexSet<String>>,
    pub _fb_exit_at: JsField<TimeMs>,
    pub _fb_exit_wallet: JsField<String>,
    pub _nb_anchor_ms: JsField<TimeMs>,
    pub _nb_cum_bnb: JsField<f64>,
    pub _pw_pair_count_at_fill: JsField<f64>,
    pub _pw_rt_wave_groups: JsField<IndexMap<String, i64>>,
    pub _pw_rt_wave_max: JsField<i64>,
}

impl PositionState {
    pub fn from_buy_time(ms: TimeMs) -> Self {
        let mut pos = Self::default();
        pos.buy_time = JsField::Value(ms);
        pos
    }

    pub fn to_encoded(&self) -> Value {
        crate::encode::encode_position(self)
    }

    /// JS `Number(pos?.buyTime) || 0` (missing/null/NaN/0 -> 0; negative kept).
    pub fn buy_time_number(&self) -> f64 {
        match &self.buy_time {
            JsField::Value(v) => crate::util::js_or_zero(*v),
            _ => 0.0,
        }
    }

    /// JS `pos.buySignalAt ?? pos.buyTime ?? null` (nullish coalescing; 0 is valid).
    pub fn buy_at_nullish(&self) -> Option<f64> {
        match &self.buy_signal_at {
            JsField::Value(v) => return Some(*v),
            _ => {}
        }
        match &self.buy_time {
            JsField::Value(v) => Some(*v),
            _ => None,
        }
    }

    /// JS `typeof pos.buyPriceBnb === 'number' && Number.isFinite(pos.buyPriceBnb) && pos.buyPriceBnb > 0`.
    pub fn buy_price_bnb_strict(&self) -> Option<f64> {
        match &self.buy_price_bnb {
            JsField::Value(x) if x.is_finite() && *x > 0.0 => Some(*x),
            _ => None,
        }
    }
}

/// Compatibility alias for earlier slice tests/imports (now the full typed
/// `PositionState`).
pub type PositionSeed = PositionState;

/// `_positionFactors` output (30 keys incl. `buyTime` + `highestPriceSinceLastBuyBnb`).
#[derive(Debug, Clone, Default)]
pub struct PositionFactors {
    pub fields: FactorFields,
}

impl PositionFactors {
    pub fn new() -> Self {
        Self {
            fields: IndexMap::with_hasher(Default::default()),
        }
    }
    pub fn insert_number(&mut self, key: &'static str, value: f64) {
        self.fields
            .insert(FactorKey::Borrowed(key), FactorValue::Number(value));
    }
    pub fn insert(&mut self, key: &'static str, value: FactorValue) {
        self.fields.insert(FactorKey::Borrowed(key), value);
    }
    pub fn get(&self, key: &str) -> Option<&FactorValue> {
        self.fields.get(key)
    }
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        for (k, v) in &self.fields {
            out.insert(k.as_ref().to_string(), v.to_json());
        }
        Value::Object(out)
    }
}

/// `getOpenPositions` entry (`positionKey` + 30 position keys).
#[derive(Debug, Clone)]
pub struct OpenPosition {
    pub position_key: String,
    pub factors: PositionFactors,
}

impl OpenPosition {
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert(
            "positionKey".to_string(),
            Value::String(self.position_key.clone()),
        );
        for (k, v) in &self.factors.fields {
            out.insert(k.as_ref().to_string(), v.to_json());
        }
        Value::Object(out)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FirstBlockExit {
    pub at_ms: TimeMs,
    pub wallet: FactorValue,
}

impl FirstBlockExit {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("atMs".to_string(), jsnum::encode_number(self.at_ms));
        m.insert("wallet".to_string(), self.wallet.to_json());
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PostFillBuyStats {
    pub anchor_ms: TimeMs,
    pub cum_buy_bnb: f64,
}

impl PostFillBuyStats {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("anchorMs".to_string(), jsnum::encode_number(self.anchor_ms));
        m.insert(
            "cumBuyBnb".to_string(),
            jsnum::encode_number(self.cum_buy_bnb),
        );
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PostFillWashStats {
    pub anchor_ms: Option<TimeMs>,
    pub pair_count_delta: f64,
}

impl PostFillWashStats {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "anchorMs".to_string(),
            match self.anchor_ms {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        m.insert(
            "pairCountDelta".to_string(),
            jsnum::encode_number(self.pair_count_delta),
        );
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PostFillRtWaveStats {
    pub anchor_ms: TimeMs,
    pub rt_wave_max: i64,
}

impl PostFillRtWaveStats {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("anchorMs".to_string(), jsnum::encode_number(self.anchor_ms));
        m.insert(
            "rtWaveMax".to_string(),
            jsnum::encode_number(self.rt_wave_max as f64),
        );
        Value::Object(m)
    }
}

/// T4c `_priceSeries` point (JS `{bucket, price}`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct PriceSeriesPoint {
    pub bucket: i64,
    pub price: f64,
}

/// T4c `_holderSeries` point (JS `{block, count}`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct HolderSeriesPoint {
    pub block: i64,
    pub count: i64,
}

/// T4c `_holderEvents` entry (JS `{block, wallet, buy, amt}`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HolderEvent {
    pub block: i64,
    pub wallet: Option<String>,
    pub buy: bool,
    pub amt: f64,
}

/// T4c `_holderHistorySnapshots` entry (JS `{block, count, ts}`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HolderHistorySnap {
    pub block: i64,
    pub count: i64,
    pub ts: Option<f64>,
}

/// T4c `_holderHistoryBlocksMap` value (JS `{block, ts, deltas: Map}`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HolderHistoryBlockRec {
    pub block: i64,
    pub ts: Option<f64>,
    pub deltas: IndexMap<String, f64>,
}

/// T4c `_secCurrent` (JS `{sec, close}`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SecCurrent {
    pub sec: f64,
    pub close: f64,
}

/// T4c `_bar5mCurrent` (JS `{bar, close}`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Bar5mCurrent {
    pub bar: f64,
    pub close: f64,
}

/// T4b `_quietExitSnap` value (JS camelCase keys).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct QuietExitSnap {
    pub big: i64,
    pub tail_buy_ex: f64,
    pub end_sell: i64,
    pub latch_hold: Option<f64>,
    pub others_buy: f64,
}

impl QuietExitSnap {
    pub fn to_encoded(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert("big".to_string(), jsnum::encode_number(self.big as f64));
        out.insert(
            "tailBuyEx".to_string(),
            jsnum::encode_number(self.tail_buy_ex),
        );
        out.insert(
            "endSell".to_string(),
            jsnum::encode_number(self.end_sell as f64),
        );
        out.insert(
            "latchHold".to_string(),
            match self.latch_hold {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        out.insert(
            "othersBuy".to_string(),
            jsnum::encode_number(self.others_buy),
        );
        Value::Object(out)
    }

    pub fn from_encoded(v: &Value) -> Self {
        let get_num = |k: &str| -> f64 {
            match v.get(k) {
                Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
                Some(x) => crate::util::value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
                None => f64::NAN,
            }
        };
        let big = get_num("big");
        let end_sell = get_num("endSell");
        let latch_hold = match v.get("latchHold") {
            None => None,
            Some(Value::Null) => None,
            Some(x) if value_is_nullish(x) => None,
            Some(x) => crate::util::value_to_opt_f64(Some(x)),
        };
        Self {
            big: if big.is_finite() { big as i64 } else { 0 },
            tail_buy_ex: get_num("tailBuyEx"),
            end_sell: if end_sell.is_finite() { end_sell as i64 } else { 0 },
            latch_hold,
            others_buy: get_num("othersBuy"),
        }
    }
}

/// T4b `_walletEvents` entry (JS `{ts, w, buy, bnb}`).
#[derive(Debug, Clone, Default)]
pub struct WalletEvent {
    pub ts: f64,
    pub w: Option<String>,
    pub buy: bool,
    pub bnb: f64,
}

impl WalletEvent {
    pub fn to_encoded(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert("ts".to_string(), jsnum::encode_number(self.ts));
        out.insert(
            "w".to_string(),
            match &self.w {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            },
        );
        out.insert("buy".to_string(), Value::Bool(self.buy));
        out.insert("bnb".to_string(), jsnum::encode_number(self.bnb));
        Value::Object(out)
    }

    pub fn from_encoded(v: &Value) -> Self {
        let ts = match v.get("ts") {
            None => f64::NAN,
            Some(x) => crate::util::value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
        };
        let w = match v.get("w") {
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        };
        let buy = crate::util::prop_truthy(v, "buy");
        let bnb = match v.get("bnb") {
            None => f64::NAN,
            Some(x) => crate::util::value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
        };
        Self { ts, w, buy, bnb }
    }
}

/// T4b `_firstBigBuyer` latch (JS `{wallet, tokens}`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FirstBigBuyer {
    pub wallet: Option<String>,
    pub tokens: f64,
}

impl FirstBigBuyer {
    pub fn to_encoded(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert(
            "wallet".to_string(),
            match &self.wallet {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            },
        );
        out.insert("tokens".to_string(), jsnum::encode_number(self.tokens));
        Value::Object(out)
    }

    pub fn from_encoded(v: &Value) -> Self {
        let wallet = match v.get("wallet") {
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        };
        let tokens = match v.get("tokens") {
            None => f64::NAN,
            Some(x) => crate::util::value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
        };
        Self { wallet, tokens }
    }
}

/// T4b `_blkFlow` block aggregate (JS `{b, s}`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct BlockFlow {
    pub b: f64,
    pub s: f64,
}

/// T4b `_cheatGatePriceAnchor` entry (JS `{minVsLaunch}`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CheatGatePriceAnchor {
    pub min_vs_launch: Option<f64>,
}

impl CheatGatePriceAnchor {
    pub fn to_encoded(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert(
            "minVsLaunch".to_string(),
            match self.min_vs_launch {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        Value::Object(out)
    }
}

// ───────────────────────── T4d typed state/event structures ─────────────────────────

/// T4d `_walletDump` per-wallet record (JS `{mb, ms, s1, s2}`; `ms` is the
/// on-chain order key `blockNumber*1e7+logIndex` or arrival seq, not a timestamp).
#[derive(Debug, Clone, PartialEq)]
pub struct WalletDumpRec {
    pub mb: f64,
    pub ms: f64,
    pub s1: Option<DumpSell>,
    pub s2: Option<DumpSell>,
}

impl Default for WalletDumpRec {
    fn default() -> Self {
        Self {
            mb: 0.0,
            ms: f64::NEG_INFINITY,
            s1: None,
            s2: None,
        }
    }
}

/// T4d dump sell event (JS `{seq, ts}`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DumpSell {
    pub seq: f64,
    pub ts: TimeMs,
}

impl DumpSell {
    pub fn to_encoded(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("seq".to_string(), jsnum::encode_number(self.seq));
        m.insert("ts".to_string(), jsnum::encode_number(self.ts));
        Value::Object(m)
    }

    pub fn from_encoded(v: &Value) -> Self {
        let seq = match v.get("seq") {
            Some(x) => value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
            None => f64::NAN,
        };
        let ts = match v.get("ts") {
            Some(x) => value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
            None => f64::NAN,
        };
        Self { seq, ts }
    }
}

/// T4d `_dumpBest` pointer (JS `{wallet, mb, lastSellTs}`).
#[derive(Debug, Clone, PartialEq)]
pub struct DumpBest {
    pub wallet: String,
    pub mb: f64,
    pub last_sell_ts: TimeMs,
}

/// T4d `_famousSellEvents`/`_smartSellEvents` entry (JS `{ts, bnb}`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SellEvent {
    pub ts: TimeMs,
    pub bnb: f64,
}

/// T4d `_famousFollowAnchors` entry (JS `{ts, set}`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FollowAnchor {
    pub ts: TimeMs,
    pub set: indexmap::IndexSet<String>,
}

/// T4d `_machineFlowRing` entry (JS `{ts, b}`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MachineFlowEv {
    pub ts: TimeMs,
    pub b: f64,
}

/// T4d `_slowDevBuyRing` entry (JS `{ts, blk, li, w, bnb}`).
/// T4e `_bundleEvents` row.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct BundleEvent {
    pub ts: TimeMs,
    pub blk: Option<i64>,
    pub li: Option<i64>,
    pub w: String,
    pub bnb: f64,
    pub trader: Option<String>,
    /// Original patched JSON row (JS plain object passthrough); `None` for rows
    /// written by the aggregator itself (canonical JS shape).
    pub raw: Option<serde_json::Value>,
}

/// T4e `_blockBuyAgg` entry (`t` = first arrival buy tick ts, not min).
#[derive(Debug, Clone)]
pub struct BlockBuyAgg {
    pub t: TimeMs,
    pub b: f64,
    pub bnb_b: f64,
    pub wallets: std::rc::Rc<std::cell::RefCell<indexmap::IndexSet<String>>>,
}

/// T4e `_buyBlocks` entry.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct BuyBlockEntry {
    pub bnb: f64,
    pub wallets: indexmap::IndexSet<String>,
    pub large: bool,
    pub judged: bool,
    pub bundle: bool,
    pub two: bool,
}

/// T4e `_sellBlockMap` entry.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SellBlockEntry {
    pub bnb: f64,
    pub wallets: indexmap::IndexSet<String>,
}

/// T4e `_blkCur` (current block state).
#[derive(Debug, Clone, PartialEq)]
pub struct BlkCur {
    pub bn: i64,
    pub buy_bnb: f64,
    pub sell_bnb: f64,
    pub buy_trades: i64,
    pub sell_trades: i64,
    pub rel_close: Option<f64>,
    pub rel_log_idx: Option<i64>,
    pub last_ts: Option<TimeMs>,
}

impl BlkCur {
    pub fn new(bn: i64) -> Self {
        Self {
            bn,
            buy_bnb: 0.0,
            sell_bnb: 0.0,
            buy_trades: 0,
            sell_trades: 0,
            rel_close: None,
            rel_log_idx: None,
            last_ts: None,
        }
    }
}

/// T4e `_prevBlockStat`.
#[derive(Debug, Clone, PartialEq)]
pub struct PrevBlockStat {
    pub bn: i64,
    pub sell_share_pct: Option<f64>,
    pub chg_pct: Option<f64>,
    pub sell_streak_blocks: i64,
}

/// T4e `_entrySmallSellBlocks` entry.
#[derive(Debug, Clone, PartialEq)]
pub struct EntrySmallSellBlock {
    pub bn: i64,
    pub ts: TimeMs,
    pub per_w: indexmap::IndexMap<String, f64>,
    pub qual_count: i64,
}

/// T4e `_pendingBundleBlock` (equal-bundle block).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PendingBundleBlock {
    pub block: i64,
    pub buckets: indexmap::IndexMap<String, indexmap::IndexSet<String>>,
}

/// T4e `_bundleBlocks` entry (two-stage bundle pump block table).
#[derive(Debug, Clone, PartialEq)]
pub struct BundleBlockEntry {
    pub first_ts: TimeMs,
    pub wallets: indexmap::IndexSet<String>,
    pub total: f64,
    pub counted: bool,
}

/// T4e `_launchFirstBuys` entry.
#[derive(Debug, Clone, PartialEq)]
pub struct LaunchFirstBuy {
    pub ts: TimeMs,
    pub blk: Option<i64>,
    pub li: Option<i64>,
    pub w: String,
    pub bnb: f64,
    pub trader: Option<String>,
}

/// T4e `_rtAmtBook` bucket (`rtAmountKey` -> state).
#[derive(Debug, Clone, PartialEq)]
pub struct RtContrib {
    pub same: i64,
    pub cross: i64,
    pub exact: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RtSell {
    pub w: String,
    pub ord: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RtAmountBucket {
    pub buy_min: indexmap::IndexMap<String, f64>,
    pub sells: Vec<RtSell>,
    pub c: RtContrib,
    pub min1: f64,
    pub min2: f64,
    pub w1: Option<String>,
    pub max_sell_ord: f64,
}

impl RtAmountBucket {
    pub fn new() -> Self {
        Self {
            buy_min: indexmap::IndexMap::new(),
            sells: Vec::new(),
            c: RtContrib {
                same: 0,
                cross: 0,
                exact: 0,
            },
            min1: f64::INFINITY,
            min2: f64::INFINITY,
            w1: None,
            max_sell_ord: f64::NEG_INFINITY,
        }
    }
}

impl Default for RtAmountBucket {
    fn default() -> Self {
        Self::new()
    }
}

/// T4e `_sbEqBnbBlockSells` row.
#[derive(Debug, Clone, PartialEq)]
pub struct SbEqSell {
    pub li: f64,
    pub bnb: f64,
    pub used: bool,
}

/// T4e `_launchFrozen` 15-field snapshot.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LaunchFrozen {
    pub launch_bundle_cluster_size: i64,
    pub launch_bundle_cluster_share_pct: f64,
    pub launch_equal_cluster_wallets: i64,
    pub launch_equal_cluster_bnb: f64,
    pub launch_first_block_wallets: i64,
    pub launch_first_wave_wallets: i64,
    pub launch_big_buy_bnb: f64,
    pub launch_sell_bundle_cluster_size: i64,
    pub launch_buy_bundle_waves: i64,
    pub launch_buy_bundle_dominance_pct: f64,
    pub launch_bundle_wave_min_wallets: i64,
    pub launch_bundle_wave_max_bnb: f64,
    pub launch_bundle_wave_max_wallet_bnb: f64,
    pub launch_first_second_buy_bnb: f64,
    pub launch_post_first_second_max_wallet_buy_bnb: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SlowDevBuyEv {
    pub ts: TimeMs,
    pub blk: Option<i64>,
    pub li: Option<f64>,
    pub w: String,
    pub bnb: f64,
}

/// T4d `_smartPosPeak` cursor state (JS `{net, pk, pc, bt, bb}`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SmartPosState {
    pub net: f64,
    pub pk: f64,
    pub pc: f64,
    pub bt: f64,
    pub bb: f64,
}

/// T4d `_smartPosPeak` event (JS `{s, d, t, b}`; `s` is an f64 order key).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SmartPosEv {
    pub s: f64,
    pub d: f64,
    pub t: f64,
    pub b: f64,
}

/// T4d `_smartPosPeak` per-wallet record (JS `{base, cur, evs, lastSeq}`).
#[derive(Debug, Clone, PartialEq)]
pub struct SmartPosPeak {
    pub base: SmartPosState,
    pub cur: SmartPosState,
    pub evs: Vec<SmartPosEv>,
    pub last_seq: f64,
}

impl Default for SmartPosPeak {
    fn default() -> Self {
        Self {
            base: SmartPosState::default(),
            cur: SmartPosState::default(),
            evs: Vec::new(),
            last_seq: f64::NEG_INFINITY,
        }
    }
}

/// T4d JS Map key / scalar preserving JS type identity (Map SameValueZero
/// semantics: string vs number vs bool distinct; -0 == +0; NaN == NaN).
#[derive(Debug, Clone)]
pub enum JsKey {
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
    Undefined,
}

impl PartialEq for JsKey {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (JsKey::Str(a), JsKey::Str(b)) => a == b,
            (JsKey::Num(a), JsKey::Num(b)) => {
                (a.is_nan() && b.is_nan()) || a == b
            }
            (JsKey::Bool(a), JsKey::Bool(b)) => a == b,
            (JsKey::Null, JsKey::Null) => true,
            (JsKey::Undefined, JsKey::Undefined) => true,
            _ => false,
        }
    }
}
impl Eq for JsKey {}

impl std::hash::Hash for JsKey {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        match self {
            JsKey::Str(s) => {
                0u8.hash(state);
                s.hash(state);
            }
            JsKey::Num(n) => {
                1u8.hash(state);
                let normalized = if *n == 0.0 {
                    0.0f64
                } else if n.is_nan() {
                    f64::NAN
                } else {
                    *n
                };
                normalized.to_bits().hash(state);
            }
            JsKey::Bool(b) => {
                2u8.hash(state);
                b.hash(state);
            }
            JsKey::Null => 3u8.hash(state),
            JsKey::Undefined => 4u8.hash(state),
        }
    }
}

impl JsKey {
    pub fn from_value(v: &Value) -> Self {
        match jsnum::decode_value(v) {
            jsnum::JsValue::Str(s) => JsKey::Str(s),
            jsnum::JsValue::Number(n) => JsKey::Num(n),
            jsnum::JsValue::Bool(b) => JsKey::Bool(b),
            jsnum::JsValue::Null => JsKey::Null,
            jsnum::JsValue::Undefined => JsKey::Undefined,
            other => JsKey::Str(jsnum::to_string_value(&other)),
        }
    }

    pub fn to_encoded(&self) -> Value {
        match self {
            JsKey::Str(s) => Value::String(s.clone()),
            JsKey::Num(n) => jsnum::encode_number(*n),
            JsKey::Bool(b) => Value::Bool(*b),
            JsKey::Null => Value::Null,
            JsKey::Undefined => jsnum::encode_value(&jsnum::JsValue::Undefined),
        }
    }
}

/// T4d smart-inflow entity (JS shared object in `_inflowEntities` values).
#[derive(Debug, Clone, PartialEq)]
pub struct InflowEntity {
    pub ts: TimeMs,
    pub blk: JsKey,
    pub price: f64,
    pub amt: f64,
    pub first_tok: f64,
    pub bought_tok: f64,
    pub sold_tok: f64,
}

impl InflowEntity {
    pub fn to_encoded(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("ts".to_string(), jsnum::encode_number(self.ts));
        m.insert("blk".to_string(), self.blk.to_encoded());
        m.insert("price".to_string(), jsnum::encode_number(self.price));
        m.insert("amt".to_string(), jsnum::encode_number(self.amt));
        m.insert("firstTok".to_string(), jsnum::encode_number(self.first_tok));
        m.insert("boughtTok".to_string(), jsnum::encode_number(self.bought_tok));
        m.insert("soldTok".to_string(), jsnum::encode_number(self.sold_tok));
        Value::Object(m)
    }

    pub fn from_encoded(v: &Value) -> Self {
        let get = |k: &str| -> f64 {
            match v.get(k) {
                Some(x) => value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
                None => f64::NAN,
            }
        };
        let blk = match v.get("blk") {
            Some(x) => JsKey::from_value(x),
            None => JsKey::Undefined,
        };
        Self {
            ts: get("ts"),
            blk,
            price: get("price"),
            amt: get("amt"),
            first_tok: get("firstTok"),
            bought_tok: get("boughtTok"),
            sold_tok: get("soldTok"),
        }
    }
}

/// T4d shared sybil roster stats (`sybil_stats` single source of truth for
/// `sybilClusterHolderCircPct`/`holdersExSybil`/`buyVolumeBnbExSybil`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SybilStats {
    pub active: bool,
    pub cluster_net: f64,
    pub cluster_holder_n: i64,
    pub cluster_buy_bnb: f64,
}

/// JS `value_to_opt_f64` helper re-export for callers decoding fixture ticks.
pub fn decode_opt_number(v: Option<&Value>) -> Option<f64> {
    value_to_opt_f64(v)
}

/// Whether a fixture value is JS nullish (null/undefined).
pub fn decode_is_nullish(v: &Value) -> bool {
    value_is_nullish(v)
}
