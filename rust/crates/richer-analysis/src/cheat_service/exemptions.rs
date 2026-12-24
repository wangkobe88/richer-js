//! Pure activity/stall-burst exemption decisions (`CheatCheckService`
//! `_isActivityExempt` / `_isStallBurstExempt` / `_exemptDeniedReason` /
//! `_isCheatBurstExempt` / `_isCheatExemptEligible` / `_applyActivityExempt`).

use richer_strategy::JsVal;

use crate::jsutil::{js_gte, prop};

use super::types::{
    CheatStats, BURST_BUNDLE_MIN_WALLETS, DUMP_LOW_ABSORPTION_RATIO, DUMP_RATIO_MIN_SELLERS,
    SELL_DRIVEN_EXIT_SELL_BUY_RATIO, SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN,
    SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN,
};

fn is_string(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

fn set_prop(v: &JsVal, key: &str, val: JsVal) -> JsVal {
    if let JsVal::Object(arc) = v {
        let mut entries: Vec<(String, JsVal)> = arc.as_ref().clone();
        if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
            entries[pos].1 = val;
        } else {
            entries.push((key.to_string(), val));
        }
        JsVal::Object(std::sync::Arc::new(entries))
    } else {
        v.clone()
    }
}

fn js_number(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) => Some(*n),
        _ => None,
    }
}

/// `_isActivityExempt(bucket)`.
pub fn is_activity_exempt(exempt_levels: &[String], bucket: &JsVal) -> bool {
    if !bucket.js_truthy() || exempt_levels.is_empty() {
        return false;
    }
    match bucket {
        JsVal::String(s) => exempt_levels.iter().any(|x| x == s),
        _ => false,
    }
}

/// `_isStallBurstExempt(levels, anchors)` (includes CD398 flow hard leg).
pub fn is_stall_burst_exempt(levels: &JsVal, anchors: &JsVal) -> bool {
    if !levels.js_truthy() {
        return false;
    }
    let sbw = prop(levels, "stallBurstWave");
    if !matches!(sbw, JsVal::Number(n) if n == 1.0) {
        return false;
    }
    let an = if anchors.js_truthy() {
        anchors.clone()
    } else {
        JsVal::object()
    };
    if let JsVal::Number(n) = prop(&an, "burstWaveNetBnb") {
        if n < 0.0 {
            return false;
        }
    }
    if let JsVal::Number(n) = prop(&an, "burstWaveWalletNetBnb") {
        if n < 0.0 {
            return false;
        }
    }
    true
}

/// `_exemptDeniedReason(levels, anchors)` — strict arm order.
pub fn exempt_denied_reason(levels: &JsVal, anchors: &JsVal) -> Option<&'static str> {
    if !levels.js_truthy() {
        return None;
    }
    let lv = |k: &str| -> JsVal {
        let v = prop(levels, k);
        match v {
            JsVal::Null | JsVal::Undefined => JsVal::Number(0.0),
            other => other,
        }
    };
    if js_gte(&lv("washPair"), &JsVal::Number(3.0)) {
        return Some("wash_pair");
    }
    let an = if anchors.js_truthy() {
        anchors.clone()
    } else {
        JsVal::object()
    };
    let is_num = |k: &str| -> Option<f64> { js_number(&prop(&an, k)) };
    // CD400 dump_no_absorption
    let qual = is_num("nearDumpQualBlocks");
    let min_absorb = is_num("nearDumpMinAbsorbBnb");
    if let (Some(q), Some(abs)) = (qual, min_absorb) {
        if q >= 1.0 && abs < 0.05 {
            return Some("dump_no_absorption");
        }
    }
    // CD403 dump_low_absorption
    let worst_sellers = is_num("nearDumpWorstSellers");
    let worst_sell_bnb = is_num("nearDumpWorstSellBnb");
    if let (Some(q), Some(sellers), Some(abs), Some(worst_sell)) =
        (qual, worst_sellers, min_absorb, worst_sell_bnb)
    {
        if q >= 1.0
            && sellers >= DUMP_RATIO_MIN_SELLERS
            && worst_sell > 0.0
            && abs / worst_sell < DUMP_LOW_ABSORPTION_RATIO
        {
            return Some("dump_low_absorption");
        }
    }
    // CD401 burst_exit_sell_pressure (sbw==1 scope; CD407 flow cluster keys)
    let sbw_is_one = matches!(lv("stallBurstWave"), JsVal::Number(n) if n == 1.0);
    if sbw_is_one {
        if let (Some(pct), Some(bnb)) = (
            is_num("burstWaveSegSellPct"),
            is_num("burstWaveSegSellBnb"),
        ) {
            if pct >= 30.0 && bnb >= 0.3 {
                return Some("burst_exit_sell_pressure");
            }
        }
    }
    // CD405 burst_bundled_wave
    if let Some(v) = is_num("burstWaveBundleMaxWallets") {
        if v >= BURST_BUNDLE_MIN_WALLETS {
            return Some("burst_bundled_wave");
        }
    }
    if let Some(v) = is_num("burstWaveBundleAdjPairSum") {
        if v >= BURST_BUNDLE_MIN_WALLETS {
            return Some("burst_bundled_wave");
        }
    }
    None
}

/// `_isCheatBurstExempt(levels, anchors)`.
pub fn is_cheat_burst_exempt(levels: &JsVal, anchors: &JsVal) -> bool {
    is_stall_burst_exempt(levels, anchors) && exempt_denied_reason(levels, anchors).is_none()
}

/// `_isCheatExemptEligible(bucket, levels, anchors)`.
pub fn is_cheat_exempt_eligible(
    exempt_levels: &[String],
    bucket: &JsVal,
    levels: &JsVal,
    anchors: &JsVal,
) -> bool {
    let act_hit = is_activity_exempt(exempt_levels, bucket);
    if act_hit
        && is_string(bucket, "ultra")
        && !is_cheat_burst_exempt(levels, anchors)
    {
        return false;
    }
    (act_hit || is_stall_burst_exempt(levels, anchors))
        && exempt_denied_reason(levels, anchors).is_none()
}

/// `_applyActivityExempt(res)` with stats side effects.
pub fn apply_activity_exempt(
    stats: &mut CheatStats,
    exempt_levels: &[String],
    res: &JsVal,
) -> JsVal {
    if !res.js_truthy() || exempt_levels.is_empty() {
        return res.clone();
    }
    let grade_v = prop(res, "grade");
    if !(is_string(&grade_v, "cheat") || is_string(&grade_v, "unhealthy")) {
        return res.clone();
    }
    let buckets = prop(res, "buckets");
    let act = if buckets.js_truthy() {
        prop(&buckets, "activityLevel")
    } else {
        buckets.clone()
    };
    let levels = prop(res, "levels");
    let anchors = prop(res, "anchors");
    let act_hit = is_activity_exempt(exempt_levels, &act);
    let stall_burst = is_stall_burst_exempt(&levels, &anchors);
    if !act_hit && !stall_burst {
        return res.clone();
    }
    if let Some(denied) = exempt_denied_reason(&levels, &anchors) {
        stats.exempt_denied += 1;
        match denied {
            "dump_no_absorption" => stats.dump_absorb_denied += 1,
            "dump_low_absorption" => stats.dump_ratio_denied += 1,
            "burst_exit_sell_pressure" => stats.burst_sell_denied += 1,
            "burst_bundled_wave" => stats.burst_bundle_denied += 1,
            _ => {}
        }
        return set_prop(res, "exemptDenied", JsVal::str(denied));
    }
    // CD410 sell_driven_activity (requires full anchors carrying burstPreSeg*)
    if act_hit && anchors.js_truthy() {
        let pre_bnb = js_number(&prop(&anchors, "burstPreSegBnbPerMin"));
        let pre_ticks = js_number(&prop(&anchors, "burstPreSegTicksPerMin"));
        let pre_cold = matches!((pre_bnb, pre_ticks), (Some(b), Some(t))
            if b < SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN
                && t < SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN);
        let seg_buy = js_number(&prop(&anchors, "burstExitSegBuyBnb"));
        let seg_sell = js_number(&prop(&anchors, "burstExitSegSellBnb"));
        if pre_cold {
            if let (Some(sb), Some(ss)) = (seg_buy, seg_sell) {
                if sb > 0.0 && ss / sb >= SELL_DRIVEN_EXIT_SELL_BUY_RATIO {
                    stats.sell_driven_denied += 1;
                    return set_prop(res, "exemptDenied", JsVal::str("sell_driven_activity"));
                }
            }
        }
    }
    // CD391 ultra_cheat
    if is_string(&grade_v, "cheat")
        && act_hit
        && is_string(&act, "ultra")
        && !is_cheat_burst_exempt(&levels, &anchors)
    {
        stats.ultra_cheat_denied += 1;
        return set_prop(res, "exemptDenied", JsVal::str("ultra_cheat"));
    }
    stats.activity_exemptions += 1;
    if stall_burst {
        stats.stall_burst_exemptions += 1;
    }
    let code = if act_hit {
        format!("activity_{}", act.js_to_string())
    } else {
        "stall_burst".to_string()
    };
    let out = set_prop(res, "grade", JsVal::str("healthy"));
    let exempt = JsVal::object_pairs([
        ("code", JsVal::String(code)),
        ("originalGrade", grade_v),
    ]);
    set_prop(&out, "exempt", exempt)
}
