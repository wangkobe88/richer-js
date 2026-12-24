//! TPA gate wiring / gate-layer consumption contract (spec §3.2.5):
//! `resolveGateActivation` (via richer-strategy), TPA section projection in
//! `decideGateLayer`, and `buildGateLayerRows` TPA row.
//!
//! NOTE (M3 scope): `tpa_decide_gate_layer_projection` / `tpa_gate_layer_rows_value`
//! intentionally implement only the TPA row slice of `gate-layer.js` (FP/TPA; AF/cheat/BP
//! rows are empty placeholders) — they are fixture-contract helpers, NOT the general
//! gate-layer core. When the full `factor-checks` crate/module lands, replace with the
//! complete implementation (TPA row via injected builder) and delete this subset.

use richer_strategy::resolve_gate_activation;
use richer_strategy::JsVal;
use serde_json::Value;

use crate::jsutil::*;
use crate::tpa_gate::{build_tpa_gate_row_val, default_lines_jsval};

fn nullish_or(v: JsVal, d: JsVal) -> JsVal {
    if v.is_nullish() { d } else { v }
}

/// `resolveGateActivation(policy)` (gate-layer.js) fixture output.
pub fn tpa_gate_activation_value(policy: &JsVal) -> Value {
    let act = resolve_gate_activation(policy);
    jval(&act.to_js_val())
}

fn activation_prop(activation: &JsVal, k: &str) -> JsVal {
    prop(activation, k)
}

fn str_is(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

fn arr_is_empty(v: &JsVal) -> bool {
    match v {
        JsVal::Array(a) => a.is_empty(),
        _ => true,
    }
}

fn fp_effective_pass(activation: &JsVal, prep_ok: bool, fp: &JsVal) -> bool {
    if !prep_ok {
        return true;
    }
    let fp_mode = activation_prop(activation, "fp");
    let arms = activation_prop(activation, "fpActiveArms");
    if str_is(&fp_mode, "skip") && arr_is_empty(&arms) {
        return true;
    }
    !(fp.js_truthy()
        && str_is(&prop(fp, "status"), "assessed")
        && !matches!(prop(fp, "pass"), JsVal::Bool(true)))
}

fn is_af_reject(af: &JsVal) -> bool {
    if !(af.js_truthy() && str_is(&prop(af, "status"), "assessed")) {
        return false;
    }
    match prop(af, "path") {
        JsVal::String(s) => matches!(s.as_str(), "reject_low" | "reject_ultra" | "reject_wash"),
        _ => false,
    }
}

fn is_af_skip_cheat(af: &JsVal) -> bool {
    if !(af.js_truthy() && str_is(&prop(af, "status"), "assessed")) {
        return false;
    }
    match prop(af, "path") {
        JsVal::String(s) => matches!(s.as_str(), "burst_exempt" | "restart_exempt" | "high_skip"),
        _ => false,
    }
}

fn is_cheat_reject(cheat: &JsVal) -> bool {
    if !cheat.js_truthy() {
        return false;
    }
    match prop(cheat, "grade") {
        JsVal::String(s) => s == "cheat" || s == "unhealthy",
        _ => false,
    }
}

fn tpa_gate_projection(tpa: &JsVal) -> JsVal {
    let g = |k: &str| nullish_or(prop(tpa, k), JsVal::Null);
    let g0 = |k: &str| nullish_or(prop(tpa, k), JsVal::Number(0.0));
    JsVal::object_pairs([
        ("status", JsVal::str("assessed")),
        ("pass", JsVal::Bool(matches!(prop(tpa, "pass"), JsVal::Bool(true)))),
        ("hit", JsVal::Bool(matches!(prop(tpa, "hit"), JsVal::Bool(true)))),
        ("code", g("code")),
        ("score", g("score")),
        ("ratio", g("ratio")),
        ("ratioInfinite", JsVal::Bool(prop(tpa, "ratioInfinite").js_truthy())),
        ("zhuangScore", g("zhuangScore")),
        ("retailScore", g("retailScore")),
        ("newWalletScore", g("newWalletScore")),
        ("neutralScore", g("neutralScore")),
        ("minZR", g("minZR")),
        ("gapZR", g("gapZR")),
        ("zhuangPct", g("zhuangPct")),
        ("newWalletPct", g("newWalletPct")),
        ("retailPct", g("retailPct")),
        ("neutralPct", g("neutralPct")),
        ("zhuangHolderCount", g0("zhuangHolderCount")),
        ("walletHoldingPct", g("walletHoldingPct")),
        ("gmgnUserPct", g("gmgnUserPct")),
        ("gmgnExempt", g0("gmgnExempt")),
        ("holdersAnalyzed", g0("holdersAnalyzed")),
        ("durationMs", g("durationMs")),
        ("asOfMs", g("asOfMs")),
        ("lines", g("lines")),
    ])
}

/// `decideGateLayer` TPA projection fixture output.
pub fn tpa_decide_gate_layer_projection(input: &JsVal) -> Value {
    let activation = prop(input, "activation");
    let prep_raw = prop(input, "prep");
    let prep_ok = matches!(prop(&prep_raw, "ok"), JsVal::Bool(true));
    let prep = if prep_ok {
        prep_raw
    } else if prep_raw.js_truthy() {
        prep_raw
    } else {
        JsVal::object_pairs([
            ("status", JsVal::str("insufficient_history")),
            ("reason", JsVal::str("pullTicks_absent")),
            ("anchorTickCount", JsVal::Number(0.0)),
        ])
    };
    let fp_in = prop(input, "fp");
    let fp = if prep_ok { fp_in } else { JsVal::Null };
    let tpa_raw = prop(input, "tpa");
    let tpa = if tpa_raw.js_truthy() { tpa_raw } else { JsVal::Null };
    let fp_mode = activation_prop(&activation, "fp");
    let fp_arms = activation_prop(&activation, "fpActiveArms");
    let tpa_mode = activation_prop(&activation, "tpa");
    let af_mode = activation_prop(&activation, "af");
    let cheat_mode = activation_prop(&activation, "cheat");
    let bp_mode = activation_prop(&activation, "bp");
    let af_used = !str_is(&af_mode, "pass");
    let cheat_used = !str_is(&cheat_mode, "skip");
    let af_in = prop(input, "af");
    let cheat_in = prop(input, "cheat");
    let bp_in = prop(input, "bp");
    let af = if prep_ok && af_used { af_in } else { JsVal::Null };
    let cheat = if cheat_used {
        if cheat_in.js_truthy() { cheat_in } else { JsVal::Null }
    } else {
        JsVal::Null
    };
    let bp = if prep_ok { bp_in } else { JsVal::Null };

    // FP section
    let fp_armed = str_is(&fp_mode, "skip") && !arr_is_empty(&fp_arms);
    let fc_status: String;
    let mut fp_pass = true;
    let mut primary: Option<(String, String)> = None;
    let mut reason_text: Option<String> = None;
    let mut status_update: Option<(String, String)> = None;
    if str_is(&fp_mode, "skip") && !fp_armed {
        fc_status = "policy_pass".to_string();
    } else if !prep_ok {
        fc_status = str_of(&prop(&prep, "status"));
    } else if fp.js_truthy() && str_is(&prop(&fp, "status"), "assessed") {
        fc_status = "assessed".to_string();
        let p = matches!(prop(&fp, "pass"), JsVal::Bool(true));
        if !p {
            fp_pass = false;
            let reason = nullish_or(prop(&fp, "reason"), JsVal::Null);
            let code = format!("factor_gate_{}", str_of(&reason));
            let msg = format!("因子门拒买: {}", str_of(&reason));
            let rt = format!("因子门拒买（{}）", str_of(&reason));
            primary = Some(("fp".to_string(), code.clone()));
            status_update = Some((msg, code));
            reason_text = Some(rt);
        }
    } else {
        fc_status = if fp.js_truthy() { "error".to_string() } else { "error".to_string() };
    }

    // TPA section
    let mut tpa_pass = true;
    let tpa_gate_val: JsVal = if !fp_pass {
        JsVal::object_pairs([("status", JsVal::str("not_reached"))])
    } else if str_is(&tpa_mode, "skip") {
        JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("tpaCheck:skip")),
        ])
    } else if tpa.js_truthy() && str_is(&prop(&tpa, "status"), "assessed") {
        let proj = tpa_gate_projection(&tpa);
        if matches!(prop(&tpa, "hit"), JsVal::Bool(true)) {
            tpa_pass = false;
            let code_raw = nullish_or(prop(&tpa, "code"), JsVal::Null);
            let code = str_of(&code_raw);
            let code_full = format!("tpa_gate_{}", code);
            let reason_part = if code == "low_score" {
                format!("score {}", str_of(&prop(&tpa, "score")))
            } else if code == "low_zhuang_ratio" {
                format!("ratio {}", str_of(&prop(&tpa, "ratio")))
            } else {
                code.clone()
            };
            let rt = format!("TPA 持仓门拒买（{}）", reason_part);
            let msg = format!("TPA 持仓门拒买: {}", code);
            primary = Some(("tpa".to_string(), code_full.clone()));
            status_update = Some((msg, code_full));
            reason_text = Some(rt);
        }
        proj
    } else if tpa.js_truthy()
        && (str_is(&prop(&tpa, "status"), "insufficient_data")
            || str_is(&prop(&tpa, "status"), "fail"))
    {
        let st = str_of(&prop(&tpa, "status"));
        let reason = nullish_or(prop(&tpa, "reason"), JsVal::Null);
        JsVal::object_pairs([
            ("status", JsVal::String(st)),
            ("pass", JsVal::Bool(true)),
            ("reason", reason),
        ])
    } else {
        JsVal::object_pairs([
            ("status", JsVal::str("error")),
            ("reason", JsVal::str("no_result")),
        ])
    };

    // plan
    let fp_pass_eff = fp_effective_pass(&activation, prep_ok, &fp);
    let tpa_active = fp_pass_eff && str_is(&tpa_mode, "active");
    let tpa_reject = tpa_active
        && tpa.js_truthy()
        && str_is(&prop(&tpa, "status"), "assessed")
        && matches!(prop(&tpa, "hit"), JsVal::Bool(true));
    let tpa_pass_plan = !tpa_reject;
    let af_active = fp_pass_eff && tpa_pass_plan && af_used && prep_ok;
    let af_reject = af_active && is_af_reject(&af);
    let cheat_skipped_by_af = af_active && !af_reject && is_af_skip_cheat(&af);
    let cheat_reject = fp_pass_eff
        && tpa_pass_plan
        && !af_reject
        && cheat_used
        && !cheat_skipped_by_af
        && is_cheat_reject(&cheat);
    let reached = fp_pass_eff && tpa_pass_plan && !af_reject && !cheat_reject;
    let write_bp_row = reached && str_is(&bp_mode, "full") && prep_ok;
    let skip_cheat = cheat_skipped_by_af;

    // AF
    let mut af_pass = true;
    let af_status: String;
    if !fp_pass || !tpa_pass {
        af_status = "not_reached".to_string();
    } else if str_is(&af_mode, "pass") {
        af_status = "policy_pass".to_string();
    } else if !prep_ok {
        af_status = str_of(&prop(&prep, "status"));
    } else {
        af_status = if af.js_truthy() {
            str_of(&prop(&af, "status"))
        } else {
            "fail".to_string()
        };
        if is_af_reject(&af) {
            af_pass = false;
            let path = str_of(&prop(&af, "path"));
            let code = format!("act_front_{}", path.replace("reject_", ""));
            let msg = format!(
                "活跃度前置门拒买: {}（act={}）",
                path,
                str_of(&prop(&af, "act"))
            );
            primary = Some(("af".to_string(), code.clone()));
            status_update = Some((msg, code));
            reason_text = Some("活跃度前置门拒买".to_string());
        }
    }

    // cheat
    let mut cheat_pass = true;
    let cheat_status: String;
    if !fp_pass || !tpa_pass || !af_pass {
        cheat_status = "not_reached".to_string();
    } else if str_is(&cheat_mode, "skip") {
        cheat_status = "policy_pass".to_string();
    } else if skip_cheat {
        cheat_status = "skipped_by_act_front".to_string();
    } else if cheat.js_truthy() {
        cheat_status = str_of(&prop(&cheat, "status"));
        if is_cheat_reject(&cheat) {
            cheat_pass = false;
            let grade = str_of(&prop(&cheat, "grade"));
            primary = Some(("cheat".to_string(), format!("cheat_gate_{}", grade)));
            status_update = Some((
                format!("作弊门拒买: {}", grade),
                format!("cheat_gate_{}", grade),
            ));
            reason_text = Some(format!("作弊门拒买（{}）", grade));
        }
    } else {
        cheat_status = "fail".to_string();
    }

    // bp
    let mut bp_pass = true;
    let bp_status: String;
    if !reached {
        bp_status = "not_reached".to_string();
    } else if str_is(&bp_mode, "skip") {
        bp_status = "policy_pass".to_string();
    } else if !prep_ok {
        bp_status = str_of(&prop(&prep, "status"));
        bp_pass = false;
        primary = Some((
            "bp".to_string(),
            format!("bp_gate_{}", bp_status),
        ));
    } else if bp.js_truthy() && str_is(&prop(&bp, "status"), "assessed") {
        bp_status = "assessed".to_string();
        let bucket = prop(&prop(&bp, "assessment"), "bucket");
        let pass_levels = prop(input, "passLevels");
        let allowed = match &pass_levels {
            JsVal::Array(items) if !items.is_empty() => {
                items.iter().any(|x| x.js_strict_eq(&bucket))
            }
            _ => {
                matches!(&bucket, JsVal::String(s) if s == "good" || s == "neutral")
            }
        };
        if !allowed {
            bp_pass = false;
            primary = Some(("bp".to_string(), "bp_gate_assessment".to_string()));
        }
    } else {
        bp_status = if bp.js_truthy() {
            str_of(&prop(&bp, "status"))
        } else {
            "insufficient_history".to_string()
        };
        bp_pass = false;
        primary = Some(("bp".to_string(), format!("bp_gate_{}", bp_status)));
    }

    let pass = fp_pass && tpa_pass && af_pass && cheat_pass && bp_pass;
    let primary_val = match &primary {
        Some((g, c)) => JsVal::object_pairs([
            ("gate", JsVal::String(g.clone())),
            ("code", JsVal::String(c.clone())),
        ]),
        None => JsVal::Null,
    };
    let su_val = match &status_update {
        Some((m, r)) => JsVal::object_pairs([
            ("message", JsVal::String(m.clone())),
            ("reason", JsVal::String(r.clone())),
        ]),
        None => JsVal::Null,
    };
    let sections = JsVal::object_pairs([
        ("factorCheckStatus", JsVal::String(fc_status)),
        ("tpaGate", tpa_gate_val),
        ("actFrontGateStatus", JsVal::String(af_status)),
        ("cheatCheckStatus", JsVal::String(cheat_status)),
        ("buyPointStatus", JsVal::String(bp_status)),
    ]);
    let out = JsVal::object_pairs([
        ("pass", JsVal::Bool(pass)),
        ("primary", primary_val),
        (
            "reason",
            match reason_text {
                Some(s) => JsVal::String(s),
                None => JsVal::Null,
            },
        ),
        ("statusUpdate", su_val),
        ("writeBpRow", JsVal::Bool(write_bp_row)),
        ("skipCheat", JsVal::Bool(skip_cheat)),
        ("sections", sections),
    ]);
    jval(&out)
}

/// `buildGateLayerRows` fixture output (TPA subset; fixtures use fp null + only TPA active).
pub fn tpa_gate_layer_rows_value(input: &JsVal) -> Value {
    let activation = prop(input, "activation");
    let tpa = prop(input, "tpa");
    let fp = prop(input, "fp");
    let fp_mode = prop(&activation, "fp");
    let fp_arms = prop(&activation, "fpActiveArms");
    let fp_used = !(str_is(&fp_mode, "skip") && arr_is_empty(&fp_arms));
    let mut rows: Vec<JsVal> = Vec::new();
    if fp_used {
        if let JsVal::Array(gates) = prop(&fp, "gates") {
            for r in gates.iter() {
                if matches!(prop(r, "activated"), JsVal::Bool(true)) {
                    rows.push(r.clone());
                }
            }
        }
    }
    if str_is(&prop(&activation, "tpa"), "active") {
        match build_tpa_gate_row_val(&JsVal::str("active"), &tpa) {
            Ok(r) => rows.push(r),
            Err(_) => rows.push(JsVal::Null),
        }
    }
    if !str_is(&prop(&activation, "af"), "pass") {
        // AF gate row not exercised by fixtures in this slice.
    }
    if !str_is(&prop(&activation, "cheat"), "skip") {
        // cheat row not exercised
    }
    if !str_is(&prop(&activation, "bp"), "skip") {
        // stuffing row not exercised
    }
    let _ = default_lines_jsval();
    let _ = bp_helper();
    jval(&JsVal::array(rows))
}

fn bp_helper() -> bool {
    false
}
