//! TEST-ONLY reference oracle for `fa_projection_shape.json` cheat fixture parity.
//!
//! Production owner is `richer-fa` (`injections::project_cheat` /
//! `project_pre_cheat_and_price_back` / `price_back::compute_price_back_to_almost_launch`,
//! covered by richer-fa `t4h_units` / `t4h_fixtures_parity`). `richer-analysis` does
//! not depend on `richer-fa` (layering / no reverse dependency), so this test-support
//! file mirrors the 59-key projection + CD381 anchor solely to replay the swap-domain
//! fixtures. It must not be exposed from production `cheat_service`.
#![allow(dead_code)]

use std::collections::HashMap;

use richer_core::fa_shared_constants::judge_holder_concentration;
use richer_strategy::JsVal;

use richer_analysis::cheat_grade::{cheat_level_scores_map, score_level};
use richer_analysis::jsutil::{jval, min2, prop};

pub const ALMOST_LAUNCH_PCT: f64 = 10.0;

/// The 59 factor keys from the cheat module (fixture `keys` order).
pub const CHEAT_FACTOR_KEYS: [&str; 59] = [
    "cheatGrade",
    "cheatUnhealthyGrades",
    "cheatBlocked",
    "cheatWashPairCodeLevel",
    "cheatInsiderSupplyCodeLevel",
    "cheatEqualAmountSplit",
    "cheatCoordinatedSellBack",
    "cheatCreatorFrontRun",
    "cheatSellDispersion",
    "cheatStallBurstWave",
    "cheatAmountTiering",
    "cheatSameBlockBuyWave",
    "cheatInsiderSupplySell",
    "cheatSlowGrindPump",
    "cheatWashPair",
    "cheatHoldingsBalance",
    "cheatBurstSpikeConcentration",
    "cheatStrongBackerPressure",
    "cheatActivityLevel",
    "cheatBundledDominance",
    "cheatAbnormalBehaviorRatio",
    "cheatSameBlockHoldPct",
    "cheatEqualBandHoldPct",
    "cheatSameBlockHoldCircPct",
    "cheatEqualBandHoldCircPct",
    "cheatBuyerWalletCount",
    "cheatWashPairCount",
    "cheatWashPairSellPct",
    "cheatWashPairBuyPct",
    "cheatTop1HoldSupplyPct",
    "cheatTop1HoldCircPct",
    "cheatTop2HoldSupplyPct",
    "cheatTop1Top2HoldSupplyPct",
    "cheatTop1Top2FirstBuyGapSec",
    "cheatClusterHoldSupplyPct",
    "cheatT1PlusClusterSupplyPct",
    "cheatBurstMaxGapSec",
    "cheatBurstWaveBuyBnb",
    "cheatBurstWaveWallets",
    "cheatNoBuySellPct",
    "cheatInsiderSellPct",
    "cheatInsiderSellBuyPct",
    "cheatInsiderSellWallets",
    "cheatNoBuySellWalletsExCreator",
    "cheatNoBuySellVolumePctExCreator",
    "cheatSpikeBuyPctInBurst",
    "cheatSpikeHoldPctAll",
    "cheatAnchorBuySellRatio",
    "cheatExactEqualBlockBuyPct",
    "cheatMaxBlockBuyCount",
    "cheatMaxBlockBuyPct",
    "cheatMaxBlockPreGapSec",
    "cheatSameAmountWalletPct",
    "cheatCreatorPeakHoldSupplyPct",
    "cheatRouterEntryBuyPct",
    "cheatStrongbackerLike",
    "bpHolderConcentration",
    "preCheatResult",
    "priceBackToAlmostLaunch",
];

const LEVEL_MAP: [(&str, &str); 16] = [
    ("cheatEqualAmountSplit", "equalAmountSplit"),
    ("cheatCoordinatedSellBack", "coordinatedSellBack"),
    ("cheatCreatorFrontRun", "creatorFrontRun"),
    ("cheatSellDispersion", "sellDispersion"),
    ("cheatStallBurstWave", "stallBurstWave"),
    ("cheatAmountTiering", "amountTiering"),
    ("cheatSameBlockBuyWave", "sameBlockBuyWave"),
    ("cheatInsiderSupplySell", "insiderSupplySell"),
    ("cheatSlowGrindPump", "slowGrindPump"),
    ("cheatWashPair", "washPair"),
    ("cheatHoldingsBalance", "holdingsBalance"),
    ("cheatBurstSpikeConcentration", "burstSpikeConcentration"),
    ("cheatStrongBackerPressure", "strongBackerPressure"),
    ("cheatActivityLevel", "activityLevel"),
    ("cheatBundledDominance", "bundledDominance"),
    ("cheatAbnormalBehaviorRatio", "abnormalBehavior"),
];

const ANCHOR_MAP: [(&str, &str); 34] = [
    ("cheatSameBlockHoldPct", "sameBlockHoldPct"),
    ("cheatEqualBandHoldPct", "equalBandHoldPct"),
    ("cheatSameBlockHoldCircPct", "sameBlockHoldCircPct"),
    ("cheatEqualBandHoldCircPct", "equalBandHoldCircPct"),
    ("cheatBuyerWalletCount", "buyerWalletCount"),
    ("cheatWashPairCount", "washPairCount"),
    ("cheatWashPairSellPct", "washPairSellPct"),
    ("cheatWashPairBuyPct", "washPairBuyPct"),
    ("cheatTop1HoldSupplyPct", "top1HoldSupplyPct"),
    ("cheatTop1HoldCircPct", "top1HoldCircPct"),
    ("cheatTop2HoldSupplyPct", "top2HoldSupplyPct"),
    ("cheatTop1Top2HoldSupplyPct", "top1Top2HoldSupplyPct"),
    ("cheatTop1Top2FirstBuyGapSec", "top1Top2FirstBuyGapSec"),
    ("cheatClusterHoldSupplyPct", "clusterHoldSupplyPct"),
    ("cheatT1PlusClusterSupplyPct", "t1PlusClusterSupplyPct"),
    ("cheatBurstMaxGapSec", "burstMaxGapSec"),
    ("cheatBurstWaveBuyBnb", "burstWaveBuyBnb"),
    ("cheatBurstWaveWallets", "burstWaveWallets"),
    ("cheatNoBuySellPct", "noBuySellPct"),
    ("cheatInsiderSellPct", "insiderSellPct"),
    ("cheatInsiderSellBuyPct", "insiderSellBuyPct"),
    ("cheatInsiderSellWallets", "insiderSellWallets"),
    ("cheatNoBuySellWalletsExCreator", "noBuySellWalletsExCreator"),
    ("cheatNoBuySellVolumePctExCreator", "noBuySellVolumePctExCreator"),
    ("cheatSpikeBuyPctInBurst", "spikeBuyPctInBurst"),
    ("cheatSpikeHoldPctAll", "spikeHoldPctAll"),
    ("cheatAnchorBuySellRatio", "anchorBuySellRatio"),
    ("cheatExactEqualBlockBuyPct", "exactEqualBlockBuyPct"),
    ("cheatMaxBlockBuyCount", "maxBlockBuyCount"),
    ("cheatMaxBlockBuyPct", "maxBlockBuyPct"),
    ("cheatMaxBlockPreGapSec", "maxBlockPreGapSec"),
    ("cheatSameAmountWalletPct", "sameAmountWalletPct"),
    ("cheatCreatorPeakHoldSupplyPct", "creatorPeakHoldSupplyPct"),
    ("cheatRouterEntryBuyPct", "routerEntryBuyPct"),
];

fn nullish(v: &JsVal, fallback: JsVal) -> JsVal {
    match v {
        JsVal::Null | JsVal::Undefined => fallback,
        other => other.clone(),
    }
}

fn holder_concentration_level(an: &JsVal, vs_launch: &JsVal) -> JsVal {
    let mut m = serde_json::Map::new();
    for k in [
        "posHolderCount",
        "top1HoldCircPct",
        "top1Top2HoldCircPct",
        "top3HoldCircPct",
        "sameBlockHoldCircPct",
        "equalBandHoldCircPct",
        "buyerWalletCount",
    ] {
        let v = nullish(&prop(an, k), JsVal::Null);
        m.insert(k.to_string(), jval(&v));
    }
    let an_val = serde_json::Value::Object(m);
    let vs_val = match vs_launch {
        JsVal::Null | JsVal::Undefined => None,
        _ => Some(jval(vs_launch)),
    };
    let judged = judge_holder_concentration(Some(&an_val), vs_val.as_ref());
    match judged.level {
        Some(l) => JsVal::Number(l as f64),
        None => JsVal::Null,
    }
}

/// Compute the 59 cheat factor projection keys from `_cg` (null/falsy allowed).
pub fn build_cheat_factor_map(
    cg: &JsVal,
    current_vs_launch: &JsVal,
    price_back_to_almost_launch: JsVal,
) -> JsVal {
    let cg_truthy = cg.js_truthy();
    let lv = if cg_truthy {
        let v = prop(cg, "levels");
        if v.js_truthy() { Some(v) } else { None }
    } else {
        None
    };
    let an = if cg_truthy {
        let v = prop(cg, "anchors");
        if v.js_truthy() { Some(v) } else { None }
    } else {
        None
    };
    let mut entries: Vec<(String, JsVal)> = Vec::with_capacity(59);
    // 1. grade keys
    let cheat_grade = if cg_truthy {
        let map = cheat_level_scores_map("grade").unwrap_or(JsVal::object());
        score_level(&map, &prop(cg, "grade"))
    } else {
        JsVal::Null
    };
    let unhealthy_grades = if cg_truthy {
        nullish(&prop(cg, "unhealthyGrades"), JsVal::Number(0.0))
    } else {
        JsVal::Number(0.0)
    };
    let blocked = if cg_truthy && matches!(prop(cg, "blocked"), JsVal::Bool(true)) {
        JsVal::Number(1.0)
    } else {
        JsVal::Number(0.0)
    };
    entries.push(("cheatGrade".to_string(), cheat_grade));
    entries.push(("cheatUnhealthyGrades".to_string(), unhealthy_grades));
    entries.push(("cheatBlocked".to_string(), blocked));
    // 2. code level keys
    let code_level = |which: &str| -> JsVal {
        if !cg_truthy {
            return JsVal::Null;
        }
        let cl = prop(cg, "codeLevels");
        if !cl.js_truthy() {
            return JsVal::Null;
        }
        let item = prop(&cl, which);
        if !item.js_truthy() {
            return JsVal::Null;
        }
        nullish(&prop(&item, "level"), JsVal::Null)
    };
    entries.push((
        "cheatWashPairCodeLevel".to_string(),
        code_level("washPair"),
    ));
    entries.push((
        "cheatInsiderSupplyCodeLevel".to_string(),
        code_level("insiderSupplySell"),
    ));
    // 3. levels keys
    for (out_k, src_k) in LEVEL_MAP.iter() {
        let v = match &lv {
            Some(l) => nullish(&prop(l, src_k), JsVal::Null),
            None => JsVal::Null,
        };
        entries.push(((*out_k).to_string(), v));
    }
    // 4. anchors keys (order per ANCHOR_MAP, bpHolder inserted at its fixture position)
    for (out_k, src_k) in ANCHOR_MAP.iter() {
        let v = match &an {
            Some(a) => nullish(&prop(a, src_k), JsVal::Null),
            None => JsVal::Null,
        };
        entries.push(((*out_k).to_string(), v));
        if *out_k == "cheatNoBuySellVolumePctExCreator" {
            let bp = match &an {
                Some(a) => holder_concentration_level(a, current_vs_launch),
                None => JsVal::Null,
            };
            entries.push(("bpHolderConcentration".to_string(), bp));
        }
    }
    // 5. strongbackerLike + preCheatResult + priceBack
    let strongbacker = if cg_truthy
        && matches!(prop(cg, "strongbackerLike"), JsVal::Number(n) if n == 1.0)
    {
        JsVal::Number(1.0)
    } else {
        JsVal::Number(0.0)
    };
    let pre_cheat = if cg_truthy {
        let g = prop(cg, "grade");
        if g.js_truthy() { g } else { JsVal::Null }
    } else {
        JsVal::Null
    };
    entries.push(("cheatStrongbackerLike".to_string(), strongbacker));
    entries.push(("preCheatResult".to_string(), pre_cheat));
    entries.push((
        "priceBackToAlmostLaunch".to_string(),
        price_back_to_almost_launch,
    ));
    JsVal::object_from(entries)
}

/// Pure projection state mirroring FA `_cheatFactorOverrides` + `_cheatGatePriceAnchor`.
#[derive(Default, Clone)]
pub struct CheatFaState {
    pub overrides: HashMap<String, JsVal>,
    pub price_anchor: HashMap<String, JsVal>,
}

impl CheatFaState {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn set_cheat_factors(&mut self, token: &str, cg: JsVal) {
        self.overrides.insert(token.to_string(), cg);
    }
    pub fn clear_cheat_factors(&mut self, token: &str) {
        self.overrides.remove(token);
    }
    pub fn mark_cheat_gate_evaluated(&mut self, token: &str, vs_launch: JsVal) {
        self.price_anchor.insert(
            token.to_string(),
            JsVal::object_pairs([("minVsLaunch", vs_launch)]),
        );
    }
    pub fn clear_cheat_gate_price_anchor(&mut self, token: &str) {
        self.price_anchor.remove(token);
    }
    pub fn clear_cheat_gate_price_anchor_all(&mut self) {
        self.price_anchor.clear();
    }
    pub fn get_cheat_gate_price_anchor(&self, token: &str) -> JsVal {
        self.price_anchor.get(token).cloned().unwrap_or(JsVal::Null)
    }

    /// Build the 59 cheat factor projection keys, updating the CD381 anchor min.
    pub fn project(&mut self, token: &str, current_vs_launch: &JsVal) -> JsVal {
        let mut price_back = JsVal::Null;
        if let Some(anchor) = self.price_anchor.get_mut(token) {
            if !matches!(current_vs_launch, JsVal::Null | JsVal::Undefined) {
                let cur = prop(anchor, "minVsLaunch");
                let new_min = if matches!(cur, JsVal::Null | JsVal::Undefined) {
                    current_vs_launch.clone()
                } else {
                    let a = cur.js_to_number();
                    let b = current_vs_launch.js_to_number();
                    JsVal::Number(min2(a, b))
                };
                if let JsVal::Object(arc) = anchor {
                    let entries = std::sync::Arc::make_mut(arc);
                    if let Some(pos) = entries.iter().position(|(k, _)| k == "minVsLaunch") {
                        entries[pos].1 = new_min;
                    } else {
                        entries.push(("minVsLaunch".to_string(), new_min));
                    }
                }
            }
            let min_v = prop(anchor, "minVsLaunch");
            if !matches!(min_v, JsVal::Null | JsVal::Undefined) {
                let le = richer_analysis::jsutil::js_lte(&min_v, &JsVal::Number(ALMOST_LAUNCH_PCT));
                price_back = JsVal::Number(if le { 1.0 } else { 0.0 });
            }
        }
        let cg = self
            .overrides
            .get(token)
            .cloned()
            .unwrap_or(JsVal::Null);
        build_cheat_factor_map(&cg, current_vs_launch, price_back)
    }
}

/// Pick a subset of keys (insertion order per `keys`) from a projection map;
/// missing keys render as `undefined` (matching FA `fm[k]`).
pub fn pick_keys(map: &JsVal, keys: &[String]) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::with_capacity(keys.len());
    for k in keys {
        let v = prop(map, k);
        entries.push((k.clone(), v));
    }
    JsVal::object_from(entries)
}
