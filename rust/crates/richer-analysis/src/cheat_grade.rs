//! Port of `src/market-analysis/cheat-grade.js` (baseline 093732b3, G24).
//!
//! Pure grading: observation → grade (cheat / unhealthy / healthy) with rulesets,
//! `levelsFromObservation` 57-key anchor whitelist, `strongbackerShapeHit`.

use richer_core::fa_shared_constants::{is_cold_stage, CHEAT_LEVEL_SCORES};
use richer_strategy::JsVal;

use crate::cheat_result_mapper::{
    anchor_num, anchor_pct, EXT_PHENOMENON_IDS, PHENOMENON_IDS,
};
use crate::engine_contract::JsThrowError;
use crate::jsutil::{js_gte, js_lt, prop, to_fixed_str};

pub const CHEAT_GRADE_RULES_VERSION: &str = "G24";
pub const CHEAT_RULESET_IDS: [&str; 3] = ["g23", "g23NoSlowGrind", "g23NoE"];
pub const MAIN_IDS: [&str; 8] = [
    "equal_amount_split",
    "coordinated_sell_back",
    "sell_dispersion",
    "amount_tiering",
    "same_block_buy_wave",
    "insider_supply_sell",
    "slow_grind_pump",
    "wash_pair",
];
pub const STRONGBACKER_RULE_VERSION: &str = "SB1";
pub const STRONGBACKER_BURST_WAVE_BUY_BNB_MIN: f64 = 2.2;
pub const STRONGBACKER_TOP2_HOLD_SUPPLY_PCT_MIN: f64 = 4.5;
pub const STRONGBACKER_SAME_AMOUNT_WALLET_PCT_MAX: f64 = 15.0;

fn map_pairs(map: &[(&'static str, i32)]) -> JsVal {
    JsVal::object_from(
        map.iter()
            .map(|(k, v)| ((*k).to_string(), JsVal::Number(*v as f64)))
            .collect(),
    )
}

/// `CHEAT_LEVEL_SCORES` as JS object (key order grade/level/sbw/activity/dominance).
pub fn cheat_level_scores_jsval() -> JsVal {
    JsVal::object_pairs([
        ("grade", map_pairs(&CHEAT_LEVEL_SCORES.grade)),
        ("level", map_pairs(&CHEAT_LEVEL_SCORES.level)),
        ("sbw", map_pairs(&CHEAT_LEVEL_SCORES.sbw)),
        ("activity", map_pairs(&CHEAT_LEVEL_SCORES.activity)),
        ("dominance", map_pairs(&CHEAT_LEVEL_SCORES.dominance)),
    ])
}

/// `CHEAT_LEVEL_SCORES` map by name (`grade|level|sbw|activity|dominance`).
pub fn cheat_level_scores_map(name: &str) -> Option<JsVal> {
    match name {
        "grade" => Some(map_pairs(&CHEAT_LEVEL_SCORES.grade)),
        "level" => Some(map_pairs(&CHEAT_LEVEL_SCORES.level)),
        "sbw" => Some(map_pairs(&CHEAT_LEVEL_SCORES.sbw)),
        "activity" => Some(map_pairs(&CHEAT_LEVEL_SCORES.activity)),
        "dominance" => Some(map_pairs(&CHEAT_LEVEL_SCORES.dominance)),
        _ => None,
    }
}

fn map_score(map: &JsVal, key: &str) -> Option<f64> {
    match map {
        JsVal::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .and_then(|(_, v)| match v {
                JsVal::Number(n) => Some(*n),
                _ => None,
            }),
        _ => None,
    }
}

/// `scoreLevel(map, value)`.
pub fn score_level(map: &JsVal, value: &JsVal) -> JsVal {
    match value {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        _ => {
            let key = if let JsVal::String(s) = value {
                s.clone()
            } else {
                value.js_to_string()
            };
            match map_score(map, &key) {
                Some(v) => JsVal::Number(v),
                None => JsVal::Null,
            }
        }
    }
}

fn level_score(name: &str, value: &JsVal) -> JsVal {
    match cheat_level_scores_map(name) {
        Some(m) => score_level(&m, value),
        None => JsVal::Null,
    }
}

fn nullish_coalesce_null(v: &JsVal) -> JsVal {
    match v {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => other.clone(),
    }
}

fn js_pct(v: &JsVal) -> JsVal {
    match v {
        JsVal::Number(n) if n.is_finite() && *n >= 0.0 => JsVal::Number(*n),
        _ => JsVal::Null,
    }
}

/// 57 keys in `levelsFromObservation` return order (key, is_pct).
/// Two keys (`burstWaveWalletNetBnb`, `burstWaveNetBnb`) use signed Number().
pub const LEVELS_ANCHOR_KEYS: [(&str, bool); 57] = [
    ("sameBlockHoldPct", true),
    ("equalBandHoldPct", true),
    ("sameBlockHoldCircPct", true),
    ("equalBandHoldCircPct", true),
    ("buyerWalletCount", true),
    ("washPairCount", true),
    ("washPairSellPct", true),
    ("washPairBuyPct", true),
    ("top1HoldSupplyPct", true),
    ("top1HoldCircPct", true),
    ("top2HoldSupplyPct", true),
    ("top1Top2HoldSupplyPct", true),
    ("top1Top2FirstBuyGapSec", true),
    ("clusterHoldSupplyPct", true),
    ("t1PlusClusterSupplyPct", true),
    ("burstMaxGapSec", true),
    ("burstWaveBuyBnb", true),
    ("burstWaveWallets", true),
    ("burstWaveStartVsLaunchPct", true),
    ("burstExitVsLaunchPct", true),
    ("burstWaveWalletNetBnb", false),
    ("burstWaveNetBnb", false),
    ("nearDumpQualBlocks", true),
    ("nearDumpMinAbsorbBnb", true),
    ("nearDumpWorstSellers", true),
    ("nearDumpWorstSellBnb", true),
    ("nearDumpWorstSecToAnchor", true),
    ("nearDumpWorstSameBlkBuyBnb", true),
    ("burstExitSegBuyBnb", true),
    ("burstExitSegSellBnb", true),
    ("burstExitSegSellPct", true),
    ("burstWaveSegBuyBnb", true),
    ("burstWaveSegSellBnb", true),
    ("burstWaveSegSellPct", true),
    ("burstWaveBundleMaxWallets", true),
    ("burstWaveBundleAdjPairSum", true),
    ("noBuySellPct", true),
    ("noBuySellVolumePct", true),
    ("insiderSellPct", true),
    ("insiderSellBuyPct", true),
    ("insiderSellWallets", true),
    ("noBuySellWalletsExCreator", true),
    ("noBuySellVolumePctExCreator", true),
    ("spikeBuyPctInBurst", true),
    ("spikeHoldPctAll", true),
    ("anchorBuySellRatio", true),
    ("exactEqualBlockBuyPct", true),
    ("exactEqualBlockClusterCount", true),
    ("exactEqualBlockMaxWallets", true),
    ("pulseBlockCount", true),
    ("pulseBlockBuyPct", true),
    ("pulseMaxGapBlocks", true),
    ("maxBlockBuyCount", true),
    ("maxBlockBuyPct", true),
    ("maxBlockPreGapSec", true),
    ("sameAmountWalletPct", true),
    ("creatorPeakHoldSupplyPct", true),
];

fn levels_anchor(an: &JsVal, key: &str, is_pct: bool) -> JsVal {
    if is_pct {
        anchor_pct(an, key)
    } else {
        // `an.k === null || an.k === undefined ? null : Number(an.k)`
        let v = if an.js_truthy() { prop(an, key) } else { an.clone() };
        match v {
            JsVal::Null | JsVal::Undefined => JsVal::Null,
            other => JsVal::Number(other.js_to_number()),
        }
    }
}

/// `levelsFromObservation(observation, extras = {})` → `{levels, buckets, anchors}`.
pub fn levels_from_observation(observation: &JsVal, _extras: &JsVal) -> JsVal {
    let obs = if observation.js_truthy() {
        observation.clone()
    } else {
        JsVal::object()
    };
    let ph = {
        let v = prop(&obs, "phenomena");
        if v.js_truthy() { v } else { JsVal::object() }
    };
    let ex = {
        let v = prop(&obs, "extLevels");
        if v.js_truthy() { v } else { JsVal::object() }
    };
    let act_bucket_v = prop(&obs, "activityLevel");
    let act = if act_bucket_v.js_truthy() {
        let b = prop(&act_bucket_v, "bucket");
        if b.js_truthy() {
            b
        } else {
            JsVal::Null
        }
    } else {
        JsVal::Null
    };

    let ph_vals: Vec<JsVal> = PHENOMENON_IDS.iter().map(|id| prop(&ph, id)).collect();
    let ex_sbw = prop(&ex, "stall_burst_wave");
    let ex_tier = prop(&ex, "amount_tiering");
    let ex_buy_wave = prop(&ex, "same_block_buy_wave");
    let ex_insider = prop(&ex, "insider_supply_sell");
    let ex_pump = prop(&ex, "slow_grind_pump");
    let ex_wash = prop(&ex, "wash_pair");

    let levels = JsVal::object_pairs([
        ("equalAmountSplit", level_score("level", &ph_vals[0])),
        ("coordinatedSellBack", level_score("level", &ph_vals[1])),
        ("sellDispersion", level_score("level", &ph_vals[2])),
        ("stallBurstWave", level_score("sbw", &ex_sbw)),
        ("amountTiering", level_score("level", &ex_tier)),
        ("sameBlockBuyWave", level_score("level", &ex_buy_wave)),
        ("insiderSupplySell", level_score("level", &ex_insider)),
        ("slowGrindPump", level_score("level", &ex_pump)),
        ("washPair", level_score("level", &ex_wash)),
        ("activityLevel", level_score("activity", &act)),
    ]);
    let buckets = JsVal::object_pairs([
        ("equalAmountSplit", nullish_coalesce_null(&ph_vals[0])),
        ("coordinatedSellBack", nullish_coalesce_null(&ph_vals[1])),
        ("sellDispersion", nullish_coalesce_null(&ph_vals[2])),
        ("stallBurstWave", nullish_coalesce_null(&ex_sbw)),
        ("amountTiering", nullish_coalesce_null(&ex_tier)),
        ("sameBlockBuyWave", nullish_coalesce_null(&ex_buy_wave)),
        ("insiderSupplySell", nullish_coalesce_null(&ex_insider)),
        ("slowGrindPump", nullish_coalesce_null(&ex_pump)),
        ("washPair", nullish_coalesce_null(&ex_wash)),
        ("activityLevel", act),
    ]);
    let an = {
        let v = prop(&obs, "anchors");
        if v.js_truthy() { v } else { JsVal::object() }
    };
    let anchors = JsVal::object_from(
        LEVELS_ANCHOR_KEYS
            .iter()
            .map(|(k, is_pct)| ((*k).to_string(), levels_anchor(&an, k, *is_pct)))
            .collect(),
    );
    JsVal::object_pairs([
        ("levels", levels),
        ("buckets", buckets),
        ("anchors", anchors),
    ])
}

fn lv_value(obs: &JsVal, id: &str, is_ext: bool) -> JsVal {
    let source = if is_ext {
        prop(obs, "extLevels")
    } else {
        prop(obs, "phenomena")
    };
    let v = if source.js_truthy() {
        prop(&source, id)
    } else {
        JsVal::Undefined
    };
    match v {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => other,
    }
}

fn is_strong(v: &JsVal) -> bool {
    matches!(v, JsVal::String(s) if s == "strong")
}

fn is_moderate(v: &JsVal) -> bool {
    matches!(v, JsVal::String(s) if s == "moderate")
}

fn is_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

/// `gradeObservation(observation, extras = {})`.
pub fn grade_observation(
    observation: &JsVal,
    extras: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let obs = if observation.js_truthy() {
        observation.clone()
    } else {
        JsVal::object()
    };
    let ex = if extras.js_truthy() {
        extras.clone()
    } else {
        JsVal::object()
    };
    let ruleset_val = prop(&ex, "ruleset");
    let ruleset = if matches!(ruleset_val, JsVal::Undefined) || is_str(&ruleset_val, "g23") {
        "g23".to_string()
    } else if let JsVal::String(s) = &ruleset_val {
        if CHEAT_RULESET_IDS.contains(&s.as_str()) {
            s.clone()
        } else {
            return Err(JsThrowError::error(format!(
                "[cheat-grade] 未知规则集 {}（可用：g23/g23NoSlowGrind/g23NoE）",
                ruleset_val.js_json_stringify()
            )));
        }
    } else {
        return Err(JsThrowError::error(format!(
            "[cheat-grade] 未知规则集 {}（可用：g23/g23NoSlowGrind/g23NoE）",
            ruleset_val.js_json_stringify()
        )));
    };
    let no_slow_grind = ruleset == "g23NoSlowGrind";
    let no_e = ruleset == "g23NoE";

    let mut lv: Vec<(&str, JsVal)> = Vec::with_capacity(9);
    for id in PHENOMENON_IDS.iter() {
        lv.push((*id, lv_value(&obs, id, false)));
    }
    for id in EXT_PHENOMENON_IDS.iter() {
        lv.push((*id, lv_value(&obs, id, true)));
    }
    let lv_get = |k: &str| -> JsVal {
        lv.iter()
            .find(|(kk, _)| *kk == k)
            .map(|(_, v)| v.clone())
            .unwrap_or(JsVal::Null)
    };
    let sbw = {
        let v = prop(&prop(&obs, "extLevels"), "stall_burst_wave");
        nullish_coalesce_null(&v)
    };
    let strong_hit: Vec<&str> = MAIN_IDS
        .iter()
        .filter(|k| {
            is_strong(&lv_get(k)) && !(no_slow_grind && **k == "slow_grind_pump")
        })
        .map(|k| *k)
        .collect();
    let mod_all = MAIN_IDS
        .iter()
        .filter(|k| is_moderate(&lv_get(k)))
        .count();
    let activity = prop(&obs, "activityLevel");
    let act: Option<String> = if activity.js_truthy() {
        match prop(&activity, "bucket") {
            JsVal::String(s) => Some(s),
            _ => None,
        }
    } else {
        None
    };
    let anchors = {
        let v = prop(&obs, "anchors");
        if v.js_truthy() { v } else { JsVal::object() }
    };
    let no_buy_sell = match js_pct(&prop(&anchors, "noBuySellPct")) {
        JsVal::Number(n) => Some(n),
        _ => None,
    };

    let mut reasons: Vec<(String, String)> = Vec::new();

    // A
    if !strong_hit.is_empty() {
        let lone_pump_burst = strong_hit.len() == 1
            && strong_hit[0] == "slow_grind_pump"
            && is_str(&sbw, "burst")
            && mod_all < 3;
        if lone_pump_burst {
            reasons.push((
                "unhealthy".to_string(),
                "A_downgrade_single_pump_burst".to_string(),
            ));
        } else {
            reasons.push((
                "cheat".to_string(),
                format!("A_strong:{}", strong_hit.join("+")),
            ));
        }
    }

    // E
    if act.as_deref() == Some("low")
        && !is_str(&sbw, "burst")
        && !no_slow_grind
        && !no_e
    {
        let stage_ath = match prop(&ex, "stageAthVsLaunchPct") {
            JsVal::Number(n) => Some(n),
            _ => None,
        };
        let stage_cold = matches!(prop(&ex, "enableActStageCold"), JsVal::Bool(true))
            && is_cold_stage(stage_ath);
        if !stage_cold {
            reasons.push(("unhealthy".to_string(), "E_low_activity".to_string()));
        }
    }

    // L
    if (is_str(&lv_get("insider_supply_sell"), "moderate")
        || is_str(&lv_get("insider_supply_sell"), "strong"))
        && matches!(no_buy_sell, Some(n) if n >= 25.0)
    {
        reasons.push((
            "unhealthy".to_string(),
            format!("L_insider_sell{}", to_fixed_str(no_buy_sell.unwrap_or(0.0), 0)),
        ));
    }

    // M
    if act.as_deref() == Some("ultra") {
        reasons.push(("unhealthy".to_string(), "M_hyper_activity".to_string()));
    }

    // N
    if let JsVal::Number(retail) = js_pct(&prop(&anchors, "routerEntryBuyPct")) {
        if retail < 10.0 {
            reasons.push((
                "unhealthy".to_string(),
                format!("N_no_retail_entry{}", to_fixed_str(retail, 1)),
            ));
        }
    }

    let grade = if reasons.iter().any(|(l, _)| l == "cheat") {
        "cheat"
    } else if reasons.iter().any(|(l, _)| l == "unhealthy") {
        "unhealthy"
    } else {
        "healthy"
    };
    let version = if ruleset != "g23" {
        format!("{}@{}", CHEAT_GRADE_RULES_VERSION, ruleset)
    } else {
        CHEAT_GRADE_RULES_VERSION.to_string()
    };
    let reason_vals: Vec<JsVal> = reasons
        .into_iter()
        .map(|(level, code)| {
            JsVal::object_pairs([("level", JsVal::String(level)), ("code", JsVal::String(code))])
        })
        .collect();
    Ok(JsVal::object_pairs([
        ("grade", JsVal::str(grade)),
        ("reasons", JsVal::array(reason_vals)),
        ("version", JsVal::String(version)),
    ]))
}

fn gte_coerced(v: &JsVal, threshold: f64) -> bool {
    // JS `>=`: ToNumber coercion (numeric strings coerce, NaN / non-numeric
    // strings compare false). Never express as `!js_lt` (NaN would invert).
    js_gte(v, &JsVal::Number(threshold))
}

fn lt_coerced(v: &JsVal, threshold: f64) -> bool {
    match v {
        JsVal::Undefined | JsVal::Null => false,
        _ => js_lt(v, &JsVal::Number(threshold)),
    }
}

/// `strongbackerShapeHit(derived)`.
pub fn strongbacker_shape_hit(derived: &JsVal) -> bool {
    if !derived.js_truthy() {
        return false;
    }
    let burst = {
        let v = prop(derived, "burstWaveBuyBnb");
        if matches!(v, JsVal::Null | JsVal::Undefined) {
            JsVal::Number(0.0)
        } else {
            v
        }
    };
    if !gte_coerced(&burst, STRONGBACKER_BURST_WAVE_BUY_BNB_MIN) {
        return false;
    }
    let top2 = {
        let v = prop(derived, "top2HoldSupplyPct");
        if matches!(v, JsVal::Null | JsVal::Undefined) {
            JsVal::Number(0.0)
        } else {
            v
        }
    };
    if !gte_coerced(&top2, STRONGBACKER_TOP2_HOLD_SUPPLY_PCT_MIN) {
        return false;
    }
    // `sa != null && sa < 15` — null/undefined fail; NaN < 15 is false.
    let sa = prop(derived, "sameAmountWalletPct");
    if matches!(sa, JsVal::Null | JsVal::Undefined) {
        return false;
    }
    if !lt_coerced(&sa, STRONGBACKER_SAME_AMOUNT_WALLET_PCT_MAX) {
        return false;
    }
    // `wash == null || wash === 0`
    let wash = prop(derived, "washPairCount");
    let wash_ok = matches!(wash, JsVal::Null | JsVal::Undefined)
        || matches!(wash, JsVal::Number(n) if n == 0.0);
    if !wash_ok {
        return false;
    }
    if is_str(&prop(derived, "activityLevel"), "low") {
        return false;
    }
    true
}

/// `anchorNum` re-export for callers building condition tables.
pub fn _anchor_num_compat(anchors: &JsVal, key: &str) -> JsVal {
    anchor_num(anchors, key)
}
