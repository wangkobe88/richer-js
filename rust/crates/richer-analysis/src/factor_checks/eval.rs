//! `evaluateFactorPreBuy(snapshot, opts)` — FP183 main entry.
//!
//! Pure: zero DB / network / clock. Mirrors the JS flow line-for-line:
//! regular chain (`holder_trend_loss`, `fam_holding`) → 117 explicit
//! activation-only arms (in `onlyHits` order) → `filterArmsByClass` →
//! `buildFactorGates` → optional `pruneInactiveArms` → verdict.

use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::factor_checks::arms::{
    arm_holder_trend_loss, eval_explicit_arm, is_skip_arm, judge_famous_danger, skip_arm,
};
use crate::factor_checks::gates::{build_factor_gates, filter_arms_by_class};
use crate::factor_checks::registry::{
    is_regular_arm, FACTOR_PREBUY_VERSION, ONLY_HITS_ORDER,
};

fn string_items(v: &JsVal) -> Option<Vec<String>> {
    match v {
        JsVal::Array(items) => Some(
            items
                .iter()
                .map(|x| match x {
                    JsVal::String(s) => s.clone(),
                    other => other.js_to_string(),
                })
                .collect(),
        ),
        _ => None,
    }
}

fn snake_to_camel(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut upper_next = false;
    for ch in s.chars() {
        if ch == '_' {
            upper_next = true;
        } else if upper_next {
            for u in ch.to_uppercase() {
                out.push(u);
            }
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

/// `evaluateFactorPreBuy(snapshot, opts = {})`.
pub fn evaluate_factor_pre_buy(
    snapshot: &JsVal,
    opts: &JsVal,
) -> Result<JsVal, JsThrowError> {
    // `opts = {}` default applies only when opts is `undefined`. Accessing
    // `opts.enableFamous` on `null` throws in JS.
    if matches!(opts, JsVal::Null) {
        return Err(JsThrowError::type_error(
            "Cannot read properties of null (reading 'enableFamous')".to_string(),
        ));
    }
    let opts_empty;
    let opts_ref: &JsVal = if matches!(opts, JsVal::Undefined) {
        opts_empty = JsVal::object();
        &opts_empty
    } else {
        opts
    };
    let enable_famous = !matches!(opts_ref.prop("enableFamous"), JsVal::Bool(false));

    let allow_arms: Option<Vec<String>> = match opts_ref.prop("armAllow") {
        JsVal::Array(_) => {
            let v = string_items(&opts_ref.prop("armAllow")).unwrap_or_default();
            if v.is_empty() {
                None
            } else {
                Some(v)
            }
        }
        _ => None,
    };
    let add_arms: Option<Vec<String>> = if allow_arms.is_none() {
        match opts_ref.prop("armAdd") {
            JsVal::Array(_) => {
                let v = string_items(&opts_ref.prop("armAdd")).unwrap_or_default();
                if v.is_empty() {
                    None
                } else {
                    Some(v)
                }
            }
            _ => None,
        }
    } else {
        None
    };
    let arm_class_v = opts_ref.prop("armClass");
    let arm_class_is_cheat = matches!(&arm_class_v, JsVal::String(s) if s == "cheat");
    let arm_class_val: JsVal = if arm_class_is_cheat {
        JsVal::str("cheat")
    } else {
        JsVal::Null
    };
    let prune_inactive = matches!(opts_ref.prop("pruneInactiveArms"), JsVal::Bool(true));
    let regular_needed = !prune_inactive
        || (!arm_class_is_cheat
            && match &allow_arms {
                None => true,
                Some(list) => list.iter().any(|c| is_regular_arm(c)),
            });
    let need_explicit = |code: &str| -> bool {
        if !prune_inactive {
            return true;
        }
        if let Some(list) = &allow_arms {
            list.iter().any(|c| c == code)
        } else if let Some(list) = &add_arms {
            list.iter().any(|c| c == code)
        } else {
            false
        }
    };

    let tf_raw = opts_ref.prop("trendFactors");
    let trend_factors = if tf_raw.js_truthy() {
        tf_raw
    } else {
        JsVal::Null
    };

    let mut arms: Vec<String> = Vec::new();

    // 1. regular arm chain: holder_trend_loss
    let holder_trend_loss = if regular_needed {
        arm_holder_trend_loss(&trend_factors)
    } else {
        skip_arm()
    };
    if matches!(holder_trend_loss.prop("hit"), JsVal::Bool(true)) {
        arms.push("holder_trend_loss".to_string());
    }

    // 2. regular arm chain: fam_holding (famous danger)
    let famous = if regular_needed && enable_famous {
        judge_famous_danger(snapshot)?
    } else {
        JsVal::object_pairs([
            ("hit", JsVal::Number(0.0)),
            ("branch", JsVal::str("disabled")),
            ("reason", JsVal::Null),
            ("trace", JsVal::object()),
        ])
    };
    if matches!(famous.prop("hit"), JsVal::Number(n) if n == 1.0) {
        let r = famous.prop("reason");
        if matches!(r, JsVal::String(_)) {
            arms.push(r.js_to_string());
        }
    }

    // 3. explicit activation-only arms (onlyHits order)
    let mut parts_entries: Vec<(String, JsVal)> = Vec::new();
    let mut only_hits: Vec<String> = Vec::new();
    for code in ONLY_HITS_ORDER.iter().copied() {
        let res = if need_explicit(code) {
            eval_explicit_arm(code, &trend_factors, snapshot)
        } else {
            skip_arm()
        };
        if !is_skip_arm(&res) && matches!(res.prop("hit"), JsVal::Bool(true)) {
            only_hits.push(code.to_string());
        }
        let key = match code {
            "wash_wallet_cluster" => "wash".to_string(),
            "split_buy_mid" => "splitBuy".to_string(),
            "gap_split_shape" => "gapSplit".to_string(),
            "high_hold_60s_band" => "highHoldChg60Band".to_string(),
            _ => snake_to_camel(code),
        };
        parts_entries.push((key, res));
    }

    // 4. effective arms
    let arm_exempt_raw = opts_ref.prop("armExempt");
    let arm_exempt_list: Option<Vec<String>> = match &arm_exempt_raw {
        JsVal::Array(items) if !items.is_empty() => string_items(&arm_exempt_raw),
        _ => None,
    };
    let add_hits: Vec<String> = match &add_arms {
        Some(add) => only_hits
            .iter()
            .filter(|c| {
                add.iter().any(|a| a == *c)
                    && !arm_exempt_list
                        .as_ref()
                        .map(|ex| ex.iter().any(|x| x == *c))
                        .unwrap_or(false)
            })
            .cloned()
            .collect(),
        None => Vec::new(),
    };
    let candidate: Vec<String> = if allow_arms.is_some() {
        let mut v = arms.clone();
        v.extend(only_hits.iter().cloned());
        v
    } else if !add_hits.is_empty() {
        let mut v = arms.clone();
        v.extend(add_hits.iter().cloned());
        v
    } else {
        arms.clone()
    };
    let filter_parts = JsVal::object_pairs([
        (
            "arms",
            JsVal::array(candidate.into_iter().map(JsVal::String).collect()),
        ),
        ("famousReason", famous.prop("reason")),
    ]);
    let ex_v = match &arm_exempt_raw {
        JsVal::Array(items) if !items.is_empty() => arm_exempt_raw.clone(),
        _ => JsVal::array(Vec::new()),
    };
    let allow_v = match &allow_arms {
        Some(v) => JsVal::array(v.iter().cloned().map(JsVal::String).collect()),
        None => JsVal::Null,
    };
    let add_v = match &add_arms {
        Some(v) => JsVal::array(v.iter().cloned().map(JsVal::String).collect()),
        None => JsVal::Null,
    };
    let filtered = filter_arms_by_class(&filter_parts, &arm_class_val, &ex_v, &allow_v, &add_v);
    let eff_arms_val = filtered.prop("arms");
    let reason = match filtered.prop("reason") {
        JsVal::Null => JsVal::Null,
        other => other,
    };

    // 5. buildFactorGates parts
    let mut parts_vec: Vec<(String, JsVal)> = Vec::new();
    parts_vec.push(("famous".to_string(), famous.clone()));
    parts_vec.push(("holderTrendLoss".to_string(), holder_trend_loss));
    parts_vec.extend(parts_entries);
    parts_vec.push(("trendFactors".to_string(), trend_factors.clone()));
    let gate_policy = JsVal::object_pairs([
        ("armClass", arm_class_val.clone()),
        (
            "exempt",
            match &arm_exempt_list {
                Some(_) => ex_v.clone(),
                None => JsVal::Null,
            },
        ),
        ("blocking", eff_arms_val.clone()),
        ("reason", reason.clone()),
        ("allow", allow_v.clone()),
        ("addOnly", add_v.clone()),
    ]);
    parts_vec.push(("gatePolicy".to_string(), gate_policy));
    let parts = JsVal::object_from(parts_vec);
    let all_gates = build_factor_gates(&parts);
    let gates: Vec<JsVal> = if prune_inactive {
        all_gates
            .into_iter()
            .filter(|r| matches!(r.prop("activated"), JsVal::Bool(true)))
            .collect()
    } else {
        all_gates
    };

    // 7. rawHits: unique codes in gates order where hit===true && code truthy
    let mut raw_hits: Vec<String> = Vec::new();
    for r in &gates {
        if matches!(r.prop("hit"), JsVal::Bool(true)) {
            let code = r.prop("code");
            if code.js_truthy() {
                let s = code.js_to_string();
                if !raw_hits.iter().any(|x| x == &s) {
                    raw_hits.push(s);
                }
            }
        }
    }

    let pass = matches!(reason, JsVal::Null);
    let mut out: Vec<(String, JsVal)> = vec![
        ("pass".to_string(), JsVal::Bool(pass)),
        ("reason".to_string(), reason),
        ("version".to_string(), JsVal::str(FACTOR_PREBUY_VERSION)),
        ("famous".to_string(), famous),
        ("arms".to_string(), eff_arms_val),
    ];
    if arm_class_is_cheat {
        out.push(("armClass".to_string(), JsVal::str("cheat")));
    }
    out.push(("gates".to_string(), JsVal::array(gates)));
    out.push((
        "rawHits".to_string(),
        JsVal::array(raw_hits.into_iter().map(JsVal::String).collect()),
    ));
    let fam_branch = out[3].1.prop("branch");
    out.push((
        "trace".to_string(),
        JsVal::object_pairs([("fam", fam_branch)]),
    ));
    Ok(JsVal::object_from(out))
}

