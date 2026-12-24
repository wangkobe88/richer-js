//! Gate-layer BP-side pure functions (port of `src/trading-engine/core/gate-layer.js`
//! BP contract; authoritative gate-layer spec is `factor-checks.md` §4 / BP spec §3.7.4).
//!
//! Zero DB / zero network / no clock. Decision core mirrors JS line-for-line.

use richer_strategy::strategy::point_types;
use richer_strategy::{gate_usage as strategy_gate_usage, resolve_gate_activation, JsVal};

use crate::buy_point::BpError;
use crate::jsutil::*;
use crate::tpa_gate::build_tpa_gate_row_val;

pub const GATE_LAYER_VERSION: &str = "GL2";
pub const GATE_CHAIN: [&str; 5] = ["fp", "tpa", "af", "cheat", "bp"];
pub const DEFAULT_BP_PASS_LEVELS: [&str; 2] = ["good", "neutral"];
pub const AF_REJECT_PATHS: [&str; 3] = ["reject_low", "reject_ultra", "reject_wash"];
pub const AF_SKIP_CHEAT_PATHS: [&str; 3] = ["burst_exempt", "restart_exempt", "high_skip"];

fn s_is(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

fn arr_len(v: &JsVal) -> usize {
    match v {
        JsVal::Array(items) => items.len(),
        _ => 0,
    }
}

fn is_arr(v: &JsVal) -> bool {
    matches!(v, JsVal::Array(_))
}

fn strict_eq_value(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => {
            if x.is_nan() && y.is_nan() {
                true
            } else {
                *x == *y
            }
        }
        _ => strict_eq(a, b),
    }
}

fn arr_includes(arr: &JsVal, item: &JsVal) -> bool {
    match arr {
        JsVal::Array(items) => items.iter().any(|x| strict_eq_value(x, item)),
        _ => false,
    }
}

fn arr_to_vec(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(items) => items.as_ref().clone(),
        _ => Vec::new(),
    }
}

fn js_and_prop(base: &JsVal, key: &str) -> JsVal {
    if base.js_truthy() {
        prop(base, key)
    } else {
        base.clone()
    }
}

fn js_template_str(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        other => str_of(other),
    }
}

/// `resolveGateActivation(policy)` output (via richer-strategy T2).
pub fn resolve_activation_val(policy: &JsVal) -> JsVal {
    resolve_gate_activation(policy).to_js_val()
}

/// `gateUsage(activation)` output.
pub fn gate_usage_val(activation: &JsVal) -> JsVal {
    let fp_active_arms = prop(activation, "fpActiveArms");
    let fp = !(s_is(&prop(activation, "fp"), "skip") && arr_len(&fp_active_arms) == 0);
    JsVal::object_pairs([
        ("fp", JsVal::Bool(fp)),
        ("tpa", JsVal::Bool(s_is(&prop(activation, "tpa"), "active"))),
        ("af", JsVal::Bool(!s_is(&prop(activation, "af"), "pass"))),
        ("cheat", JsVal::Bool(!s_is(&prop(activation, "cheat"), "skip"))),
        ("bp", JsVal::Bool(!s_is(&prop(activation, "bp"), "skip"))),
    ])
}

fn gate_usage_flags(activation: &JsVal) -> (bool, bool, bool, bool, bool) {
    let fp_active_arms = prop(activation, "fpActiveArms");
    let fp = !(s_is(&prop(activation, "fp"), "skip") && arr_len(&fp_active_arms) == 0);
    (
        fp,
        s_is(&prop(activation, "tpa"), "active"),
        !s_is(&prop(activation, "af"), "pass"),
        !s_is(&prop(activation, "cheat"), "skip"),
        !s_is(&prop(activation, "bp"), "skip"),
    )
}

fn is_af_reject(af: &JsVal) -> bool {
    if !af.js_truthy() {
        return false;
    }
    if !s_is(&prop(af, "status"), "assessed") {
        return false;
    }
    match prop(af, "path") {
        JsVal::String(s) => AF_REJECT_PATHS.contains(&s.as_str()),
        _ => false,
    }
}

fn is_af_skip_cheat(af: &JsVal) -> bool {
    if !af.js_truthy() {
        return false;
    }
    if !s_is(&prop(af, "status"), "assessed") {
        return false;
    }
    match prop(af, "path") {
        JsVal::String(s) => AF_SKIP_CHEAT_PATHS.contains(&s.as_str()),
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

fn norm_prep(prep: &JsVal) -> JsVal {
    if prep.js_truthy() {
        if matches!(prop(prep, "ok"), JsVal::Bool(true)) {
            return prep.clone();
        }
        return prep.clone();
    }
    JsVal::object_pairs([
        ("status", JsVal::str("insufficient_history")),
        ("reason", JsVal::str("pullTicks_absent")),
        ("anchorTickCount", JsVal::Number(0.0)),
    ])
}

/// `prepFailSection(prep)`.
pub fn prep_fail_section(prep: &JsVal) -> JsVal {
    let mut entries = vec![
        ("status".to_string(), prop(prep, "status")),
        (
            "anchorTickCount".to_string(),
            nullish_coalesce(&prop(prep, "anchorTickCount"), JsVal::Number(0.0)),
        ),
    ];
    let reason = prop(prep, "reason");
    if reason.js_truthy() {
        entries.push(("reason".to_string(), reason));
    }
    JsVal::object_from(entries)
}

fn prep_fail_text(prep: &JsVal) -> String {
    if s_is(&prop(prep, "status"), "insufficient_ticks") {
        let n = nullish_coalesce(&prop(prep, "anchorTickCount"), JsVal::Number(0.0));
        format!("数据不足（锚窗 {} ticks）", js_template_str(&n))
    } else if s_is(&prop(prep, "status"), "insufficient_history") {
        let reason = prop(prep, "reason");
        let r = if reason.js_truthy() {
            js_template_str(&reason)
        } else {
            "行环缺失".to_string()
        };
        format!("历史不完整（{}）", r)
    } else {
        let reason = prop(prep, "reason");
        let r = if reason.js_truthy() {
            js_template_str(&reason)
        } else {
            js_template_str(&prop(prep, "status"))
        };
        format!("取数异常（{}）", r)
    }
}

fn bp_fail_message(info: &JsVal) -> String {
    if s_is(&prop(info, "status"), "insufficient_ticks") {
        let n = nullish_coalesce(&prop(info, "anchorTickCount"), JsVal::str("?"));
        format!(
            "BP 门拒买: 锚窗 tick 不足（{}<minTicks，数据不足）",
            js_template_str(&n)
        )
    } else if s_is(&prop(info, "status"), "insufficient_history") {
        let reason = prop(info, "reason");
        let r = if reason.js_truthy() {
            js_template_str(&reason)
        } else {
            "?".to_string()
        };
        format!("BP 门拒买: 内存行环历史不完整（{}），数据不足=挡住", r)
    } else {
        let status = js_template_str(&prop(info, "status"));
        let reason = prop(info, "reason");
        if reason.js_truthy() {
            format!("BP 门拒买: {} ({})", status, js_template_str(&reason))
        } else {
            format!("BP 门拒买: {}", status)
        }
    }
}

/// `cheatGateInfo(res)`.
pub fn cheat_gate_info(res: &JsVal) -> JsVal {
    let mut entries = vec![
        ("status".to_string(), prop(res, "status")),
        ("grade".to_string(), prop(res, "grade")),
        ("cached".to_string(), JsVal::Bool(matches!(prop(res, "cached"), JsVal::Bool(true)))),
        (
            "reasons".to_string(),
            {
                let r = prop(res, "reasons");
                if r.js_truthy() {
                    r
                } else {
                    JsVal::array(Vec::new())
                }
            },
        ),
        (
            "unhealthyGrades".to_string(),
            nullish_coalesce(&prop(res, "unhealthyGrades"), JsVal::Number(0.0)),
        ),
        (
            "levels".to_string(),
            nullish_coalesce(&prop(res, "levels"), JsVal::Null),
        ),
        (
            "buckets".to_string(),
            nullish_coalesce(&prop(res, "buckets"), JsVal::Null),
        ),
        (
            "anchors".to_string(),
            nullish_coalesce(&prop(res, "anchors"), JsVal::Null),
        ),
        (
            "strongbackerLike".to_string(),
            nullish_coalesce(&prop(res, "strongbackerLike"), JsVal::Number(0.0)),
        ),
        (
            "exempt".to_string(),
            nullish_coalesce(&prop(res, "exempt"), JsVal::Null),
        ),
        (
            "unblocked".to_string(),
            JsVal::Bool(matches!(prop(res, "unblocked"), JsVal::Bool(true))),
        ),
    ];
    let model = prop(res, "model");
    if model.js_truthy() {
        entries.push(("model".to_string(), model));
    }
    JsVal::object_from(entries)
}

fn object_values_non_null(v: &JsVal) -> bool {
    match v {
        JsVal::Object(es) => es
            .iter()
            .any(|(_, x)| !matches!(x, JsVal::Null | JsVal::Undefined)),
        JsVal::Array(items) => items
            .iter()
            .any(|x| !matches!(x, JsVal::Null | JsVal::Undefined)),
        _ => false,
    }
}

fn compact_cheat_computed(info: &JsVal) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    entries.push(("status".to_string(), prop(info, "status")));
    entries.push((
        "grade".to_string(),
        nullish_coalesce(&prop(info, "grade"), JsVal::Null),
    ));
    let reasons = prop(info, "reasons");
    let reasons_len = match &reasons {
        JsVal::Array(items) => items.len(),
        JsVal::String(s) => s.encode_utf16().count(),
        _ => 0,
    };
    if reasons.js_truthy() && reasons_len > 0 {
        entries.push(("reasons".to_string(), reasons));
    }
    for k in ["levels", "buckets", "anchors"] {
        let v = prop(info, k);
        let is_obj = matches!(v, JsVal::Object(_) | JsVal::Array(_));
        if is_obj && object_values_non_null(&v) {
            entries.push((k.to_string(), v));
        }
    }
    if prop(info, "cached").js_truthy() {
        entries.push(("cached".to_string(), JsVal::Bool(true)));
    }
    if prop(info, "unhealthyGrades").js_truthy() {
        entries.push(("unhealthyGrades".to_string(), prop(info, "unhealthyGrades")));
    }
    if prop(info, "strongbackerLike").js_truthy() {
        entries.push(("strongbackerLike".to_string(), prop(info, "strongbackerLike")));
    }
    let exempt = prop(info, "exempt");
    if exempt.js_truthy() {
        entries.push(("exempt".to_string(), exempt));
    }
    if prop(info, "unblocked").js_truthy() {
        entries.push(("unblocked".to_string(), JsVal::Bool(true)));
    }
    let model = prop(info, "model");
    if model.js_truthy() {
        entries.push(("model".to_string(), model));
    }
    JsVal::object_from(entries)
}

/// `fpEffectivePass({activation, prep, fp})` computed from an input object carrying
/// `activation` / `prep` / `fp`.
pub fn fp_effective_pass_input(input: &JsVal) -> bool {
    let activation = prop(input, "activation");
    let prep = prop(input, "prep");
    let fp = prop(input, "fp");
    fp_effective_pass(&activation, &prep, &fp)
}

fn fp_effective_pass(activation: &JsVal, prep: &JsVal, fp: &JsVal) -> bool {
    if !matches!(prop(prep, "ok"), JsVal::Bool(true)) {
        return true;
    }
    let fp_active_arms = prop(activation, "fpActiveArms");
    if s_is(&prop(activation, "fp"), "skip") && arr_len(&fp_active_arms) == 0 {
        return true;
    }
    !(fp.js_truthy() && s_is(&prop(fp, "status"), "assessed") && !matches!(prop(fp, "pass"), JsVal::Bool(true)))
}

/// `gateLayerBpPlan({activation, prep, fp, tpa, af, cheat})`.
pub fn gate_layer_bp_plan(input: &JsVal) -> JsVal {
    let activation = prop(input, "activation");
    let prep = prop(input, "prep");
    let fp = prop(input, "fp");
    let tpa = prop(input, "tpa");
    let af = prop(input, "af");
    let cheat = prop(input, "cheat");
    let prep_ok = matches!(prop(&prep, "ok"), JsVal::Bool(true));
    let fp_pass = fp_effective_pass(&activation, &prep, &fp);
    let tpa_active = fp_pass && s_is(&prop(&activation, "tpa"), "active");
    let tpa_reject = tpa_active
        && tpa.js_truthy()
        && s_is(&prop(&tpa, "status"), "assessed")
        && matches!(prop(&tpa, "hit"), JsVal::Bool(true));
    let tpa_pass = !tpa_reject;
    let af_active = fp_pass && tpa_pass && !s_is(&prop(&activation, "af"), "pass") && prep_ok;
    let af_reject = af_active && is_af_reject(&af);
    let cheat_skipped_by_af = af_active && !af_reject && is_af_skip_cheat(&af);
    let cheat_reject = fp_pass
        && tpa_pass
        && !af_reject
        && !s_is(&prop(&activation, "cheat"), "skip")
        && !cheat_skipped_by_af
        && is_cheat_reject(&cheat);
    let reached = fp_pass && tpa_pass && !af_reject && !cheat_reject;
    JsVal::object_pairs([
        ("reached", JsVal::Bool(reached)),
        ("tpaPass", JsVal::Bool(tpa_pass)),
        ("stuffingOnly", JsVal::Bool(s_is(&prop(&activation, "bp"), "stuffingOnly"))),
        (
            "writeBpRow",
            JsVal::Bool(reached && s_is(&prop(&activation, "bp"), "full") && prep_ok),
        ),
        ("skipCheat", JsVal::Bool(cheat_skipped_by_af)),
    ])
}

fn spread_object_into(dst: &mut Vec<(String, JsVal)>, src: &JsVal) {
    spread_js_obj(dst, src);
}

fn set_key(entries: &mut Vec<(String, JsVal)>, key: &str, val: JsVal) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

fn bp_computed_section(bp: &JsVal, pass_levels: &JsVal) -> JsVal {
    if !bp.js_truthy() {
        return JsVal::Null;
    }
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    entries.push(("status".to_string(), prop(bp, "status")));
    let assessment = prop(bp, "assessment");
    if assessment.js_truthy() {
        entries.push(("assessment".to_string(), assessment));
    }
    let reason = prop(bp, "reason");
    if reason.js_truthy() {
        entries.push(("reason".to_string(), reason));
    }
    let eq = prop(bp, "stuffingEqWallets");
    if !eq.is_nullish() {
        entries.push(("stuffingEqWallets".to_string(), eq));
    }
    entries.push(("passLevels".to_string(), pass_levels.clone()));
    entries.push(("passed".to_string(), JsVal::Bool(false)));
    JsVal::object_from(entries)
}

fn af_gate_row(activation: &JsVal, af: &JsVal, prep: &JsVal) -> JsVal {
    let prep_ok = matches!(prop(prep, "ok"), JsVal::Bool(true));
    let hit = is_af_reject(af);
    let assessed = af.js_truthy() && s_is(&prop(af, "status"), "assessed");
    let value = if assessed {
        let arm = nullish_coalesce(&prop(af, "arm"), JsVal::str("-"));
        let sbw = nullish_coalesce(&prop(af, "sbw"), JsVal::str("-"));
        format!(
            "act={} arm={} sbw={} path={}",
            js_template_str(&prop(af, "act")),
            js_template_str(&arm),
            js_template_str(&sbw),
            js_template_str(&prop(af, "path")),
        )
    } else if prep_ok {
        let status = if af.js_truthy() {
            prop(af, "status")
        } else {
            JsVal::str("no_result")
        };
        let reason = js_and_prop(af, "reason");
        let suffix = if reason.js_truthy() {
            format!(": {}", js_template_str(&reason))
        } else {
            String::new()
        };
        format!("未判定（{}{}）", js_template_str(&status), suffix)
    } else {
        prep_fail_text(prep)
    };
    let activated = !s_is(&prop(activation, "af"), "pass");
    let code = if hit {
        match prop(af, "path") {
            JsVal::String(s) => JsVal::String(format!("act_front_{}", s.replacen("reject_", "", 1))),
            _ => JsVal::Null,
        }
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("category", JsVal::str("liquidity")),
        ("id", JsVal::str("af_act_level")),
        ("group", JsVal::str("af")),
        ("source", JsVal::str("gate")),
        ("label", JsVal::str("AF3·活跃度判档")),
        ("value", JsVal::str(value)),
        (
            "line",
            JsVal::str("low/ultra ∧ sbw≠burst → 拒；low ∧ burst / 停滞再启动 → 豁免作弊门；high → 跳过作弊门；mid → 照走"),
        ),
        ("hit", JsVal::Bool(hit)),
        ("activated", JsVal::Bool(activated)),
        ("blocked", JsVal::Bool(hit && activated)),
        ("code", code),
    ])
}

fn cheat_gate_row(activation: &JsVal, skipped_by_af: bool, cheat: &JsVal) -> JsVal {
    let grade = js_and_prop(cheat, "grade");
    let hit = is_cheat_reject(cheat);
    let activated = !s_is(&prop(activation, "cheat"), "skip") && !skipped_by_af;
    let value = if cheat.js_truthy() {
        if s_is(&grade, "healthy") {
            "恒放行（无专属判据）".to_string()
        } else {
            format!(
                "{}{}",
                js_template_str(&grade),
                if skipped_by_af { "·活跃度门让位" } else { "" }
            )
        }
    } else {
        let status = if cheat.js_truthy() { prop(cheat, "status") } else { cheat.clone() };
        let reason = js_and_prop(cheat, "reason");
        let suffix = if reason.js_truthy() {
            format!(": {}", js_template_str(&reason))
        } else {
            String::new()
        };
        format!("未判定（{}{}）", js_template_str(&status), suffix)
    };
    let code = if hit {
        JsVal::String(format!("cheat_gate_{}", js_template_str(&grade)))
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("category", JsVal::str("organized")),
        ("id", JsVal::str("cheat_factor")),
        ("group", JsVal::str("cheat")),
        ("source", JsVal::str("gate")),
        ("label", JsVal::str("作弊门 CF1（因子代）")),
        ("value", JsVal::str(value)),
        (
            "line",
            JsVal::str("因子代作弊门不产拒（组织性作弊形状由因子门作弊类臂承接）；数值门另立案"),
        ),
        ("hit", JsVal::Bool(hit)),
        ("activated", JsVal::Bool(activated)),
        ("blocked", JsVal::Bool(hit && activated)),
        ("code", code),
    ])
}

fn stuffing_eq_wallets_val(bp: &JsVal) -> JsVal {
    if !bp.js_truthy() {
        return JsVal::Null;
    }
    let eq = prop(bp, "stuffingEqWallets");
    if matches!(eq, JsVal::Number(_)) {
        return eq;
    }
    let anchors = prop(bp, "anchors");
    if anchors.js_truthy() {
        let eq2 = prop(&anchors, "exactEqualBlockMaxWallets");
        if matches!(eq2, JsVal::Number(_)) {
            return eq2;
        }
    }
    JsVal::Null
}

/// `stuffingEqWallets(bp)` fixture output.
pub fn stuffing_eq_wallets(bp: &JsVal) -> JsVal {
    stuffing_eq_wallets_val(bp)
}

fn stuffing_gate_row(activation: &JsVal, prep_ok: bool, bp: &JsVal, prep: &JsVal) -> JsVal {
    let eq_w = stuffing_eq_wallets_val(bp);
    let hit = match &eq_w {
        JsVal::Number(n) => *n >= 8.0,
        _ => false,
    };
    let value = if prep_ok {
        if matches!(&eq_w, JsVal::Null) {
            "同块等额买入最大簇 —（锚缺席）".to_string()
        } else {
            format!("同块等额买入最大簇 {} 钱包", js_template_str(&eq_w))
        }
    } else {
        prep_fail_text(prep)
    };
    let activated = !s_is(&prop(activation, "bp"), "skip");
    JsVal::object_pairs([
        ("category", JsVal::str("organized")),
        ("id", JsVal::str("stuffing_gate")),
        ("group", JsVal::str("bp")),
        ("source", JsVal::str("gate")),
        ("label", JsVal::str("BP77·同块等额塞单")),
        ("value", JsVal::str(value)),
        (
            "line",
            JsVal::str("同一区块 ∧ 金额四位小数全等 ∧ ≥8 钱包（BP 门，纯代码）"),
        ),
        ("hit", JsVal::Bool(hit)),
        ("activated", JsVal::Bool(activated)),
        ("blocked", JsVal::Bool(hit && activated)),
        ("code", if hit { JsVal::str("stuffing_gate") } else { JsVal::Null }),
    ])
}

/// `buildGateLayerRows({fp, activation, tpa, af, cheat, bp, prep, passLevels})`.
pub fn build_gate_layer_rows(input: &JsVal) -> Result<JsVal, BpError> {
    let fp = prop(input, "fp");
    let activation = prop(input, "activation");
    let tpa = prop(input, "tpa");
    let af = prop(input, "af");
    let cheat = prop(input, "cheat");
    let bp = prop(input, "bp");
    let prep_raw = prop(input, "prep");
    let p = norm_prep(&prep_raw);
    let prep_ok = matches!(prop(&p, "ok"), JsVal::Bool(true));
    let (fp_used, _tpa_used, _af_used, _cheat_used, _bp_used) = gate_usage_flags(&activation);
    let mut rows: Vec<JsVal> = Vec::new();
    if fp_used {
        let gates = prop(&fp, "gates");
        if is_arr(&gates) {
            for r in arr_to_vec(&gates) {
                if r.js_truthy() && matches!(prop(&r, "activated"), JsVal::Bool(true)) {
                    let mut entries: Vec<(String, JsVal)> = Vec::new();
                    spread_object_into(&mut entries, &r);
                    rows.push(JsVal::object_from(entries));
                }
            }
        }
    }
    if s_is(&prop(&activation, "tpa"), "active") {
        let row = build_tpa_gate_row_val(&prop(&activation, "tpa"), &tpa)
            .map_err(BpError::error)?;
        rows.push(row);
    }
    if !s_is(&prop(&activation, "af"), "pass") {
        let af_val = if prep_ok { af.clone() } else { JsVal::Null };
        rows.push(af_gate_row(&activation, &af_val, &p));
    }
    if !s_is(&prop(&activation, "cheat"), "skip") {
        let skipped = is_af_skip_cheat(&af) && !s_is(&prop(&activation, "af"), "pass");
        rows.push(cheat_gate_row(&activation, skipped, &cheat));
    }
    if !s_is(&prop(&activation, "bp"), "skip") {
        let bp_val = if prep_ok { bp.clone() } else { JsVal::Null };
        rows.push(stuffing_gate_row(&activation, prep_ok, &bp_val, &p));
    }
    Ok(JsVal::array(rows))
}

/// `summarizeGateLayer(rows, primary)`.
pub fn summarize_gate_layer(rows: &JsVal, _primary: &JsVal) -> JsVal {
    let list = arr_to_vec(rows);
    let total = list.len();
    let mut activated = 0usize;
    let mut hit = 0usize;
    let mut blocked = 0usize;
    let mut value_gates = 0usize;
    for r in list.iter() {
        if matches!(prop(r, "activated"), JsVal::Bool(true)) {
            activated += 1;
        }
        if matches!(prop(r, "hit"), JsVal::Bool(true)) {
            hit += 1;
        }
        if matches!(prop(r, "blocked"), JsVal::Bool(true)) {
            blocked += 1;
        }
        if matches!(prop(r, "hit"), JsVal::Null) {
            value_gates += 1;
        }
    }
    JsVal::object_pairs([
        ("total", JsVal::Number(total as f64)),
        ("activated", JsVal::Number(activated as f64)),
        ("hit", JsVal::Number(hit as f64)),
        ("blocked", JsVal::Number(blocked as f64)),
        ("valueGates", JsVal::Number(value_gates as f64)),
    ])
}

/// `buildGateLayerSection({activation, prep, rows, primary, pass, pointTypeInfo})`.
pub fn build_gate_layer_section(input: &JsVal) -> JsVal {
    let activation = prop(input, "activation");
    let prep_raw = prop(input, "prep");
    let rows = prop(input, "rows");
    let primary = prop(input, "primary");
    let pass = prop(input, "pass");
    let point_type_info = prop(input, "pointTypeInfo");
    let p = norm_prep(&prep_raw);
    let point_type = if point_type_info.js_truthy() {
        JsVal::object_pairs([
            (
                "type",
                nullish_coalesce(&prop(&point_type_info, "type"), JsVal::Null),
            ),
            (
                "label",
                nullish_coalesce(&prop(&point_type_info, "label"), JsVal::Null),
            ),
            (
                "version",
                nullish_coalesce(&prop(&point_type_info, "version"), JsVal::Null),
            ),
        ])
    } else {
        JsVal::Null
    };
    let snapshot = if matches!(prop(&p, "ok"), JsVal::Bool(true)) {
        let pull = prop(&p, "pull");
        JsVal::object_pairs([
            ("anchorTickCount", prop(&pull, "anchorTickCount")),
            ("capped", JsVal::Bool(matches!(prop(&pull, "capped"), JsVal::Bool(true)))),
            ("complete", JsVal::Bool(true)),
        ])
    } else {
        JsVal::object_pairs([
            ("status", prop(&p, "status")),
            ("reason", nullish_coalesce(&prop(&p, "reason"), JsVal::Null)),
            (
                "anchorTickCount",
                nullish_coalesce(&prop(&p, "anchorTickCount"), JsVal::Number(0.0)),
            ),
            ("complete", JsVal::Bool(false)),
        ])
    };
    let summary = summarize_gate_layer(&rows, &primary);
    JsVal::object_pairs([
        ("v", JsVal::str(GATE_LAYER_VERSION)),
        ("source", JsVal::str("memory")),
        ("pass", pass),
        ("pointType", point_type),
        ("snapshot", snapshot),
        ("activation", activation),
        ("summary", summary),
        ("primary", primary),
    ])
}

fn reason_codes_join(cheat: &JsVal) -> String {
    let reasons = prop(cheat, "reasons");
    let items = if reasons.js_truthy() {
        match &reasons {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };
    let mapped: Vec<String> = items
        .iter()
        .map(|r| {
            let code = if r.js_truthy() { prop(r, "code") } else { JsVal::Undefined };
            match code {
                JsVal::Null | JsVal::Undefined => String::new(),
                other => js_template_str(&other),
            }
        })
        .collect();
    mapped.join(",")
}

/// `decideGateLayer(input)`.
pub fn decide_gate_layer(input: &JsVal) -> Result<JsVal, BpError> {
    let activation = prop(input, "activation");
    let pass_levels_raw = prop(input, "passLevels");
    let pass_levels = if matches!(pass_levels_raw, JsVal::Undefined) {
        JsVal::array(
            DEFAULT_BP_PASS_LEVELS
                .iter()
                .map(|s| JsVal::str(*s))
                .collect(),
        )
    } else {
        pass_levels_raw
    };
    let (_fp_used, _tpa_used, af_used, cheat_used, bp_used) = gate_usage_flags(&activation);
    let prep = norm_prep(&prop(input, "prep"));
    let prep_ok = matches!(prop(&prep, "ok"), JsVal::Bool(true));
    let fp = if prep_ok {
        prop(input, "fp")
    } else {
        JsVal::Null
    };
    let tpa_raw = prop(input, "tpa");
    let tpa = if tpa_raw.js_truthy() { tpa_raw } else { JsVal::Null };
    let af = if prep_ok && af_used {
        prop(input, "af")
    } else {
        JsVal::Null
    };
    let cheat_raw = prop(input, "cheat");
    let cheat = if cheat_used {
        if cheat_raw.js_truthy() {
            cheat_raw
        } else {
            JsVal::Null
        }
    } else {
        JsVal::Null
    };
    let bp = if prep_ok {
        prop(input, "bp")
    } else {
        JsVal::Null
    };
    let cheat_computed = if cheat_used {
        if cheat.js_truthy() {
            Some(cheat_gate_info(&cheat))
        } else {
            Some(JsVal::object_pairs([
                ("status", JsVal::str("fail")),
                ("reason", JsVal::str("no_result")),
            ]))
        }
    } else {
        None
    };
    let cheat_compact = cheat_computed.as_ref().map(compact_cheat_computed);

    // ① FP
    let mut factor_check: JsVal;
    let mut fp_pass = true;
    let mut status_update: JsVal = JsVal::Null;
    let mut primary: JsVal = JsVal::Null;
    let mut reason_text: Option<String> = None;
    let mut fa_projection: JsVal = JsVal::Null;
    let fp_skip = s_is(&prop(&activation, "fp"), "skip");
    let fp_active_arms = prop(&activation, "fpActiveArms");
    let fp_armed = fp_skip && arr_len(&fp_active_arms) > 0;
    if fp_skip && !fp_armed {
        factor_check = JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("factorCheckArms:skip")),
            ("pass", JsVal::Bool(true)),
        ]);
    } else if !prep_ok {
        factor_check = prep_fail_section(&prep);
    } else if fp.js_truthy() && s_is(&prop(&fp, "status"), "assessed") {
        let p = matches!(prop(&fp, "pass"), JsVal::Bool(true));
        let reason_v = nullish_coalesce(&prop(&fp, "reason"), JsVal::Null);
        factor_check = JsVal::object_pairs([
            ("status", JsVal::str("assessed")),
            ("pass", JsVal::Bool(p)),
            ("reason", reason_v.clone()),
            ("version", nullish_coalesce(&prop(&fp, "version"), JsVal::Null)),
            ("pvp", nullish_coalesce(&prop(&fp, "pvp"), JsVal::Null)),
            ("arms", nullish_coalesce(&prop(&fp, "arms"), JsVal::Null)),
            ("trace", nullish_coalesce(&prop(&fp, "trace"), JsVal::Null)),
            ("gates", nullish_coalesce(&prop(&fp, "gates"), JsVal::Null)),
            (
                "rawHits",
                {
                    let rh = prop(&fp, "rawHits");
                    if rh.is_nullish() {
                        JsVal::array(Vec::new())
                    } else {
                        rh
                    }
                },
            ),
            ("observe", nullish_coalesce(&prop(&fp, "observe"), JsVal::Null)),
        ]);
        fa_projection = JsVal::object_pairs([
            ("blocked", JsVal::Number(if p { 0.0 } else { 1.0 })),
            ("reason", reason_v.clone()),
        ]);
        if !p {
            fp_pass = false;
            let reason_str = js_template_str(&reason_v);
            let code = format!("factor_gate_{}", reason_str);
            primary = JsVal::object_pairs([
                ("gate", JsVal::str("fp")),
                ("code", JsVal::String(code.clone())),
            ]);
            reason_text = Some(format!("因子门拒买（{}）", reason_str));
            status_update = JsVal::object_pairs([
                ("message", JsVal::String(format!("因子门拒买: {}", reason_str))),
                ("reason", JsVal::String(code)),
            ]);
        }
    } else if fp.js_truthy() {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        spread_object_into(&mut entries, &fp);
        factor_check = JsVal::object_from(entries);
    } else {
        factor_check = JsVal::object_pairs([
            ("status", JsVal::str("error")),
            ("reason", JsVal::str("no_result")),
        ]);
    }

    // ② TPA
    let tpa_gate: JsVal;
    let mut tpa_pass = true;
    if !fp_pass {
        tpa_gate = JsVal::object_pairs([("status", JsVal::str("not_reached"))]);
    } else if s_is(&prop(&activation, "tpa"), "skip") {
        tpa_gate = JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("tpaCheck:skip")),
        ]);
    } else if tpa.js_truthy() && s_is(&prop(&tpa, "status"), "assessed") {
        let g = |k: &str| nullish_coalesce(&prop(&tpa, k), JsVal::Null);
        let g0 = |k: &str| nullish_coalesce(&prop(&tpa, k), JsVal::Number(0.0));
        tpa_gate = JsVal::object_pairs([
            ("status", JsVal::str("assessed")),
            ("pass", JsVal::Bool(matches!(prop(&tpa, "pass"), JsVal::Bool(true)))),
            ("hit", JsVal::Bool(matches!(prop(&tpa, "hit"), JsVal::Bool(true)))),
            ("code", g("code")),
            ("score", g("score")),
            ("ratio", g("ratio")),
            ("ratioInfinite", JsVal::Bool(prop(&tpa, "ratioInfinite").js_truthy())),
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
        ]);
        if matches!(prop(&tpa, "hit"), JsVal::Bool(true)) {
            tpa_pass = false;
            let code = prop(&tpa, "code");
            primary = JsVal::object_pairs([
                ("gate", JsVal::str("tpa")),
                ("code", JsVal::String(format!("tpa_gate_{}", js_template_str(&code)))),
            ]);
            let reason_inner = if s_is(&code, "low_score") {
                format!("score {}", js_template_str(&prop(&tpa, "score")))
            } else if s_is(&code, "low_zhuang_ratio") {
                format!("ratio {}", js_template_str(&prop(&tpa, "ratio")))
            } else {
                js_template_str(&code)
            };
            reason_text = Some(format!("TPA 持仓门拒买（{}）", reason_inner));
            status_update = JsVal::object_pairs([
                (
                    "message",
                    JsVal::String(format!("TPA 持仓门拒买: {}", js_template_str(&code))),
                ),
                ("reason", JsVal::String(format!("tpa_gate_{}", js_template_str(&code)))),
            ]);
        }
    } else if tpa.js_truthy()
        && (s_is(&prop(&tpa, "status"), "insufficient_data") || s_is(&prop(&tpa, "status"), "fail"))
    {
        tpa_gate = JsVal::object_pairs([
            ("status", prop(&tpa, "status")),
            ("pass", JsVal::Bool(true)),
            ("reason", nullish_coalesce(&prop(&tpa, "reason"), JsVal::Null)),
        ]);
    } else {
        tpa_gate = JsVal::object_pairs([
            ("status", JsVal::str("error")),
            ("reason", JsVal::str("no_result")),
        ]);
    }

    // plan for AF/cheat/bp
    let plan_input = JsVal::object_pairs([
        ("activation", activation.clone()),
        ("prep", prep.clone()),
        ("fp", fp.clone()),
        ("tpa", tpa.clone()),
        ("af", af.clone()),
        ("cheat", cheat.clone()),
    ]);
    let plan = gate_layer_bp_plan(&plan_input);
    let plan_skip_cheat = matches!(prop(&plan, "skipCheat"), JsVal::Bool(true));
    let plan_reached = matches!(prop(&plan, "reached"), JsVal::Bool(true));
    let write_bp_row = matches!(prop(&plan, "writeBpRow"), JsVal::Bool(true));

    // ③ AF
    let act_front_gate: JsVal;
    let mut af_pass = true;
    let af_computed = if af_used {
        if prep_ok {
            if af.js_truthy() {
                af.clone()
            } else {
                JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::str("no_result")),
                ])
            }
        } else {
            prep_fail_section(&prep)
        }
    } else {
        JsVal::Null
    };
    if !fp_pass || !tpa_pass {
        act_front_gate = if af_used {
            JsVal::object_pairs([
                ("status", JsVal::str("not_reached")),
                ("computed", af_computed.clone()),
            ])
        } else {
            JsVal::object_pairs([("status", JsVal::str("not_reached"))])
        };
    } else if s_is(&prop(&activation, "af"), "pass") {
        act_front_gate = JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("actFront:pass")),
        ]);
    } else if !prep_ok {
        act_front_gate = prep_fail_section(&prep);
    } else {
        act_front_gate = af_computed.clone();
        if is_af_reject(&af) {
            af_pass = false;
            let path = prop(&af, "path");
            let path_str = js_template_str(&path);
            let suffix = match &path {
                JsVal::String(s) => s.replacen("reject_", "", 1),
                _ => path_str.clone(),
            };
            let code = format!("act_front_{}", suffix);
            primary = JsVal::object_pairs([
                ("gate", JsVal::str("af")),
                ("code", JsVal::String(code.clone())),
            ]);
            reason_text = Some(format!("活跃度前置门拒买（{}）", code));
            status_update = JsVal::object_pairs([
                (
                    "message",
                    JsVal::String(format!(
                        "活跃度前置门拒买: {}（act={}）",
                        path_str,
                        js_template_str(&prop(&af, "act"))
                    )),
                ),
                ("reason", JsVal::String(code)),
            ]);
        }
    }

    // ④ cheat
    let cheat_check: JsVal;
    let mut cheat_pass = true;
    if !fp_pass || !tpa_pass || !af_pass {
        cheat_check = if cheat_used {
            JsVal::object_pairs([
                ("status", JsVal::str("not_reached")),
                (
                    "computed",
                    cheat_compact.clone().unwrap_or(JsVal::Null),
                ),
            ])
        } else {
            JsVal::object_pairs([("status", JsVal::str("not_reached"))])
        };
    } else if s_is(&prop(&activation, "cheat"), "skip") {
        cheat_check = JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("cheatCheck:skip")),
            (
                "levels",
                JsVal::object_pairs([("stallBurstWave", JsVal::Null)]),
            ),
        ]);
    } else if plan_skip_cheat {
        let sbw = prop(&act_front_gate, "sbw");
        cheat_check = JsVal::object_pairs([
            ("status", JsVal::str("skipped_by_act_front")),
            ("path", nullish_coalesce(&prop(&act_front_gate, "path"), JsVal::Null)),
            ("act", nullish_coalesce(&prop(&act_front_gate, "act"), JsVal::Null)),
            ("sbw", nullish_coalesce(&sbw, JsVal::Null)),
            ("wash", nullish_coalesce(&prop(&act_front_gate, "wash"), JsVal::Null)),
            (
                "version",
                nullish_coalesce(&prop(&act_front_gate, "version"), JsVal::Null),
            ),
            (
                "levels",
                JsVal::object_pairs([(
                    "stallBurstWave",
                    if s_is(&sbw, "burst") {
                        JsVal::Number(1.0)
                    } else {
                        JsVal::Null
                    },
                )]),
            ),
            ("computed", cheat_compact.clone().unwrap_or(JsVal::Null)),
        ]);
    } else {
        cheat_check = cheat_computed.clone().unwrap_or(JsVal::Null);
        if is_cheat_reject(&cheat) {
            cheat_pass = false;
            let grade = prop(&cheat, "grade");
            let grade_str = js_template_str(&grade);
            let reason_codes = reason_codes_join(&cheat);
            let code = format!("cheat_gate_{}", grade_str);
            primary = JsVal::object_pairs([
                ("gate", JsVal::str("cheat")),
                ("code", JsVal::String(code.clone())),
            ]);
            reason_text = Some(format!("作弊门拒买（{} [{}]）", grade_str, reason_codes));
            status_update = JsVal::object_pairs([
                (
                    "message",
                    JsVal::String(format!("作弊门拒买: {} [{}]", grade_str, reason_codes)),
                ),
                ("reason", JsVal::String(code)),
            ]);
        }
    }

    let t189_sbw_burst = {
        let levels = prop(&cheat_check, "levels");
        levels.js_truthy()
            && matches!(prop(&levels, "stallBurstWave"), JsVal::Number(n) if n == 1.0)
    };

    // ④ BP
    let buy_point: JsVal;
    let mut bp_pass = true;
    if !plan_reached {
        buy_point = if bp_used {
            JsVal::object_pairs([
                ("status", JsVal::str("not_reached")),
                ("computed", bp_computed_section(&bp, &pass_levels)),
            ])
        } else {
            JsVal::object_pairs([("status", JsVal::str("not_reached"))])
        };
    } else if s_is(&prop(&activation, "bp"), "skip") {
        buy_point = JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("buyPoint:skip")),
        ]);
    } else if !prep_ok {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        spread_object_into(&mut entries, &prep_fail_section(&prep));
        set_key(&mut entries, "passLevels", pass_levels.clone());
        set_key(&mut entries, "passed", JsVal::Bool(false));
        buy_point = JsVal::object_from(entries);
        bp_pass = false;
        let status = prop(&prep, "status");
        let code = format!("bp_gate_{}", js_template_str(&status));
        primary = JsVal::object_pairs([
            ("gate", JsVal::str("bp")),
            ("code", JsVal::String(code.clone())),
        ]);
        let reason_v = prop(&prep, "reason");
        let reason_suffix = if reason_v.js_truthy() {
            format!(": {}", js_template_str(&reason_v))
        } else {
            String::new()
        };
        reason_text = Some(format!(
            "BP 门拒买（{}{}）",
            js_template_str(&status),
            reason_suffix
        ));
        status_update = JsVal::object_pairs([
            ("message", JsVal::String(bp_fail_message(&buy_point))),
            ("reason", JsVal::String(code)),
        ]);
    } else if bp.js_truthy() && s_is(&prop(&bp, "status"), "assessed") {
        let assessment = prop(&bp, "assessment");
        let bucket = if assessment.js_truthy() {
            nullish_coalesce(&prop(&assessment, "bucket"), JsVal::Null)
        } else {
            JsVal::Null
        };
        let bp_pass_now = !bucket.is_nullish() && arr_includes(&pass_levels, &bucket);
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        entries.push(("status".to_string(), JsVal::str("assessed")));
        entries.push((
            "assessment".to_string(),
            nullish_coalesce(&prop(&bp, "assessment"), JsVal::Null),
        ));
        entries.push((
            "dimensions".to_string(),
            nullish_coalesce(&prop(&bp, "dimensions"), JsVal::Null),
        ));
        entries.push((
            "anchors".to_string(),
            nullish_coalesce(&prop(&bp, "anchors"), JsVal::Null),
        ));
        entries.push(("passLevels".to_string(), pass_levels.clone()));
        entries.push(("passed".to_string(), JsVal::Bool(bp_pass_now)));
        entries.push((
            "model".to_string(),
            nullish_coalesce(&prop(&bp, "model"), JsVal::Null),
        ));
        entries.push((
            "usage".to_string(),
            nullish_coalesce(&prop(&bp, "usage"), JsVal::Null),
        ));
        let pp = prop(&bp, "participantProfile");
        if pp.js_truthy() {
            entries.push(("participantProfile".to_string(), pp));
        }
        let policy = prop(&bp, "policy");
        if policy.js_truthy() {
            entries.push(("policy".to_string(), policy));
        }
        let eq = prop(&bp, "stuffingEqWallets");
        if !eq.is_nullish() {
            entries.push(("stuffingEqWallets".to_string(), eq));
        }
        buy_point = JsVal::object_from(entries);
        bp_pass = bp_pass_now;
        if !bp_pass_now {
            primary = JsVal::object_pairs([
                ("gate", JsVal::str("bp")),
                ("code", JsVal::str("bp_gate_assessment")),
            ]);
            let bucket_str = js_template_str(&bucket);
            reason_text = Some(format!("BP 门拒买（assessed: {}）", bucket_str));
            status_update = JsVal::object_pairs([
                ("message", JsVal::String(format!("BP 门拒买: {}", bucket_str))),
                ("reason", JsVal::str("bp_gate_assessment")),
            ]);
        }
    } else {
        if bp.js_truthy() {
            let mut entries: Vec<(String, JsVal)> = Vec::new();
            spread_object_into(&mut entries, &bp);
            set_key(&mut entries, "passLevels", pass_levels.clone());
            set_key(&mut entries, "passed", JsVal::Bool(false));
            buy_point = JsVal::object_from(entries);
        } else {
            buy_point = JsVal::object_pairs([
                ("status", JsVal::str("insufficient_history")),
                ("reason", JsVal::str("no_result")),
                (
                    "anchorTickCount",
                    nullish_coalesce(&prop(&prep, "anchorTickCount"), JsVal::Number(0.0)),
                ),
                ("passLevels", pass_levels.clone()),
                ("passed", JsVal::Bool(false)),
            ]);
        }
        bp_pass = false;
        let bp_status = prop(&buy_point, "status");
        let code = format!("bp_gate_{}", js_template_str(&bp_status));
        primary = JsVal::object_pairs([
            ("gate", JsVal::str("bp")),
            ("code", JsVal::String(code.clone())),
        ]);
        let assessment = prop(&buy_point, "assessment");
        let bucket = if assessment.js_truthy() {
            prop(&assessment, "bucket")
        } else {
            JsVal::Undefined
        };
        let reason_v = prop(&buy_point, "reason");
        let suffix = if bucket.js_truthy() {
            format!(": {}", js_template_str(&bucket))
        } else if reason_v.js_truthy() {
            format!(": {}", js_template_str(&reason_v))
        } else {
            String::new()
        };
        reason_text = Some(format!(
            "BP 门拒买（{}{}）",
            js_template_str(&bp_status),
            suffix
        ));
        status_update = JsVal::object_pairs([
            ("message", JsVal::String(bp_fail_message(&buy_point))),
            ("reason", JsVal::String(code)),
        ]);
    }

    let rows_input = JsVal::object_pairs([
        ("fp", fp.clone()),
        ("activation", activation.clone()),
        ("tpa", tpa.clone()),
        ("af", af.clone()),
        ("cheat", cheat.clone()),
        ("bp", bp.clone()),
        ("prep", prep.clone()),
        ("passLevels", pass_levels.clone()),
    ]);
    let gates = build_gate_layer_rows(&rows_input)?;
    {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        spread_object_into(&mut entries, &factor_check);
        set_key(&mut entries, "gates", gates);
        factor_check = JsVal::object_from(entries);
    }

    Ok(JsVal::object_pairs([
        (
            "pass",
            JsVal::Bool(fp_pass && tpa_pass && af_pass && cheat_pass && bp_pass),
        ),
        ("primary", primary),
        (
            "reason",
            match reason_text {
                Some(s) => JsVal::String(s),
                None => JsVal::Null,
            },
        ),
        (
            "sections",
            JsVal::object_pairs([
                ("factorCheck", factor_check),
                ("tpaGate", tpa_gate),
                ("actFrontGate", act_front_gate),
                ("cheatCheck", cheat_check),
                ("buyPoint", buy_point),
            ]),
        ),
        ("statusUpdate", status_update),
        ("faProjection", fa_projection),
        ("writeBpRow", JsVal::Bool(write_bp_row)),
        ("t189SbwBurst", JsVal::Bool(t189_sbw_burst)),
        ("skipCheat", JsVal::Bool(plan_skip_cheat)),
        ("prep", prep),
    ]))
}

/// `registryPolicies` fixture: 29 pointType policy.buyPoint + resolveGateActivation + gateUsage.
pub fn registry_policies() -> JsVal {
    let mut out = Vec::new();
    for t in point_types() {
        let policy = &t.policy;
        let bp_policy = {
            let p = prop(policy, "buyPoint");
            if policy.js_truthy() && !matches!(p, JsVal::Undefined) {
                p
            } else {
                JsVal::Null
            }
        };
        let act = resolve_gate_activation(policy);
        let usage = strategy_gate_usage(&act);
        let active = !matches!(t.active_raw, Some(JsVal::Bool(false))) && t.active;
        out.push(JsVal::object_pairs([
            ("id", JsVal::String(t.id.clone())),
            ("active", JsVal::Bool(active)),
            ("buyPointPolicy", bp_policy),
            ("activation", act.to_js_val()),
            ("usage", usage.to_js_val()),
        ]));
    }
    JsVal::array(out)
}
