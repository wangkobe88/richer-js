//! `wallet-scorer.js`: curves, caps, scoreV1, scoreProfile, lowFloat, aggregate,
//! scoreTokenFromHolders (explicit `bad_human` snapshot injection).

use std::collections::HashSet;

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::jsutil::*;
use crate::wallet::classifier::is_sniper_like;
use crate::wallet::constants::*;

fn prop_throw(v: &JsVal, key: &str) -> Result<JsVal, String> {
    match v {
        JsVal::Null => Err(format!("Cannot read properties of null (reading '{}')", key)),
        JsVal::Undefined => Err(format!(
            "Cannot read properties of undefined (reading '{}')",
            key
        )),
        _ => Ok(prop(v, key)),
    }
}

fn truthy_or_zero(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::Number(0.0)
    }
}

fn nullish_or_zero(v: JsVal) -> JsVal {
    if v.is_nullish() {
        JsVal::Number(0.0)
    } else {
        v
    }
}

fn param_num(p: &JsVal, key: &str) -> f64 {
    to_num(&prop(p, key))
}

fn nested_val(p: &JsVal, outer: &str, key: &str) -> Result<JsVal, String> {
    let o = prop_throw(p, outer)?;
    prop_throw(&o, key)
}

/// `v.toFixed(d)` + `Number(...)`, JS error messages for non-number receivers.
/// `expr` is the JS source expression used in V8's "<expr>.toFixed is not a function".
fn js_to_fixed(v: &JsVal, d: u32, expr: &str) -> Result<f64, String> {
    match v {
        JsVal::Number(x) => Ok(to_fixed_num(*x, d)),
        JsVal::Null => Err("Cannot read properties of null (reading 'toFixed')".to_string()),
        JsVal::Undefined => {
            Err("Cannot read properties of undefined (reading 'toFixed')".to_string())
        }
        _ => Err(format!("{}.toFixed is not a function", expr)),
    }
}

fn anchors_from(v: &JsVal) -> Result<Vec<(f64, f64)>, String> {
    match v {
        JsVal::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items.iter() {
                match item {
                    JsVal::Array(pair) if pair.len() >= 2 => {
                        out.push((to_num(&pair[0]), to_num(&pair[1])));
                    }
                    JsVal::Array(_) => {
                        return Err("Cannot read properties of undefined (reading '1')".to_string())
                    }
                    JsVal::Null => {
                        return Err("Cannot read properties of null (reading '0')".to_string())
                    }
                    JsVal::Undefined => {
                        return Err("Cannot read properties of undefined (reading '0')".to_string())
                    }
                    _ => return Err("anchors[0][0] is not iterable".to_string()),
                }
            }
            if out.is_empty() {
                return Err("Cannot read properties of undefined (reading '0')".to_string());
            }
            Ok(out)
        }
        JsVal::Null => Err("Cannot read properties of null (reading '0')".to_string()),
        JsVal::Undefined => {
            Err("Cannot read properties of undefined (reading '0')".to_string())
        }
        _ => Err("anchors[0][0] is not iterable".to_string()),
    }
}

fn interp_linear(x: f64, anchors: &[(f64, f64)]) -> Option<f64> {
    let first = anchors[0];
    if x < first.0 {
        return None;
    }
    let last = anchors[anchors.len() - 1];
    if x >= last.0 {
        return Some(last.1);
    }
    for i in 1..anchors.len() {
        let (x0, y0) = anchors[i - 1];
        let (x1, y1) = anchors[i];
        if x < x1 {
            let t = (x - x0) / (x1 - x0);
            return Some(y0 + t * (y1 - y0));
        }
    }
    Some(last.1)
}

fn avg_bnb_score(avg: &JsVal, p: &JsVal) -> Result<f64, String> {
    if js_lte(avg, &prop(p, "avgFloor")) {
        return Ok(0.0);
    }
    if js_gte(avg, &prop(p, "avgCeil")) {
        return Ok(param_num(p, "avgMax"));
    }
    let x = to_num(avg);
    let floor = param_num(p, "avgFloor");
    let ceil = param_num(p, "avgCeil");
    let max = param_num(p, "avgMax");
    let t = (jsnum::log10(x) - jsnum::log10(floor)) / (jsnum::log10(ceil) - jsnum::log10(floor));
    Ok(to_fixed_num(t * max, 3))
}

fn volume_score(total: &JsVal, p: &JsVal) -> Result<f64, String> {
    if js_lte(total, &prop(p, "volFloor")) {
        return Ok(0.0);
    }
    if js_gte(total, &prop(p, "volCeil")) {
        return Ok(param_num(p, "volMax"));
    }
    let x = to_num(total);
    let floor = param_num(p, "volFloor");
    let ceil = param_num(p, "volCeil");
    let max = param_num(p, "volMax");
    let t = (jsnum::log10(x) - jsnum::log10(floor)) / (jsnum::log10(ceil) - jsnum::log10(floor));
    Ok(to_fixed_num(t * max, 3))
}

fn malicious_ceiling(ratio: f64, p: &JsVal) -> Option<f64> {
    let no_penalty = param_num(p, "badRatioRampStart");
    if ratio < no_penalty {
        return None;
    }
    let anchors = [
        (no_penalty, param_num(p, "maliciousRampCeiling")),
        (param_num(p, "badRatioMidPenalty"), param_num(p, "maliciousFloorMid")),
        (param_num(p, "badRatioHigh"), param_num(p, "maliciousFloorHigh")),
        (param_num(p, "badRatioSevere"), param_num(p, "maliciousFloorSevere")),
        (1.0, param_num(p, "maliciousFloorPure")),
    ];
    if ratio >= 1.0 {
        return Some(anchors[anchors.len() - 1].1);
    }
    for i in 1..anchors.len() {
        let (x0, y0) = anchors[i - 1];
        let (x1, y1) = anchors[i];
        if ratio < x1 {
            let t = (ratio - x0) / (x1 - x0);
            return Some(y0 + t * (y1 - y0));
        }
    }
    Some(anchors[anchors.len() - 1].1)
}

fn tier2_ratio_factor(ratio: &JsVal, p: &JsVal) -> Result<Option<f64>, String> {
    if ratio.is_nullish() {
        return Ok(None);
    }
    let thr = nested_val(p, "tier2", "ratioThreshold")?;
    if js_lt(ratio, &thr) {
        return Ok(None);
    }
    let anchors = anchors_from(&nested_val(p, "tier2", "ratioAnchors")?)?;
    Ok(interp_linear(to_num(ratio), &anchors))
}

fn tier2_count_factor(count: &JsVal, ratio: &JsVal, p: &JsVal) -> Result<Option<f64>, String> {
    if ratio.is_nullish() {
        return Ok(None);
    }
    let ratio_floor = nested_val(p, "tier2", "ratioFloor")?;
    if js_lt(ratio, &ratio_floor) {
        return Ok(None);
    }
    let count_thr = nested_val(p, "tier2", "countThreshold")?;
    if js_lt(count, &count_thr) {
        return Ok(None);
    }
    let anchors = anchors_from(&nested_val(p, "tier2", "countAnchors")?)?;
    Ok(interp_linear(to_num(count), &anchors))
}

fn low_volume_ceiling(total: &JsVal, p: &JsVal) -> Option<f64> {
    if js_gte(total, &prop(p, "lowVolThreshold")) {
        return None;
    }
    let anchors = [
        (0.0, param_num(p, "lowVolFloorZero")),
        (param_num(p, "lowVolMidBnb"), param_num(p, "lowVolFloorMid")),
        (param_num(p, "lowVolThreshold"), param_num(p, "lowVolCeilingHigh")),
    ];
    if js_lte(total, &JsVal::Number(0.0)) {
        return Some(anchors[0].1);
    }
    let x = to_num(total);
    for i in 1..anchors.len() {
        let (x0, y0) = anchors[i - 1];
        let (x1, y1) = anchors[i];
        if x < x1 {
            let t = (x - x0) / (x1 - x0);
            return Some(y0 + t * (y1 - y0));
        }
    }
    Some(anchors[anchors.len() - 1].1)
}

fn large_trader_incidental(
    profile: &JsVal,
    p: &JsVal,
    total_bnb: &JsVal,
) -> Result<(JsVal, JsVal, f64, bool, bool), String> {
    let token_count = nullish_coalesce(
        &prop(profile, "tokenCount"),
        nullish_coalesce(&prop(profile, "rawTotal"), JsVal::Number(0.0)),
    );
    let eff_count = truthy_or_zero(&prop(profile, "effectiveTradeCount"));
    let bad_count = truthy_or_zero(&prop(profile, "badCount14d"));
    let overall = if js_gt(&eff_count, &JsVal::Number(0.0)) {
        to_num(&bad_count) / to_num(&eff_count)
    } else {
        0.0
    };
    let is_large = js_gte(&token_count, &prop(p, "exemptTokenCountMin"))
        && js_gte(total_bnb, &prop(p, "exemptTotalBnbMin"))
        && js_gte(&eff_count, &prop(p, "exemptEffectiveTradeMin"));
    let is_incidental = js_lte(&JsVal::Number(overall), &prop(p, "exemptBadRatioMax"));
    Ok((token_count, eff_count, overall, is_large, is_incidental))
}

/// JS `(ll.buy && ll.buy['0.6'] && ll.buy['0.6'].early) || 0` — raw value (strings
/// are preserved for later JS `+` concatenation).
fn get_nested_raw(ll: &JsVal, side: &str, key: &str, field: &str) -> JsVal {
    let s = prop(ll, side);
    if !s.js_truthy() {
        return JsVal::Number(0.0);
    }
    let slot = prop(&s, key);
    if !slot.js_truthy() {
        return JsVal::Number(0.0);
    }
    let v = prop(&slot, field);
    if v.js_truthy() {
        v
    } else {
        JsVal::Number(0.0)
    }
}

fn set_entries(entries: &mut Vec<(String, JsVal)>, k: &str, v: JsVal) {
    if let Some(pos) = entries.iter().position(|(ek, _)| ek == k) {
        entries[pos].1 = v;
    } else {
        entries.push((k.to_string(), v));
    }
}

fn get_obj_entries(v: &JsVal) -> Vec<(String, JsVal)> {
    let mut out = Vec::new();
    spread_js_obj(&mut out, v);
    out
}

fn val_or_null(v: JsVal) -> JsVal {
    if v.is_nullish() {
        JsVal::Null
    } else {
        v
    }
}

/// `scoreV1(profile, opts)` core where `p` is the merged params object.
pub fn score_v1(
    profile: &JsVal,
    p: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<JsVal, String> {
    if matches!(profile, JsVal::Null) {
        return Err("Cannot read properties of null (reading 'scoreFallback')".to_string());
    }
    if matches!(profile, JsVal::Undefined) {
        return Err("Cannot read properties of undefined (reading 'scoreFallback')".to_string());
    }
    if prop(profile, "scoreFallback").js_truthy() {
        let fb_raw = prop_throw(p, "fallbackScore")?;
        let fb = js_to_fixed(&fb_raw, 3, "p.fallbackScore")?;
        let breakdown = JsVal::object_pairs([
            (
                "volume",
                JsVal::object_pairs([
                    ("raw", JsVal::Null),
                    ("score", JsVal::Null),
                    ("fallback", JsVal::Bool(true)),
                ]),
            ),
            (
                "avg",
                JsVal::object_pairs([
                    ("raw", JsVal::Null),
                    ("score", JsVal::Null),
                    ("fallback", JsVal::Bool(true)),
                ]),
            ),
            (
                "bad",
                JsVal::object_pairs([
                    ("raw", JsVal::Null),
                    ("score", JsVal::Number(1.0)),
                    ("exempt", JsVal::Bool(true)),
                    ("fallback", JsVal::Bool(true)),
                ]),
            ),
            (
                "hold",
                JsVal::object_pairs([
                    ("raw", JsVal::Null),
                    ("score", JsVal::Number(0.0)),
                    ("exempt", JsVal::Bool(true)),
                    ("fallback", JsVal::Bool(true)),
                ]),
            ),
            ("totalBeforeCap", JsVal::Number(fb)),
        ]);
        return Ok(JsVal::object_pairs([
            ("score", JsVal::Number(fb)),
            ("breakdown", breakdown),
            ("approx", JsVal::Bool(true)),
            ("fallback", JsVal::Bool(true)),
            ("version", JsVal::str("v1")),
            ("strategy", JsVal::str("v1")),
        ]));
    }

    let tb_raw = prop(profile, "totalBnb");
    let total_bnb = if tb_raw.js_truthy() {
        tb_raw
    } else {
        JsVal::Number(0.0)
    };
    let ab_raw = prop(profile, "avgBnb");
    let avg_bnb = if ab_raw.js_truthy() {
        ab_raw
    } else {
        JsVal::Number(0.0)
    };

    let dim1 = volume_score(&total_bnb, p)?;
    let dim2 = avg_bnb_score(&avg_bnb, p)?;
    let dim3 = 0.0f64;

    let early_raw = truthy_or_zero(&prop(profile, "earlyLargeBuyCount"));
    let crash_raw = truthy_or_zero(&prop(profile, "crashLargeSellCount"));
    let bad_buy_raw = truthy_or_zero(&prop(profile, "badBuyCount"));
    let bad_sell_raw = truthy_or_zero(&prop(profile, "badSellCount"));
    let buy_ratio_ok = js_gte(&early_raw, &prop(p, "minEarlyBuyForPenalty"));
    let sell_ratio_ok = js_gte(&crash_raw, &prop(p, "minCrashSellForPenalty"));
    let total_cand = js_add(&early_raw, &crash_raw);
    let total_bad = js_add(&bad_buy_raw, &bad_sell_raw);
    let buy_ratio = if buy_ratio_ok {
        to_num(&bad_buy_raw) / to_num(&early_raw)
    } else {
        0.0
    };
    let sell_ratio = if sell_ratio_ok {
        to_num(&bad_sell_raw) / to_num(&crash_raw)
    } else {
        0.0
    };
    let has_denom = buy_ratio_ok || sell_ratio_ok;
    let eff_bad_ratio = if has_denom {
        max2(buy_ratio, sell_ratio)
    } else {
        0.0
    };
    let bad_exempt = !has_denom;

    let median_hold = val_or_null(prop(profile, "medianHoldSeconds"));
    let dim4 = prop(p, "holdFlatScore");
    let tbc_val = js_add(
        &js_add(
            &js_add(&JsVal::Number(dim1), &JsVal::Number(dim2)),
            &JsVal::Number(dim3),
        ),
        &dim4,
    );
    let total_before_cap = to_num(&tbc_val);
    let mut total = total_before_cap;
    let mut total_is_string = matches!(tbc_val, JsVal::String(_));

    let mut malicious_cap_applied = false;
    let mut malicious_cap_reason: Option<&'static str> = None;
    let mut malicious_cap_side: Option<&'static str> = None;
    let mut malicious_ceiling_val: Option<f64> = None;
    let mut incidental_exempt = false;
    let mut incidental_exempt_detail: JsVal = JsVal::Null;

    if has_denom && js_gte(&JsVal::Number(eff_bad_ratio), &prop(p, "badRatioMidPenalty")) {
        let (token_count, eff_count, overall, is_large, is_incidental) =
            large_trader_incidental(profile, p, &total_bnb)?;
        if is_large
            && is_incidental
            && js_lt(&JsVal::Number(eff_bad_ratio), &prop(p, "exemptEffBadRatioMax"))
        {
            incidental_exempt = true;
            malicious_cap_reason = Some("incidental_exempt");
            let total_bnb_fixed = js_to_fixed(&total_bnb, 2, "totalBnb")?;
            incidental_exempt_detail = JsVal::object_pairs([
                ("tokenCount", token_count),
                ("totalBnb", JsVal::Number(total_bnb_fixed)),
                ("effectiveTradeCount", eff_count),
                ("overallBadRatio", JsVal::Number(to_fixed_num(overall, 4))),
                ("badCount14d", truthy_or_zero(&prop(profile, "badCount14d"))),
                ("badBuyCount", truthy_or_zero(&prop(profile, "badBuyCount"))),
                ("badSellCount", truthy_or_zero(&prop(profile, "badSellCount"))),
                ("effBadRatio", JsVal::Number(to_fixed_num(eff_bad_ratio, 4))),
                ("totalCand", total_cand.clone()),
                ("totalBad", total_bad.clone()),
            ]);
        }
    }
    if has_denom && !incidental_exempt {
        malicious_ceiling_val = malicious_ceiling(eff_bad_ratio, p);
        if let Some(ceil) = malicious_ceiling_val {
            if total > ceil {
                total = ceil;
                total_is_string = false;
                malicious_cap_applied = true;
            }
            let eff_j = JsVal::Number(eff_bad_ratio);
            malicious_cap_reason = Some(if js_gte(&eff_j, &prop(p, "badRatioSevere")) {
                "severe"
            } else if js_gte(&eff_j, &prop(p, "badRatioHigh")) {
                "high"
            } else if js_gte(&eff_j, &prop(p, "badRatioMidPenalty")) {
                "mid"
            } else {
                "ramp"
            });
            malicious_cap_side = Some(if buy_ratio >= sell_ratio { "buy" } else { "sell" });
        }
    }

    // low-level cap
    let mut low_level_cap_applied = false;
    let mut low_level_cap_detail: Option<JsVal> = None;
    let mut ll_eff = 0.0f64;
    let mut ll_cand = 0.0f64;
    let mut ll_cand_val = JsVal::Number(0.0);
    let ll = prop(profile, "lowLevelBadAction");
    if ll.js_truthy() {
        let ll_early = get_nested_raw(&ll, "buy", "0.6", "early");
        let ll_crash = get_nested_raw(&ll, "sell", "1", "crash");
        let ll_bad = js_add(
            &get_nested_raw(&ll, "buy", "0.6", "bad"),
            &get_nested_raw(&ll, "sell", "1", "bad"),
        );
        ll_cand_val = js_add(&ll_early, &ll_crash);
        ll_cand = to_num(&ll_cand_val);
        ll_eff = if ll_cand > 0.0 {
            to_num(&ll_bad) / ll_cand
        } else {
            0.0
        };
        let ll_eff_val = JsVal::Number(ll_eff);
        if bad_exempt
            && js_gte(&ll_cand_val, &prop(p, "llCandThreshold"))
            && js_gte(&ll_eff_val, &prop(p, "llSevereThreshold"))
        {
            let (_, _, _, is_large, is_incidental) =
                large_trader_incidental(profile, p, &total_bnb)?;
            let floor = prop(p, "llSevereFloor");
            if !(is_large && is_incidental) && js_gt(&JsVal::Number(total), &floor) {
                total = to_num(&floor);
                total_is_string = matches!(floor, JsVal::String(_));
                low_level_cap_applied = true;
                low_level_cap_detail = Some(JsVal::object_pairs([
                    ("llEff", JsVal::Number(to_fixed_num(ll_eff, 4))),
                    ("llCand", ll_cand_val.clone()),
                    ("llBad", ll_bad),
                    ("llEarly", ll_early),
                    ("llCrash", ll_crash),
                    ("ceiling", floor),
                ]));
            }
        }
    }

    // tiny-level cap
    let mut tiny_level_cap_applied = false;
    let mut tiny_level_cap_detail: Option<JsVal> = None;
    let mut tl_eff = 0.0f64;
    let mut tl_cand = 0.0f64;
    let mut tl_cand_val = JsVal::Number(0.0);
    let tl = prop(profile, "tinyLevelBadAction");
    if tl.js_truthy() {
        let tl_early = get_nested_raw(&tl, "buy", "0.2", "early");
        let tl_crash = get_nested_raw(&tl, "sell", "0.2", "crash");
        let tl_bad = js_add(
            &get_nested_raw(&tl, "buy", "0.2", "bad"),
            &get_nested_raw(&tl, "sell", "0.2", "bad"),
        );
        tl_cand_val = js_add(&tl_early, &tl_crash);
        tl_cand = to_num(&tl_cand_val);
        tl_eff = if tl_cand > 0.0 {
            to_num(&tl_bad) / tl_cand
        } else {
            0.0
        };
        let tl_eff_val = JsVal::Number(tl_eff);
        // JS short-circuit order: `badExempt && tlCand >= p.tinyLevel.candThreshold &&
        // tlEff >= p.tinyLevel.effThreshold` (partial params must not throw earlier).
        if bad_exempt
            && js_gte(
                &tl_cand_val,
                &nested_val(p, "tinyLevel", "candThreshold")?,
            )
            && js_gte(
                &tl_eff_val,
                &nested_val(p, "tinyLevel", "effThreshold")?,
            )
        {
            let (_, _, _, is_large, is_incidental) =
                large_trader_incidental(profile, p, &total_bnb)?;
            let anchors = anchors_from(&nested_val(p, "tinyLevel", "effAnchors")?)?;
            let tl_ceil = interp_linear(tl_eff, &anchors);
            if let Some(ceil) = tl_ceil {
                if !(is_large && is_incidental) && total > ceil {
                    total = ceil;
                    total_is_string = false;
                    tiny_level_cap_applied = true;
                    tiny_level_cap_detail = Some(JsVal::object_pairs([
                        ("tlEff", JsVal::Number(to_fixed_num(tl_eff, 4))),
                        ("tlCand", tl_cand_val.clone()),
                        ("tlBad", tl_bad),
                        ("tlEarly", tl_early),
                        ("tlCrash", tl_crash),
                        ("ceiling", JsVal::Number(to_fixed_num(ceil, 3))),
                    ]));
                }
            }
        }
    }

    // lltlExtended
    let mut lltl_ext_cap_applied = false;
    let mut lltl_ext_cap_detail: Option<JsVal> = None;
    let ext_raw = prop(p, "lltlExtended");
    if ext_raw.js_truthy()
        && !low_level_cap_applied
        && !tiny_level_cap_applied
        && (bad_exempt
            || js_lt(&JsVal::Number(eff_bad_ratio), &prop(p, "badRatioRampStart")))
    {
        let ext_eff = max2(ll_eff, tl_eff);
        let ext_cand = max2(ll_cand, tl_cand);
        // JS `&&` short-circuit: effThreshold → candThreshold → ceiling are read lazily.
        if js_gte(
            &JsVal::Number(ext_eff),
            &prop_throw(&ext_raw, "effThreshold")?,
        ) && js_gte(
            &JsVal::Number(ext_cand),
            &prop_throw(&ext_raw, "candThreshold")?,
        ) && js_gt(&JsVal::Number(total), &prop_throw(&ext_raw, "ceiling")?)
        {
            let ceiling = prop_throw(&ext_raw, "ceiling")?;
            lltl_ext_cap_detail = Some(JsVal::object_pairs([
                ("eff", JsVal::Number(to_fixed_num(ext_eff, 4))),
                ("cand", JsVal::Number(ext_cand)),
                ("llEff", JsVal::Number(to_fixed_num(ll_eff, 4))),
                ("llCand", ll_cand_val.clone()),
                ("tlEff", JsVal::Number(to_fixed_num(tl_eff, 4))),
                ("tlCand", tl_cand_val.clone()),
                ("ceiling", ceiling.clone()),
            ]));
            total = to_num(&ceiling);
            total_is_string = matches!(ceiling, JsVal::String(_));
            lltl_ext_cap_applied = true;
        }
    }

    // low volume ceiling
    let mut low_vol_cap_applied = false;
    let low_vol_ceiling_val = low_volume_ceiling(&total_bnb, p);
    if let Some(c) = low_vol_ceiling_val {
        if total > c {
            total = c;
            total_is_string = false;
            low_vol_cap_applied = true;
        }
    }

    // tier2
    let tier2_ratio = nullish_coalesce(&prop(profile, "tier2Ratio"), JsVal::Null);
    let tier2_count = nullish_coalesce(
        &prop(profile, "tier2CrashBlockSellCount"),
        JsVal::Number(0.0),
    );
    let tier2_ratio_factor = tier2_ratio_factor(&tier2_ratio, p)?;
    let tier2_count_factor_val = tier2_count_factor(&tier2_count, &tier2_ratio, p)?;
    let mut tier2_applied = false;
    if let Some(f) = tier2_ratio_factor {
        total *= f;
        total_is_string = false;
        tier2_applied = true;
    }
    if let Some(f) = tier2_count_factor_val {
        total *= f;
        total_is_string = false;
        tier2_applied = true;
    }

    // bad_action_by_human
    let mut bad_action_by_human_cap_applied = false;
    let mut bad_action_by_human_sniper_exempt = false;
    let addr = prop(profile, "address");
    if let Some(set) = bad_human {
        if addr.js_truthy() {
            if let JsVal::String(s) = &addr {
                if set.contains(s) {
                    if is_sniper_like(profile)? {
                        bad_action_by_human_sniper_exempt = true;
                    } else if total > 0.5 {
                        total = 0.5;
                        total_is_string = false;
                        bad_action_by_human_cap_applied = true;
                    }
                }
            }
        }
    }

    // JS return object evaluates `score: Number(total.toFixed(3))` first.
    if total_is_string {
        return Err("total.toFixed is not a function".to_string());
    }
    let vol_raw = js_to_fixed(&total_bnb, 4, "totalBnb")?;
    let avg_raw = js_to_fixed(&avg_bnb, 4, "avgBnb")?;
    if matches!(tbc_val, JsVal::String(_)) {
        return Err("totalBeforeCap.toFixed is not a function".to_string());
    }
    let bad_buy_out = nullish_or_zero(prop(profile, "badBuyCount"));
    let bad_sell_out = nullish_or_zero(prop(profile, "badSellCount"));
    let eff_trade_out = nullish_or_zero(prop(profile, "effectiveTradeCount"));
    let large_trade_out = prop(profile, "largeTradeCount");
    let bad_count_out = prop(profile, "badCount14d");

    let bad_breakdown = JsVal::object_pairs([
        ("raw", JsVal::Number(eff_bad_ratio)),
        ("score", JsVal::Number(dim3)),
        (
            "buyRatio",
            val_or_null(prop(profile, "badBuyRatio")),
        ),
        ("earlyLargeBuyCount", early_raw.clone()),
        ("badBuyCount", bad_buy_out),
        (
            "sellRatio",
            val_or_null(prop(profile, "badSellRatio")),
        ),
        ("crashLargeSellCount", crash_raw.clone()),
        ("badSellCount", bad_sell_out),
        ("totalCand", total_cand.clone()),
        ("totalBad", total_bad.clone()),
        ("largeTradeCount", large_trade_out),
        ("effectiveTradeCount", eff_trade_out),
        ("badCount14d", bad_count_out),
        ("exempt", JsVal::Bool(bad_exempt)),
    ]);

    let hold_breakdown = JsVal::object_pairs([
        ("raw", median_hold),
        ("score", dim4.clone()),
        ("flat", JsVal::Bool(true)),
    ]);
    let low_volume_breakdown = JsVal::object_pairs([
        ("applied", JsVal::Bool(low_vol_cap_applied)),
        (
            "ceiling",
            match low_vol_ceiling_val {
                Some(c) => JsVal::Number(to_fixed_num(c, 3)),
                None => JsVal::Null,
            },
        ),
        ("threshold", prop(p, "lowVolThreshold")),
        ("totalBnb", JsVal::Number(vol_raw)),
    ]);
    let tier2_breakdown = JsVal::object_pairs([
        ("applied", JsVal::Bool(tier2_applied)),
        ("ratio", tier2_ratio),
        ("count", tier2_count),
        (
            "ratioFactor",
            match tier2_ratio_factor {
                Some(f) => JsVal::Number(to_fixed_num(f, 3)),
                None => JsVal::Null,
            },
        ),
        (
            "countFactor",
            match tier2_count_factor_val {
                Some(f) => JsVal::Number(to_fixed_num(f, 3)),
                None => JsVal::Null,
            },
        ),
    ]);
    let human_breakdown = JsVal::object_pairs([
        ("applied", JsVal::Bool(bad_action_by_human_cap_applied)),
        ("ceiling", JsVal::Number(0.5)),
        (
            "address",
            val_or_null(prop(profile, "address")),
        ),
        ("loaded", JsVal::Bool(bad_human.is_some())),
        ("sniperExempt", JsVal::Bool(bad_action_by_human_sniper_exempt)),
    ]);
    let malicious_breakdown = JsVal::object_pairs([
        ("applied", JsVal::Bool(malicious_cap_applied)),
        (
            "capValue",
            match malicious_ceiling_val {
                Some(c) => JsVal::Number(to_fixed_num(c, 3)),
                None => JsVal::Null,
            },
        ),
        (
            "reason",
            match malicious_cap_reason {
                Some(s) => JsVal::str(s),
                None => JsVal::Null,
            },
        ),
        (
            "side",
            match malicious_cap_side {
                Some(s) => JsVal::str(s),
                None => JsVal::Null,
            },
        ),
        ("effBadRatio", JsVal::Number(eff_bad_ratio)),
        ("totalCand", total_cand),
        ("totalBad", total_bad),
        ("buyRatio", JsVal::Number(buy_ratio)),
        ("sellRatio", JsVal::Number(sell_ratio)),
        ("earlyLargeBuyCount", early_raw),
        ("crashLargeSellCount", crash_raw),
        ("incidentalExempt", JsVal::Bool(incidental_exempt)),
        ("incidentalExemptDetail", incidental_exempt_detail),
    ]);
    let low_level_breakdown = match low_level_cap_detail {
        Some(d) => {
            let mut entries = vec![("applied".to_string(), JsVal::Bool(low_level_cap_applied))];
            spread_js_obj(&mut entries, &d);
            JsVal::object_from(entries)
        }
        None => JsVal::object_pairs([
            ("applied", JsVal::Bool(low_level_cap_applied)),
            ("llEff", JsVal::Null),
            ("llCand", JsVal::Null),
            ("llBad", JsVal::Null),
            ("llEarly", JsVal::Null),
            ("llCrash", JsVal::Null),
            ("ceiling", prop(p, "llSevereFloor")),
        ]),
    };
    let tiny_level_breakdown = match tiny_level_cap_detail {
        Some(d) => {
            let mut entries = vec![("applied".to_string(), JsVal::Bool(tiny_level_cap_applied))];
            spread_js_obj(&mut entries, &d);
            JsVal::object_from(entries)
        }
        None => JsVal::object_pairs([
            ("applied", JsVal::Bool(tiny_level_cap_applied)),
            ("tlEff", JsVal::Null),
            ("tlCand", JsVal::Null),
            ("tlBad", JsVal::Null),
            ("tlEarly", JsVal::Null),
            ("tlCrash", JsVal::Null),
            ("ceiling", JsVal::Null),
        ]),
    };
    let lltl_ext_breakdown = match lltl_ext_cap_detail {
        Some(d) => {
            let mut entries = vec![("applied".to_string(), JsVal::Bool(lltl_ext_cap_applied))];
            spread_js_obj(&mut entries, &d);
            JsVal::object_from(entries)
        }
        None => JsVal::object_pairs([
            ("applied", JsVal::Bool(lltl_ext_cap_applied)),
            ("eff", JsVal::Null),
            ("cand", JsVal::Null),
            ("llEff", JsVal::Null),
            ("llCand", JsVal::Null),
            ("tlEff", JsVal::Null),
            ("tlCand", JsVal::Null),
            (
                "ceiling",
                if ext_raw.js_truthy() {
                    prop(&ext_raw, "ceiling")
                } else {
                    JsVal::Null
                },
            ),
        ]),
    };

    let breakdown = JsVal::object_pairs([
        (
            "volume",
            JsVal::object_pairs([
                ("raw", JsVal::Number(vol_raw)),
                ("score", JsVal::Number(dim1)),
                ("sampleApprox", JsVal::Bool(prop(profile, "sampleApprox").js_truthy())),
            ]),
        ),
        (
            "avg",
            JsVal::object_pairs([
                ("raw", JsVal::Number(avg_raw)),
                ("score", JsVal::Number(dim2)),
            ]),
        ),
        ("bad", bad_breakdown),
        ("totalBeforeCap", JsVal::Number(to_fixed_num(total_before_cap, 3))),
        ("hold", hold_breakdown),
        ("lowVolumeCap", low_volume_breakdown),
        ("tier2Penalty", tier2_breakdown),
        ("badActionByHumanCap", human_breakdown),
        ("maliciousCap", malicious_breakdown),
        ("lowLevelCap", low_level_breakdown),
        ("tinyLevelCap", tiny_level_breakdown),
        ("lltlExtCap", lltl_ext_breakdown),
    ]);

    Ok(JsVal::object_pairs([
        ("score", JsVal::Number(to_fixed_num(total, 3))),
        ("breakdown", breakdown),
        ("approx", JsVal::Bool(prop(profile, "sampleApprox").js_truthy())),
        ("fallback", JsVal::Bool(false)),
        ("version", JsVal::str("v1")),
        ("strategy", JsVal::str("v1")),
    ]))
}

/// `scoreProfile(profile, opts = {})`.
pub fn score_profile(
    profile: &JsVal,
    opts: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<JsVal, String> {
    let empty_opts;
    let opts_v = match opts {
        JsVal::Undefined => {
            empty_opts = JsVal::object();
            &empty_opts
        }
        other => other,
    };
    if matches!(opts_v, JsVal::Null) {
        return Err("Cannot read properties of null (reading 'strategy')".to_string());
    }
    let strategy_raw = prop(opts_v, "strategy");
    let strategy_disp = if strategy_raw.js_truthy() {
        strategy_raw.js_to_string()
    } else {
        "v1".to_string()
    };
    if strategy_disp != "v1" || matches!(strategy_raw, JsVal::Bool(true) | JsVal::Number(_)) && strategy_raw.js_truthy() {
        return Err(format!(
            "[WalletScorer] unknown strategy: {}",
            strategy_disp
        ));
    }
    let mut merged: Vec<(String, JsVal)> = get_obj_entries(&default_params());
    let params_raw = prop(opts_v, "params");
    if params_raw.js_truthy() {
        spread_js_obj(&mut merged, &params_raw);
    }
    let merged_params = JsVal::object_from(merged);
    score_v1(profile, &merged_params, bad_human)
}

/// `applyLowFloatPenalty(prev, ctx, p = DEFAULT_PARAMS)`.
pub fn apply_low_float_penalty(
    prev: &JsVal,
    ctx: &JsVal,
    params: &JsVal,
) -> Result<JsVal, String> {
    let empty;
    let p = match params {
        JsVal::Undefined => {
            empty = default_params();
            &empty
        }
        other => other,
    };
    if matches!(p, JsVal::Null) {
        return Err("Cannot read properties of null (reading 'lowFloat')".to_string());
    }
    let lp = prop(p, "lowFloat");
    let wallet_pct = if ctx.is_nullish() {
        JsVal::Undefined
    } else {
        prop(ctx, "walletHoldingPct")
    };
    // JS short-circuit: `lp.walletHoldingPctThresh` is only read when walletHoldingPct != null.
    let hit = if wallet_pct.is_nullish() {
        false
    } else {
        let thr = prop_throw(&lp, "walletHoldingPctThresh")?;
        js_lt(&wallet_pct, &thr)
    };
    let low_float = JsVal::object_pairs([
        (
            "walletHoldingPct",
            if wallet_pct.is_nullish() {
                JsVal::Null
            } else {
                wallet_pct
            },
        ),
        ("hit", JsVal::Bool(hit)),
    ]);
    let prev_total = prop_throw(prev, "totalScore")?;
    let mut entries = get_obj_entries(prev);
    if prev_total.is_nullish() {
        set_entries(&mut entries, "lowFloat", low_float);
        return Ok(JsVal::object_from(entries));
    }
    if hit {
        let penalty_ceiling = prop_throw(&lp, "penaltyCeiling")?;
        if js_gt(&prev_total, &penalty_ceiling) {
            set_entries(&mut entries, "totalScore", penalty_ceiling);
            set_entries(&mut entries, "penalized", JsVal::Bool(true));
            set_entries(&mut entries, "penaltyReason", JsVal::str("low_float"));
            set_entries(&mut entries, "lowFloat", low_float);
            return Ok(JsVal::object_from(entries));
        }
    }
    set_entries(&mut entries, "lowFloat", low_float);
    Ok(JsVal::object_from(entries))
}

/// JS `Array.prototype.slice(0, val)` end-index semantics over a list of length `len`
/// (`undefined` → full length, `null` → 0, negative → relative to end, NaN → 0).
pub fn slice_end(val: &JsVal, len: usize) -> usize {
    match val {
        JsVal::Undefined => len,
        JsVal::Null => 0,
        _ => {
            let n = to_num(val);
            if n.is_nan() {
                return 0;
            }
            if n == f64::INFINITY {
                return len;
            }
            if n == f64::NEG_INFINITY {
                return 0;
            }
            let t = n.trunc();
            if t < 0.0 {
                let idx = len as f64 + t;
                if idx <= 0.0 {
                    0
                } else {
                    idx as usize
                }
            } else if t >= len as f64 {
                len
            } else {
                t as usize
            }
        }
    }
}

fn cmp_desc_float(a: f64, b: f64) -> std::cmp::Ordering {
    // JS `(a, b) => (b.floatPct || 0) - (a.floatPct || 0)`: descending; NaN → 0 (stable).
    let d = b - a;
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

/// `aggregateTokenScore(scoredHolders, holdingFactors, walletScore = {}, paramsOverride = {})`.
pub fn aggregate_token_score(
    scored_holders: &JsVal,
    holding_factors: &JsVal,
    wallet_score: &JsVal,
    params_override: &JsVal,
) -> Result<JsVal, String> {
    let empty_ws;
    let ws = match wallet_score {
        JsVal::Undefined => {
            empty_ws = JsVal::object();
            &empty_ws
        }
        other => other,
    };
    let mut merged: Vec<(String, JsVal)> = get_obj_entries(&default_params());
    if params_override.js_truthy() {
        spread_js_obj(&mut merged, params_override);
    }
    let merged_params = JsVal::object_from(merged);

    let holders: Vec<JsVal> = match scored_holders {
        JsVal::Array(a) => a.iter().cloned().collect(),
        JsVal::String(s) => s.chars().map(|c| JsVal::String(c.to_string())).collect(),
        JsVal::Null => return Err("scoredHolders is not iterable".to_string()),
        JsVal::Undefined => return Err("scoredHolders is not iterable".to_string()),
        _ => return Err("scoredHolders is not iterable".to_string()),
    };

    let mut total_score_all = 0.0f64;
    for h in holders.iter() {
        let score = prop_throw(h, "score")?;
        if score.is_nullish() {
            continue;
        }
        let fp_raw = prop(h, "floatPct");
        let fp = if fp_raw.js_truthy() {
            fp_raw
        } else {
            JsVal::Number(0.0)
        };
        if js_gt(&fp, &JsVal::Number(0.0)) {
            total_score_all += to_num(&score) * to_num(&fp) / 100.0;
        }
    }

    let mut top_candidates: Vec<JsVal> = Vec::new();
    for h in holders.iter() {
        let score = prop_throw(h, "score")?;
        if score.is_nullish() {
            continue;
        }
        top_candidates.push(h.clone());
    }
    top_candidates.sort_by(|a, b| {
        let fa = {
            let v = prop(a, "floatPct");
            if v.js_truthy() { to_num(&v) } else { 0.0 }
        };
        let fb = {
            let v = prop(b, "floatPct");
            if v.js_truthy() { to_num(&v) } else { 0.0 }
        };
        cmp_desc_float(fa, fb)
    });
    // slice(0, walletScore.topN) — null/undefined walletScore read throws here
    let top_n_raw = if matches!(ws, JsVal::Null) {
        return Err("Cannot read properties of null (reading 'topN')".to_string());
    } else {
        prop(ws, "topN")
    };
    let end = slice_end(&top_n_raw, top_candidates.len());
    let top_rows: Vec<JsVal> = top_candidates
        .into_iter()
        .take(end)
        .map(|h| {
            JsVal::object_pairs([
                ("address", prop(&h, "address")),
                ("score", prop(&h, "score")),
                ("floatPct", prop(&h, "floatPct")),
            ])
        })
        .collect();

    let mut total_score_top_n = 0.0f64;
    for t in top_rows.iter() {
        let s = prop(t, "score");
        let s0 = if s.js_truthy() { s } else { JsVal::Number(0.0) };
        let f = prop(t, "floatPct");
        let f0 = if f.js_truthy() { f } else { JsVal::Number(0.0) };
        total_score_top_n += to_num(&s0) * to_num(&f0) / 100.0;
    }
    let top_n_mode = if matches!(ws, JsVal::Null) {
        JsVal::Undefined
    } else {
        prop(ws, "topNMode")
    };
    let use_top = matches!(&top_n_mode, JsVal::String(s) if s == "top");
    let raw_score = if use_top {
        total_score_top_n
    } else {
        total_score_all
    };
    let holding_pct = if holding_factors.is_nullish() {
        JsVal::Undefined
    } else {
        prop(holding_factors, "walletHoldingPct")
    };
    let ctx = JsVal::object_pairs([("walletHoldingPct", holding_pct)]);
    let prev = JsVal::object_pairs([
        ("totalScore", JsVal::Number(to_fixed_num(raw_score, 3))),
        ("penalized", JsVal::Bool(false)),
        ("penaltyReason", JsVal::Null),
    ]);
    let gate = apply_low_float_penalty(&prev, &ctx, &merged_params)?;

    Ok(JsVal::object_pairs([
        ("totalScore", prop(&gate, "totalScore")),
        ("totalScoreAll", JsVal::Number(to_fixed_num(total_score_all, 3))),
        ("totalScoreTopN", JsVal::Number(to_fixed_num(total_score_top_n, 3))),
        ("penalized", prop(&gate, "penalized")),
        ("penaltyReason", prop(&gate, "penaltyReason")),
        ("lowFloat", prop(&gate, "lowFloat")),
        ("topN", JsVal::array(top_rows)),
    ]))
}

/// `scoreTokenFromHolders(walletProfiles, holdingFactors, walletScore = {}, paramsOverride = {})`.
pub fn score_token_from_holders(
    wallet_profiles: &mut [JsVal],
    holding_factors: &JsVal,
    wallet_score: &JsVal,
    params_override: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<JsVal, String> {
    let empty_ws;
    let ws = match wallet_score {
        JsVal::Undefined => {
            empty_ws = JsVal::object();
            &empty_ws
        }
        JsVal::Null => {
            return Err("Cannot read properties of null (reading 'strategy')".to_string())
        }
        other => other,
    };
    let mut merged: Vec<(String, JsVal)> = get_obj_entries(&default_params());
    if params_override.js_truthy() {
        spread_js_obj(&mut merged, params_override);
    }
    let merged_params = JsVal::object_from(merged);
    let opts = JsVal::object_pairs([
        ("strategy", prop(ws, "strategy")),
        ("params", merged_params),
    ]);

    let mut scored = 0.0f64;
    let mut sample_approx_count = 0.0f64;
    let mut fallback_count = 0.0f64;
    for p in wallet_profiles.iter_mut() {
        let r = score_profile(p, &opts, bad_human)?;
        if !matches!(p, JsVal::Object(_)) {
            // JS strict-mode assignment `p.score = ...` TypeError message.
            let desc = match p {
                JsVal::Number(n) => format!("number '{}'", num_str(*n)),
                JsVal::Bool(b) => format!("boolean '{}'", b),
                JsVal::String(s) => format!("string '{}'", s),
                JsVal::Array(_) => "object".to_string(),
                _ => "undefined".to_string(),
            };
            return Err(format!("Cannot create property 'score' on {}", desc));
        }
        let r_score = prop(&r, "score");
        obj_set(p, "score", r_score.clone());
        obj_set(p, "scoreBreakdown", prop(&r, "breakdown"));
        obj_set(p, "scoreApprox", JsVal::Bool(prop(&r, "approx").js_truthy()));
        obj_set(p, "scoreFallback", JsVal::Bool(prop(&r, "fallback").js_truthy()));
        let is_creator = prop(p, "isCreator").js_truthy();
        let source_realtime = matches!(prop(p, "source"), JsVal::String(ref s) if s == "realtime");
        let tc = nullish_coalesce(&prop(p, "tokenCount"), JsVal::Number(0.0));
        let r_score_num = to_num(&r_score);
        if is_creator
            && source_realtime
            && js_lte(&tc, &JsVal::Number(1.0))
            && r_score_num < 1.5
        {
            obj_set(p, "score", JsVal::Number(1.5));
            let mut entries = get_obj_entries(&prop(&r, "breakdown"));
            set_entries(&mut entries, "creatorNewNeutral", JsVal::Bool(true));
            set_entries(&mut entries, "scoreBefore", r_score);
            obj_set(p, "scoreBreakdown", JsVal::object_from(entries));
        }
        scored += 1.0;
        if prop(&r, "approx").js_truthy() {
            sample_approx_count += 1.0;
        }
        if prop(&r, "fallback").js_truthy() {
            fallback_count += 1.0;
        }
    }
    let agg = aggregate_token_score(
        &JsVal::array(wallet_profiles.to_vec()),
        holding_factors,
        ws,
        params_override,
    )?;
    let mut entries = get_obj_entries(&agg);
    entries.push(("scorerVersion".to_string(), JsVal::str("v1")));
    entries.push(("strategy".to_string(), prop(ws, "strategy")));
    entries.push(("topNMode".to_string(), prop(ws, "topNMode")));
    entries.push(("holderCount".to_string(), JsVal::Number(wallet_profiles.len() as f64)));
    entries.push(("scoredHolderCount".to_string(), JsVal::Number(scored)));
    entries.push(("sampleApproxCount".to_string(), JsVal::Number(sample_approx_count)));
    entries.push(("fallbackCount".to_string(), JsVal::Number(fallback_count)));
    Ok(JsVal::object_from(entries))
}

/// `STRATEGIES` keys.
pub fn strategy_names() -> Vec<&'static str> {
    vec!["v1"]
}
