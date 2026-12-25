//! M3 `point-type-routing` spec-driven tests (零 DB 零网络).
//!
//! Semantic spec: `docs/rust-migration/specs/richer-analysis/point-type-routing.md`
//! (sha `4c9ab6cc...`, PT333 / SPT8 / FP183 baseline).

use std::collections::HashMap;
use std::sync::Arc;

use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::ast::Ast;
use richer_strategy::condition_evaluator::ConditionEvaluator;
use richer_strategy::js_value::{FactorKeySet, JsValue};
use richer_strategy::numeric::js_parse_float_str;
use richer_strategy::strategy::*;
use richer_strategy::{ConditionInput, FactorResults, JsVal};

fn js(text: &str) -> JsVal {
    serde_json::from_str::<JsVal>(text).expect("test json must parse")
}

fn ordered_from_json(text: &str) -> OrderedMap {
    let v = js(text);
    let mut out = OrderedMap::new();
    for (k, val) in v.own_entries() {
        out.insert(k, val);
    }
    out
}

fn empty_map() -> OrderedMap {
    OrderedMap::new()
}

/// 29-key isolation table: all false, target true, normal true (unless target is normal).
fn iso_point(id: &str) -> OrderedMap {
    let mut m = OrderedMap::new();
    for t in point_types() {
        let on = t.id == id || (id != "normal" && t.id == "normal");
        m.insert(t.id.clone(), JsVal::Bool(on));
    }
    m
}

fn point_entry(id: &str) -> PointTypeEntry {
    point_types()
        .iter()
        .find(|t| t.id == id)
        .expect("unknown point type in test")
        .clone()
}

fn sell_entry(id: &str) -> SellPointTypeEntry {
    sell_point_types()
        .iter()
        .find(|t| t.id == id)
        .expect("unknown sell point type in test")
        .clone()
}

fn assert_json_eq(actual: &serde_json::Value, expected: serde_json::Value, ctx: &str) {
    let diffs = compare_json(&expected, actual, &CompareOptions::default());
    assert!(diffs.is_empty(), "{ctx}: diffs = {diffs:?}\nactual = {actual}");
}

// ─────────────────────────────────────────────────────────────────────────────
// Constraint solver: produce a minimal satisfying factor table for a condition
// (test-only helper; used to exercise all 29 point types under isolation).
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq)]
struct KC {
    lo: Option<(f64, bool)>,
    hi: Option<(f64, bool)>,
    eq_num: Option<f64>,
    ne_nums: Vec<f64>,
    eq_str: Option<String>,
    ne_strs: Vec<String>,
    is_null: bool,
    not_null: bool,
}

impl KC {
    fn has_cmp(&self) -> bool {
        self.lo.is_some()
            || self.hi.is_some()
            || self.eq_num.is_some()
            || !self.ne_nums.is_empty()
            || self.eq_str.is_some()
            || !self.ne_strs.is_empty()
    }

    fn check(&self) -> bool {
        if self.is_null {
            return !self.not_null && !self.has_cmp();
        }
        if self.eq_str.is_some()
            && (self.eq_num.is_some() || self.lo.is_some() || self.hi.is_some())
        {
            return false;
        }
        if let Some(n) = self.eq_num {
            if self.ne_nums.iter().any(|x| *x == n) {
                return false;
            }
            if !self.in_bounds(n) {
                return false;
            }
        }
        if let (Some(l), Some(h)) = (self.lo, self.hi) {
            if l.0 > h.0 {
                return false;
            }
            if l.0 == h.0 && !(l.1 && h.1) {
                return false;
            }
        }
        if let Some(s) = &self.eq_str {
            if self.ne_strs.iter().any(|x| x == s) {
                return false;
            }
        }
        true
    }

    fn in_bounds(&self, n: f64) -> bool {
        if let Some((v, incl)) = self.lo {
            if n < v || (n == v && !incl) {
                return false;
            }
        }
        if let Some((v, incl)) = self.hi {
            if n > v || (n == v && !incl) {
                return false;
            }
        }
        true
    }

    fn pick(&self) -> JsValue {
        if self.is_null {
            return JsValue::Null;
        }
        if let Some(s) = &self.eq_str {
            return JsValue::String(s.clone());
        }
        if let Some(n) = self.eq_num {
            return JsValue::Number(n);
        }
        if self.lo.is_some() || self.hi.is_some() {
            let v = match (self.lo, self.hi) {
                (Some(l), Some(h)) => {
                    if l.1 {
                        l.0
                    } else if h.1 {
                        h.0
                    } else {
                        (l.0 + h.0) / 2.0
                    }
                }
                (Some(l), None) => {
                    if l.1 {
                        l.0
                    } else {
                        l.0 + 1.0
                    }
                }
                (None, Some(h)) => {
                    if h.1 {
                        h.0
                    } else {
                        h.0 - 1.0
                    }
                }
                (None, None) => 1.0,
            };
            return JsValue::Number(v);
        }
        if !self.ne_strs.is_empty() {
            return JsValue::String("__other__".to_string());
        }
        if !self.ne_nums.is_empty() {
            return JsValue::Number(0.0);
        }
        JsValue::Number(1.0)
    }
}

type Env = HashMap<String, KC>;

fn add_lo(kc: &mut KC, v: f64, incl: bool) -> bool {
    kc.lo = Some(match kc.lo {
        None => (v, incl),
        Some((old, oi)) => {
            if v > old {
                (v, incl)
            } else if v < old {
                (old, oi)
            } else {
                (old, oi && incl)
            }
        }
    });
    kc.check()
}

fn add_hi(kc: &mut KC, v: f64, incl: bool) -> bool {
    kc.hi = Some(match kc.hi {
        None => (v, incl),
        Some((old, oi)) => {
            if v < old {
                (v, incl)
            } else if v > old {
                (old, oi)
            } else {
                (old, oi && incl)
            }
        }
    });
    kc.check()
}

fn apply_leaf(node: &Ast, env: &Env) -> Option<Env> {
    match node {
        Ast::IsNull { operand } => {
            let key = operand.as_string()?.to_string();
            let mut e = env.clone();
            let mut kc = e.get(&key).cloned().unwrap_or_default();
            kc.is_null = true;
            if !kc.check() {
                return None;
            }
            e.insert(key, kc);
            Some(e)
        }
        Ast::IsNotNull { operand } => {
            let key = operand.as_string()?.to_string();
            let mut e = env.clone();
            let mut kc = e.get(&key).cloned().unwrap_or_default();
            kc.not_null = true;
            if !kc.check() {
                return None;
            }
            e.insert(key, kc);
            Some(e)
        }
        Ast::Comparison(c) => {
            let key = c.left.as_string()?.to_string();
            let op = c.operator.as_string()?;
            let mut e = env.clone();
            let mut kc = e.get(&key).cloned().unwrap_or_default();
            if c.right_is_string_literal() {
                let lit = c.right.as_string()?.to_string();
                match op {
                    "==" | "=" => kc.eq_str = Some(lit),
                    "!=" => kc.ne_strs.push(lit),
                    _ => return None,
                }
            } else {
                let right_text = match &c.right {
                    JsValue::String(s) => s.clone(),
                    JsValue::Number(n) => n.to_string(),
                    _ => return None,
                };
                let v = js_parse_float_str(&right_text);
                if v.is_nan() {
                    return None;
                }
                match op {
                    ">=" => {
                        if !add_lo(&mut kc, v, true) {
                            return None;
                        }
                    }
                    ">" => {
                        if !add_lo(&mut kc, v, false) {
                            return None;
                        }
                    }
                    "<=" => {
                        if !add_hi(&mut kc, v, true) {
                            return None;
                        }
                    }
                    "<" => {
                        if !add_hi(&mut kc, v, false) {
                            return None;
                        }
                    }
                    "==" | "=" => {
                        kc.eq_num = Some(v);
                        if !kc.check() {
                            return None;
                        }
                    }
                    "!=" => kc.ne_nums.push(v),
                    _ => return None,
                }
            }
            if !kc.check() {
                return None;
            }
            e.insert(key, kc);
            Some(e)
        }
        Ast::Invalid(_) => None,
        _ => None,
    }
}

const SOLVE_CAP: usize = 512;

fn solve(node: &Ast, env: &Env) -> Vec<Env> {
    match node {
        Ast::And { left, right } => {
            let mut out = Vec::new();
            for e1 in solve(left, env) {
                for e2 in solve(right, &e1) {
                    out.push(e2);
                    if out.len() >= SOLVE_CAP {
                        return out;
                    }
                }
            }
            out
        }
        Ast::Or { left, right } => {
            let mut out = solve(left, env);
            if out.len() < SOLVE_CAP {
                out.extend(solve(right, env));
            }
            out.truncate(SOLVE_CAP);
            out
        }
        other => match apply_leaf(other, env) {
            Some(e) => vec![e],
            None => Vec::new(),
        },
    }
}

fn env_to_factors(env: &Env) -> FactorResults {
    let mut pairs: Vec<(String, JsValue)> = env
        .iter()
        .map(|(k, c)| (k.clone(), c.pick()))
        .collect();
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    FactorResults::from_object_pairs(pairs)
}

fn solve_condition(cond: &str) -> (FactorResults, Env) {
    let ev = ConditionEvaluator::new();
    let ast = ev
        .parse_condition(cond)
        .unwrap_or_else(|e| panic!("condition parse failed: {e}"));
    let env0 = Env::new();
    for env in solve(&ast, &env0) {
        let factors = env_to_factors(&env);
        if matches!(ev.evaluate(ConditionInput::Ast(&ast), &factors), Ok(true)) {
            return (factors, env);
        }
    }
    panic!("solver found no satisfying assignment for: {cond}");
}

fn solve_type(id: &str) -> (FactorResults, Env) {
    let entry = point_entry(id);
    let cond = entry.condition.expect("normal has no condition");
    solve_condition(&cond)
}

fn factors_with(factors: &FactorResults, extra: Vec<(String, JsValue)>) -> FactorResults {
    let mut pairs: Vec<(String, JsValue)> = Vec::new();
    if let FactorResults::Object(obj) = factors {
        for (k, v) in obj.iter() {
            pairs.push((k.to_string(), v.clone()));
        }
    }
    for (k, v) in extra {
        if let Some(slot) = pairs.iter_mut().find(|(ek, _)| ek == &k) {
            slot.1 = v;
        } else {
            pairs.push((k, v));
        }
    }
    FactorResults::from_object_pairs(pairs)
}

fn contains_key(factors: &FactorResults, key: &str) -> bool {
    match factors {
        FactorResults::Object(o) => o.get_str(key).is_some(),
        FactorResults::Map(entries) => entries.iter().any(|(k, _)| matches!(k, JsValue::String(s) if s == key)),
        _ => false,
    }
}

fn eval_condition(cond: &str, factors: &FactorResults) -> bool {
    let ev = ConditionEvaluator::new();
    let ast = match ev.parse_condition(cond) {
        Ok(a) => a,
        Err(_) => return false,
    };
    matches!(ev.evaluate(ConditionInput::Ast(&ast), factors), Ok(true))
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Registry / refs / constants parity against JS oracle
// ─────────────────────────────────────────────────────────────────────────────

const EXPECTED_POINT_REFS: &str = r##"{"downtrend_recovery_reentry":["boughtByPointType","market_maker_rhythm_pit","mm_early_organic_momentum","high_momentum_cool_turnover","market_maker_regular_pit","mm_early_confirm","mm_early_sellpoint_block","market_maker_late_pit","mm_early_sellpoint_famous","mm_early_sellpoint_peakcap","mm_early_sellpoint_effective_buy","mm_early_absorption_rebound","mm_early_sellpoint","mm_early_organic_absorption","lastExitKind","downtrend","riseLegSec","chg5Pct","chg10Pct","chg30Pct","surgeStartSec","riseLegAmplPct","riseConcentrationPct","tradedBlkConcPct","tradedBlkChg5Pct","secSinceLastExit","currentVsLaunchPct"],"stall_recovery_reentry":["boughtByPointType","market_maker_rhythm_pit","mm_early_organic_momentum","high_momentum_cool_turnover","market_maker_regular_pit","mm_early_confirm","mm_early_sellpoint_block","market_maker_late_pit","mm_early_sellpoint_famous","mm_early_sellpoint_peakcap","mm_early_sellpoint_effective_buy","mm_early_absorption_rebound","mm_early_sellpoint","mm_early_organic_absorption","lastExitKind","stall","lastExitWeakZhuang","anchorTickIsBuy","anchor15sMaxBuyBnb","riseLegSec","chg5Pct","chg10Pct","chg30Pct","surgeStartSec","riseLegAmplPct","riseConcentrationPct","tradedBlkConcPct","tradedBlkChg5Pct","secSinceLastExit"],"famous_holder_cold_pit":["tokenAgeSec","buyVolumeBnb","currentVsLaunchPct","earlyReturn","athVsLaunchPct","mcapFromPeakPct","bigBuyersCount","bigBuyersHeldDust","famousCopyWalletCircPct","famousParticipantWallets","actTotalBnb15s","actTotalBnb30s","actTotalBnb60s","actTotalBnb90s","actTotalBnb60Ex15Buy","actTotalBnb90Ex60Buy","famousFollowSlotMaxWallets","notoriousWalletCircPct","maxTickGapSec","anchorTickIsBuy","anchor15sMaxBuyBnb"],"strongbacker_solo_dance":["quietSpanMs","quietSurgeBuyBnb","quietSurgeSec","quietExitVsLaunchPct","currentVsLaunchPct","quietExitBigBuyers","quietExitLatchHoldPct","quietExitEndWithSell","actTotalBnb60Ex15","quietExitOthersBuyBnb","quietSurgeSellBnb","actTotalBnb","tokenAgeSec","launchBundleClusterSize","launchSellBundleClusterSize","launchBuyBundleWaves","launchBuyBundleDominancePct","cheatCrewBuyBnb"],"suspected_weak_zhuang":["tokenAgeSec","currentVsLaunchPct","priceMa60SlopePct","actTotalBnb30s","athVsFloorPct","actTotalBnb","chg10Pct","chg30Pct","anchorTickIsBuy","mcapFromPeakPct","launchMinVsFloorPct","lifetimeBuyVolumeBnb","sinceLastFamousBigBuySec","quietSpanMs","actTotalBnb300s","maxBlockBuyCircPct","tradesRouterPct","freshWalletHoldPct","riseLegSec","chg5Pct","surgeStartSec","tradedBlkConcPct","tradedBlkChg5Pct","famousFollowSlotMaxWallets","gmgnRouterBuySharePct","riseConcentrationPct","launchPullbackN"],"smart_money_trend_climb":["tokenAgeSec","currentVsLaunchPct","priceMa60SlopePct","actTotalBnb30s","athVsFloorPct","actTotalBnb","chg10Pct","chg30Pct","anchorTickIsBuy","mcapFromPeakPct","launchMinVsFloorPct","lifetimeBuyVolumeBnb","sinceLastFamousBigBuySec","quietSpanMs","actTotalBnb300s","maxBlockBuyCircPct","tradesRouterPct","freshWalletHoldPct","riseLegSec","chg5Pct","surgeStartSec","tradedBlkConcPct","tradedBlkChg5Pct","famousFollowSlotMaxWallets","gmgnRouterBuySharePct","riseConcentrationPct","smartLifetimeBuyN"],"steady_trend_climb":["tokenAgeSec","currentVsLaunchPct","priceMa60SlopePct","actTotalBnb30s","athVsFloorPct","actTotalBnb","chg10Pct","chg30Pct","anchorTickIsBuy","mcapFromPeakPct","launchMinVsFloorPct","lifetimeBuyVolumeBnb","sinceLastFamousBigBuySec","quietSpanMs","actTotalBnb300s","maxBlockBuyCircPct","tradesRouterPct","freshWalletHoldPct","riseLegSec","chg5Pct","surgeStartSec","tradedBlkConcPct","tradedBlkChg5Pct","famousFollowSlotMaxWallets","gmgnRouterBuySharePct","riseConcentrationPct"],"market_maker_rhythm_pit":["tokenAgeSec","actTotalBnb","currentVsLaunchPct","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundleBlockDensityPct","firstBlockBuyAmountSharePct","tradedBlkCount","minMaxBlockSpan","bundle2WalletBnbSharePct","launchBundleClusterSharePct","marketBnbPerWallet10m","sinceLaunchTrades","famousBuySharePct","famousHoldSharePct","famousLifetimeBuyN","blockLiquidityMedBnb","blockLiquidityCv","top1HolderSupplyPct","top2HolderCircPct","devSelfBuySupplyPct","devHoldSupplyPct"],"market_maker_low_pit":["tokenAgeSec","actTotalBnb","currentVsLaunchPct","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundleBlockDensityPct","firstBlockBuyAmountSharePct","tradedBlkCount","minMaxBlockSpan","bundle2WalletBnbSharePct","launchBundleClusterSharePct","sinceLaunchTrades","famousBuySharePct","famousHoldSharePct","famousLifetimeBuyN","top1HolderSupplyPct","top2HolderCircPct","devSelfBuySupplyPct","devHoldSupplyPct"],"mm_early_organic_momentum":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","gmgnRouterBuySharePct","riseSpeed"],"high_momentum_cool_turnover":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","chg30Pct","relTrades180s","buyCount"],"mm_early_organic_absorption":["tokenAgeSec","secSinceOrganicShape","sellStreakBlocks","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump"],"market_maker_regular_pit":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan"],"mm_early_sellpoint_block":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","curBlockChgPct","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump"],"mm_early_sellpoint_famous":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","curBlockChgPct","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump","recentFamousSellBnb"],"mm_early_sellpoint_peakcap":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","curBlockChgPct","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump","peakMcapBnb"],"mm_early_sellpoint_effective_buy":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","curBlockChgPct","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump","curBlockBuyBnb"],"mm_early_absorption_rebound":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","curBlockSellBundleDump","peakMcapBnb","prevBlockSellSharePct","prevBlockChgPct","sellStreakBlocks","curBlockBuyBnb","curBlockSellSharePct","curBlockChgPct"],"mm_early_sellpoint":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan","curBlockChgPct","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump","peakMcapBnb"],"mm_early_confirm":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","blockGapLe1Pct16","bundle2WalletBnbSharePct","firstBlockBuySupplyPct","launchBundleClusterSharePct","currentVsLaunchPct","tradedBlkCount","minMaxBlockSpan"],"late_pit_shakeout_reclaim":["tokenAgeSec","sinceFirstTradeSec","lifetimeTradeVolumeBnb","sinceLaunchTrades","actTotalBnb","actTotalBnb60s","blockGapLe1Pct64","bundle2WalletBnbShareWin32Pct","firstBlockBuySupplyPct","tradedBlkWin60s","minMaxBlockSpan","athVsLaunchPct","currentVsLaunchPct","dipActive","dipTriggerDropPct","dipReboundPct"],"market_maker_late_pit":["tokenAgeSec","lifetimeTradeVolumeBnb","actTotalBnb","actTotalBnb30s","actTotalBnb60s","actTradesPerSec","actTradesPerSec30s","blockGapLe1Pct16","blockGapLe1Pct64","bundle2WalletBnbShareWin32Pct","firstBlockBuySupplyPct","tradedBlkWin60s","minMaxBlockSpan","priceVsMean180Pct","chg30Pct","athVsLaunchPct","currentVsLaunchPct"],"unfired_low_activity":["actTotalBnb30s","actTraders","burstStallMs","burstWaveSec","burstWaveBuyBnb","burstWaveBuyN","burstWaveSellBnb","athVsLaunchPct","tradeCount"],"quiet_hold_low_turnover":["tokenAgeSec","minMcap180s","actTotalBnb60s"],"high_hold_retail":["tokenAgeSec","minMcap180s","relTrades180s","marketCap","holdersExDust","famousLifetimeBuyN","smartLifetimeBuyN","firstBlockBuySupplyPct","maxBlockBuyWallets","maxBlockBuyCircPct","postSweepMedBlockBuyBnb","actTotalBnb30s","anchorTickIsBuy","chg5Pct","fallLegSec","riseLegAmplPct"],"epr_absorption":["tokenAgeSec","athVsFloorPct","maxDrawdownFromPeakPct","mcapFromPeakPct","postPeakLowAgeSec","reboundFromPostPeakLowPct","upLegNetBnb","waveBuyerStillLongPct","sellStreakBlocks","curBlockTotalBnb","curBlockSellSharePct","curBlockSellBundleDump"],"early_pullback_hold_refined":["tokenAgeSec","athVsFloorPct","maxDrawdownFromPeakPct","mcapFromPeakPct","postPeakLowAgeSec","reboundFromPostPeakLowPct","upLegNetBnb","waveBuyerStillLongPct","buyTickBnb","anchorTickIsBuy"],"early_sell_absorption_rebound":["tokenAgeSec","actTotalBnb","tradesPerSecSinceLaunch","firstBlockBuySupplyPct","currentVsLaunchPct","tradedBlkCount","prevBlockSellSharePct","prevBlockChgPct","sellStreakBlocks","curBlockTotalBnb","curBlockSellSharePct","curBlockChgPct"],"normal":[]}"##;
const EXPECTED_SELL_REFS: &str = r##"{"market_maker_loss":["boughtByPointType","market_maker_rhythm_pit","mm_early_organic_momentum","high_momentum_cool_turnover","market_maker_regular_pit","mm_early_confirm","mm_early_sellpoint_block","market_maker_late_pit","mm_early_sellpoint_famous","mm_early_sellpoint_peakcap","mm_early_sellpoint_effective_buy","mm_early_absorption_rebound","mm_early_sellpoint","mm_early_organic_absorption","profitPercent"],"mega_cap":["boughtByPointType","market_maker_rhythm_pit","mm_early_organic_momentum","high_momentum_cool_turnover","market_maker_regular_pit","mm_early_confirm","mm_early_sellpoint_block","market_maker_late_pit","mm_early_sellpoint_famous","mm_early_sellpoint_peakcap","mm_early_sellpoint_effective_buy","mm_early_absorption_rebound","mm_early_sellpoint","mm_early_organic_absorption","marketCap","tokenAgeAtMcap40Sec"],"ultra_cap":["marketCap"],"high_cap":["marketCap"],"mid_cap":["marketCap"],"low_cap":["marketCap"],"normal":[]}"##;
const JS_CONSTANTS: &str = r##"{"pointConditions":{"EARLY_PULLBACK_HOLD_REFINED_CONDITION":"tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND buyTickBnb >= 0.1 AND anchorTickIsBuy == 1","EPR_ABSORPTION_CONDITION":"tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0","MM_EARLY_ORGANIC_ABSORPTION_CONDITION":"tokenAgeSec >= 3 AND secSinceOrganicShape >= 20 AND secSinceOrganicShape <= 30 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0","MM_EARLY_SELLPOINT_BLOCK_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0","MM_EARLY_SELLPOINT_FAMOUS_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND recentFamousSellBnb <= 0.795","MM_EARLY_SELLPOINT_PEAKCAP_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50","MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND curBlockBuyBnb >= 0.05","MM_EARLY_ABSORPTION_REBOUND_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockBuyBnb >= 0.2 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5","MM_EARLY_SELLPOINT_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50","EARLY_SELL_ABSORPTION_REBOUND_CONDITION":"tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND firstBlockBuySupplyPct < 25 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5","QUIET_HOLD_LOW_TURNOVER_CONDITION":"tokenAgeSec >= 300 AND minMcap180s >= 10 AND actTotalBnb60s <= 1","MM_REGULAR_PIT_CONDITION":"tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8","MM_EARLY_CONFIRM_CONDITION":"tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.3 AND blockGapLe1Pct16 >= 75 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 75 AND currentVsLaunchPct <= 300 AND tradedBlkCount <= 70","MM_ORGANIC_MOMENTUM_BASE_CONDITION":"tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5","MM_EARLY_ORGANIC_MOMENTUM_CONDITION":"tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450","HIGH_MOMENTUM_COOL_TURNOVER_CONDITION":"tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42","LATE_PIT_SHAKEOUT_RECLAIM_CONDITION":"tokenAgeSec >= 90 AND tokenAgeSec < 420 AND sinceFirstTradeSec >= 120 AND lifetimeTradeVolumeBnb >= 8 AND sinceLaunchTrades >= 80 AND actTotalBnb >= 1.4 AND actTotalBnb60s >= 4 AND blockGapLe1Pct64 >= 60 AND bundle2WalletBnbShareWin32Pct >= 60 AND firstBlockBuySupplyPct < 25 AND tradedBlkWin60s >= 16 AND minMaxBlockSpan >= 8 AND athVsLaunchPct <= 500 AND currentVsLaunchPct <= 300 AND dipActive == 1 AND dipTriggerDropPct >= -15 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 5","STEADY_TREND_CLIMB_CONDITION":"tokenAgeSec >= 60 AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 AND actTotalBnb30s <= 1.9 AND athVsFloorPct < 150 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) AND freshWalletHoldPct < 80 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)","NOT_BURST_CONDITION":"burstStallMs < 30000 OR burstStallMs IS NULL OR burstWaveSec > 30 OR burstWaveSec IS NULL OR burstWaveBuyBnb < 0.29 OR burstWaveBuyBnb IS NULL OR burstWaveBuyN < 3 OR burstWaveBuyN IS NULL OR burstWaveSellBnb >= 0.049 OR burstWaveSellBnb IS NULL"},"ACTIVITY_LINES":{"midBnb":0.49,"midTraders":2},"BURST_LINES":[{"key":"burstStallMs","op":">=","line":30000},{"key":"burstWaveSec","op":"<=","line":30},{"key":"burstWaveBuyBnb","op":">=","line":0.29},{"key":"burstWaveBuyN","op":">=","line":3},{"key":"burstWaveSellBnb","op":"<","line":0.049}],"STEADY_ONLY_ARM_ACTIVATE":["market_newborn_hot"],"STEADY_TREND_CLIMB_POLICY":{"factorCheckArms":"skip","factorCheckArmActivate":["wash_wallet_cluster","fam_holding_thin","fam_holding_dumping","holder_trend_loss","split_buy_mid","gap_split_shape","late_reheat","crowd_buy_in","rise_leg_too_short","rise_leg_start_high","tiny_buy_crowd","dust_padded_crowd","launch_bundle_dom","dev_unwound","mm_holder_stall","market_newborn_hot"],"actFront":"pass","cheatCheck":"skip","buyPoint":"stuffingOnly"},"sell":[[{"id":"market_maker_loss","active":true,"label":"做市币止损","condition":"(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND profitPercent <= -25","note":"买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）","policy":{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}},{"id":"mega_cap","active":true,"label":"极高市值（价格已经足够高）","condition":"(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180","note":"≥ 40 BNB ≈ $29.8K","policy":{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}},{"id":"ultra_cap","active":true,"label":"超高市值（基本确认金狗）","condition":"marketCap >= 27","note":"27 ~ 40 BNB ≈ $20.1K ~ $29.8K","policy":{}},{"id":"high_cap","active":true,"label":"高市值（已经大涨）","condition":"marketCap >= 13.4","note":"13.4 ~ 27 BNB ≈ $10K ~ $20.1K","policy":{}},{"id":"mid_cap","active":true,"label":"中等市值（小涨幅）","condition":"marketCap >= 8.1","note":"8.1 ~ 13.4 BNB ≈ $6K ~ $10K","policy":{"smartHold":"skip","machineHold":"skip"}},{"id":"low_cap","active":true,"label":"低市值（尚未脱离地面）","condition":"marketCap >= 6","note":"6 ~ 8.1 BNB ≈ $4.5K ~ $6K","policy":{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}},{"id":"normal","active":true,"label":"地板市值（接近发行价）","condition":null,"note":"< 6 BNB ≈ $4.5K 以下（或市值不可得）","policy":{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}}]],"sellCaps":{"lines":{"megaCapBnb":40,"ultraCapBnb":27,"highCapBnb":13.4,"midCapBnb":8.1,"lowCapBnb":6},"usd":745,"maxAge":180,"notes":[[40,"$29.8K"],[27,"$20.1K"],[13.4,"$10K"],[8.1,"$6K"],[6,"$4.5K"],[10,"$7.5K"],[12.5,"$9.3K"]]},"deriveErr":"[pointType] 早买确认判据派生：片段「tradedBlkCount >= 8 AND 」在普通做市币判据中应恰出现一次，实际 0"}"##;
const JS_TRUTH: &str = r##"{
 "empty": {
  "type": "normal",
  "label": "未归入任何类型（丢弃不交易）",
  "policy": {},
  "version": "PT333",
  "snapshot": {}
 },
 "nul": {
  "type": "normal",
  "label": "未归入任何类型（丢弃不交易）",
  "policy": {},
  "version": "PT333",
  "snapshot": {}
 },
 "rhythm": {
  "type": "market_maker_rhythm_pit",
  "label": "强势做市币-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币",
  "policy": {
   "factorCheckArms": "skip",
   "factorCheckArmActivate": [
    "mm_micro_bundle_streak",
    "mm_first_block_small_bundle",
    "mm_uniform_buy_amount",
    "mm_dev_partial_sell",
    "mm_thin_main_blocks",
    "mm_small_bundle_share_high"
   ],
   "actFront": "pass",
   "cheatCheck": "skip",
   "buyPoint": "stuffingOnly"
  },
  "version": "PT333",
  "snapshot": {
   "tokenAgeSec": 10,
   "actTotalBnb": 4,
   "currentVsLaunchPct": 300,
   "tradesPerSecSinceLaunch": 2,
   "blockGapLe1Pct16": 90,
   "bundleBlockDensityPct": 60,
   "firstBlockBuyAmountSharePct": 10,
   "tradedBlkCount": 10,
   "minMaxBlockSpan": 10,
   "bundle2WalletBnbSharePct": 70,
   "launchBundleClusterSharePct": 20,
   "marketBnbPerWallet10m": 1,
   "sinceLaunchTrades": 30,
   "famousBuySharePct": 0,
   "famousHoldSharePct": 0,
   "famousLifetimeBuyN": 0,
   "blockLiquidityMedBnb": 1,
   "blockLiquidityCv": 0.5,
   "top1HolderSupplyPct": 5,
   "top2HolderCircPct": 10,
   "devSelfBuySupplyPct": 0,
   "devHoldSupplyPct": 0
  }
 },
 "rhythmOff": {
  "type": "normal",
  "label": "未归入任何类型（丢弃不交易）",
  "policy": {},
  "version": "PT333",
  "snapshot": {}
 },
 "moynokDefault": {
  "type": "normal",
  "label": "未归入任何类型（丢弃不交易）",
  "policy": {},
  "version": "PT333",
  "snapshot": {}
 },
 "moynokOn": {
  "type": "famous_holder_cold_pit",
  "label": "Famous入场-大户在场-长时间冷寂-有买入的低价坑-二波潜力币",
  "policy": {
   "factorCheckArmExempt": [
    "act_low",
    "holder_trend_loss",
    "arb_bot_holdings"
   ],
   "factorCheckArmActivate": [
    "prior_buyers_gone"
   ],
   "actFront": "pass",
   "cheatCheck": "g23NoSlowGrind",
   "buyPoint": "stuffingOnly"
  },
  "version": "PT333",
  "snapshot": {
   "tokenAgeSec": 600,
   "buyVolumeBnb": 8,
   "currentVsLaunchPct": 25.7,
   "earlyReturn": 25.7,
   "athVsLaunchPct": 76.9,
   "mcapFromPeakPct": 28.8,
   "bigBuyersCount": 9,
   "bigBuyersHeldDust": 7,
   "famousCopyWalletCircPct": 6.44,
   "famousParticipantWallets": 2,
   "actTotalBnb15s": 0.072,
   "actTotalBnb30s": 0.174,
   "actTotalBnb60s": 0.18,
   "actTotalBnb90s": 0.18,
   "actTotalBnb60Ex15Buy": 0,
   "actTotalBnb90Ex60Buy": 0,
   "famousFollowSlotMaxWallets": 4,
   "notoriousWalletCircPct": 18.7,
   "maxTickGapSec": 600,
   "anchorTickIsBuy": 1,
   "anchor15sMaxBuyBnb": 0.006
  }
 },
 "sellEmpty": {
  "type": "normal",
  "label": "地板市值（接近发行价）",
  "policy": {
   "famousHold": "skip",
   "smartHold": "skip",
   "machineHold": "skip"
  },
  "version": "SPT8",
  "snapshot": {},
  "note": "< 6 BNB ≈ $4.5K 以下（或市值不可得）"
 },
 "sell30": {
  "type": "ultra_cap",
  "label": "超高市值（基本确认金狗）",
  "policy": {},
  "version": "SPT8",
  "snapshot": {
   "marketCap": 30
  },
  "note": "27 ~ 40 BNB ≈ $20.1K ~ $29.8K"
 },
 "sellMega": {
  "type": "mega_cap",
  "label": "极高市值（价格已经足够高）",
  "policy": {
   "famousHold": "skip",
   "smartHold": "skip",
   "machineHold": "skip"
  },
  "version": "SPT8",
  "snapshot": {
   "boughtByPointType": "market_maker_regular_pit",
   "marketCap": 50,
   "tokenAgeAtMcap40Sec": 100
  },
  "note": "≥ 40 BNB ≈ $29.8K"
 },
 "sellMegaNonmm": {
  "type": "ultra_cap",
  "label": "超高市值（基本确认金狗）",
  "policy": {},
  "version": "SPT8",
  "snapshot": {
   "marketCap": 50
  },
  "note": "27 ~ 40 BNB ≈ $20.1K ~ $29.8K"
 },
 "sellLoss": {
  "type": "market_maker_loss",
  "label": "做市币止损",
  "policy": {
   "famousHold": "skip",
   "smartHold": "skip",
   "machineHold": "skip"
  },
  "version": "SPT8",
  "snapshot": {
   "boughtByPointType": "mm_early_confirm",
   "profitPercent": -30
  },
  "note": "买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）"
 },
 "sellNull": null,
 "sellOv": {
  "type": "ultra_cap",
  "label": "超高市值（基本确认金狗）",
  "policy": {
   "famousHold": "skip"
  },
  "version": "SPT8",
  "snapshot": {
   "marketCap": 30
  },
  "note": "27 ~ 40 BNB ≈ $20.1K ~ $29.8K"
 }
}"##;
const JS_GATE_ACTIVATION: &str = r##"[{"id":"downtrend_recovery_reentry","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"stall_recovery_reentry","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"famous_holder_cold_pit","a":{"fp":"all","fpExempt":["act_low","holder_trend_loss","arb_bot_holdings"],"fpActiveArms":["prior_buyers_gone"],"tpa":"skip","af":"pass","cheat":"active","cheatRuleset":"g23NoSlowGrind","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":true,"bp":true},"mode":"additive","regular_needed":true},{"id":"strongbacker_solo_dance","a":{"fp":"all","fpExempt":["fam_holding_thin","oversell_residual"],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"active","cheatRuleset":"g23NoE","bp":"full"},"u":{"fp":true,"tpa":false,"af":false,"cheat":true,"bp":true},"mode":"all","regular_needed":true},{"id":"suspected_weak_zhuang","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["wash_wallet_cluster","fam_holding_thin","fam_holding_dumping","holder_trend_loss","split_buy_mid","gap_split_shape","late_reheat","crowd_buy_in","rise_leg_too_short","rise_leg_start_high","tiny_buy_crowd","dust_padded_crowd","launch_bundle_dom","dev_unwound","mm_holder_stall"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":true},{"id":"smart_money_trend_climb","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["wash_wallet_cluster","fam_holding_thin","fam_holding_dumping","holder_trend_loss","split_buy_mid","gap_split_shape","late_reheat","crowd_buy_in","rise_leg_too_short","rise_leg_start_high","tiny_buy_crowd","dust_padded_crowd","launch_bundle_dom","dev_unwound","mm_holder_stall"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":true},{"id":"steady_trend_climb","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["wash_wallet_cluster","fam_holding_thin","fam_holding_dumping","holder_trend_loss","split_buy_mid","gap_split_shape","late_reheat","crowd_buy_in","rise_leg_too_short","rise_leg_start_high","tiny_buy_crowd","dust_padded_crowd","launch_bundle_dom","dev_unwound","mm_holder_stall","market_newborn_hot"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":true},{"id":"market_maker_rhythm_pit","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_micro_bundle_streak","mm_first_block_small_bundle","mm_uniform_buy_amount","mm_dev_partial_sell","mm_thin_main_blocks","mm_small_bundle_share_high"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"market_maker_low_pit","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_micro_bundle_streak","mm_first_block_small_bundle","mm_uniform_buy_amount","mm_dev_partial_sell","mm_thin_main_blocks","mm_small_bundle_share_high"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"mm_early_organic_momentum","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_heavy_sell_pressure","mm_giant_buy_block","mm_big_buyer_dumping","mm_dev_partial_sell","mm_exact_roundtrip","mm_thin_main_blocks","mm_holder_stall","mm_holder_recent4_no_growth","mm_early_huge_block_buy","mm_small_bundle_share_high","mm_post_peak_small_buy_dominant","organic_dev_selfbuy_high","organic_max_block_buy_wallets_low"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"high_momentum_cool_turnover","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_heavy_sell_pressure","mm_giant_buy_block","mm_big_buyer_dumping","mm_dev_partial_sell","mm_exact_roundtrip","mm_thin_main_blocks","mm_holder_stall","mm_holder_recent4_no_growth","mm_early_low_exact_sell","dev_unwound","mm_small_bundle_share_high","mm_post_peak_small_buy_dominant","hmct_sybil_cluster_thin","hmct_chg30_overextended","hmct_holders_ex_dust_low"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"mm_early_organic_absorption","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_heavy_sell_pressure","mm_giant_buy_block","mm_big_buyer_dumping","mm_dev_partial_sell","mm_exact_roundtrip","mm_thin_main_blocks","mm_holder_stall","mm_holder_recent4_no_growth","mm_early_huge_block_buy","mm_small_bundle_share_high","mm_post_peak_small_buy_dominant","organic_dev_selfbuy_high","organic_max_block_buy_wallets_low"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"market_maker_regular_pit","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_heavy_sell_pressure","mm_notorious_holder","mm_giant_buy_block","mm_double_giant_block","mm_big_buyer_dumping","mm_fast_block_pull","mm_pulse_leg","mm_burst_then_dry","mm_holder_stall","mm_multi_wallet_bundle","mm_exact_roundtrip","mm_big_block_buy","mm_first_block_pump_fade","mm_thin_main_blocks","mm_tail_quiet","mm_low_block_liquidity","mm_micro_bundle_streak","mm_uniform_buy_amount","mm_dev_partial_sell","mm_holder_recent4_weak","mm_machine_net_buy_heavy","mm_reg_blk_net_buy_weak","mm_reg_act15s_overheated","mm_reg_post_gap_buy_thin","mm_reg_effective_buyers_thin","mm_small_bundle_share_high","mm_post_peak_small_buy_dominant","mm_reg_launch_bundle_cluster_dom"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"mm_early_sellpoint_block","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"mm_early_sellpoint_famous","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"mm_early_sellpoint_peakcap","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"mm_early_sellpoint_effective_buy","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"mm_early_absorption_rebound","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"mm_early_sellpoint","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_early_sellpoint_famous_sell_high","mm_early_fall_leg_stale"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"mm_early_confirm","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["confirm_age_stale","mm_heavy_sell_pressure","mm_notorious_holder","mm_giant_buy_block","mm_double_giant_block","mm_big_buyer_dumping","mm_fast_block_pull","mm_burst_then_dry","mm_holder_stall","mm_early_high_ath","mm_early_low_exact_sell","mm_thin_main_blocks","mm_micro_bundle_streak","mm_uniform_buy_amount","mm_dev_partial_sell","mm_no_buyer_after_first_wave","mm_post_peak_dry","mm_first_big_buy_blocks","mm_first_big_buy_stale","mm_launch_break_big_age","mm_holder_recent4_no_growth","mm_holder_fast_drawdown_rebound","mm_early_real_holders_thin","mm_early_wave_crowd","mm_early_first_block_pump","mm_early_weak_momentum","mm_early_never_dipped_floor","mm_early_low_block_net_buy","mm_early_holders_crowded","mm_early_post_peak_liq_high","mm_early_block_liq_uniform","mm_early_age_since_first_big_buy_recent","mm_early_same_wallet_roundtrip","mm_small_bundle_share_high","mm_post_peak_small_buy_dominant"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"late_pit_shakeout_reclaim","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_exact_roundtrip","mm_micro_bundle_streak","mm_uniform_buy_amount","mm_dev_partial_sell","mm_recent_block_rise","mm_top2_bundle_hold_low"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"market_maker_late_pit","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["mm_late_no_pit_drop","mm_exact_roundtrip","mm_micro_bundle_streak","mm_uniform_buy_amount","mm_dev_partial_sell","mm_recent_block_rise","mm_top2_bundle_hold_low","mm_late_weak_rebound_pit","mm_small_bundle_share_high","mm_post_peak_small_buy_dominant"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"unfired_low_activity","a":{"fp":"all","fpExempt":["act_low"],"fpActiveArms":["crowd_buy_in","rise_leg_absent","spike_end_entry"],"tpa":"skip","af":"active","cheat":"active","cheatRuleset":"g23","bp":"full"},"u":{"fp":true,"tpa":false,"af":true,"cheat":true,"bp":true},"mode":"additive","regular_needed":true},{"id":"quiet_hold_low_turnover","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["quiet_hold_post_bigbuy_churn_high"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"skip"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":false},"mode":"armed","regular_needed":false},{"id":"high_hold_retail","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["hhr_price_vs_mean180_low","high_hold_peak_dry","high_hold_long_gap","high_hold_60s_band","high_hold_mean180_premium","high_hold_thin_roundtrip","high_hold_thin_turnover","high_hold_ma60_deep_fall","high_hold_near_peak_high_cap","high_hold_holder_shrink","high_hold_gap90","high_hold_launch_mcap_dump","high_hold_sell_tick_heavy","high_hold_act90_heavy","high_hold_anchor_whale_buy","high_hold_net_buy_negative","high_hold_sybil_cluster_overhang","high_hold_burst_wave_sell_heavy","high_hold_launch_big_buy_thin","high_hold_rise_concentration_low"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"epr_absorption","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["epr_abs_fall_stale","epr_abs_max_block_buy_wallets_low","epr_abs_mcap_from_peak_high"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"early_pullback_hold_refined","a":{"fp":"skip","fpExempt":[],"fpActiveArms":["epr_rebound_chase_5s_high","epr_gmgn_crowd_high","epr_launch_below_140","epr_launch_above_240","epr_lifetime_volume_high","epr_first_block_pump"],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":true,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"armed","regular_needed":false},{"id":"early_sell_absorption_rebound","a":{"fp":"skip","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"pass","cheat":"skip","cheatRuleset":"g23","bp":"stuffingOnly"},"u":{"fp":false,"tpa":false,"af":false,"cheat":false,"bp":true},"mode":"skip","regular_needed":true},{"id":"normal","a":{"fp":"all","fpExempt":[],"fpActiveArms":[],"tpa":"skip","af":"active","cheat":"active","cheatRuleset":"g23","bp":"full"},"u":{"fp":true,"tpa":false,"af":true,"cheat":true,"bp":true},"mode":"all","regular_needed":true}]"##;

#[test]
fn registry_order_ids_labels_refs_parity() {
    let pts = point_types();
    assert_eq!(pts.len(), 29);
    assert_eq!(pts.last().map(|t| t.id.as_str()), Some("normal"));
    let expected_ids = [
        "downtrend_recovery_reentry", "stall_recovery_reentry", "famous_holder_cold_pit",
        "strongbacker_solo_dance", "suspected_weak_zhuang", "smart_money_trend_climb",
        "steady_trend_climb", "market_maker_rhythm_pit", "market_maker_low_pit",
        "mm_early_organic_momentum", "high_momentum_cool_turnover",
        "mm_early_organic_absorption", "market_maker_regular_pit", "mm_early_sellpoint_block",
        "mm_early_sellpoint_famous", "mm_early_sellpoint_peakcap",
        "mm_early_sellpoint_effective_buy", "mm_early_absorption_rebound", "mm_early_sellpoint",
        "mm_early_confirm", "late_pit_shakeout_reclaim", "market_maker_late_pit",
        "unfired_low_activity", "quiet_hold_low_turnover", "high_hold_retail", "epr_absorption",
        "early_pullback_hold_refined", "early_sell_absorption_rebound", "normal",
    ];
    let got_ids: Vec<&str> = pts.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(got_ids, expected_ids);
    // active defaults: 11 active (10 + normal), 18 inactive
    let active_count = pts.iter().filter(|t| point_type_active_default(t)).count();
    assert_eq!(active_count, 11);
    // premises: exactly 7 types carry premise and all share confirmCondition
    let with_premise: Vec<&str> = pts
        .iter()
        .filter(|t| t.premise.is_some())
        .map(|t| t.id.as_str())
        .collect();
    assert_eq!(
        with_premise,
        vec![
            "mm_early_sellpoint_block",
            "mm_early_sellpoint_famous",
            "mm_early_sellpoint_peakcap",
            "mm_early_sellpoint_effective_buy",
            "mm_early_absorption_rebound",
            "mm_early_sellpoint",
            "mm_early_confirm"
        ]
    );
    for t in pts.iter().filter(|t| t.premise.is_some()) {
        let p = t.premise.as_ref().unwrap();
        assert_eq!(p.prop("confirmType"), JsVal::str("market_maker_regular_pit"));
        assert_eq!(p.prop("timeoutSec"), JsVal::Number(3.0));
        assert_eq!(p.prop("confirmGate"), JsVal::Bool(false));
        assert_eq!(
            p.prop("confirmCondition"),
            JsVal::str(mm_early_confirm_condition())
        );
    }
    assert_eq!(point_type_active_default(&point_entry("normal")), true);
    assert_eq!(point_type_active_default(&point_entry("steady_trend_climb")), false);
    assert_eq!(point_type_active_default(&point_entry("quiet_hold_low_turnover")), true);

    // refs parity (quirk: identifier tokens inside quoted literals included)
    let expected: serde_json::Value = serde_json::from_str(EXPECTED_POINT_REFS).unwrap();
    let runtime = point_type_runtime();
    for (idx, t) in pts.iter().enumerate() {
        let want = expected.get(&t.id).unwrap_or_else(|| panic!("no expected refs for {}", t.id));
        let got = point_type_refs(t);
        let got_json = serde_json::to_value(&got).unwrap();
        assert_json_eq(&got_json, want.clone(), &format!("refs {}", t.id));
        assert_eq!(runtime.refs(idx), got.as_slice(), "runtime refs {}", t.id);
        assert_eq!(runtime.condition_text(idx), t.condition.as_deref());
        assert_eq!(point_type_condition_text(t), t.condition.as_deref());
        assert!(runtime.parse_error(idx).is_none(), "baseline condition must parse: {}", t.id);
    }
    // exact refs count summary from Appendix B
    let counts = [
        27, 29, 21, 18, 27, 27, 26, 22, 19, 12, 13, 6, 10, 14, 15, 15, 15, 18, 15, 10, 16, 17, 9,
        3, 16, 12, 10, 12, 0,
    ];
    for (t, want) in pts.iter().zip(counts) {
        assert_eq!(point_type_refs(t).len(), want, "refs count {}", t.id);
    }
    // downtrend_recovery_reentry refs from spec §1.5 (exact order)
    assert_eq!(
        point_type_refs(&point_entry("downtrend_recovery_reentry")),
        vec![
            "boughtByPointType", "market_maker_rhythm_pit", "mm_early_organic_momentum",
            "high_momentum_cool_turnover", "market_maker_regular_pit", "mm_early_confirm",
            "mm_early_sellpoint_block", "market_maker_late_pit", "mm_early_sellpoint_famous",
            "mm_early_sellpoint_peakcap", "mm_early_sellpoint_effective_buy",
            "mm_early_absorption_rebound", "mm_early_sellpoint", "mm_early_organic_absorption",
            "lastExitKind", "downtrend", "riseLegSec", "chg5Pct", "chg10Pct", "chg30Pct",
            "surgeStartSec", "riseLegAmplPct", "riseConcentrationPct", "tradedBlkConcPct",
            "tradedBlkChg5Pct", "secSinceLastExit", "currentVsLaunchPct"
        ]
    );
    assert_eq!(point_type_refs(&point_entry("normal")), Vec::<String>::new());

    // sell registry parity against JS oracle (conditions expanded text / note / policy)
    let oracle: serde_json::Value = serde_json::from_str(JS_CONSTANTS).unwrap();
    let sell_want = oracle["sell"][0].clone();
    let sells = sell_point_types();
    assert_eq!(sells.len(), 7);
    let srt = sell_point_type_runtime();
    let expected_sell_refs: serde_json::Value = serde_json::from_str(EXPECTED_SELL_REFS).unwrap();
    for (i, t) in sells.iter().enumerate() {
        let want = &sell_want[i];
        assert_eq!(t.id, want["id"].as_str().unwrap());
        assert_eq!(t.active, want["active"].as_bool().unwrap());
        assert_eq!(t.label, want["label"].as_str().unwrap());
        assert_eq!(t.note, want["note"].as_str().unwrap());
        let cond = sell_point_type_condition_text(t);
        match &want["condition"] {
            serde_json::Value::Null => assert!(cond.is_none()),
            serde_json::Value::String(s) => assert_eq!(cond, Some(s.as_str()), "sell condition {}", t.id),
            other => panic!("unexpected condition json: {other}"),
        }
        assert_eq!(
            serde_json::to_value(t.policy.to_fixture_json()).unwrap(),
            want["policy"],
            "sell policy {}",
            t.id
        );
        let want_refs = &expected_sell_refs[t.id];
        assert_json_eq(
            &serde_json::to_value(sell_point_type_refs(t)).unwrap(),
            want_refs.clone(),
            &format!("sell refs {}", t.id),
        );
        assert_eq!(srt.refs(i), sell_point_type_refs(t).as_slice());
        assert!(srt.parse_error(i).is_none());
        assert_eq!(srt.condition_text(i), cond);
    }
    // sell note contains USD (non-empty)
    for t in sells {
        assert!(!t.note.is_empty());
    }
}

#[test]
fn point_and_sell_condition_constants_derive_parity() {
    let oracle: serde_json::Value = serde_json::from_str(JS_CONSTANTS).unwrap();
    let conds = &oracle["pointConditions"];
    for name in [
        "EARLY_PULLBACK_HOLD_REFINED_CONDITION",
        "EPR_ABSORPTION_CONDITION",
        "MM_EARLY_ORGANIC_ABSORPTION_CONDITION",
        "MM_EARLY_SELLPOINT_BLOCK_CONDITION",
        "MM_EARLY_SELLPOINT_FAMOUS_CONDITION",
        "MM_EARLY_SELLPOINT_PEAKCAP_CONDITION",
        "MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION",
        "MM_EARLY_ABSORPTION_REBOUND_CONDITION",
        "MM_EARLY_SELLPOINT_CONDITION",
        "EARLY_SELL_ABSORPTION_REBOUND_CONDITION",
        "QUIET_HOLD_LOW_TURNOVER_CONDITION",
        "MM_REGULAR_PIT_CONDITION",
        "MM_EARLY_CONFIRM_CONDITION",
        "MM_ORGANIC_MOMENTUM_BASE_CONDITION",
        "MM_EARLY_ORGANIC_MOMENTUM_CONDITION",
        "HIGH_MOMENTUM_COOL_TURNOVER_CONDITION",
        "LATE_PIT_SHAKEOUT_RECLAIM_CONDITION",
        "STEADY_TREND_CLIMB_CONDITION",
        "NOT_BURST_CONDITION",
    ] {
        let want = conds[name].as_str().unwrap_or_else(|| panic!("missing {name}"));
        let got = condition_constant(name).unwrap_or_else(|| panic!("unknown const {name}"));
        assert_eq!(got, want, "constant {name}");
    }
    // MM_EARLY_CONFIRM_CONDITION exact spec string (290 chars)
    let expected_early_confirm = "tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.3 AND blockGapLe1Pct16 >= 75 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 75 AND currentVsLaunchPct <= 300 AND tradedBlkCount <= 70";
    assert_eq!(mm_early_confirm_condition(), expected_early_confirm);
    assert_eq!(mm_early_confirm_condition().chars().count(), 290);
    assert_eq!(derive_early_confirm_condition(None).unwrap(), expected_early_confirm);
    assert_eq!(
        derive_early_confirm_condition(Some(mm_regular_pit_condition())).unwrap(),
        expected_early_confirm
    );
    assert_eq!(
        derive_early_confirm_condition(Some("tokenAgeSec >= 3")).unwrap_err(),
        "[pointType] 早买确认判据派生：片段「tradedBlkCount >= 8 AND 」在普通做市币判据中应恰出现一次，实际 0"
    );
    // second-stage fragment error (missing `actTotalBnb >= 2.5`)
    let no_act = "tradedBlkCount >= 8 AND tokenAgeSec >= 3 AND minMaxBlockSpan >= 8";
    assert_eq!(
        derive_early_confirm_condition(Some(no_act)).unwrap_err(),
        "[pointType] 早买确认判据派生：片段「actTotalBnb >= 2.5」在普通做市币判据中应恰出现一次，实际 0"
    );
    // duplicate fragment error
    let dup = format!("{} AND tradedBlkCount >= 8 AND ", mm_regular_pit_condition());
    assert_eq!(
        derive_early_confirm_condition(Some(&dup)).unwrap_err(),
        "[pointType] 早买确认判据派生：片段「tradedBlkCount >= 8 AND 」在普通做市币判据中应恰出现一次，实际 2"
    );
    // registry entry 19 condition is NOT the derived string (12-clause literal, age>=4)
    assert_ne!(point_entry("mm_early_confirm").condition.as_deref(), Some(expected_early_confirm));
    // derived relations among sellpoint constants
    let block = mm_early_sellpoint_block_condition();
    assert_eq!(
        mm_early_sellpoint_famous_condition(),
        format!("{} AND recentFamousSellBnb <= 0.795", block)
    );
    assert_eq!(
        mm_early_sellpoint_peakcap_condition(),
        format!("{} AND peakMcapBnb <= 50", block)
    );
    assert_eq!(
        mm_early_sellpoint_effective_buy_condition(),
        format!("{} AND curBlockBuyBnb >= 0.05", block)
    );
    assert_eq!(mm_early_sellpoint_condition(), mm_early_sellpoint_peakcap_condition());
    assert_eq!(
        mm_early_organic_momentum_condition(),
        format!(
            "{} AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450",
            mm_organic_momentum_base_condition()
        )
    );
    assert_eq!(
        high_momentum_cool_turnover_condition(),
        format!(
            "{} AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42",
            mm_organic_momentum_base_condition()
        )
    );
    assert_eq!(
        steady_trend_climb_condition(),
        point_entry("steady_trend_climb").condition.as_deref().unwrap()
    );
    // ACTIVITY_LINES / BURST_LINES / STEADY_ONLY / STEADY policy
    assert_eq!(ACTIVITY_LINES.mid_bnb, 0.49);
    assert_eq!(ACTIVITY_LINES.mid_traders, 2.0);
    assert_eq!(
        activity_lines_js().to_fixture_json(),
        oracle["ACTIVITY_LINES"]
    );
    assert_eq!(burst_lines_js().to_fixture_json(), oracle["BURST_LINES"]);
    assert_eq!(BURST_LINES.len(), 5);
    assert_eq!(
        STEADY_ONLY_ARM_ACTIVATE.to_vec(),
        vec!["market_newborn_hot"]
    );
    assert_eq!(
        steady_only_arm_activate_js().to_fixture_json(),
        oracle["STEADY_ONLY_ARM_ACTIVATE"]
    );
    assert_eq!(
        steady_trend_climb_policy().to_fixture_json(),
        oracle["STEADY_TREND_CLIMB_POLICY"]
    );
    assert_eq!(
        steady_trend_climb_policy().to_fixture_json(),
        point_entry("steady_trend_climb").policy.to_fixture_json()
    );
    // JS oracle deriveErr (if present) matches
    if let Some(s) = oracle.get("deriveErr").and_then(|v| v.as_str()) {
        assert_eq!(s, "[pointType] 早买确认判据派生：片段「tradedBlkCount >= 8 AND 」在普通做市币判据中应恰出现一次，实际 0");
    }
    // sellCapUsdNote table from oracle
    if let Some(notes) = oracle.get("sellCaps").and_then(|v| v.get("notes")).and_then(|v| v.as_array()) {
        for pair in notes {
            let arr = pair.as_array().expect("note pair");
            let bnb = arr[0].as_f64().unwrap();
            let want = arr[1].as_str().unwrap();
            assert_eq!(richer_core::fa_shared_constants::sell_cap_usd_note(bnb), want);
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. classifyPointType — truth / activation / ladder / snapshot / quirks
// ─────────────────────────────────────────────────────────────────────────────

fn truth_expect(key: &str) -> serde_json::Value {
    let v: serde_json::Value = serde_json::from_str(JS_TRUTH).unwrap();
    v[key].clone()
}

fn effective_active_map() -> OrderedMap {
    effective_point_type_active(None)
}

fn active_with(map: &OrderedMap, overrides: &[(&str, bool)]) -> OrderedMap {
    let mut out = map.clone();
    for (id, val) in overrides {
        out.insert((*id).to_string(), JsVal::Bool(*val));
    }
    out
}

fn info_json(info: &PointTypeInfo) -> serde_json::Value {
    info.to_fixture_json()
}

#[test]
fn classify_point_truth_examples_match_js() {
    let rhythm_factors = verdict_rhythm_factors();
    let active = effective_active_map();
    let cases: Vec<(&str, serde_json::Value)> = vec![
        (
            "empty",
            info_json(&classify_point_type(&FactorResults::empty_object(), None).unwrap()),
        ),
        (
            "nul",
            info_json(&classify_point_type(&FactorResults::Null, Some(&active)).unwrap()),
        ),
        (
            "rhythm",
            info_json(&classify_point_type(&rhythm_factors, Some(&active)).unwrap()),
        ),
        (
            "rhythmOff",
            info_json(
                &classify_point_type(
                    &rhythm_factors,
                    Some(&active_with(&active, &[("market_maker_rhythm_pit", false)])),
                )
                .unwrap(),
            ),
        ),
        (
            "moynokDefault",
            info_json(&classify_point_type(&verdict_moynok_factors(), Some(&active)).unwrap()),
        ),
        (
            "moynokOn",
            info_json(
                &classify_point_type(
                    &verdict_moynok_factors(),
                    Some(&active_with(&active, &[("famous_holder_cold_pit", true)])),
                )
                .unwrap(),
            ),
        ),
    ];
    for (key, got) in cases {
        assert_json_eq(&got, truth_expect(key), key);
    }
    // undefined factorResults → normal (evaluate throws on undefined properties)
    let info = classify_point_type(&FactorResults::Undefined, Some(&active)).unwrap();
    assert_eq!(info.type_id, "normal");
    assert_eq!(info_json(&info), truth_expect("empty"));
    assert_eq!(info.version, "PT333");
    assert!(info.snapshot.is_empty());
    // policy is the registry object reference (Arc identity preserved)
    let info = classify_point_type(&rhythm_factors, Some(&active)).unwrap();
    let entry = point_entry("market_maker_rhythm_pit");
    match (&info.policy, &entry.policy) {
        (JsVal::Object(a), JsVal::Object(b)) => assert!(Arc::ptr_eq(a, b)),
        _ => panic!("policy must be object"),
    }
    // snapshot key order = refs order (22 keys provided in spec rhythm frame)
    let snap_keys: Vec<&str> = info.snapshot.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(
        snap_keys,
        vec![
            "tokenAgeSec", "actTotalBnb", "currentVsLaunchPct", "tradesPerSecSinceLaunch",
            "blockGapLe1Pct16", "bundleBlockDensityPct", "firstBlockBuyAmountSharePct",
            "tradedBlkCount", "minMaxBlockSpan", "bundle2WalletBnbSharePct",
            "launchBundleClusterSharePct", "marketBnbPerWallet10m", "sinceLaunchTrades",
            "famousBuySharePct", "famousHoldSharePct", "famousLifetimeBuyN",
            "blockLiquidityMedBnb", "blockLiquidityCv", "top1HolderSupplyPct",
            "top2HolderCircPct", "devSelfBuySupplyPct", "devHoldSupplyPct"
        ]
    );
    // normal snapshot is always {} and jump to normal doesn't evaluate later types
    let n = classify_point_type(&FactorResults::empty_object(), None).unwrap();
    assert_eq!(n.type_id, "normal");
    assert!(n.snapshot.is_empty());
    assert_eq!(n.policy, JsVal::object());
}

fn verdict_rhythm_factors() -> FactorResults {
    FactorResults::from_object_pairs([
        ("tokenAgeSec", JsValue::Number(10.0)),
        ("actTotalBnb", JsValue::Number(4.0)),
        ("currentVsLaunchPct", JsValue::Number(300.0)),
        ("tradesPerSecSinceLaunch", JsValue::Number(2.0)),
        ("blockGapLe1Pct16", JsValue::Number(90.0)),
        ("bundleBlockDensityPct", JsValue::Number(60.0)),
        ("firstBlockBuyAmountSharePct", JsValue::Number(10.0)),
        ("tradedBlkCount", JsValue::Number(10.0)),
        ("minMaxBlockSpan", JsValue::Number(10.0)),
        ("bundle2WalletBnbSharePct", JsValue::Number(70.0)),
        ("launchBundleClusterSharePct", JsValue::Number(20.0)),
        ("marketBnbPerWallet10m", JsValue::Number(1.0)),
        ("sinceLaunchTrades", JsValue::Number(30.0)),
        ("famousBuySharePct", JsValue::Number(0.0)),
        ("famousHoldSharePct", JsValue::Number(0.0)),
        ("famousLifetimeBuyN", JsValue::Number(0.0)),
        ("blockLiquidityMedBnb", JsValue::Number(1.0)),
        ("blockLiquidityCv", JsValue::Number(0.5)),
        ("top1HolderSupplyPct", JsValue::Number(5.0)),
        ("top2HolderCircPct", JsValue::Number(10.0)),
        ("devSelfBuySupplyPct", JsValue::Number(0.0)),
        ("devHoldSupplyPct", JsValue::Number(0.0)),
    ])
}

fn verdict_moynok_factors() -> FactorResults {
    FactorResults::from_object_pairs([
        ("tokenAgeSec", JsValue::Number(600.0)),
        ("buyVolumeBnb", JsValue::Number(8.0)),
        ("currentVsLaunchPct", JsValue::Number(25.7)),
        ("athVsLaunchPct", JsValue::Number(76.9)),
        ("mcapFromPeakPct", JsValue::Number(28.8)),
        ("bigBuyersCount", JsValue::Number(9.0)),
        ("bigBuyersHeldDust", JsValue::Number(7.0)),
        ("famousCopyWalletCircPct", JsValue::Number(6.44)),
        ("famousParticipantWallets", JsValue::Number(2.0)),
        ("actTotalBnb15s", JsValue::Number(0.072)),
        ("actTotalBnb30s", JsValue::Number(0.174)),
        ("actTotalBnb60s", JsValue::Number(0.18)),
        ("actTotalBnb90s", JsValue::Number(0.18)),
        ("famousFollowSlotMaxWallets", JsValue::Number(4.0)),
        ("notoriousWalletCircPct", JsValue::Number(18.7)),
        ("actTotalBnb60Ex15Buy", JsValue::Number(0.0)),
        ("actTotalBnb90Ex60Buy", JsValue::Number(0.0)),
        ("anchorTickIsBuy", JsValue::Number(1.0)),
        ("anchor15sMaxBuyBnb", JsValue::Number(0.006)),
        ("earlyReturn", JsValue::Number(25.7)),
        ("maxTickGapSec", JsValue::Number(600.0)),
        ("tradeCount", JsValue::Number(20.0)),
    ])
}

#[test]
fn classify_all_29_types_isolated_positive_and_near_miss() {
    let empty = FactorResults::empty_object();
    // normal isolated
    let n = classify_point_type(&empty, Some(&iso_point("normal"))).unwrap();
    assert_eq!(n.type_id, "normal");
    assert!(n.snapshot.is_empty());

    for t in point_types() {
        if t.id == "normal" {
            continue;
        }
        let (factors, env) = solve_type(&t.id);
        let iso = iso_point(&t.id);
        let info = classify_point_type(&factors, Some(&iso))
            .unwrap_or_else(|| panic!("isolated {} did not hit", t.id));
        assert_eq!(info.type_id, t.id, "isolated positive {}", t.id);
        assert_eq!(info.label, t.label);
        assert_eq!(info.version, "PT333");
        assert_eq!(info.policy, t.policy);
        // snapshot = refs ∩ factor keys, in refs order
        let refs = point_type_refs(&t);
        let want_keys: Vec<String> = refs
            .into_iter()
            .filter(|k| contains_key(&factors, k))
            .collect();
        let got_keys: Vec<String> = info.snapshot.iter().map(|(k, _)| k.clone()).collect();
        assert_eq!(got_keys, want_keys, "snapshot keys {}", t.id);

        // inactive types are skipped by default registry table, hit when explicitly enabled
        let default_active = effective_active_map();
        if !point_type_active_default(&t) {
            let default_info = classify_point_type(&factors, Some(&default_active));
            let is_target = default_info.as_ref().map(|i| i.type_id == t.id).unwrap_or(false);
            assert!(!is_target, "inactive {} must not hit under default table", t.id);
        }

        // near miss: mutating one constrained key so the condition evaluates false
        let cond = t.condition.as_deref().unwrap();
        let mut found = false;
        let candidates = [
            JsValue::Number(1e9),
            JsValue::Number(-1e9),
            JsValue::Null,
            JsValue::String("__miss__".to_string()),
            JsValue::Bool(false),
        ];
        for key in env.keys() {
            for cand in &candidates {
                let f2 = factors_with(&factors, vec![(key.clone(), cand.clone())]);
                if !eval_condition(cond, &f2) {
                    let near = classify_point_type(&f2, Some(&iso));
                    assert_eq!(
                        near.map(|i| i.type_id),
                        Some("normal".to_string()),
                        "near-miss {} key {}",
                        t.id,
                        key
                    );
                    found = true;
                    break;
                }
            }
            if found {
                break;
            }
        }
        assert!(found, "near-miss not found for {}", t.id);
    }
}

#[test]
fn classify_activation_tables_and_has_own_property_semantics() {
    let rhythm_factors = verdict_rhythm_factors();
    // effectivePointTypeActive(none) has all 29 keys in registry order
    let eff = effective_point_type_active(None);
    assert_eq!(eff.entries().len(), 29);
    assert!(active_lookup(&eff, "market_maker_rhythm_pit") == Some(true));
    assert!(active_lookup(&eff, "steady_trend_climb") == Some(false));

    // null activeById == registry defaults; empty map == registry defaults (hasOwnProperty miss)
    let by_null = classify_point_type(&rhythm_factors, None).unwrap();
    let by_empty = classify_point_type(&rhythm_factors, Some(&empty_map())).unwrap();
    assert_eq!(by_null.type_id, "market_maker_rhythm_pit");
    assert_eq!(by_empty.type_id, "market_maker_rhythm_pit");

    // missing-key fallback: partial table {rhythm:false} keeps other registry defaults
    let mut partial = OrderedMap::new();
    partial.insert("market_maker_rhythm_pit".to_string(), JsVal::Bool(false));
    assert_eq!(
        classify_point_type(&rhythm_factors, Some(&partial)).unwrap().type_id,
        "normal"
    );
    // strict === true only: non-boolean truthy value does NOT activate / deactivate
    let mut non_bool = OrderedMap::new();
    non_bool.insert("famous_holder_cold_pit".to_string(), JsVal::Number(1.0));
    assert_eq!(
        classify_point_type(&verdict_moynok_factors(), Some(&non_bool)).unwrap().type_id,
        "normal"
    );
    let mut str_bool = OrderedMap::new();
    str_bool.insert("known".to_string(), JsVal::str("true"));
    assert_eq!(str_bool.get("known"), Some(&JsVal::str("true")));

    // isolation table: 29 keys all present; enabling each inactive hits, disabling each active falls to normal
    for t in point_types() {
        let iso = iso_point(&t.id);
        assert_eq!(iso.entries().len(), 29, "isolation table must have 29 keys");
        if t.id == "normal" {
            continue;
        }
        let (factors, _) = solve_type(&t.id);
        let info = classify_point_type(&factors, Some(&iso)).unwrap();
        assert_eq!(info.type_id, t.id);
        // disable target in the isolation table → normal (normal stays true)
        let mut off = iso.clone();
        off.insert(t.id.clone(), JsVal::Bool(false));
        let fall = classify_point_type(&factors, Some(&off)).unwrap();
        assert_eq!(fall.type_id, "normal", "disable fallback {}", t.id);
    }

    // normal:false hand-built + all else off → None (unreachable production path, Q4)
    let mut all_off = OrderedMap::new();
    for t in point_types() {
        all_off.insert(t.id.clone(), JsVal::Bool(false));
    }
    assert!(classify_point_type(&rhythm_factors, Some(&all_off)).is_none());
    assert!(classify_point_type(&FactorResults::empty_object(), Some(&all_off)).is_none());
    // normal disabled but other type still hits → that type returned
    let mut rhy_only = iso_point("market_maker_rhythm_pit");
    rhy_only.insert("normal".to_string(), JsVal::Bool(false));
    assert_eq!(
        classify_point_type(&rhythm_factors, Some(&rhy_only)).unwrap().type_id,
        "market_maker_rhythm_pit"
    );
}

#[test]
fn classify_ladder_order_overlaps() {
    // 1) rhythm beats regular on overlapping frame; disabling rhythm falls to regular
    let rhythm_factors = verdict_rhythm_factors();
    let active = effective_active_map();
    assert_eq!(
        classify_point_type(&rhythm_factors, Some(&active)).unwrap().type_id,
        "market_maker_rhythm_pit"
    );
    assert_eq!(
        classify_point_type(
            &rhythm_factors,
            Some(&active_with(&active, &[("market_maker_rhythm_pit", false)]))
        )
        .unwrap()
        .type_id,
        "normal"
    );
    // regular isolated frame hits regular (earlier active organic/HMCT miss)
    let (regular_fr, _) = solve_type("market_maker_regular_pit");
    assert_eq!(
        classify_point_type(&regular_fr, Some(&active)).unwrap().type_id,
        "market_maker_regular_pit"
    );

    // 2) mm_early_sellpoint_block beats mm_early_confirm; disabling block falls to confirm
    let (block_fr, _) = solve_type("mm_early_sellpoint_block");
    let block_on = active_with(&active, &[("mm_early_sellpoint_block", true)]);
    assert_eq!(
        classify_point_type(&block_fr, Some(&block_on)).unwrap().type_id,
        "mm_early_sellpoint_block"
    );
    let block_off = active_with(&active, &[("mm_early_sellpoint_block", false)]);
    assert_eq!(
        classify_point_type(&block_fr, Some(&block_off)).unwrap().type_id,
        "mm_early_confirm"
    );

    // 3) weak > smart > steady ladder
    let fam_on = active_with(
        &active,
        &[
            ("suspected_weak_zhuang", true),
            ("smart_money_trend_climb", true),
            ("steady_trend_climb", true),
        ],
    );
    let (weak_fr, _) = solve_type("suspected_weak_zhuang");
    let (smart_fr, _) = solve_type("smart_money_trend_climb");
    let (steady_fr, _) = solve_type("steady_trend_climb");
    assert_eq!(
        classify_point_type(&weak_fr, Some(&fam_on)).unwrap().type_id,
        "suspected_weak_zhuang"
    );
    let weak_off = active_with(&fam_on, &[("suspected_weak_zhuang", false)]);
    assert_eq!(
        classify_point_type(&weak_fr, Some(&weak_off)).unwrap().type_id,
        "steady_trend_climb"
    );
    assert_eq!(
        classify_point_type(&smart_fr, Some(&fam_on)).unwrap().type_id,
        "smart_money_trend_climb"
    );
    let smart_off = active_with(&fam_on, &[("smart_money_trend_climb", false)]);
    assert_eq!(
        classify_point_type(&smart_fr, Some(&smart_off)).unwrap().type_id,
        "steady_trend_climb"
    );
    assert_eq!(
        classify_point_type(&steady_fr, Some(&fam_on)).unwrap().type_id,
        "steady_trend_climb"
    );

    // 4) quiet_hold_low_turnover (23) beats high_hold_retail (24) on overlap; disable quiet → HHR
    let (hhr_fr, _) = solve_type("high_hold_retail");
    let overlap = factors_with(
        &hhr_fr,
        vec![
            ("tokenAgeSec".to_string(), JsValue::Number(300.0)),
            ("minMcap180s".to_string(), JsValue::Number(10.0)),
            ("actTotalBnb60s".to_string(), JsValue::Number(1.0)),
        ],
    );
    let hhr_on = active_with(&active, &[("high_hold_retail", true)]);
    assert_eq!(
        classify_point_type(&overlap, Some(&hhr_on)).unwrap().type_id,
        "quiet_hold_low_turnover"
    );
    let quiet_off = active_with(&hhr_on, &[("quiet_hold_low_turnover", false)]);
    assert_eq!(
        classify_point_type(&overlap, Some(&quiet_off)).unwrap().type_id,
        "high_hold_retail"
    );
}

#[test]
fn classify_snapshot_quirks_and_map_inputs() {
    // downtrend frame + quoted-token keys + null/undefined values
    let (base_fr, _) = solve_type("downtrend_recovery_reentry");
    let factors = factors_with(
        &base_fr,
        vec![
            ("downtrend".to_string(), JsValue::Number(1.0)),
            ("market_maker_rhythm_pit".to_string(), JsValue::String("junk".into())),
            ("tradedBlkConcPct".to_string(), JsValue::Null),
            ("tradedBlkChg5Pct".to_string(), JsValue::Undefined),
            ("stall".to_string(), JsValue::Number(2.0)),
        ],
    );
    let cond = point_entry("downtrend_recovery_reentry").condition.unwrap();
    assert!(eval_condition(&cond, &factors), "quirk frame must satisfy condition");
    let info = classify_point_type(&factors, Some(&iso_point("downtrend_recovery_reentry"))).unwrap();
    assert_eq!(info.type_id, "downtrend_recovery_reentry");
    let keys: Vec<&str> = info.snapshot.iter().map(|(k, _)| k.as_str()).collect();
    // refs order: boughtByPointType, 13 ids, lastExitKind, downtrend, riseLegSec, ...,
    // tradedBlkConcPct, tradedBlkChg5Pct, secSinceLastExit, currentVsLaunchPct
    let refs = point_type_refs(&point_entry("downtrend_recovery_reentry"));
    let want_keys: Vec<String> = refs.iter().filter(|k| contains_key(&factors, k)).cloned().collect();
    assert_eq!(keys, want_keys.iter().map(|s| s.as_str()).collect::<Vec<_>>());
    // `market_maker_rhythm_pit` id key (quoted token) included with its value
    let v = info.to_fixture_json();
    assert_eq!(v["snapshot"]["market_maker_rhythm_pit"], serde_json::json!("junk"));
    assert_eq!(v["snapshot"]["downtrend"], serde_json::json!(1));
    assert_eq!(v["snapshot"]["tradedBlkConcPct"], serde_json::Value::Null);
    assert_eq!(v["snapshot"]["tradedBlkChg5Pct"], serde_json::json!({"$jsUndefined": true}));
    // `stall` is not in downtrend refs → not in snapshot
    assert!(v["snapshot"].get("stall").is_none());

    // stall_recovery_reentry quoted `stall` token key included
    let (stall_base, _) = solve_type("stall_recovery_reentry");
    let stall_fr = factors_with(&stall_base, vec![("stall".to_string(), JsValue::Number(2.0))]);
    let sinfo = classify_point_type(&stall_fr, Some(&iso_point("stall_recovery_reentry"))).unwrap();
    assert_eq!(sinfo.type_id, "stall_recovery_reentry");
    assert_eq!(
        sinfo.to_fixture_json()["snapshot"]["stall"],
        serde_json::json!(2)
    );

    // Map factorResults: evaluation hits, snapshot stays {} (JS `'k' in map` false)
    let map_fr = FactorResults::Map(vec![
        (JsValue::String("tokenAgeSec".into()), JsValue::Number(300.0)),
        (JsValue::String("minMcap180s".into()), JsValue::Number(10.0)),
        (JsValue::String("actTotalBnb60s".into()), JsValue::Number(1.0)),
    ]);
    let minfo = classify_point_type(&map_fr, None).unwrap();
    assert_eq!(minfo.type_id, "quiet_hold_low_turnover");
    assert!(minfo.snapshot.is_empty());

    // missing keys vs explicit null both satisfy IS NULL, but snapshot differs
    let (dev_base, _) = solve_type("suspected_weak_zhuang");
    // use a simpler OR IS NULL check via strongbacker? Direct quiet_hold has no IS NULL.
    // Use famous_holder_cold_pit: anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03;
    // use steady_trend_climb: sinceLastFamousBigBuySec > 60 OR IS NULL.
    let (steady_fr, _) = solve_type("steady_trend_climb");
    let mut missing_fr = steady_fr.clone();
    // remove sinceLastFamousBigBuySec from object
    if let FactorResults::Object(obj) = &steady_fr {
        let pairs: Vec<(String, JsValue)> = obj
            .iter()
            .filter(|(k, _)| k.as_ref() != "sinceLastFamousBigBuySec")
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect();
        missing_fr = FactorResults::from_object_pairs(pairs);
    }
    let null_fr = factors_with(&steady_fr, vec![("sinceLastFamousBigBuySec".to_string(), JsValue::Null)]);
    let iso_steady = iso_point("steady_trend_climb");
    let m_info = classify_point_type(&missing_fr, Some(&iso_steady)).unwrap();
    let n_info = classify_point_type(&null_fr, Some(&iso_steady)).unwrap();
    assert_eq!(m_info.type_id, "steady_trend_climb");
    assert_eq!(n_info.type_id, "steady_trend_climb");
    assert!(!m_info.snapshot.iter().any(|(k, _)| k == "sinceLastFamousBigBuySec"));
    assert!(n_info
        .snapshot
        .iter()
        .any(|(k, v)| k == "sinceLastFamousBigBuySec" && matches!(v, JsValue::Null)));
    let _ = dev_base;
}

#[test]
fn classify_runtime_injection_bad_ast_and_bad_active() {
    // bad AST parse error: classify treats type as miss (no throw), continues to normal
    let mut bad = point_entry("market_maker_rhythm_pit");
    bad.id = "bad_syntax".to_string();
    bad.condition = Some("tokenAgeSec >=".to_string());
    let normal = point_entry("normal");
    let bad_entries = [bad.clone(), normal.clone()];
    let runtime = PointTypeRuntime::from_entries(&bad_entries);
    assert_eq!(runtime.parse_error(0), Some("期望右操作数"));
    assert!(runtime.parse_error(1).is_none());
    let mut active = OrderedMap::new();
    active.insert("bad_syntax".to_string(), JsVal::Bool(true));
    active.insert("normal".to_string(), JsVal::Bool(true));
    let empty = FactorResults::empty_object();
    let info = classify_point_type_with(&empty, Some(&active), &runtime).unwrap();
    assert_eq!(info.type_id, "normal");

    // unknown factor condition: parses, evaluates false, does not panic
    let mut unknown = point_entry("market_maker_rhythm_pit");
    unknown.id = "bad_factor".to_string();
    unknown.condition = Some("zzFake > 1".to_string());
    let unknown_entries = [unknown, normal.clone()];
    let runtime2 = PointTypeRuntime::from_entries(&unknown_entries);
    assert!(runtime2.parse_error(0).is_none());
    let mut active2 = OrderedMap::new();
    active2.insert("bad_factor".to_string(), JsVal::Bool(true));
    active2.insert("normal".to_string(), JsVal::Bool(true));
    let info2 = classify_point_type_with(
        &FactorResults::from_object_pairs([("zzFake", JsValue::Number(5.0))]),
        Some(&active2),
        &runtime2,
    )
    .unwrap();
    // condition is actually satisfiable once factor is known → hits bad_factor
    assert_eq!(info2.type_id, "bad_factor");
    let info3 = classify_point_type_with(&empty, Some(&active2), &runtime2).unwrap();
    assert_eq!(info3.type_id, "normal");

    // runtime from reordered entries / normal-not-last: classify still follows provided order
    let mut reordered = vec![normal];
    reordered.extend(point_types().iter().filter(|t| t.id != "normal").cloned());
    let rt3 = PointTypeRuntime::from_entries(&reordered);
    let info4 = classify_point_type_with(&empty, None, &rt3).unwrap();
    assert_eq!(info4.type_id, "normal");
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. classifySellPointType / overrides / policy merge / effectivePolicyObject
// ─────────────────────────────────────────────────────────────────────────────

fn sell_info_json(info: &SellPointTypeInfo) -> serde_json::Value {
    info.to_fixture_json()
}

fn fr(pairs: Vec<(&str, JsValue)>) -> FactorResults {
    FactorResults::from_object_pairs(pairs)
}

fn num_pairs(pairs: &[(&str, f64)]) -> FactorResults {
    let v: Vec<(&str, JsValue)> = pairs
        .iter()
        .map(|(k, n)| (*k, JsValue::Number(*n)))
        .collect();
    FactorResults::from_object_pairs(v)
}

#[test]
fn classify_sell_truth_boundaries_and_js_examples() {
    // JS truth examples (full object incl. note/policy/version/snapshot)
    let cases: Vec<(&str, Option<SellPointTypeInfo>)> = vec![
        ("sellEmpty", classify_sell_point_type(&FactorResults::empty_object(), None, None)),
        ("sell30", classify_sell_point_type(&num_pairs(&[("marketCap", 30.0)]), None, None)),
        (
            "sellMega",
            classify_sell_point_type(
                &fr(vec![
                    ("marketCap", JsValue::Number(50.0)),
                    ("boughtByPointType", JsValue::String("market_maker_regular_pit".into())),
                    ("tokenAgeAtMcap40Sec", JsValue::Number(100.0)),
                ]),
                None,
                None,
            ),
        ),
        (
            "sellMegaNonmm",
            classify_sell_point_type(
                &fr(vec![
                    ("marketCap", JsValue::Number(50.0)),
                    ("boughtByPointType", JsValue::String("high_hold_retail".into())),
                    ("tokenAgeAtMcap40Sec", JsValue::Number(100.0)),
                ]),
                None,
                None,
            ),
        ),
        (
            "sellLoss",
            classify_sell_point_type(
                &fr(vec![
                    ("profitPercent", JsValue::Number(-30.0)),
                    ("boughtByPointType", JsValue::String("mm_early_confirm".into())),
                ]),
                None,
                None,
            ),
        ),
        (
            "sellNull",
            classify_sell_point_type(
                &FactorResults::empty_object(),
                Some(&iso_sell_off("normal")),
                None,
            ),
        ),
        (
            "sellOv",
            classify_sell_point_type(
                &num_pairs(&[("marketCap", 30.0)]),
                None,
                Some(&ordered_from_json(
                    r#"{"*":{"famousHold":"skip"},"mid_cap":{"machineHold":"skip"}}"#,
                )),
            ),
        ),
    ];
    for (key, info) in cases {
        let got = match info {
            Some(i) => sell_info_json(&i),
            None => serde_json::Value::Null,
        };
        assert_json_eq(&got, truth_expect(key), key);
    }

    // marketCap ladder boundaries (exact lines)
    let expected = [
        (5.999, "normal"),
        (6.0, "low_cap"),
        (8.099, "low_cap"),
        (8.1, "mid_cap"),
        (13.399, "mid_cap"),
        (13.4, "high_cap"),
        (26.999, "high_cap"),
        (27.0, "ultra_cap"),
        (39.999, "ultra_cap"),
        (40.0, "ultra_cap"), // non-mm: falls through mega_cap
    ];
    for (mc, want) in expected {
        let info = classify_sell_point_type(&num_pairs(&[("marketCap", mc)]), None, None).unwrap();
        assert_eq!(info.type_id, want, "marketCap={mc}");
        assert_eq!(info.version, "SPT8");
        if want == "normal" {
            assert!(info.snapshot.is_empty(), "normal snapshot must be empty");
        } else {
            assert_eq!(
                info.snapshot,
                vec![("marketCap".to_string(), JsValue::Number(mc))]
            );
        }
    }
    // missing / NaN / string / null marketCap → normal
    for factors in [
        FactorResults::empty_object(),
        num_pairs(&[("marketCap", f64::NAN)]),
        fr(vec![("marketCap", JsValue::String("30".into()))]),
        fr(vec![("marketCap", JsValue::Null)]),
    ] {
        let info = classify_sell_point_type(&factors, None, None).unwrap();
        assert_eq!(info.type_id, "normal");
    }
    // null / undefined / false / 0 / '' factorResults → `f = {}` → normal
    for factors in [
        FactorResults::Null,
        FactorResults::Undefined,
        FactorResults::Other(JsValue::Bool(false)),
        FactorResults::Other(JsValue::Number(0.0)),
        FactorResults::Other(JsValue::String(String::new())),
    ] {
        let info = classify_sell_point_type(&factors, None, None).unwrap();
        assert_eq!(info.type_id, "normal");
        assert!(info.snapshot.is_empty());
    }

    // mega_cap: all 13 market-maker buy types hit (age 180 inclusive), 180.001 / missing / null → ultra
    for mm in MARKET_MAKER_BUY_TYPES_TEST {
        let base = fr(vec![
            ("marketCap", JsValue::Number(50.0)),
            ("boughtByPointType", JsValue::String((*mm).to_string())),
            ("tokenAgeAtMcap40Sec", JsValue::Number(180.0)),
        ]);
        let info = classify_sell_point_type(&base, None, None).unwrap();
        assert_eq!(info.type_id, "mega_cap", "mm {mm}");
        assert_eq!(
            info.snapshot.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(),
            vec!["boughtByPointType", "marketCap", "tokenAgeAtMcap40Sec"]
        );
    }
    for bad_age in [JsValue::Number(180.001), JsValue::Null, JsValue::Undefined] {
        let f = fr(vec![
            ("marketCap", JsValue::Number(50.0)),
            ("boughtByPointType", JsValue::String("mm_early_confirm".into())),
            ("tokenAgeAtMcap40Sec", bad_age),
        ]);
        assert_eq!(
            classify_sell_point_type(&f, None, None).unwrap().type_id,
            "ultra_cap"
        );
    }
    // age missing → ultra_cap
    let f = fr(vec![
        ("marketCap", JsValue::Number(40.0)),
        ("boughtByPointType", JsValue::String("market_maker_regular_pit".into())),
    ]);
    assert_eq!(
        classify_sell_point_type(&f, None, None).unwrap().type_id,
        "ultra_cap"
    );
    // market_maker_loss boundary: profitPercent <= -25 with mm type; -25 inclusive; -24.999 falls to cap
    let loss_frame = |pp: f64, mm: Option<&str>| {
        let mut pairs = vec![("profitPercent", JsValue::Number(pp))];
        if let Some(m) = mm {
            pairs.push(("boughtByPointType", JsValue::String(m.to_string())));
        }
        fr(pairs)
    };
    assert_eq!(
        classify_sell_point_type(&loss_frame(-25.0, Some("mm_early_confirm")), None, None)
            .unwrap()
            .type_id,
        "market_maker_loss"
    );
    assert_eq!(
        classify_sell_point_type(&loss_frame(-25.001, Some("mm_early_confirm")), None, None)
            .unwrap()
            .type_id,
        "market_maker_loss"
    );
    assert_eq!(
        classify_sell_point_type(&loss_frame(-24.999, Some("mm_early_confirm")), None, None)
            .unwrap()
            .type_id,
        "normal"
    );
    assert_eq!(
        classify_sell_point_type(&loss_frame(-30.0, None), None, None).unwrap().type_id,
        "normal"
    );
    assert_eq!(
        classify_sell_point_type(
            &loss_frame(-30.0, Some("high_hold_retail")),
            None,
            None
        )
        .unwrap()
        .type_id,
        "normal"
    );
    let loss_snap = classify_sell_point_type(
        &fr(vec![
            ("profitPercent", JsValue::Number(-30.0)),
            ("boughtByPointType", JsValue::String("mm_early_confirm".into())),
        ]),
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        loss_snap.snapshot.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(),
        vec!["boughtByPointType", "profitPercent"]
    );
    assert_eq!(
        loss_snap.note,
        "买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）"
    );
    // Map factorResults: evaluation hits, snapshot empty
    let map_fr = FactorResults::Map(vec![
        (JsValue::String("marketCap".into()), JsValue::Number(30.0)),
    ]);
    let minfo = classify_sell_point_type(&map_fr, None, None).unwrap();
    assert_eq!(minfo.type_id, "ultra_cap");
    assert!(minfo.snapshot.is_empty());
}

const MARKET_MAKER_BUY_TYPES_TEST: [&str; 13] = [
    "market_maker_rhythm_pit",
    "mm_early_organic_momentum",
    "high_momentum_cool_turnover",
    "market_maker_regular_pit",
    "mm_early_confirm",
    "mm_early_sellpoint_block",
    "market_maker_late_pit",
    "mm_early_sellpoint_famous",
    "mm_early_sellpoint_peakcap",
    "mm_early_sellpoint_effective_buy",
    "mm_early_absorption_rebound",
    "mm_early_sellpoint",
    "mm_early_organic_absorption",
];

fn iso_sell_off(id: &str) -> OrderedMap {
    let mut m = OrderedMap::new();
    for t in sell_point_types() {
        m.insert(t.id.to_string(), JsVal::Bool(t.id != id && t.id != "normal"));
    }
    // normal false, target false → all off
    m
}

#[test]
fn sell_activation_fallbacks_and_policy_overrides() {
    let active = effective_sell_point_type_active(None);
    assert_eq!(active.entries().len(), 7);
    assert!(active.entries().iter().all(|(_, v)| matches!(v, JsVal::Bool(true))));

    // disabling ultra with mc=30 → high_cap; disabling mid with mc=9 → low_cap
    let off_ultra = active_with(&active, &[("ultra_cap", false)]);
    let info = classify_sell_point_type(&num_pairs(&[("marketCap", 30.0)]), Some(&off_ultra), None).unwrap();
    assert_eq!(info.type_id, "high_cap");
    let off_mid = active_with(&active, &[("mid_cap", false)]);
    let info = classify_sell_point_type(&num_pairs(&[("marketCap", 9.0)]), Some(&off_mid), None).unwrap();
    assert_eq!(info.type_id, "low_cap");
    // all types off → None
    let mut all_off = OrderedMap::new();
    for t in sell_point_types() {
        all_off.insert(t.id.to_string(), JsVal::Bool(false));
    }
    assert!(classify_sell_point_type(&num_pairs(&[("marketCap", 30.0)]), Some(&all_off), None).is_none());
    assert!(classify_sell_point_type(&FactorResults::empty_object(), Some(&all_off), None).is_none());
    // normal:false hand-built but ultra hits → ultra
    let mut only_ultra_normal_off = OrderedMap::new();
    for t in sell_point_types() {
        only_ultra_normal_off.insert(t.id.to_string(), JsVal::Bool(t.id == "ultra_cap"));
    }
    assert_eq!(
        classify_sell_point_type(&num_pairs(&[("marketCap", 30.0)]), Some(&only_ultra_normal_off), None)
            .unwrap()
            .type_id,
        "ultra_cap"
    );

    // policyById: star only, own only, both; object dimension whole override
    let star_only = ordered_from_json(r#"{"*":{"famousHold":"skip","stallQuietHold":{"mode":"extend"}}}"#);
    let info = classify_sell_point_type(
        &num_pairs(&[("marketCap", 30.0)]),
        None,
        Some(&star_only),
    )
    .unwrap();
    assert_eq!(info.type_id, "ultra_cap");
    assert_eq!(
        info.policy,
        js(r#"{"famousHold":"skip","stallQuietHold":{"mode":"extend"}}"#)
    );
    // mid_cap registry {smartHold,machineHold}; star adds famousHold; own overrides machineHold value
    let both = ordered_from_json(
        r#"{"*":{"famousHold":"skip","stallQuietHold":{"mode":"extend"}},"mid_cap":{"machineHold":"active","activityHold":{"maxLossPct":5}}}"#,
    );
    let info = classify_sell_point_type(&num_pairs(&[("marketCap", 9.0)]), None, Some(&both)).unwrap();
    assert_eq!(info.type_id, "mid_cap");
    assert_eq!(
        info.policy.js_json_stringify(),
        r#"{"smartHold":"skip","machineHold":"active","famousHold":"skip","stallQuietHold":{"mode":"extend"},"activityHold":{"maxLossPct":5}}"#
    );
    // registry policy reference preserved when no star/own for this type
    let own_for_other = ordered_from_json(r#"{"normal":{"famousHold":"active"}}"#);
    let info = classify_sell_point_type(&num_pairs(&[("marketCap", 9.0)]), None, Some(&own_for_other)).unwrap();
    let entry = sell_entry("mid_cap");
    match (&info.policy, &entry.policy) {
        (JsVal::Object(a), JsVal::Object(b)) => assert!(Arc::ptr_eq(a, b)),
        _ => panic!("policy object expected"),
    }
    // object dimension is replaced whole (not deep merged with registry)
    let info = classify_sell_point_type(
        &num_pairs(&[("marketCap", 30.0)]),
        None,
        Some(&ordered_from_json(
            r#"{"*":{"stallQuietHold":{"mode":"extend"}}}"#,
        )),
    )
    .unwrap();
    assert_eq!(
        info.policy.prop("stallQuietHold"),
        js(r#"{"mode":"extend"}"#)
    );
    // falsy star/own values do not create a new object
    let falsy_ov = ordered_from_json(r#"{"*":null,"mid_cap":false}"#);
    let info = classify_sell_point_type(&num_pairs(&[("marketCap", 9.0)]), None, Some(&falsy_ov)).unwrap();
    match (&info.policy, &entry.policy) {
        (JsVal::Object(a), JsVal::Object(b)) => assert!(Arc::ptr_eq(a, b)),
        _ => panic!("policy object expected"),
    }
}

#[test]
fn effective_policy_object_b7_exact_spread() {
    let stall_def = js(r#"{"lowActBnb30s":0.49,"maxDrawdownPct":3,"mode":"filter","extendIdleSec":120}"#);
    let act_def = js(r#"{"minActBnb30s":0.49,"maxLossPct":10}"#);
    let cases: Vec<(JsVal, &str, JsVal, &str)> = vec![
        (
            js(r#"{"stallQuietHold":{"mode":"extend"}}"#),
            "stallQuietHold",
            stall_def.clone(),
            r#"{"lowActBnb30s":0.49,"maxDrawdownPct":3,"mode":"extend","extendIdleSec":120}"#,
        ),
        (
            js("{}"),
            "stallQuietHold",
            stall_def.clone(),
            r#"{"lowActBnb30s":0.49,"maxDrawdownPct":3,"mode":"filter","extendIdleSec":120}"#,
        ),
        (
            js(r#"{"stallQuietHold":"skip"}"#),
            "stallQuietHold",
            stall_def.clone(),
            r#""skip""#,
        ),
        (
            js(r#"{"activityHold":{"maxLossPct":5}}"#),
            "activityHold",
            act_def.clone(),
            r#"{"minActBnb30s":0.49,"maxLossPct":5}"#,
        ),
        (
            js(r#"{"activityHold":"ab"}"#),
            "activityHold",
            JsVal::Null,
            r#"{"0":"a","1":"b"}"#,
        ),
        (
            js(r#"{"activityHold":"ab"}"#),
            "activityHold",
            act_def.clone(),
            r#"{"0":"a","1":"b","minActBnb30s":0.49,"maxLossPct":10}"#,
        ),
        (js(r#"{"activityHold":5}"#), "activityHold", JsVal::Null, "{}"),
        (
            js(r#"{"activityHold":[1,2]}"#),
            "activityHold",
            JsVal::Null,
            r#"{"0":1,"1":2}"#,
        ),
        (
            js(r#"{"activityHold":{"a":1}}"#),
            "activityHold",
            js(r#"{"z":0}"#),
            r#"{"z":0,"a":1}"#,
        ),
        (
            js(r#"{"activityHold":null}"#),
            "activityHold",
            act_def.clone(),
            r#"{"minActBnb30s":0.49,"maxLossPct":10}"#,
        ),
        (
            js(r#"{"activityHold":true}"#),
            "activityHold",
            JsVal::Null,
            "{}",
        ),
        (
            JsVal::Null,
            "activityHold",
            act_def.clone(),
            r#"{"minActBnb30s":0.49,"maxLossPct":10}"#,
        ),
        (JsVal::Null, "activityHold", JsVal::Null, "null"),
        (js(r#"{"activityHold":"skip"}"#), "activityHold", act_def.clone(), r#""skip""#),
    ];
    for (policy, dim, defaults, want) in cases {
        let got = effective_policy_object(&policy, dim, &defaults);
        assert_eq!(
            got.js_json_stringify(),
            want,
            "policy={} dim={dim}",
            policy.js_json_stringify()
        );
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. assertPointTypesValid / assertSellPointTypesValid check order & messages
// ─────────────────────────────────────────────────────────────────────────────

const FA_KEYS_SENTINEL_MSG: &str = "[pointType] 类型 downtrend_recovery_reentry 缺 active 布尔字段（2026-11-25 起必填）";

#[test]
fn point_type_assert_check_order_cases_abc() {
    let fa = fa_baseline_key_set();
    assert!(assert_point_types_valid(&fa).is_ok());
    assert!(assert_point_types_valid_for(point_types(), &fa).is_ok());

    // Case A: entry[0] condition syntax error + entry[1] active non-boolean
    // → entry[0] condition parse error wins (per-type active→condition order, NOT a
    // loop-wide active pre-pass).
    let mut entries = point_types().to_vec();
    entries[0].condition = Some("tokenAgeSec >=".to_string());
    entries[1].active_raw = Some(JsVal::str("yes"));
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        "期望右操作数"
    );

    // Case B: same entry active non-boolean + condition syntax error → active wins
    let mut entries = point_types().to_vec();
    entries[0].active_raw = Some(JsVal::str("yes"));
    entries[0].condition = Some("tokenAgeSec >=".to_string());
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        FA_KEYS_SENTINEL_MSG
    );

    // Case C: normal.active non-boolean (condition null) → active checked before continue
    let mut entries = point_types().to_vec();
    let last = entries.len() - 1;
    entries[last].active_raw = Some(JsVal::str("yes"));
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[pointType] 类型 normal 缺 active 布尔字段（2026-11-25 起必填）"
    );

    // bad condition unknown factor
    let mut entries = point_types().to_vec();
    entries[0].condition = Some("zzFake > 1".to_string());
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[pointType] 类型 downtrend_recovery_reentry condition 非法：未知因子: zzFake"
    );

    // bad premise shape runs before per-type loop (assertRegistryPremisesValid first)
    let mut entries = point_types().to_vec();
    entries[0].premise = Some(js(r#"{"confirmType":"market_maker_regular_pit"}"#));
    entries[1].active_raw = Some(JsVal::str("yes"));
    let err = assert_point_types_valid_for(&entries, &fa).unwrap_err();
    assert!(err.contains("premise 非法"), "premise error first: {err}");

    // bad premise.confirmCondition unknown factor (valid premise shape)
    let mut entries = point_types().to_vec();
    let idx = entries.iter().position(|t| t.id == "famous_holder_cold_pit").unwrap();
    entries[idx].premise = Some(js(
        r#"{"confirmType":"market_maker_regular_pit","timeoutSec":3,"confirmCondition":"zzFake > 1"}"#,
    ));
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[pointType] 类型 famous_holder_cold_pit premise.confirmCondition 非法：未知因子: zzFake"
    );

    // policy dim negative cases
    let rhythm_idx = point_types()
        .iter()
        .position(|t| t.id == "market_maker_rhythm_pit")
        .unwrap();
    let bad_policy = |policy: &str| -> String {
        let mut entries = point_types().to_vec();
        entries[rhythm_idx].policy = js(policy);
        assert_point_types_valid_for(&entries, &fa).unwrap_err()
    };
    assert_eq!(
        bad_policy(r#"{"foo":"skip"}"#),
        "[pointType] 类型 market_maker_rhythm_pit policy 携带未知维度 foo"
    );
    assert_eq!(
        bad_policy(r#"{"factorCheckArms":"nope"}"#),
        "[pointType] 类型 market_maker_rhythm_pit policy.factorCheckArms 非法值 \"nope\"（可用：cheatOnly/skip）"
    );
    assert_eq!(
        bad_policy(r#"{"factorCheckArmExempt":[]}"#),
        "[pointType] 类型 market_maker_rhythm_pit policy.factorCheckArmExempt 须为非空字符串数组"
    );
    assert_eq!(
        bad_policy(r#"{"factorCheckArmActivate":["ok",""]}"#),
        "[pointType] 类型 market_maker_rhythm_pit policy.factorCheckArmActivate 须为字符串数组（元素非空字符串；可为空数组=无显式激活臂）"
    );
    assert_eq!(
        bad_policy(r#"{"factorCheckArmActivate":"x"}"#),
        "[pointType] 类型 market_maker_rhythm_pit policy.factorCheckArmActivate 须为字符串数组（元素非空字符串；可为空数组=无显式激活臂）"
    );
    // empty activate list is valid (PT310)
    let mut entries = point_types().to_vec();
    entries[rhythm_idx].policy = js(r#"{"factorCheckArmActivate":[]}"#);
    assert!(assert_point_types_valid_for(&entries, &fa).is_ok());
    // all value domains
    for (dim, ok_vals, bad_val) in [
        ("factorCheckArms", &["cheatOnly", "skip"][..], "full"),
        ("actFront", &["pass"][..], "active"),
        ("cheatCheck", &["g23", "g23NoSlowGrind", "g23NoE", "skip"][..], "v1"),
        ("buyPoint", &["stuffingOnly", "skip"][..], "full"),
        ("tpaCheck", &["active"][..], "skip"),
    ] {
        for ok in ok_vals {
            let mut entries = point_types().to_vec();
            entries[rhythm_idx].policy = js(&format!(r#"{{"{}":"{}"}}"#, dim, ok));
            assert!(
                assert_point_types_valid_for(&entries, &fa).is_ok(),
                "{}={} should be valid",
                dim,
                ok
            );
        }
        let mut entries = point_types().to_vec();
        entries[rhythm_idx].policy = js(&format!(r#"{{"{}":"{}"}}"#, dim, bad_val));
        assert_eq!(
            assert_point_types_valid_for(&entries, &fa).unwrap_err(),
            format!(
                "[pointType] 类型 market_maker_rhythm_pit policy.{} 非法值 \"{}\"（可用：{}）",
                dim,
                bad_val,
                match dim {
                    "factorCheckArms" => "cheatOnly/skip",
                    "actFront" => "pass",
                    "cheatCheck" => "g23/g23NoSlowGrind/g23NoE/skip",
                    "buyPoint" => "stuffingOnly/skip",
                    _ => "active",
                }
            )
        );
    }

    // normal must be last
    let mut entries = point_types().to_vec();
    entries.pop(); // drop normal
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[pointType] normal 兜底类型必须位于阶梯末位"
    );
    // swapping normal with earlier entry still fails last-position check
    let mut entries = point_types().to_vec();
    entries.swap(0, 28);
    assert_eq!(
        assert_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[pointType] normal 兜底类型必须位于阶梯末位"
    );
    // bad active on normal (checks all 29 active booleans; we only can inject raw)
    // unknown factor via truncated FA key set
    let small = FactorKeySet::from_strings(["tokenAgeSec", "marketCap"]);
    let err = assert_point_types_valid(&small).unwrap_err();
    assert!(err.starts_with("[pointType] 类型 downtrend_recovery_reentry condition 非法：未知因子: boughtByPointType"), "{err}");
}

#[test]
fn sell_point_type_assert_valid_order_and_negatives() {
    let fa = fa_baseline_key_set();
    assert!(assert_sell_point_types_valid(&fa).is_ok());
    assert!(assert_sell_point_types_valid_for(sell_point_types(), &fa).is_ok());

    // bad active
    let mut entries = sell_point_types().to_vec();
    entries[0].active_raw = Some(JsVal::str("yes"));
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] 类型 market_maker_loss 缺 active 布尔字段"
    );
    // empty note
    let mut entries = sell_point_types().to_vec();
    entries[0].note = "";
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] 类型 market_maker_loss 缺 note（美元备注——用户裁定「备注中补充美元市值」）"
    );
    // unknown policy dim
    let mut entries = sell_point_types().to_vec();
    entries[0].policy = js(r#"{"foo":"skip"}"#);
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] 类型 market_maker_loss policy 携带未知维度 foo"
    );
    // bad condition syntax (atomic, raw parse error)
    let mut entries = sell_point_types().to_vec();
    let ultra_idx = entries.iter().position(|t| t.id == "ultra_cap").unwrap();
    entries[ultra_idx].condition = Some("marketCap >=".to_string());
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "期望右操作数"
    );
    // unknown factor condition
    let mut entries = sell_point_types().to_vec();
    entries[ultra_idx].condition = Some("zzFake > 1".to_string());
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] 类型 ultra_cap condition 非法：未知因子: zzFake"
    );
    // check order: active → note → policy → condition
    let mut entries = sell_point_types().to_vec();
    entries[ultra_idx].active_raw = Some(JsVal::str("yes"));
    entries[ultra_idx].note = "";
    entries[ultra_idx].policy = js(r#"{"foo":"skip"}"#);
    entries[ultra_idx].condition = Some("marketCap >=".to_string());
    assert!(assert_sell_point_types_valid_for(&entries, &fa)
        .unwrap_err()
        .contains("缺 active 布尔字段"));
    entries[ultra_idx].active_raw = None;
    assert!(assert_sell_point_types_valid_for(&entries, &fa)
        .unwrap_err()
        .contains("缺 note"));
    entries[ultra_idx].note = "note";
    assert!(assert_sell_point_types_valid_for(&entries, &fa)
        .unwrap_err()
        .contains("携带未知维度 foo"));
    entries[ultra_idx].policy = JsVal::object();
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "期望右操作数"
    );
    // normal must be last
    let mut entries = sell_point_types().to_vec();
    entries.swap(0, 6);
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] normal 兜底类型必须位于阶梯末位"
    );
    // normal with bad active (checked before condition==null continue)
    let mut entries = sell_point_types().to_vec();
    let last = entries.len() - 1;
    entries[last].active_raw = Some(JsVal::str("yes"));
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] 类型 normal 缺 active 布尔字段"
    );
    // normal with empty note / bad policy still checked
    let mut entries = sell_point_types().to_vec();
    entries[last].note = "";
    assert!(assert_sell_point_types_valid_for(&entries, &fa)
        .unwrap_err()
        .contains("缺 note"));
    let mut entries = sell_point_types().to_vec();
    entries[last].policy = js(r#"{"bogus":"skip"}"#);
    assert_eq!(
        assert_sell_point_types_valid_for(&entries, &fa).unwrap_err(),
        "[sellPointType] 类型 normal policy 携带未知维度 bogus"
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Gate activation matrix / gateUsage / FP policy consumption (B5)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn gate_activation_resolution_matrix_matches_js() {
    let oracle: serde_json::Value = serde_json::from_str(JS_GATE_ACTIVATION).unwrap();
    let rows = oracle.as_array().unwrap();
    assert_eq!(rows.len(), 29);
    let pts = point_types();
    for (row, entry) in rows.iter().zip(pts.iter()) {
        assert_eq!(row["id"].as_str().unwrap(), entry.id);
        let act = resolve_gate_activation(&entry.policy);
        let usage = gate_usage(&act);
        let policy = fp_arm_policy(&act);
        let actual = serde_json::json!({
            "id": entry.id,
            "a": act.to_js_val().to_fixture_json(),
            "u": usage.to_js_val().to_fixture_json(),
            "mode": fp_mode(&act).label(),
            "regular_needed": policy.regular_needed,
        });
        assert_json_eq(&actual, row.clone(), &format!("gate activation {}", entry.id));
    }
    // default/null policy → same as {}
    let d_null = resolve_gate_activation(&JsVal::Null);
    let d_undef = resolve_gate_activation(&JsVal::Undefined);
    let d_false = resolve_gate_activation(&JsVal::Bool(false));
    assert_eq!(d_null, GateActivation::default());
    assert_eq!(d_undef, d_null);
    assert_eq!(d_false, d_null);
    assert_eq!(d_null.fp, "all");
    assert_eq!(d_null.tpa, "skip");
    assert_eq!(d_null.af, "active");
    assert_eq!(d_null.cheat, "active");
    assert_eq!(d_null.cheat_ruleset, "g23");
    assert_eq!(d_null.bp, "full");
    let u = gate_usage(&d_null);
    assert_eq!(
        u,
        GateUsage { fp: true, tpa: false, af: true, cheat: true, bp: true }
    );
    assert_eq!(gate_usage_opt(None), u);
    // cheatCheck ruleset variants
    for rs in ["g23", "g23NoSlowGrind", "g23NoE"] {
        let a = resolve_gate_activation(&js(&format!(r#"{{"cheatCheck":"{}"}}"#, rs)));
        assert_eq!(a.cheat, "active");
        assert_eq!(a.cheat_ruleset, rs);
    }
    let a = resolve_gate_activation(&js(r#"{"cheatCheck":"other"}"#));
    assert_eq!(a.cheat, "active");
    assert_eq!(a.cheat_ruleset, "g23");
    // tpaCheck dormant
    let a = resolve_gate_activation(&js(r#"{"tpaCheck":"active"}"#));
    assert_eq!(a.tpa, "active");
    assert!(gate_usage(&a).tpa);
    let a = resolve_gate_activation(&js(r#"{"tpaCheck":"skip"}"#));
    assert_eq!(a.tpa, "skip");
    // non-array Exempt/Activate become []
    let a = resolve_gate_activation(&js(r#"{"factorCheckArmExempt":"x","factorCheckArmActivate":{}}"#));
    assert!(a.fp_exempt.is_empty());
    assert!(a.fp_active_arms.is_empty());
    // engine args mapping
    let rhythm = resolve_gate_activation(&point_entry("market_maker_rhythm_pit").policy);
    let args = fp_engine_args(&rhythm);
    assert_eq!(args.arm_allow.as_ref().map(|v| v.len()), Some(6));
    assert!(args.arm_add.is_none());
    assert!(args.arm_exempt.is_none());
    assert!(args.arm_class.is_none());
    assert!(args.prune_inactive_arms);
    let unfired = resolve_gate_activation(&point_entry("unfired_low_activity").policy);
    let args = fp_engine_args(&unfired);
    assert!(args.arm_allow.is_none());
    assert_eq!(args.arm_add.as_ref().map(|v| v.len()), Some(3));
    assert_eq!(args.arm_exempt.as_ref().map(|v| v.len()), Some(1));
    // cheatOnly no arms
    let only = resolve_gate_activation(&js(r#"{"factorCheckArms":"cheatOnly"}"#));
    assert_eq!(fp_mode(&only), FpMode::CheatOnly);
    assert_eq!(fp_arm_policy(&only).arm_class, Some("cheat"));
    assert!(!fp_regular_needed(&only, true));
    // cheatOnly + add is additive mode
    let co_add = resolve_gate_activation(&js(
        r#"{"factorCheckArms":"cheatOnly","factorCheckArmActivate":["crowd_buy_in"]}"#,
    ));
    assert_eq!(fp_mode(&co_add), FpMode::Additive);
}

#[test]
fn armed_allow_regular_arms_block_b5() {
    // weak / smart / steady armed allow includes the 3 regular arm codes
    for id in ["suspected_weak_zhuang", "smart_money_trend_climb", "steady_trend_climb"] {
        let a = resolve_gate_activation(&point_entry(id).policy);
        assert_eq!(fp_mode(&a), FpMode::Armed, "{id}");
        assert!(fp_allow_contains_regular_arm(&a), "{id} allow has regular arms");
        assert!(fp_regular_needed(&a, true), "{id} regular_needed");
        let p = fp_arm_policy(&a);
        assert!(p.regular_needed);
        for code in REGULAR_ARM_CODES {
            assert!(fp_arm_blocks_code(&a, code), "{id} blocks {code}");
        }
        assert!(fp_arm_blocks_code(&a, "wash_wallet_cluster"));
        assert!(fp_arm_blocks_code(&a, "split_buy_mid"));
    }
    // rhythm armed allow has no regular arm codes → regular chain not computed, not blockable by it
    let rhythm = resolve_gate_activation(&point_entry("market_maker_rhythm_pit").policy);
    assert_eq!(fp_mode(&rhythm), FpMode::Armed);
    assert!(!fp_allow_contains_regular_arm(&rhythm));
    assert!(!fp_regular_needed(&rhythm, true));
    assert!(!fp_arm_policy(&rhythm).regular_needed);
    for code in REGULAR_ARM_CODES {
        assert!(!fp_arm_blocks_code(&rhythm, code), "rhythm must not block regular {code}");
    }
    // explicit arm listed in rhythm allow still blocks
    assert!(fp_arm_blocks_code(&rhythm, "mm_micro_bundle_streak"));
    assert!(!fp_arm_blocks_code(&rhythm, "wash_wallet_cluster"));
    assert!(fp_arm_blocks_code(&rhythm, "mm_thin_main_blocks"));
    // all other armed types (allow without regular codes) do not block regular codes
    for t in point_types() {
        let a = resolve_gate_activation(&t.policy);
        if fp_mode(&a) != FpMode::Armed {
            continue;
        }
        let has_regular = fp_allow_contains_regular_arm(&a);
        if !["suspected_weak_zhuang", "smart_money_trend_climb", "steady_trend_climb"]
            .contains(&t.id.as_str())
        {
            assert!(!has_regular, "{} must not allow regular arms", t.id);
            for code in REGULAR_ARM_CODES {
                assert!(!fp_arm_blocks_code(&a, code), "{} regular {}", t.id, code);
            }
            // every allowed explicit arm blocks; a non-listed explicit arm does not
            if let Some(arms) = fp_arm_policy(&a).arm_allow {
                for arm in arms {
                    if let JsVal::String(s) = arm {
                        assert!(fp_arm_blocks_code(&a, &s), "{} allow {}", t.id, s);
                    }
                }
            }
            assert!(!fp_arm_blocks_code(&a, "wash_wallet_cluster") || {
                matches!(fp_arm_policy(&a).arm_allow, Some(ref arms) if arms.iter().any(|v| matches!(v, JsVal::String(s) if s == "wash_wallet_cluster")))
            });
        }
    }
    // additive: unfired (all + add 3 + exempt act_low) blocks regular unless exempt + add arms
    let unfired = resolve_gate_activation(&point_entry("unfired_low_activity").policy);
    assert_eq!(fp_mode(&unfired), FpMode::Additive);
    assert!(fp_regular_needed(&unfired, true));
    for code in REGULAR_ARM_CODES {
        assert!(fp_arm_blocks_code(&unfired, code));
    }
    assert!(fp_arm_blocks_code(&unfired, "crowd_buy_in"));
    assert!(!fp_arm_blocks_code(&unfired, "wash_wallet_cluster"));
    assert!(!fp_arm_blocks_code(&unfired, "act_low")); // inert
    // famous cold pit: exempt holder_trend_loss → regular exempt; fam_holding_thin still blocks
    let famous = resolve_gate_activation(&point_entry("famous_holder_cold_pit").policy);
    assert_eq!(fp_mode(&famous), FpMode::Additive);
    assert!(!fp_arm_blocks_code(&famous, "holder_trend_loss"));
    assert!(fp_arm_blocks_code(&famous, "fam_holding_thin"));
    assert!(fp_arm_blocks_code(&famous, "prior_buyers_gone"));
    assert!(!fp_arm_blocks_code(&famous, "act_low"));
    // strongbacker: exempt fam_holding_thin + oversell_residual
    let solo = resolve_gate_activation(&point_entry("strongbacker_solo_dance").policy);
    assert_eq!(fp_mode(&solo), FpMode::All);
    assert!(!fp_arm_blocks_code(&solo, "fam_holding_thin"));
    assert!(fp_arm_blocks_code(&solo, "fam_holding_dumping"));
    assert!(fp_arm_blocks_code(&solo, "holder_trend_loss"));
    // skip mode never blocks
    let skip = resolve_gate_activation(&point_entry("downtrend_recovery_reentry").policy);
    assert_eq!(fp_mode(&skip), FpMode::Skip);
    for code in ["fam_holding_thin", "crowd_buy_in", "act_low"] {
        assert!(!fp_arm_blocks_code(&skip, code));
    }
    // dormant codes can be enabled via synthetic armed policy; inert codes harmless
    let dormant = [
        "quiet_hold_mcap_low", "quiet_hold_top2_concentrated", "hhr_weak_rebound_low",
        "mm_late_shape_broken", "mm_pure_pair_share", "mm_famous_heavy",
        "high_hold_machine_net_buy", "mm_early_micro_bundle_single",
        "mm_early_first_block_share_high", "high_hold_block_liquidity_heavy",
    ];
    for code in dormant {
        let a = resolve_gate_activation(&js(&format!(
            r#"{{"factorCheckArms":"skip","factorCheckArmActivate":["{}"]}}"#,
            code
        )));
        assert_eq!(fp_mode(&a), FpMode::Armed);
        assert!(fp_arm_blocks_code(&a, code), "dormant {code}");
        assert!(!fp_arm_blocks_code(&a, "holder_trend_loss"));
    }
    for code in INERT_POLICY_ARM_CODES {
        let a = resolve_gate_activation(&js(&format!(
            r#"{{"factorCheckArms":"skip","factorCheckArmActivate":["{}"]}}"#,
            code
        )));
        assert_eq!(a.fp_active_arms.len(), 1);
        assert!(!fp_arm_blocks_code(&a, code), "inert {code} harmful");
    }
    // synthetic additive with exempt cancels add + regular
    let synth = resolve_gate_activation(&js(
        r#"{"factorCheckArms":"all","factorCheckArmActivate":["crowd_buy_in"],"factorCheckArmExempt":["crowd_buy_in","holder_trend_loss"]}"#,
    ));
    assert!(!fp_arm_blocks_code(&synth, "crowd_buy_in"));
    assert!(!fp_arm_blocks_code(&synth, "holder_trend_loss"));
    assert!(fp_arm_blocks_code(&synth, "fam_holding_thin"));
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Gate 0 Jev v1 runtime fail-fast helper
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn gate0_jev_v1_runtime_fail_fast_helper() {
    // allowed shapes
    for allowed in [
        JsVal::Null,
        JsVal::Undefined,
        js("{}"),
        js(r#"{"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2"}"#),
        js(r#"{"factorCheck":"v1","pointType":"v1"}"#),
        js(r#"{"pointType":"v1"}"#),
        js(r#"{"factorCheck":"v1","cheatCheck":"v2"}"#),
    ] {
        assert!(
            assert_gate0_jev_modules_allowed(&allowed).is_ok(),
            "should be allowed: {}",
            allowed.js_json_stringify()
        );
        assert!(!has_gate0_jev_module_violation(&allowed));
    }
    // non-object modules left to resolveModules shape validation (no false violation)
    assert!(assert_gate0_jev_modules_allowed(&js("[]")).is_ok());
    assert!(assert_gate0_jev_modules_allowed(&JsVal::str("x")).is_ok());

    // v1 for each of the three Jev modules is rejected
    for module in GATE0_JEV_MODULES {
        let modules = js(&format!(r#"{{"{}":"v1"}}"#, module));
        let err = assert_gate0_jev_modules_allowed(&modules).unwrap_err();
        let msg = err.message();
        assert!(msg.contains(BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY), "{msg}");
        assert!(msg.contains(JEV_V1_MODULE_EXCLUDED_BY_GATE0), "{msg}");
        assert!(msg.contains(&format!("modules.{}=\"v1\"", module)), "{msg}");
        assert!(msg.contains("策略包 modules."), "{msg}");
        assert!(msg.contains("Jev v1 不迁移"), "{msg}");
        let violations = collect_gate0_jev_module_violations(&modules);
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].module, module);
        assert_eq!(violations[0].key.as_deref(), Some("v1"));
    }
    // unknown / non-string values are also non-v2 violations
    for bad in [
        r#"{"cheatCheck":"v3"}"#,
        r#"{"actFrontGate":null}"#,
        r#"{"buyPointCheck":1}"#,
        r#"{"cheatCheck":["v1"]}"#,
    ] {
        let err = assert_gate0_jev_modules_allowed(&js(bad)).unwrap_err();
        assert!(err.message().contains(JEV_V1_MODULE_EXCLUDED_BY_GATE0));
    }
    // multiple violations in Object.entries order, joined with "\n  - "
    let modules = js(
        r#"{"buyPointCheck":"v1","factorCheck":"v1","cheatCheck":"v1","actFrontGate":"v1","pointType":"v1"}"#,
    );
    let violations = collect_gate0_jev_module_violations(&modules);
    let names: Vec<&str> = violations.iter().map(|v| v.module.as_str()).collect();
    assert_eq!(names, vec!["buyPointCheck", "cheatCheck", "actFrontGate"]);
    let msg = assert_gate0_jev_modules_allowed(&modules).unwrap_err().message().to_string();
    assert_eq!(msg.matches("\n  - ").count(), 3);
    let idx_bp = msg.find("modules.buyPointCheck").unwrap();
    let idx_cheat = msg.find("modules.cheatCheck").unwrap();
    let idx_af = msg.find("modules.actFrontGate").unwrap();
    assert!(idx_bp < idx_cheat && idx_cheat < idx_af);
    // exact message text
    assert_eq!(
        gate0_jev_module_error_message(&violations),
        "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：\n  - 策略包 modules.buyPointCheck=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移\n  - 策略包 modules.cheatCheck=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移\n  - 策略包 modules.actFrontGate=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移"
    );

    // T2 module_registry pure resolution MUST remain JS-oracle compatible (v1 resolves)
    let provider = ModuleVersionProvider::baseline();
    let resolved = resolve_modules(
        &js(r#"{"cheatCheck":"v1","actFrontGate":"v1","buyPointCheck":"v1","factorCheck":"v1","pointType":"v1"}"#),
        &provider,
    )
    .expect("T2 pure resolution of v1 must still succeed");
    assert_eq!(resolved.get("cheatCheck"), Some(&JsVal::str("D3.81")));
    assert_eq!(resolved.get("actFrontGate"), Some(&JsVal::str("AF1")));
    assert_eq!(resolved.get("buyPointCheck"), Some(&JsVal::str("BP69")));
    assert_eq!(resolved.get("factorCheck"), Some(&JsVal::str("FP183")));
    assert_eq!(resolved.get("pointType"), Some(&JsVal::str("PT333")));
    let versions = list_module_versions();
    for name in ["cheatCheck", "actFrontGate", "buyPointCheck"] {
        let arr = versions.get(name).and_then(|v| v.as_array()).unwrap_or(&[]);
        let keys: Vec<&str> = arr.iter().filter_map(|v| v.as_str()).collect();
        assert_eq!(keys, vec!["v1", "v2"], "listModuleVersions keeps v1 keys for {name}");
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. QA follow-ups: parse fail-loud / embedded active raw / unknown arm code /
//    optional strict pack wrapper
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn embedded_registry_fail_loud_and_active_raw_checked() {
    // Embedded entries keep the raw JSON `active` value (so assert actually
    // checks boolean-ness even for the static registry).
    for t in point_types() {
        assert!(
            matches!(t.active_raw, Some(JsVal::Bool(_))),
            "embedded {} active_raw must carry raw bool",
            t.id
        );
    }
    // Malformed embedded JSON / shape returns Err (no silent empty registry).
    assert!(parse_point_types_registry("{not json").is_err());
    assert!(parse_point_types_registry("{}").is_err());
    assert!(parse_point_types_registry(r#"[{"id":"a"}]"#).is_err());
    let one_entry = r#"[{"id":"downtrend_recovery_reentry","active":"yes","label":"x","condition":null,"policy":{}}]"#;
    let parsed = parse_point_types_registry(one_entry).expect("shape is valid; active value raw");
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].active_raw, Some(JsVal::str("yes")));
    let fa = fa_baseline_key_set();
    let err = assert_point_types_valid_for(&parsed, &fa).unwrap_err();
    assert_eq!(
        err,
        "[pointType] 类型 downtrend_recovery_reentry 缺 active 布尔字段（2026-11-25 起必填）"
    );
    // Valid JSON text with all 29 entries parses identically to point_types()
    let baseline = parse_point_types_registry(
        &serde_json::to_string(&point_types().iter().map(|t| {
            let policy = t.policy.to_fixture_json();
            let mut o = serde_json::Map::new();
            o.insert("id".into(), serde_json::json!(t.id));
            o.insert("active".into(), serde_json::json!(point_type_active_default(t)));
            o.insert("label".into(), serde_json::json!(t.label));
            o.insert(
                "condition".into(),
                match &t.condition {
                    Some(c) => serde_json::json!(c),
                    None => serde_json::Value::Null,
                },
            );
            o.insert("policy".into(), policy);
            if let Some(p) = &t.premise {
                o.insert("premise".into(), p.to_fixture_json());
            }
            serde_json::Value::Object(o)
        }).collect::<Vec<_>>()).unwrap(),
    )
    .expect("roundtrip registry parses");
    assert_eq!(baseline.len(), 29);
    assert!(assert_point_types_valid_for(&baseline, &fa).is_ok());
}

#[test]
fn fp_arm_blocks_code_unknown_codes_are_noops() {
    // Only the 120 known GATE_ARM_CODES subcodes can block; arbitrary unknown
    // codes (and the 3 legacy inert names) are harmless no-ops.
    let armed_unknown = resolve_gate_activation(&js(
        r#"{"factorCheckArms":"skip","factorCheckArmActivate":["zzz_unknown"]}"#,
    ));
    assert_eq!(fp_mode(&armed_unknown), FpMode::Armed);
    assert!(!fp_arm_blocks_code(&armed_unknown, "zzz_unknown"));
    assert!(!fp_arm_blocks_code(&armed_unknown, "holder_trend_loss"));
    let additive_unknown = resolve_gate_activation(&js(
        r#"{"factorCheckArms":"all","factorCheckArmActivate":["zzz_unknown"]}"#,
    ));
    assert!(!fp_arm_blocks_code(&additive_unknown, "zzz_unknown"));
    assert!(fp_arm_blocks_code(&additive_unknown, "holder_trend_loss"));
    for inert in INERT_POLICY_ARM_CODES {
        assert!(!is_known_gate_arm_code(inert));
        assert!(!fp_arm_blocks_code(&armed_unknown, inert));
    }
    assert_eq!(KNOWN_GATE_ARM_SUBCODES.len(), 120);
    for code in KNOWN_GATE_ARM_SUBCODES {
        assert!(is_known_gate_arm_code(code));
    }
    // Regular codes remain known and block in armed-allow/additive policies
    for code in REGULAR_ARM_CODES {
        assert!(is_known_gate_arm_code(code));
    }
}

fn pack_row(definition: JsVal) -> PackRow {
    PackRow {
        id: JsVal::str("pack-id-1"),
        name: JsVal::str("strict-test-pack"),
        version: JsVal::Number(1.0),
        definition,
    }
}

#[test]
fn resolve_strategy_pack_strict_gate0_wrapper() {
    let exp = JsVal::str("exp-1");
    let cfg = js(r#"{"strategyId":"pack-id-1"}"#);

    // 1) Valid pack with allowed pure-code v1 modules: strict == pure result.
    let good_def = js(r#"{
        "buyLegs":[{"condition":"tokenAgeSec >= 3"}],
        "sellLegs":[{"condition":"profitPercent >= 20","cards":1,"bypassDebounce":true}],
        "modules":{"factorCheck":"v1","pointType":"v1"}
    }"#);
    let deps = PackResolveDeps::new(Some(pack_row(good_def.clone())), "2026-12-24T00:00:00Z");
    let pure = resolve_strategy_pack(&cfg, &exp, &deps).expect("pure resolves v1 modules");
    let strict = resolve_strategy_pack_strict(&cfg, &exp, &deps).expect("strict allows pure-code v1 modules");
    assert_eq!(pure.strategy_definition, strict.strategy_definition);
    assert_eq!(pure.strategy_resolved, strict.strategy_resolved);
    assert_eq!(
        pure.sell_point_type_active_by_id.to_js_val(),
        strict.sell_point_type_active_by_id.to_js_val()
    );
    assert_eq!(
        pure.point_type_active_by_id.map(|m| m.to_js_val()),
        strict.point_type_active_by_id.map(|m| m.to_js_val())
    );

    // 2) Jev v1 modules + later pure validation error (missing sell debounce):
    //    strict must return the Gate 0 error FIRST (never call pure / resolveModules
    //    first); pure resolve_strategy_pack itself stays pure (no Gate 0 check).
    let bad_sell_jv_def = js(r#"{
        "buyLegs":[{"condition":"tokenAgeSec >= 3"}],
        "sellLegs":[{"condition":"profitPercent >= 20"}],
        "modules":{"cheatCheck":"v1","actFrontGate":"v1","buyPointCheck":"v1"}
    }"#);
    let deps = PackResolveDeps::new(
        Some(pack_row(bad_sell_jv_def)),
        "2026-12-24T00:00:00Z",
    );
    let pure_err = resolve_strategy_pack(&cfg, &exp, &deps).unwrap_err();
    assert!(!pure_err.message().contains("BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY"));
    assert!(!pure_err.message().contains("Jev v1 module excluded by Gate 0"));
    let strict_err = resolve_strategy_pack_strict(&cfg, &exp, &deps).unwrap_err();
    let msg = strict_err.message();
    assert!(msg.contains(BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY), "{msg}");
    assert!(msg.contains(JEV_V1_MODULE_EXCLUDED_BY_GATE0), "{msg}");
    assert!(msg.contains("modules.cheatCheck=\"v1\""), "{msg}");
    assert!(msg.contains("modules.actFrontGate=\"v1\""), "{msg}");
    assert!(msg.contains("modules.buyPointCheck=\"v1\""), "{msg}");
    assert!(msg.starts_with("[T-Gate0/B1] "), "{msg}");
    assert!(!msg.contains("sellDebounce"), "gate error must precede later pure errors: {msg}");

    // 3) Jev v1 modules + otherwise valid pack: pure Ok, strict Gate 0 Err.
    let jv_valid_def = js(r#"{
        "buyLegs":[{"condition":"tokenAgeSec >= 3"}],
        "sellLegs":[{"condition":"profitPercent >= 20","cards":1,"bypassDebounce":true}],
        "modules":{"cheatCheck":"v1"}
    }"#);
    let deps = PackResolveDeps::new(Some(pack_row(jv_valid_def)), "2026-12-24T00:00:00Z");
    assert!(resolve_strategy_pack(&cfg, &exp, &deps).is_ok());
    assert!(resolve_strategy_pack_strict(&cfg, &exp, &deps)
        .unwrap_err()
        .message()
        .contains(JEV_V1_MODULE_EXCLUDED_BY_GATE0));

    // 4) No strategyId / pack missing / pack read error → delegate to pure.
    let no_sid_cfg = js("{}");
    let deps = PackResolveDeps::new(Some(pack_row(good_def)), "2026-12-24T00:00:00Z");
    let pure = resolve_strategy_pack(&no_sid_cfg, &exp, &deps).expect("early_return ok");
    let strict = resolve_strategy_pack_strict(&no_sid_cfg, &exp, &deps).expect("early_return ok");
    assert!(pure.early_return && strict.early_return);
    let deps_missing = PackResolveDeps::new(None, "2026-12-24T00:00:00Z");
    assert_eq!(
        resolve_strategy_pack(&cfg, &exp, &deps_missing).unwrap_err().message(),
        resolve_strategy_pack_strict(&cfg, &exp, &deps_missing).unwrap_err().message()
    );
    let mut deps_err = PackResolveDeps::new(None, "2026-12-24T00:00:00Z");
    deps_err.pack_error = Some("db read failed".to_string());
    let pure_err = resolve_strategy_pack(&cfg, &exp, &deps_err).unwrap_err();
    let strict_err = resolve_strategy_pack_strict(&cfg, &exp, &deps_err).unwrap_err();
    assert_eq!(pure_err.message(), strict_err.message());
    assert!(strict_err.message().contains("db read failed"));
}
