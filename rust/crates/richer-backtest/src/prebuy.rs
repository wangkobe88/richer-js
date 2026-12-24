//! M2/M5 shared buy-side projection constants and pure helpers.
//!
//! Shared rulings (abstract-engine r2 §3.7 S4, backtest-engine §2.7 C2):
//! - `preBuyCheckResult.reason` = `checkReason || 'passed'`
//! - pure skip path (`shouldPerformPreCheck=false`) uses
//!   `{ canBuy: true, checkReason: '跳过购买前检查' }` -> written reason
//!   `'跳过购买前检查'`.
//! - `buildPreBuyCheckFactorValues` mirrors `FactorBuilder.js` (default
//!   projection only; legacy services are not migrated).

use crate::js_json::JsonValue;

/// `preBuyCheckResult.checkReason` for the pure skip path.
pub const PREBUY_SKIP_CHECK_REASON: &str = "跳过购买前检查";
/// Fallback reason when `checkReason` is falsy.
pub const PREBUY_PASSED_REASON: &str = "passed";

/// JS `preBuyCheckResult.checkReason || 'passed'`.
pub fn pre_buy_check_result_reason(check_reason: Option<&str>) -> String {
    match check_reason {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => PREBUY_PASSED_REASON.to_string(),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PreBuyCheckResultProjection {
    pub can_buy: bool,
    pub check_reason: String,
    pub reason: String,
}

impl PreBuyCheckResultProjection {
    /// Exact skip/pass `preBuyCheckResult` object shape (`{canBuy, checkReason}`);
    /// the metadata write shape is [`Self::to_metadata_json`] (S4).
    pub fn to_json(&self) -> JsonValue {
        let mut out = vec![("canBuy".to_string(), JsonValue::Bool(self.can_buy))];
        if !self.check_reason.is_empty() {
            out.push((
                "checkReason".to_string(),
                JsonValue::String(self.check_reason.clone()),
            ));
        }
        JsonValue::object(out)
    }

    pub fn to_metadata_json(&self) -> JsonValue {
        PreBuyCheckMetadata {
            can_buy: self.can_buy,
            reason: self.reason.clone(),
        }
        .to_json()
    }
}

/// Pure default projection for `shouldPerformPreCheck=false` legs.
pub fn default_pre_buy_check_projection() -> PreBuyCheckResultProjection {
    PreBuyCheckResultProjection {
        can_buy: true,
        check_reason: PREBUY_SKIP_CHECK_REASON.to_string(),
        reason: pre_buy_check_result_reason(Some(PREBUY_SKIP_CHECK_REASON)),
    }
}

/// Projection after the legacy pre-buy check (pass path).
pub fn pre_buy_check_projection(can_buy: bool, check_reason: Option<&str>) -> PreBuyCheckResultProjection {
    PreBuyCheckResultProjection {
        can_buy,
        check_reason: check_reason.unwrap_or("").to_string(),
        reason: pre_buy_check_result_reason(check_reason),
    }
}

/// Exact `preBuyCheckResult` object written into `strategy_signals.metadata`
/// (JS: `{ canBuy: true, reason: preBuyCheckResult.checkReason || 'passed' }`;
/// failure branch writes `{ canBuy: false, reason: blockReason }`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreBuyCheckMetadata {
    pub can_buy: bool,
    pub reason: String,
}

impl PreBuyCheckMetadata {
    pub fn to_json(&self) -> JsonValue {
        JsonValue::object(vec![
            ("canBuy".to_string(), JsonValue::Bool(self.can_buy)),
            ("reason".to_string(), JsonValue::String(self.reason.clone())),
        ])
    }
}

/// Pure default pass metadata (S4): skip path's `checkReason` is
/// `'跳过购买前检查'`, so `reason = checkReason || 'passed'` yields
/// `'跳过购买前检查'` (not `'passed'`).
pub fn default_pre_buy_check_metadata() -> PreBuyCheckMetadata {
    PreBuyCheckMetadata {
        can_buy: true,
        reason: pre_buy_check_result_reason(Some(PREBUY_SKIP_CHECK_REASON)),
    }
}

/// Pass metadata from an arbitrary `checkReason` (`checkReason || 'passed'`).
pub fn pass_pre_buy_check_metadata(check_reason: Option<&str>) -> PreBuyCheckMetadata {
    PreBuyCheckMetadata {
        can_buy: true,
        reason: pre_buy_check_result_reason(check_reason),
    }
}

/// Failure metadata (`blockReason` is written verbatim, no `'passed'` fallback).
pub fn failed_pre_buy_check_metadata(block_reason: &str) -> PreBuyCheckMetadata {
    PreBuyCheckMetadata {
        can_buy: false,
        reason: block_reason.to_string(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fallback {
    OrZero,
    OrNull,
    OrOne,
    NullishNull,
    NullishOne,
    NullishNine,
    NullishNum0,
}

const PROJECTION_TABLE: &[(&str, Fallback)] = &[
        ("earlyTraderBlacklistCount", Fallback::OrZero),
        ("earlyTraderWhitelistCount", Fallback::OrZero),
        ("earlyTraderUniqueParticipants", Fallback::OrZero),
        ("earlyTraderBlacklistRatio", Fallback::OrZero),
        ("earlyTraderCanBuy", Fallback::NullishNull),
        ("earlyTradesChecked", Fallback::OrZero),
        ("earlyTradesCheckTimestamp", Fallback::OrNull),
        ("earlyTradesCheckDuration", Fallback::OrNull),
        ("earlyTradesCheckTime", Fallback::OrNull),
        ("earlyTradesWindow", Fallback::OrNull),
        ("earlyTradesExpectedFirstTime", Fallback::OrNull),
        ("earlyTradesExpectedLastTime", Fallback::OrNull),
        ("earlyTradesDataFirstTime", Fallback::OrNull),
        ("earlyTradesDataLastTime", Fallback::OrNull),
        ("earlyTradesDataCoverage", Fallback::OrZero),
        ("earlyTradesActualSpan", Fallback::OrZero),
        ("earlyTradesRateCalcWindow", Fallback::OrOne),
        ("earlyTradesNoInnerData", Fallback::OrZero),
        ("earlyTradesVolumePerMin", Fallback::OrZero),
        ("earlyTradesCountPerMin", Fallback::OrZero),
        ("earlyTradesWalletsPerMin", Fallback::OrZero),
        ("earlyTradesHighValuePerMin", Fallback::OrZero),
        ("earlyTradesTotalCount", Fallback::OrZero),
        ("earlyTradesVolume", Fallback::OrZero),
        ("earlyTradesUniqueWallets", Fallback::OrZero),
        ("earlyTradesHighValueCount", Fallback::OrZero),
        ("earlyTradesFilteredCount", Fallback::OrZero),
        ("earlyTradesFinalLiquidity", Fallback::NullishNull),
        ("earlyTradesDrawdownFromHighest", Fallback::NullishNull),
        ("earlyTradesNetBuyRatio", Fallback::NullishNull),
        ("earlyTradesNetBuyCovered", Fallback::NullishNum0),
        ("earlyTradesUniformBuyWallets", Fallback::NullishNum0),
        ("earlyTradesUniformBuyClusterN", Fallback::NullishNum0),
        ("earlyTradesUniformBuyClusterRatio", Fallback::NullishNum0),
        ("earlyTradesUniformBuyCovered", Fallback::NullishNum0),
        ("earlyTradesPerWallet", Fallback::NullishNum0),
        ("earlyTradesMaxWalletTrades", Fallback::NullishNum0),
        ("gmgnUserPct", Fallback::NullishNull),
        ("earlyTradesSniperHoldingPct", Fallback::NullishNum0),
        ("earlyTradesSniperWallets", Fallback::NullishNum0),
        ("earlyTradesSniperHolders", Fallback::NullishNum0),
        ("earlyTradesSniperCovered", Fallback::NullishNum0),
        ("earlyTradesTop1BuySharePct", Fallback::NullishNum0),
        ("earlyTradesTop1BuyBnb", Fallback::NullishNum0),
        ("earlyTradesBuyBnb", Fallback::NullishNum0),
        ("earlyTradesTop1BuyCovered", Fallback::NullishNum0),
        ("earlyTradesRouterPct", Fallback::NullishNum0),
        ("earlyTradesRouterCovered", Fallback::NullishNum0),
        ("earlyTradesRouterLowSideSeen", Fallback::NullishNull),
        ("earlyTradesRouterRejectCount", Fallback::NullishNull),
        ("walletTop3VolumeRatio", Fallback::OrZero),
        ("walletTop1VolumeRatio", Fallback::OrZero),
        ("walletTop3TradeRatio", Fallback::OrZero),
        ("walletTop1TradeRatio", Fallback::OrZero),
        ("walletDiversityIndex", Fallback::OrZero),
        ("oneShotBuyerRatio", Fallback::OrZero),
        ("maxBlockBuyRatio", Fallback::OrZero),
        ("maxBlockNumber", Fallback::OrNull),
        ("maxBlockBuyAmount", Fallback::OrZero),
        ("walletLabelHasFresh", Fallback::OrZero),
        ("walletLabelProfitableRatio", Fallback::OrZero),
        ("walletLabelBuySellRatio", Fallback::OrZero),
        ("walletLabelMatchCount", Fallback::OrZero),
        ("walletLabelOnlyBuyRatio", Fallback::OrZero),
        ("creatorIsNotBadDevWallet", Fallback::NullishNull),
        ("drawdownFromHighest", Fallback::NullishNull),
        ("buyRound", Fallback::NullishOne),
        ("lastPairReturnRate", Fallback::NullishNum0),
        ("platform", Fallback::NullishNull),
        ("strongTraderNetPositionRatio", Fallback::NullishNum0),
        ("strongTraderTotalBuyRatio", Fallback::NullishNum0),
        ("strongTraderTotalSellRatio", Fallback::NullishNum0),
        ("strongTraderWalletCount", Fallback::NullishNum0),
        ("strongTraderTradeCount", Fallback::NullishNum0),
        ("strongTraderSellIntensity", Fallback::NullishNum0),
        ("narrativeRating", Fallback::NullishNine),
        ("narrativeCorpusLagSec", Fallback::NullishNull),
        ("earlyReturn", Fallback::NullishNull),
        ("narrativeLeaderHot", Fallback::NullishNum0),
        ("narrativeLeaderCount", Fallback::NullishNum0),
        ("narrativeLeaderMaxMultiple", Fallback::NullishNum0),
        ("gmgnIssuerTokenCount", Fallback::NullishNum0),
        ("gmgnBundlerWalletRatio", Fallback::NullishNum0),
        ("gmgnRiskCovered", Fallback::NullishNum0),
        ("gmgnVisitingCount", Fallback::NullishNum0),
        ("tweetAuthorType", Fallback::NullishNum0),
        ("dataCollectionRound", Fallback::NullishNum0),
        ("strictSameNameTokenCount", Fallback::NullishNum0),
        ("strictSameNameSearchCount", Fallback::NullishNum0),
        ("strictSameNameFilteredCount", Fallback::NullishNum0),
        ("strictSameNameMaxFDV", Fallback::NullishNum0),
];
fn value_truthy_or_zero(v: Option<&JsonValue>) -> JsonValue {
    match v {
        Some(x) if x.truthy() => x.clone(),
        _ => JsonValue::Number(0.0),
    }
}

fn value_truthy_or_null(v: Option<&JsonValue>) -> JsonValue {
    match v {
        Some(x) if x.truthy() => x.clone(),
        _ => JsonValue::Null,
    }
}

fn value_truthy_or_one(v: Option<&JsonValue>) -> JsonValue {
    match v {
        Some(x) if x.truthy() => x.clone(),
        _ => JsonValue::Number(1.0),
    }
}

fn value_nullish_or(v: Option<&JsonValue>, fallback: JsonValue) -> JsonValue {
    match v {
        Some(x) if !x.is_nullish() => x.clone(),
        _ => fallback,
    }
}

/// `buildPreBuyCheckFactorValues(preBuyCheckResult)` (FactorBuilder.js
/// L720-880): returns `{}` for falsy input; output key order matches the JS
/// object literal. `||` fallbacks use JS truthiness; `??` fallbacks only treat
/// null/undefined (missing) as nullish.
pub fn build_pre_buy_check_factor_values(pre_buy_check_result: Option<&JsonValue>) -> JsonValue {
    let Some(input) = pre_buy_check_result else {
        return JsonValue::object(Vec::new());
    };
    if !input.truthy() {
        return JsonValue::object(Vec::new());
    }
    let mut out: Vec<(String, JsonValue)> = Vec::with_capacity(PROJECTION_TABLE.len());
    for (key, fallback) in PROJECTION_TABLE {
        let v = input.get(key);
        let projected = match fallback {
            Fallback::OrZero => value_truthy_or_zero(v),
            Fallback::OrNull => value_truthy_or_null(v),
            Fallback::OrOne => value_truthy_or_one(v),
            Fallback::NullishNull => value_nullish_or(v, JsonValue::Null),
            Fallback::NullishOne => value_nullish_or(v, JsonValue::Number(1.0)),
            Fallback::NullishNine => value_nullish_or(v, JsonValue::Number(9.0)),
            Fallback::NullishNum0 => value_nullish_or(v, JsonValue::Number(0.0)),
        };
        out.push(((*key).to_string(), projected));
    }
    JsonValue::object(out)
}
