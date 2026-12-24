//! Port of `src/market-analysis/cheat-result-mapper.js` (baseline 093732b3).
//!
//! Jev answers → observation record (phenomena + extLevels + activityLevel +
//! bundledDominance + 90 anchors). Pure; throws mirror JS TypeErrors/Errors.

use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::jsutil::{prop, str_of};

pub const PHENOMENON_IDS: [&str; 3] = [
    "equal_amount_split",
    "coordinated_sell_back",
    "sell_dispersion",
];

pub const EXT_PHENOMENON_IDS: [&str; 6] = [
    "stall_burst_wave",
    "amount_tiering",
    "same_block_buy_wave",
    "insider_supply_sell",
    "slow_grind_pump",
    "wash_pair",
];

pub const ACTIVITY_LEVELS: [&str; 4] = ["low", "mid", "high", "ultra"];
pub const BUNDLED_LEVELS: [&str; 3] = ["low", "mid", "high"];
pub const STALL_BURST_LEVELS: [&str; 2] = ["none", "burst"];
pub const STALL_BURST_LEGACY_LEVELS: [&str; 6] = [
    "weak",
    "moderate",
    "strong",
    "burst_suspect",
    "burst_cheat",
    "burst_normal",
];

/// `Object.keys(LEVEL_ORDER)` order / value table.
pub const LEVEL_ORDER_KEYS: [(&str, f64); 4] = [
    ("none", 0.0),
    ("weak", 1.0),
    ("moderate", 2.0),
    ("strong", 3.0),
];

pub fn level_order_jsval() -> JsVal {
    JsVal::object_from(
        LEVEL_ORDER_KEYS
            .iter()
            .map(|(k, v)| ((*k).to_string(), JsVal::Number(*v)))
            .collect(),
    )
}

pub fn level_order(value: &JsVal) -> Option<f64> {
    match value {
        JsVal::String(s) => LEVEL_ORDER_KEYS
            .iter()
            .find(|(k, _)| *k == s.as_str())
            .map(|(_, v)| *v),
        _ => None,
    }
}

fn js_slice_utf16(s: &str, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(end).collect();
    String::from_utf16_lossy(&units)
}

/// `Object.entries(v)` for a JS object/array (string keys, insertion order).
fn object_entries(v: &JsVal) -> Vec<(String, JsVal)> {
    match v {
        JsVal::Object(entries) => entries
            .iter()
            .map(|(k, val)| (k.clone(), val.clone()))
            .collect(),
        JsVal::Array(items) => items
            .iter()
            .enumerate()
            .map(|(i, val)| (i.to_string(), val.clone()))
            .collect(),
        _ => Vec::new(),
    }
}

/// `if (!a || !a.probabilities) throw ...`. `a` is `answers && answers[id]`.
fn missing_answer_throw(_answers: &JsVal, id: &str, a: &JsVal) -> Option<JsThrowError> {
    if a.js_truthy() {
        let probs = prop(a, "probabilities");
        if probs.js_truthy() {
            return None;
        }
    }
    // `JSON.stringify(a).slice(0, 120)` — when a === undefined, JSON.stringify
    // returns undefined and `.slice` throws a V8 TypeError.
    if matches!(a, JsVal::Undefined) {
        return Some(JsThrowError::type_error(
            "Cannot read properties of undefined (reading 'slice')",
        ));
    }
    let rendered = js_slice_utf16(&a.js_json_stringify(), 120);
    Some(JsThrowError::error(format!(
        "现象题 {} 答案缺失或无概率分布: {}",
        id, rendered
    )))
}

/// argmax over `a.probabilities` (strict `>` keeps first insertion on ties);
/// empty probabilities throws V8 TypeError on `best.bucket`.
fn argmax_probabilities(probs: &JsVal) -> Result<(String, f64), JsThrowError> {
    let mut best: Option<(String, f64)> = None;
    for (bucket, p) in object_entries(probs) {
        let pv = p.js_to_number();
        let take = match &best {
            None => true,
            Some((_, bp)) => {
                // JS `p > best.prob` (NaN comparisons false)
                let a = JsVal::Number(pv);
                let b = JsVal::Number(*bp);
                crate::jsutil::js_gt(&a, &b)
            }
        };
        if take {
            best = Some((bucket, pv));
        }
    }
    match best {
        Some(b) => Ok(b),
        None => Err(JsThrowError::type_error(
            "Cannot read properties of null (reading 'bucket')",
        )),
    }
}

/// `_phenomenon(answers, id)`.
pub fn read_phenomenon(answers: &JsVal, id: &str) -> Result<JsVal, JsThrowError> {
    let a = if answers.js_truthy() {
        prop(answers, id)
    } else {
        answers.clone()
    };
    if let Some(err) = missing_answer_throw(answers, id, &a) {
        return Err(err);
    }
    let probs = prop(&a, "probabilities");
    let (bucket, prob) = argmax_probabilities(&probs)?;
    let level = level_order(&JsVal::String(bucket.clone()));
    let level = match level {
        Some(v) => v,
        None => {
            return Err(JsThrowError::error(format!(
                "现象题 {} 未知桶名 '{}'（题集/映射漂移——PHENOMENON_LEVELS 须同步）",
                id, bucket
            )))
        }
    };
    Ok(JsVal::object_pairs([
        ("bucket", JsVal::String(bucket)),
        ("prob", JsVal::Number(prob)),
        ("level", JsVal::Number(level)),
    ]))
}

/// `_anchorPct(anchors, key)` — finite number ≥ 0 else null.
pub fn anchor_pct(anchors: &JsVal, key: &str) -> JsVal {
    let v = if anchors.js_truthy() {
        prop(anchors, key)
    } else {
        anchors.clone()
    };
    match v {
        JsVal::Number(n) if n.is_finite() && n >= 0.0 => JsVal::Number(n),
        _ => JsVal::Null,
    }
}

/// `_anchorNum(anchors, key)` — finite number (signed) else null.
pub fn anchor_num(anchors: &JsVal, key: &str) -> JsVal {
    let v = if anchors.js_truthy() {
        prop(anchors, key)
    } else {
        anchors.clone()
    };
    match v {
        JsVal::Number(n) if n.is_finite() => JsVal::Number(n),
        _ => JsVal::Null,
    }
}

fn valid_activity_bucket(bucket: &str) -> bool {
    ACTIVITY_LEVELS.contains(&bucket)
}

/// `_activityLevel(answers)` — tolerate missing answer; unknown bucket throw.
pub fn read_activity_level(answers: &JsVal) -> Result<JsVal, JsThrowError> {
    let a = if answers.js_truthy() {
        prop(answers, "activity_level")
    } else {
        answers.clone()
    };
    if !a.js_truthy() || !prop(&a, "probabilities").js_truthy() {
        return Ok(JsVal::Null);
    }
    let probs = prop(&a, "probabilities");
    let (bucket, prob) = argmax_probabilities(&probs)?;
    if !valid_activity_bucket(&bucket) {
        return Err(JsThrowError::error(format!(
            "活跃度题 activity_level 未知桶名 '{}'（题集/映射漂移——ACTIVITY_LEVELS 须同步）",
            bucket
        )));
    }
    Ok(JsVal::object_pairs([
        ("bucket", JsVal::String(bucket)),
        ("prob", JsVal::Number(prob)),
    ]))
}

/// `_stallBurst(answers)` — tolerate missing answer; legacy buckets → null.
pub fn read_stall_burst(answers: &JsVal) -> Result<JsVal, JsThrowError> {
    let a = if answers.js_truthy() {
        prop(answers, "stall_burst_wave")
    } else {
        answers.clone()
    };
    if !a.js_truthy() || !prop(&a, "probabilities").js_truthy() {
        return Ok(JsVal::Null);
    }
    let probs = prop(&a, "probabilities");
    let (bucket, prob) = argmax_probabilities(&probs)?;
    if STALL_BURST_LEGACY_LEVELS.contains(&bucket.as_str()) {
        return Ok(JsVal::Null);
    }
    if !STALL_BURST_LEVELS.contains(&bucket.as_str()) {
        return Err(JsThrowError::error(format!(
            "停滞突发波题 stall_burst_wave 未知桶名 '{}'（题集/映射漂移——STALL_BURST_LEVELS 须同步）",
            bucket
        )));
    }
    Ok(JsVal::object_pairs([
        ("bucket", JsVal::String(bucket)),
        ("prob", JsVal::Number(prob)),
    ]))
}

/// 90-anchor schema in exact `buildObservation` return order (key, is_pct).
pub const OBSERVATION_ANCHOR_KEYS: [(&str, bool); 90] = [
    ("sameBlockHoldPct", true),
    ("equalBandHoldPct", true),
    ("bundleBuyPct", true),
    ("washPairCount", true),
    ("washPairSellPct", true),
    ("washPairBuyPct", true),
    ("pumpDumpPumps", false),
    ("pumpDumpDumps", false),
    ("top1HoldSupplyPct", true),
    ("top1HoldCircPct", true),
    ("top2HoldSupplyPct", true),
    ("top1Top2HoldSupplyPct", true),
    ("top1Top2FirstBuyGapSec", true),
    ("posHolderCount", false),
    ("top1Top2HoldCircPct", true),
    ("top3HoldCircPct", true),
    ("clusterHoldSupplyPct", true),
    ("t1PlusClusterSupplyPct", true),
    ("burstMaxGapSec", true),
    ("burstWaveBuyBnb", true),
    ("burstWaveWallets", true),
    ("burstWaveStartVsLaunchPct", true),
    ("burstExitVsLaunchPct", true),
    ("burstLastGapSec", true),
    ("burstExitWaveFromDt", true),
    ("burstExitWaveEndDt", true),
    ("burstExitWaveBuyBnb", true),
    ("burstExitWaveWallets", true),
    ("burstSecSinceWaveEnd", true),
    ("burstWaveWalletNetBnb", false),
    ("burstWaveSellBackPct", true),
    ("burstWaveNetBnb", false),
    ("burstWaveWalletAvgBnb", true),
    ("burstWaveWalletMedianBnb", true),
    ("noBuySellPct", true),
    ("noBuySellVolumePct", true),
    ("insiderSellPct", true),
    ("insiderSellBuyPct", true),
    ("insiderSellWallets", true),
    ("noBuySellWalletsExCreator", true),
    ("noBuySellVolumePctExCreator", true),
    ("maxBlockBuyCount", true),
    ("maxBlockBuyPct", true),
    ("maxBlockPreGapSec", true),
    ("sameAmountWalletPct", true),
    ("creatorPeakHoldSupplyPct", true),
    ("sameBlockHoldCircPct", true),
    ("equalBandHoldCircPct", true),
    ("buyerWalletCount", true),
    ("clusterRoundTripPct", true),
    ("clusterRoundTripSellPct", true),
    ("clusterRoundTripBlocks", true),
    ("spikeBuyPctInBurst", true),
    ("spikeHoldPctAll", true),
    ("anchorBuySellRatio", true),
    ("exactEqualBlockBuyPct", true),
    ("exactEqualBlockClusterCount", true),
    ("exactEqualBlockMaxWallets", true),
    ("pulseBlockCount", true),
    ("pulseBlockBuyPct", true),
    ("pulseMaxGapBlocks", true),
    ("routerEntryBuyPct", true),
    ("pumpStablePoints", true),
    ("pumpStableSpanSec", true),
    ("pumpStableR2", true),
    ("pumpStableSlopePctPerMin", false),
    ("pumpRisePerBuyBnb", false),
    ("pumpSellTickCountPct", true),
    ("postStallSpanSec", true),
    ("postStallBuyBnb", false),
    ("postStallBuyerCount", true),
    ("postStallFreshBuyerPct", true),
    ("postStallEqualClusterPct", true),
    ("postStallMaxBlockBuyPct", true),
    ("nearDumpQualBlocks", true),
    ("nearDumpMinAbsorbBnb", true),
    ("nearDumpWorstSellers", true),
    ("nearDumpWorstSellBnb", true),
    ("nearDumpWorstSecToAnchor", true),
    ("nearDumpWorstSameBlkBuyBnb", true),
    ("burstExitSegBuyBnb", false),
    ("burstExitSegSellBnb", false),
    ("burstExitSegSellPct", true),
    ("burstWaveSegBuyBnb", false),
    ("burstWaveSegSellBnb", false),
    ("burstWaveSegSellPct", true),
    ("burstPreSegBnbPerMin", false),
    ("burstPreSegTicksPerMin", false),
    ("burstWaveBundleMaxWallets", true),
    ("burstWaveBundleAdjPairSum", true),
];

/// `buildObservation(answers, anchors = null)`.
pub fn build_observation(answers: &JsVal, anchors: &JsVal) -> Result<JsVal, JsThrowError> {
    let mut ph_buckets: Vec<(String, JsVal)> = Vec::with_capacity(3);
    for id in PHENOMENON_IDS.iter() {
        let v = read_phenomenon(answers, id)?;
        ph_buckets.push(((*id).to_string(), prop(&v, "bucket")));
    }
    let mut ext: Vec<(String, JsVal)> = Vec::with_capacity(6);
    for id in EXT_PHENOMENON_IDS.iter() {
        let a = if answers.js_truthy() {
            prop(answers, id)
        } else {
            answers.clone()
        };
        let probs = prop(&a, "probabilities");
        if !a.js_truthy() || !probs.js_truthy() {
            ext.push(((*id).to_string(), JsVal::Null));
            continue;
        }
        if *id == "stall_burst_wave" {
            let v = read_stall_burst(answers)?;
            if v.js_truthy() {
                ext.push(((*id).to_string(), prop(&v, "bucket")));
            } else {
                ext.push(((*id).to_string(), JsVal::Null));
            }
        } else {
            let v = read_phenomenon(answers, id)?;
            ext.push(((*id).to_string(), prop(&v, "bucket")));
        }
    }
    let activity = read_activity_level(answers)?;
    let mut an_entries: Vec<(String, JsVal)> = Vec::with_capacity(90);
    for (k, is_pct) in OBSERVATION_ANCHOR_KEYS.iter() {
        let val = if *is_pct {
            anchor_pct(anchors, k)
        } else {
            anchor_num(anchors, k)
        };
        an_entries.push(((*k).to_string(), val));
    }
    Ok(JsVal::object_from(vec![
        ("phenomena".to_string(), JsVal::object_from(ph_buckets)),
        ("extLevels".to_string(), JsVal::object_from(ext)),
        ("activityLevel".to_string(), activity),
        ("bundledDominance".to_string(), JsVal::Null),
        ("anchors".to_string(), JsVal::object_from(an_entries)),
    ]))
}

pub fn anchors_to_jsval(anchors: &JsVal) -> JsVal {
    // Used by tests/audit for `JSON.stringify` of answers in error paths.
    let _ = str_of;
    anchors.clone()
}
