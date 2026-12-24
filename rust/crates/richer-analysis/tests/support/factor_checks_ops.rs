//! Op handlers for M3 factor-checks fixtures (`rust/fixtures/analysis/factor-checks/`).
//!
//! Pure modules call the real Rust implementations (`factor_checks::*`,
//! `richer-strategy` module registry/gate activation, retained judges).
//! Service-level ops (`svc.*`) drive the real `CheatCheckService` /
//! `BuyPointCheckService` implementations with injected fake DB / logger /
//! clock (§7.1/§7.2 contracts).

#![allow(dead_code)]

use std::cell::RefCell;
use std::rc::Rc;

use richer_core::compare::canonicalize;
use richer_core::fa_shared_constants::ACT_STAGE_HOT_MIN_ATH_VS_PCT;
use richer_core::jsnum;
use richer_analysis::buy_point::mapper::build_buy_point_observation;
use richer_analysis::engine_contract::JsThrowError;
use richer_analysis::factor_checks::act_front::{act_front_route, AF_REJECT_PATHS, AF_SKIP_CHEAT_PATHS};
use richer_analysis::factor_checks::act_judge::{
    judge_act_level_checked, judge_stall_burst_wave_checked, lines_jsval, ACT_JUDGE_VERSION,
    LINES_ORDER,
};
use richer_analysis::factor_checks::arms::*;
use richer_analysis::factor_checks::eval::evaluate_factor_pre_buy;
use richer_analysis::factor_checks::gate_layer::{
    build_gate_layer_rows, build_gate_layer_section, cheat_gate_info, decide_gate_layer,
    fp_effective_pass_input, gate_layer_bp_plan, gate_usage_val, resolve_activation_val,
    stuffing_eq_wallets, summarize_gate_layer, GATE_CHAIN, GATE_LAYER_VERSION,
    DEFAULT_BP_PASS_LEVELS,
};
use richer_analysis::factor_checks::gates::{
    build_factor_gates_val, filter_arms_by_class, gate_activated,
};
use richer_analysis::factor_checks::registry::*;
use richer_analysis::factor_checks::responders::*;
use richer_analysis::factor_checks::retained_judges::*;
use richer_analysis::jsutil::{decode_fixture, jval, prop, spread_js_obj};
use richer_strategy::strategy::module_registry as mr;
use richer_strategy::{resolve_gate_activation, JsVal};
use serde_json::{json, Map, Value};

use super::fp_export_keys::FP_EXPORT_KEYS;
use super::sha256::sha256_hex;

pub fn dec(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Undefined)
}

fn opt_key(input: &Value, key: &str) -> JsVal {
    match input.get(key) {
        Some(v) => dec(v),
        None => JsVal::Undefined,
    }
}

fn throw_val(e: &JsThrowError) -> Value {
    e.to_fixture()
}

fn arg(args: &[JsVal], i: usize) -> JsVal {
    args.get(i).cloned().unwrap_or(JsVal::Undefined)
}

fn args_val(input: &Value) -> Vec<JsVal> {
    match input.get("args") {
        Some(Value::Array(a)) => a.iter().map(dec).collect(),
        _ => Vec::new(),
    }
}

fn jnum_v(n: f64) -> Value {
    jsnum::fixture::encode_number(n)
}

fn canonical_json(v: &Value) -> String {
    serde_json::to_string(&canonicalize(v)).unwrap_or_default()
}

fn canonical_digest(v: &Value) -> String {
    sha256_hex(canonical_json(v).as_bytes())
}

fn digest_jsval(v: &JsVal) -> String {
    canonical_digest(&jval(v))
}

fn keys_of(v: &JsVal) -> Vec<Value> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| Value::String(k.clone())).collect(),
        _ => Vec::new(),
    }
}

// ═══════════════════════════════════════════════════════════════════
// main dispatch
// ═══════════════════════════════════════════════════════════════════

pub fn run_op(op: &str, input: &Value) -> Result<Value, JsThrowError> {
    match op {
        "fp.versionConstants" => Ok(json!({
            "FACTOR_PREBUY_VERSION": FACTOR_PREBUY_VERSION,
            "CHEAT_FACTOR_VERSION": CHEAT_FACTOR_VERSION,
            "ACT_FRONT_FACTOR_VERSION": ACT_FRONT_FACTOR_VERSION,
            "BUY_POINT_FACTOR_VERSION": BUY_POINT_FACTOR_VERSION,
            "GATE_LAYER_VERSION": GATE_LAYER_VERSION,
            "GATE_CHAIN": GATE_CHAIN,
            "DEFAULT_BP_PASS_LEVELS": DEFAULT_BP_PASS_LEVELS,
            "AF_REJECT_PATHS": AF_REJECT_PATHS,
            "AF_SKIP_CHEAT_PATHS": AF_SKIP_CHEAT_PATHS,
        })),
        "fp.gateRegistry" => op_gate_registry(),
        "fp.gateRowOrderAndLabels" => op_gate_row_order_and_labels(input),
        "fp.orders" => op_orders(),
        "fp.probeExports" => op_probe_exports(input),
        "fp.callExport" => op_fp_call_export(input),
        "fp.evaluateFull" => op_evaluate_full(input),
        "fp.evaluateSummary" => op_evaluate_summary(input),
        "fp.evaluateBatch" => op_evaluate_batch(input),
        "fp.stripConfirmGateSkipArms" => op_strip_confirm(input),
        "fp.pruneMatrix" => op_prune_matrix(input),
        "js.numProbe" => op_js_num_probe(input),
        "js.callExport" => op_js_call_export(input),
        "act.constants" => Ok(json!({
            "ACT_JUDGE_VERSION": ACT_JUDGE_VERSION,
            "LINES": jval(&lines_jsval()),
            "lineKeys": LINES_ORDER,
            "lineCount": LINES_ORDER.len(),
            "ACT_STAGE_HOT_MIN_ATH_VS_PCT": ACT_STAGE_HOT_MIN_ATH_VS_PCT,
        })),
        "act.routeBatch" => op_act_route_batch(input),
        "fr.constants" => Ok(json!({
            "CHEAT_FACTOR_VERSION": CHEAT_FACTOR_VERSION,
            "ACT_FRONT_FACTOR_VERSION": ACT_FRONT_FACTOR_VERSION,
            "BUY_POINT_FACTOR_VERSION": BUY_POINT_FACTOR_VERSION,
            "models": {
                "cheat": factor_model(CHEAT_FACTOR_VERSION),
                "act": factor_model(ACT_FRONT_FACTOR_VERSION),
                "buyPoint": factor_model(BUY_POINT_FACTOR_VERSION),
                "bogus": factor_model("X"),
            },
            "exportKeys": [
                "CHEAT_FACTOR_VERSION", "ACT_FRONT_FACTOR_VERSION", "BUY_POINT_FACTOR_VERSION",
                "factorModel", "buildFactorObservation", "cheatFactorLevels", "judgeCheatFactor",
                "judgeActFrontFactorFull", "judgeActFrontFactor", "answerBuyPointQuestions"
            ],
        })),
        "mr.meta" => op_mr_meta(),
        "policy.registry" => op_policy_registry(),
        "policy.table" => op_policy_table(input),
        "policy.dormant" => op_policy_dormant(),
        "policy.probeType" => op_policy_probe_type(input)?,
        "bp.buildObservation" => op_bp_build_observation(input),
        "gl.callExport" => op_gl_call_export(input),
        "gl.decideSummary" => op_gl_decide_summary(input),
        "gl.cheatCompactProbe" => op_gl_cheat_compact_probe(input),
        "gl.decideMatrixBatch" => op_gl_decide_matrix_batch(input),
        "svc.stallRestart" => {
            let derived = opt_key(input, "derived");
            let (hit, legs, fail) = richer_analysis::sell_side::stall_restart::evaluate_stall_restart_val(
                &derived,
            );
            Ok(json!({
                "hit": hit,
                "legs": jval(&JsVal::object_from(legs)),
                "fail": fail,
            }))
        }
        "svc.cheatGateBuyPoint" | "svc.cheatActFrontPrebuilt" | "svc.cheatActFrontChain"
        | "svc.bpPrepareGateLayer" | "svc.bpEvaluateFactorBp" | "svc.cheatFactorModeDefault"
        | "svc.bpFactorModeDefault" => svc::run_service_op(op, input),
        _ => Err(JsThrowError::error(format!("factor_checks_ops: 未知 op {}", op))),
    }
}

// ── registry / orders / probes ───────────────────────────────────────

fn op_gate_registry() -> Result<Value, JsThrowError> {
    let gate_map = gate_arm_codes_val();
    let arm_codes_v: Vec<String> = arm_codes().into_iter().map(|s| s.to_string()).collect();
    let act_only: Vec<Value> = ACTIVATION_ONLY_ARM_CODES.iter().map(|s| Value::String((*s).to_string())).collect();
    let categories = categories_val();
    let cat_map = category_by_id_val();
    let hashes = json!({
        "registrySha": sha256_hex(gate_map.js_json_stringify().as_bytes()),
        "activationOnlySha": sha256_hex(ACTIVATION_ONLY_ARM_CODES.join("\n").as_bytes()),
        "catsSha": sha256_hex(categories.js_json_stringify().as_bytes()),
        "mapSha": sha256_hex(cat_map.js_json_stringify().as_bytes()),
    });
    Ok(json!({
        "gateArmCodes": jval(&gate_map),
        "gateIds": keys_of(&gate_map),
        "armCodes": arm_codes_v,
        "activationOnly": act_only,
        "confirmGateSkip": CONFIRM_GATE_SKIP_ARM_CODES,
        "cheatClassArmCodes": [],
        "regularArmCodes": REGULAR_ARM_CODES,
        "categories": jval(&categories),
        "categoryById": jval(&cat_map),
        "counts": {
            "gateIds": GATE_ARM_CODES.len(),
            "armCodes": arm_codes_v.len(),
            "activationOnly": ACTIVATION_ONLY_ARM_CODES.len(),
            "confirmGateSkip": CONFIRM_GATE_SKIP_ARM_CODES.len(),
            "cheatClassArmCodes": 0,
            "regularArmCodes": REGULAR_ARM_CODES.len(),
            "categories": CATEGORIES.len(),
            "categoryById": CATEGORY_BY_ID.len(),
        },
        "hashes": hashes,
    }))
}

fn default_fp_snapshot() -> JsVal {
    dec(&json!({
        "ticks": [{"dt": 400}],
        "wallets": [{"maxBuyBnb": 0.2994}],
        "buyDerived": {"activity": {"nearTail10BuyN": 3, "nearTail10SellBnb": 0.2}},
        "cheatDerived": {}
    }))
}

fn op_gate_row_order_and_labels(input: &Value) -> Result<Value, JsThrowError> {
    let snap = if input.get("snapshot").is_some() {
        opt_key(input, "snapshot")
    } else {
        default_fp_snapshot()
    };
    let opts = opt_key(input, "opts");
    let res = evaluate_factor_pre_buy(&snap, &opts)?;
    let gates = match res.prop("gates") {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    let gate_ids: Vec<Value> = gates
        .iter()
        .map(|g| Value::String(g.prop("id").js_to_string()))
        .collect();
    let labels: Vec<Value> = gates
        .iter()
        .map(|g| {
            Value::String(format!(
                "{}:{}",
                g.prop("id").js_to_string(),
                g.prop("label").js_to_string()
            ))
        })
        .collect();
    let ids_join: Vec<String> = gates.iter().map(|g| g.prop("id").js_to_string()).collect();
    let labels_str: Vec<String> = gates
        .iter()
        .map(|g| {
            format!(
                "{}:{}",
                g.prop("id").js_to_string(),
                g.prop("label").js_to_string()
            )
        })
        .collect();
    let mut counts: Map<String, Value> = Map::new();
    for g in &gates {
        let cat = g.prop("category").js_to_string();
        let entry = counts.get(&cat).and_then(|v| v.as_i64()).unwrap_or(0);
        counts.insert(cat, Value::Number((entry + 1).into()));
    }
    Ok(json!({
        "gateCount": gates.len(),
        "gateIds": gate_ids,
        "rowIdsSha": sha256_hex(ids_join.join("\n").as_bytes()),
        "rowLabelsSha": sha256_hex(labels_str.join("\n").as_bytes()),
        "labels": labels,
        "categoryCounts": Value::Object(counts),
    }))
}

fn op_orders() -> Result<Value, JsThrowError> {
    let res = evaluate_factor_pre_buy(&default_fp_snapshot(), &JsVal::Undefined)?;
    let gates = match res.prop("gates") {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    let gate_row_order: Vec<Value> = gates
        .iter()
        .map(|g| Value::String(g.prop("id").js_to_string()))
        .collect();
    Ok(json!({
        "registryOrder": keys_of(&gate_arm_codes_val()),
        "onlyHitsOrder": ONLY_HITS_ORDER,
        "gateRowOrder": gate_row_order,
        "confirmGateSkip": CONFIRM_GATE_SKIP_ARM_CODES,
        "activationOnly": ACTIVATION_ONLY_ARM_CODES,
        "registryCount": GATE_ARM_CODES.len(),
        "onlyHitsCount": ONLY_HITS_ORDER.len(),
        "gateRowCount": gates.len(),
    }))
}

fn fp_const_value(name: &str) -> Option<Value> {
    Some(match name {
        "FACTOR_PREBUY_VERSION" => Value::String(FACTOR_PREBUY_VERSION.to_string()),
        "CHEAT_CLASS_ARM_CODES" => json!([]),
        "BURST_CONTEXT_PRESEG_MIN_BNB" => jnum_v(BURST_CONTEXT_PRESEG_MIN_BNB),
        "BURST_CONTEXT_PRESEG_MIN_TICKS" => jnum_v(BURST_CONTEXT_PRESEG_MIN_TICKS),
        "FAM_HOLDING_SOLD_RATIO" => jnum_v(FAM_HOLDING_SOLD_RATIO),
        "FAM_THIN_TOTAL_BUY_BNB" => jnum_v(FAM_THIN_TOTAL_BUY_BNB),
        "FAM_DUMPING_CHG30_PCT" => jnum_v(FAM_DUMPING_CHG30_PCT),
        "FAM_THIN_FOLLOW_EXEMPT_MIN_BNB" => jnum_v(FAM_THIN_FOLLOW_EXEMPT_MIN_BNB),
        "FAM_THIN_FOLLOW_EXEMPT_MAX_BNB" => jnum_v(FAM_THIN_FOLLOW_EXEMPT_MAX_BNB),
        "CRASHFORM_VS_ATH_MAX" => jnum_v(CRASHFORM_VS_ATH_MAX),
        "CRASHFORM_CHG30_MAX" => jnum_v(CRASHFORM_CHG30_MAX),
        "CRASHFORM_NEAR_DN5_MAX" => jnum_v(CRASHFORM_NEAR_DN5_MAX),
        "CRASHFORM_MIN_GAP_MAX" => jnum_v(CRASHFORM_MIN_GAP_MAX),
        "CRASHFORM_CHG5_MAX" => jnum_v(CRASHFORM_CHG5_MAX),
        "CRASHFORM_TAIL_BUY_N_MAX" => jnum_v(CRASHFORM_TAIL_BUY_N_MAX),
        "MD_MIN_SELL_BNB" => jnum_v(MD_MIN_SELL_BNB),
        "MD_MIN_DROP_PCT" => jnum_v(MD_MIN_DROP_PCT),
        "MD_MIN_SELLERS" => jnum_v(MD_MIN_SELLERS),
        "MD_MAX_FOLLOW_RATIO" => jnum_v(MD_MAX_FOLLOW_RATIO),
        "MD_WHALE_MIN_SELL_BNB" => jnum_v(MD_WHALE_MIN_SELL_BNB),
        "MD_WHALE_MIN_TOP_SELLER_PCT" => jnum_v(MD_WHALE_MIN_TOP_SELLER_PCT),
        "MD_ANCHOR_MAX_SEC" => jnum_v(MD_ANCHOR_MAX_SEC),
        "MD_ANCHOR_MAX_BUY_RATIO" => jnum_v(MD_ANCHOR_MAX_BUY_RATIO),
        "MD_TOTAL_VOLUME_EXEMPT_BNB" => jnum_v(MD_TOTAL_VOLUME_EXEMPT_BNB),
        "CRASH_CHG5_DEEP" => jnum_v(CRASH_CHG5_DEEP),
        "CRASH_CHG_SAME_DEPTH_GAP" => jnum_v(CRASH_CHG_SAME_DEPTH_GAP),
        "SWING_NEAR_SEC" => jnum_v(SWING_NEAR_SEC),
        "SWING_VS_HIGH_PCT" => jnum_v(SWING_VS_HIGH_PCT),
        "SWING_RISE_MIN_SEC" => jnum_v(SWING_RISE_MIN_SEC),
        "SWING_RISE_MIN_PCT" => jnum_v(SWING_RISE_MIN_PCT),
        "DIP_WAVE_PCT" => jnum_v(DIP_WAVE_PCT),
        "DIP_UNRECOVERED_PCT" => jnum_v(DIP_UNRECOVERED_PCT),
        "DIP_MAX_SEC_AGO" => jnum_v(DIP_MAX_SEC_AGO),
        "DIP5_MIN_PCT" => jnum_v(DIP5_MIN_PCT),
        "ARM_A_TAIL_SELL_BNB" => jnum_v(ARM_A_TAIL_SELL_BNB),
        "ARM_A_DUST_BUY_BNB" => jnum_v(ARM_A_DUST_BUY_BNB),
        "ARM_A_MIN_BUY_N" => jnum_v(ARM_A_MIN_BUY_N),
        "ARM_A_BIG_SINGLE" => jnum_v(ARM_A_BIG_SINGLE),
        "ARM_A_NEAR_BUY_BNB" => jnum_v(ARM_A_NEAR_BUY_BNB),
        "FACTOR_GATE_CATEGORIES" => jval(&categories_val()),
        "FACTOR_GATE_CATEGORY_BY_ID" => jval(&category_by_id_val()),
        _ => return None,
    })
}

fn op_probe_exports(input: &Value) -> Result<Value, JsThrowError> {
    let fns_in = input.get("functions").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let consts_in = input.get("constants").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let gate_ids_in = input.get("gateIds").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut functions: Map<String, Value> = Map::new();
    for f in fns_in {
        let name = f.as_str().unwrap_or("").to_string();
        let exists = matches!(
            name.as_str(),
            "judgeMaliciousDump" | "judgeCrashNumeric" | "judgeCrashForm" | "burstContextBackgroundCold"
        );
        functions.insert(
            name,
            Value::String(if exists { "function".to_string() } else { "undefined".to_string() }),
        );
    }
    let mut constants: Map<String, Value> = Map::new();
    for c in consts_in {
        let name = c.as_str().unwrap_or("").to_string();
        let v = fp_const_value(&name).unwrap_or_else(|| json!({"$absent": true}));
        constants.insert(name, v);
    }
    let mut gate_ids_present: Map<String, Value> = Map::new();
    for g in gate_ids_in {
        let id = g.as_str().unwrap_or("").to_string();
        let present = gate_codes(&id).is_some();
        gate_ids_present.insert(id, Value::Bool(present));
    }
    let export_keys: Vec<Value> = FP_EXPORT_KEYS.iter().map(|s| Value::String((*s).to_string())).collect();
    Ok(json!({
        "exportKeys": export_keys,
        "exportCount": FP_EXPORT_KEYS.len(),
        "functions": Value::Object(functions),
        "constants": Value::Object(constants),
        "gateIdsPresent": Value::Object(gate_ids_present),
    }))
}

// ── fp callExport ────────────────────────────────────────────────────

fn op_fp_call_export(input: &Value) -> Result<Value, JsThrowError> {
    let fname = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
    let args = args_val(input);
    let a0 = arg(&args, 0);
    let a1 = arg(&args, 1);
    let a2 = arg(&args, 2);
    let a3 = arg(&args, 3);
    let a4 = arg(&args, 4);
    let out: JsVal = match fname {
        "judgeFamousDanger" => judge_famous_danger(&a0)?,
        "priorBuyersStats" => prior_buyers_stats(&a0),
        "armPriorBuyersGone" => arm_prior_buyers_gone(&a0),
        "holderShrinkStats" => holder_shrink_stats(&a0),
        "armHighHoldHolderShrink" => arm_high_hold_holder_shrink(&a0),
        "armDustPaddedCrowd" => arm_dust_padded_crowd(&a0, &a1),
        "armMmBigBuyerDumping" => arm_mm_big_buyer_dumping(&a0),
        "armTinyBuyCrowd" => arm_tiny_buy_crowd(&a0),
        "lastMinBuyStatsAll" => last_min_buy_stats_all(&a0),
        "burstContextBackgroundCold" => JsVal::Bool(burst_context_background_cold(&a0)?),
        "isMmPurePairExempt" => JsVal::Bool(crate::support::factor_checks_ops::is_mm_pure_pair_exempt_val(&a0)),
        "isMmPurePairSoloSellExempt" => JsVal::Bool(crate::support::factor_checks_ops::is_mm_pure_pair_solo_sell_exempt_val(&a0)),
        "judgeMaliciousDump" => judge_malicious_dump(&a0),
        "judgeCrashNumeric" => judge_crash_numeric(&a0),
        "judgeCrashForm" => judge_crash_form(&a0),
        "factorGateCategory" => factor_gate_category_val(&a0),
        "filterArmsByClass" => filter_arms_by_class(&a0, &a1, &a2, &a3, &a4),
        "gateActivated" => JsVal::Bool(gate_activated(
            &match &a0 {
                JsVal::String(s) => s.clone(),
                other => other.js_to_string(),
            },
            &a1,
            &a2,
            &a3,
            &a4,
        )),
        "buildFactorGates" => build_factor_gates_val(&a0),
        "stripConfirmGateSkipArms" => match strip_confirm_gate_skip_arms(&a0) {
            Some(v) => v,
            None => a0.clone(),
        },
        _ => return Err(JsThrowError::error(format!("fp.callExport: 非函数导出 {}", fname))),
    };
    Ok(jval(&out))
}

pub fn is_mm_pure_pair_exempt_val(v: &JsVal) -> bool {
    is_mm_pure_pair_exempt(v)
}
pub fn is_mm_pure_pair_solo_sell_exempt_val(v: &JsVal) -> bool {
    is_mm_pure_pair_solo_sell_exempt(v)
}

// ── evaluate ops ─────────────────────────────────────────────────────

fn eval_args(input: &Value) -> Vec<JsVal> {
    if let Some(a) = input.get("args").and_then(|v| v.as_array()) {
        return a.iter().map(dec).collect();
    }
    if input.get("opts").is_some() {
        return vec![opt_key(input, "snapshot"), opt_key(input, "opts")];
    }
    vec![opt_key(input, "snapshot")]
}

fn op_evaluate_full(input: &Value) -> Result<Value, JsThrowError> {
    let args = eval_args(input);
    let res = evaluate_factor_pre_buy(&arg(&args, 0), &arg(&args, 1))?;
    Ok(jval(&res))
}

fn op_evaluate_summary(input: &Value) -> Result<Value, JsThrowError> {
    let args = eval_args(input);
    let res = evaluate_factor_pre_buy(&arg(&args, 0), &arg(&args, 1))?;
    let include_gate_ids = matches!(input.get("includeGateIds"), Some(Value::Bool(true)));
    let include_rows = matches!(input.get("includeRows"), Some(Value::Bool(true)));
    let invariants = matches!(input.get("invariants"), Some(Value::Bool(true)));
    let gates = match res.prop("gates") {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    let mut out = Map::new();
    out.insert("pass".into(), jval(&res.prop("pass")));
    out.insert("reason".into(), jval(&res.prop("reason")));
    out.insert("version".into(), jval(&res.prop("version")));
    out.insert("arms".into(), jval(&res.prop("arms")));
    out.insert("rawHits".into(), jval(&res.prop("rawHits")));
    out.insert("famous".into(), jval(&res.prop("famous")));
    out.insert("trace".into(), jval(&res.prop("trace")));
    out.insert("gateCount".into(), json!(gates.len()));
    let has_arm_class = res.has_own("armClass");
    out.insert("hasArmClass".into(), Value::Bool(has_arm_class));
    out.insert(
        "armClass".into(),
        if has_arm_class { jval(&res.prop("armClass")) } else { Value::Null },
    );
    if include_gate_ids {
        out.insert(
            "gateIds".into(),
            json!(gates.iter().map(|g| g.prop("id").js_to_string()).collect::<Vec<_>>()),
        );
    }
    // Harness builds opts with `gateId: hasOwn(inp,'gateId') ? inp.gateId : undefined`
    // and only skips the row lookup when the value is strictly `null`.
    let gate_id_opt: Option<JsVal> = match input.get("gateId") {
        None => Some(JsVal::Undefined),
        Some(Value::Null) => None,
        Some(v) => Some(dec(v)),
    };
    if let Some(gate_id) = gate_id_opt {
        let gid = gate_id.js_to_string();
        let by_code = input.get("byCode").map(dec);
        let mut row = gates
            .iter()
            .find(|g| {
                matches!(gate_id, JsVal::Undefined) == false
                    && g.prop("id").js_to_string() == gid
            })
            .cloned();
        if row.is_none() {
            if let Some(bc) = by_code {
                if !matches!(bc, JsVal::Undefined | JsVal::Null) {
                    row = gates.iter().find(|g| g.prop("code") == bc).cloned();
                }
            }
        }
        out.insert("row".into(), row.map(|r| jval(&r)).unwrap_or(Value::Null));
    }
    if include_rows {
        out.insert("rows".into(), jval(&JsVal::array(gates.clone())));
    }
    if invariants {
        let pass = matches!(res.prop("pass"), JsVal::Bool(true));
        let any_blocked = gates.iter().any(|g| matches!(g.prop("blocked"), JsVal::Bool(true)));
        let blocked_hit_act = gates.iter().all(|g| {
            !matches!(g.prop("blocked"), JsVal::Bool(true))
                || (matches!(g.prop("hit"), JsVal::Bool(true))
                    && matches!(g.prop("activated"), JsVal::Bool(true)))
        });
        let reason = res.prop("reason");
        let arms = res.prop("arms");
        let reason_in_arms = match (&reason, &arms) {
            (JsVal::Null, _) => true,
            (r, JsVal::Array(a)) => a.iter().any(|x| x == r),
            _ => false,
        };
        let pass_no_reason = !pass || matches!(reason, JsVal::Null);
        let reject_has_reason = pass || !matches!(reason, JsVal::Null);
        let reject_has_blocked = pass || any_blocked;
        let shape_ok = gates.iter().all(|g| {
            matches!(g.prop("source"), JsVal::String(ref s) if s == "gate")
                && matches!(g.prop("group"), JsVal::String(ref s) if s == "fp")
                && matches!(g.prop("activated"), JsVal::Bool(_))
                && matches!(g.prop("blocked"), JsVal::Bool(_))
                && matches!(g.prop("hit"), JsVal::Bool(_) | JsVal::Null)
        });
        out.insert(
            "invariants".into(),
            json!({
                "passEqNoBlocked": pass == !any_blocked,
                "blockedHitActivated": blocked_hit_act,
                "reasonInArms": reason_in_arms,
                "passNoReason": pass_no_reason,
                "rejectHasReason": reject_has_reason,
                "rejectHasBlocked": reject_has_blocked,
                "shapeOk": shape_ok,
            }),
        );
    }
    Ok(Value::Object(out))
}

fn op_evaluate_batch(input: &Value) -> Result<Value, JsThrowError> {
    let allow_throws = matches!(input.get("allowThrows"), Some(Value::Bool(true)));
    let cases = input.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut projections: Vec<Value> = Vec::new();
    let mut all_inv = true;
    let mut throw_count = 0usize;
    for c in cases {
        let args: Vec<JsVal> = c
            .get("args")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(dec).collect())
            .unwrap_or_default();
        match evaluate_factor_pre_buy(&arg(&args, 0), &arg(&args, 1)) {
            Err(e) => {
                let err = e.to_fixture();
                projections.push(json!({"threw": true, "error": err, "invariantOk": false}));
                if !allow_throws {
                    all_inv = false;
                }
                throw_count += 1;
            }
            Ok(r) => {
                let gates = match r.prop("gates") {
                    JsVal::Array(a) => a.as_ref().clone(),
                    _ => Vec::new(),
                };
                let pass = matches!(r.prop("pass"), JsVal::Bool(true));
                let any_blocked = gates.iter().any(|g| matches!(g.prop("blocked"), JsVal::Bool(true)));
                let blocked_hit_act = gates.iter().all(|g| {
                    !matches!(g.prop("blocked"), JsVal::Bool(true))
                        || (matches!(g.prop("hit"), JsVal::Bool(true))
                            && matches!(g.prop("activated"), JsVal::Bool(true)))
                });
                let reason = r.prop("reason");
                let arms = r.prop("arms");
                let reason_in_arms = match (&reason, &arms) {
                    (JsVal::Null, _) => true,
                    (rv, JsVal::Array(a)) => a.iter().any(|x| x == rv),
                    _ => false,
                };
                let shape_ok = gates.iter().all(|g| {
                    matches!(g.prop("source"), JsVal::String(ref s) if s == "gate")
                        && matches!(g.prop("group"), JsVal::String(ref s) if s == "fp")
                        && matches!(g.prop("activated"), JsVal::Bool(_))
                        && matches!(g.prop("blocked"), JsVal::Bool(_))
                        && matches!(g.prop("hit"), JsVal::Bool(_) | JsVal::Null)
                });
                let inv = pass == !any_blocked
                    && blocked_hit_act
                    && reason_in_arms
                    && (!pass || matches!(reason, JsVal::Null))
                    && (pass || !matches!(reason, JsVal::Null))
                    && (pass || any_blocked)
                    && shape_ok;
                if !inv {
                    all_inv = false;
                }
                projections.push(json!({
                    "pass": jval(&r.prop("pass")),
                    "reason": jval(&r.prop("reason")),
                    "version": jval(&r.prop("version")),
                    "arms": jval(&arms),
                    "rawHits": jval(&r.prop("rawHits")),
                    "famousBranch": jval(&r.prop("famous").prop("branch")),
                    "traceFam": jval(&r.prop("trace").prop("fam")),
                    "gateCount": gates.len(),
                    "gatesDigest": digest_jsval(&JsVal::array(gates)),
                    "invariantOk": inv,
                }));
            }
        }
    }
    let digest_all = sha256_hex(
        projections
            .iter()
            .map(canonical_json)
            .collect::<Vec<_>>()
            .join("\n")
            .as_bytes(),
    );
    Ok(json!({
        "count": projections.len(),
        "projections": projections,
        "throwCount": throw_count,
        "allInvariantsOk": all_inv,
        "digestAll": digest_all,
    }))
}

fn op_strip_confirm(input: &Value) -> Result<Value, JsThrowError> {
    let policy = opt_key(input, "policy");
    let before: Option<Vec<Value>> = match policy.prop("factorCheckArmActivate") {
        JsVal::Array(a) => Some(a.iter().map(|x| jval(x)).collect()),
        _ => None,
    };
    let stripped = strip_confirm_gate_skip_arms(&policy);
    let result = match &stripped {
        Some(v) => v.clone(),
        None => policy.clone(),
    };
    let same_ref = stripped.is_none();
    let after: Option<Vec<Value>> = match policy.prop("factorCheckArmActivate") {
        JsVal::Array(a) => Some(a.iter().map(|x| jval(x)).collect()),
        _ => None,
    };
    let original_unchanged = before.is_none() || before == after;
    let after_count = match result.prop("factorCheckArmActivate") {
        JsVal::Array(a) => Some(a.len()),
        _ => None,
    };
    Ok(json!({
        "result": jval(&result),
        "sameRef": same_ref,
        "originalUnchanged": original_unchanged,
        "beforeCount": before.map(|b| b.len()),
        "afterCount": after_count,
    }))
}

fn op_prune_matrix(input: &Value) -> Result<Value, JsThrowError> {
    let clean = || {
        dec(&json!({"ticks": [], "buyDerived": {}, "cheatDerived": {}, "meta": {}}))
    };
    let tiny = dec(&json!({"buyCount60s": 13, "tinyBuySharePct60s": 84.62}));
    let rise = dec(&json!({"riseLegSec": 4.2, "riseLegStartVsFirstPct": 46.82}));
    let giant = dec(&json!({"maxBlockBigMcap": 3.2}));
    // JS GIANT = { maxBlockBuyBnb: 3.2 }
    let _ = giant;
    let giant = dec(&json!({"maxBlockBuyBnb": 3.2}));
    let mut fixtures = vec![tiny.clone(), rise.clone(), giant.clone()];
    let merged = {
        let mut es = Vec::new();
        spread_js_obj(&mut es, &tiny);
        spread_js_obj(&mut es, &rise);
        spread_js_obj(&mut es, &giant);
        JsVal::object_from(es)
    };
    fixtures.push(merged);
    fixtures.push(JsVal::object());
    let policies: Vec<(String, JsVal)> = match input.get("policies") {
        Some(Value::Array(a)) => a
            .iter()
            .map(|p| {
                (
                    p.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    p.get("policy").map(dec).unwrap_or_else(JsVal::object),
                )
            })
            .collect(),
        _ => richer_strategy::strategy::point_type::point_types()
            .iter()
            .map(|t| (t.id.clone(), t.policy.clone()))
            .collect(),
    };
    let mut rows: Vec<Value> = Vec::new();
    let mut all_ok = true;
    for (id, policy) in &policies {
        let eo = engine_fp_opts(policy);
        for (fi, tf) in fixtures.iter().enumerate() {
            let mut full_opts = eo.clone();
            append_prop(&mut full_opts, "trendFactors", tf.clone());
            let full_r = evaluate_factor_pre_buy(&clean(), &full_opts)?;
            let mut prune_opts = full_opts.clone();
            append_prop(&mut prune_opts, "pruneInactiveArms", JsVal::Bool(true));
            let prune_r = evaluate_factor_pre_buy(&clean(), &prune_opts)?;
            let full_gates = array_of(&full_r.prop("gates"));
            let prune_gates = array_of(&prune_r.prop("gates"));
            let full_blocked: Vec<String> = full_gates
                .iter()
                .filter(|g| matches!(g.prop("blocked"), JsVal::Bool(true)))
                .map(|g| g.prop("id").js_to_string())
                .collect();
            let prune_blocked: Vec<String> = prune_gates
                .iter()
                .filter(|g| matches!(g.prop("blocked"), JsVal::Bool(true)))
                .map(|g| g.prop("id").js_to_string())
                .collect();
            let ok = prune_r.prop("pass") == full_r.prop("pass")
                && prune_r.prop("reason") == full_r.prop("reason")
                && jval(&prune_r.prop("arms")) == jval(&full_r.prop("arms"))
                && full_blocked == prune_blocked
                && prune_gates
                    .iter()
                    .all(|g| matches!(g.prop("activated"), JsVal::Bool(true)))
                && prune_gates.len() <= full_gates.len();
            if !ok {
                all_ok = false;
            }
            rows.push(json!({
                "id": id,
                "fixtureIndex": fi,
                "full": {
                    "pass": jval(&full_r.prop("pass")),
                    "reason": jval(&full_r.prop("reason")),
                    "arms": jval(&full_r.prop("arms")),
                    "rawHits": jval(&full_r.prop("rawHits")),
                    "gateCount": full_gates.len(),
                    "blockedGateIds": full_blocked,
                },
                "pruned": {
                    "pass": jval(&prune_r.prop("pass")),
                    "reason": jval(&prune_r.prop("reason")),
                    "arms": jval(&prune_r.prop("arms")),
                    "rawHits": jval(&prune_r.prop("rawHits")),
                    "gateIds": prune_gates.iter().map(|g| g.prop("id").js_to_string()).collect::<Vec<_>>(),
                    "gateCount": prune_gates.len(),
                    "blockedGateIds": prune_blocked,
                },
                "invariantOk": ok,
            }));
        }
    }
    Ok(json!({"rows": rows, "allInvariantOk": all_ok}))
}

fn array_of(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    }
}

fn append_prop(obj: &mut JsVal, key: &str, val: JsVal) {
    let mut entries = obj.own_entries();
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
    *obj = JsVal::object_from(entries);
}

fn engine_fp_opts(policy: &JsVal) -> JsVal {
    let act = resolve_gate_activation(policy);
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    if act.fp == "cheatOnly" {
        entries.push(("armClass".into(), JsVal::str("cheat")));
    }
    if act.fp != "skip" && !act.fp_exempt.is_empty() {
        entries.push(("armExempt".into(), JsVal::array(act.fp_exempt.clone())));
    }
    if act.fp == "skip" && !act.fp_active_arms.is_empty() {
        entries.push(("armAllow".into(), JsVal::array(act.fp_active_arms.clone())));
    }
    if act.fp != "skip" && !act.fp_active_arms.is_empty() {
        entries.push(("armAdd".into(), JsVal::array(act.fp_active_arms.clone())));
    }
    JsVal::object_from(entries)
}

fn engine_fp_opts_value(policy: &JsVal) -> Value {
    jval(&engine_fp_opts(policy))
}

// ── js.numProbe ──────────────────────────────────────────────────────

fn op_js_num_probe(input: &Value) -> Result<Value, JsThrowError> {
    let kind = input.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let val = input.get("value").map(dec).unwrap_or(JsVal::Undefined);
    let f = val.js_to_number();
    let digits = input.get("digits").and_then(|v| v.as_f64()).unwrap_or(0.0) as u32;
    let a = input.get("a").map(dec).unwrap_or(JsVal::Undefined).js_to_number();
    let b = input.get("b").map(dec).unwrap_or(JsVal::Undefined).js_to_number();
    match kind {
        "toFixed" => Ok(Value::String(
            jsnum::to_fixed(f, Some(&jsnum::JsValue::Number(digits as f64)))
                .unwrap_or_else(|_| "RangeError".to_string()),
        )),
        "numberToString" => Ok(Value::String(jsnum::number_to_string(f))),
        "numberToFixedRoundTrip" => Ok(jnum_v(
            jsnum::to_fixed_to_f64(f, Some(&jsnum::JsValue::Number(digits as f64)))
                .unwrap_or(f64::NAN),
        )),
        "ratioToFixed" => Ok(Value::String(
            jsnum::to_fixed((a / b) * 100.0, Some(&jsnum::JsValue::Number(digits as f64)))
                .unwrap_or_else(|_| "RangeError".to_string()),
        )),
        "parseFloatRatio" => {
            let s = jsnum::to_fixed((a / b) * 100.0, Some(&jsnum::JsValue::Number(digits as f64)))
                .unwrap_or_else(|_| "NaN".to_string());
            Ok(jnum_v(jsnum::parse_float(&s)))
        }
        "parseFloatToFixed" => {
            let s = jsnum::to_fixed(f, Some(&jsnum::JsValue::Number(digits as f64)))
                .unwrap_or_else(|_| "NaN".to_string());
            Ok(jnum_v(jsnum::parse_float(&s)))
        }
        "divide" => Ok(jnum_v(a / b)),
        _ => Err(JsThrowError::error(format!("js.numProbe 未知 kind {}", kind))),
    }
}

// ── js.callExport ────────────────────────────────────────────────────

fn op_js_call_export(input: &Value) -> Result<Value, JsThrowError> {
    let module = input.get("module").and_then(|v| v.as_str()).unwrap_or("");
    let fname = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
    let args = args_val(input);
    let out: JsVal = match (module, fname) {
        ("aj", "judgeActLevel") => {
            judge_act_level_checked(&arg(&args, 0), &arg(&args, 1))?
        }
        ("aj", "judgeStallBurstWave") => {
            let r = judge_stall_burst_wave_checked(&arg(&args, 0), &arg(&args, 1))?;
            JsVal::str(r)
        }
        ("as", "isColdStage") => {
            let v = arg(&args, 0);
            let hit = matches!(&v, JsVal::Number(n) if n.is_finite() && *n < ACT_STAGE_HOT_MIN_ATH_VS_PCT);
            JsVal::Bool(hit)
        }
        ("fr", "answerBuyPointQuestions") => answer_buy_point_questions(&arg(&args, 0)),
        ("fr", "buildFactorObservation") => build_factor_observation(&arg(&args, 0), &arg(&args, 1)),
        ("fr", "cheatFactorLevels") => cheat_factor_levels(&arg(&args, 0)),
        ("fr", "judgeCheatFactor") => {
            let s = if args.is_empty() { JsVal::Null } else { arg(&args, 0) };
            judge_cheat_factor(&s, &arg(&args, 1))?
        }
        ("fr", "judgeActFrontFactor") => judge_act_front_factor(&arg(&args, 0)),
        ("fr", "judgeActFrontFactorFull") => judge_act_front_factor_full(&arg(&args, 0)),
        ("gl", "buildGateLayerRows") => {
            build_gate_layer_rows(&arg(&args, 0)).map_err(|e| e)?
        }
        ("gl", "buildGateLayerSection") => build_gate_layer_section(&arg(&args, 0)),
        ("gl", "cheatGateInfo") => cheat_gate_info(&arg(&args, 0)),
        ("gl", "decideGateLayer") => decide_gate_layer(&arg(&args, 0)).map_err(|e| e)?,
        ("gl", "fpEffectivePass") => JsVal::Bool(fp_effective_pass_input(&arg(&args, 0))),
        ("gl", "gateLayerBpPlan") => gate_layer_bp_plan(&arg(&args, 0)),
        ("gl", "gateUsage") => gate_usage_val(&arg(&args, 0)),
        ("gl", "resolveGateActivation") => resolve_activation_val(&arg(&args, 0)),
        ("gl", "stuffingEqWallets") => stuffing_eq_wallets(&arg(&args, 0)),
        ("gl", "summarizeGateLayer") => summarize_gate_layer(&arg(&args, 0), &arg(&args, 1)),
        ("mr", "assertModuleKey") => {
            let name_v = arg(&args, 0);
            let key_v = arg(&args, 1);
            match &name_v {
                JsVal::String(name) => {
                    mr::assert_module_key(name, &key_v).map_err(JsThrowError::error)?
                }
                other => {
                    let json_name = other.js_json_stringify();
                    return Err(JsThrowError::error(format!(
                        "策略包 modules 携带未知模块名 {}（可用：{}）",
                        json_name,
                        mr::MODULE_NAMES.join("/")
                    )));
                }
            }
            assert!(matches!(key_v, JsVal::String(_)));
            JsVal::Bool(true)
        }
        ("mr", "resolveModules") => {
            let modules_v = arg(&args, 0);
            let map = mr::resolve_modules(&modules_v, &mr::ModuleVersionProvider::baseline())
                .map_err(JsThrowError::error)?;
            map.to_js_val()
        }
        _ => {
            return Err(JsThrowError::error(format!(
                "js.callExport: {} {} 未实现",
                module, fname
            )))
        }
    };
    Ok(jval(&out))
}

// ── route batch / module registry meta ───────────────────────────────

fn op_act_route_batch(input: &Value) -> Result<Value, JsThrowError> {
    let cases = input.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut results: Vec<String> = Vec::new();
    let mut unique: Vec<String> = Vec::new();
    for c in cases {
        let args: Vec<JsVal> = c
            .get("args")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(dec).collect())
            .unwrap_or_default();
        let r = act_front_route(
            &arg(&args, 0),
            &arg(&args, 1),
            &arg(&args, 2),
            &arg(&args, 3),
            &arg(&args, 4),
        );
        if !unique.iter().any(|x| x == r) {
            unique.push(r.to_string());
        }
        results.push(r.to_string());
    }
    unique.sort();
    Ok(json!({"results": results, "uniquePaths": unique, "count": results.len()}))
}

fn op_mr_meta() -> Result<Value, JsThrowError> {
    let keys = vec![
        JsVal::str("v2"),
        JsVal::str("v1"),
        JsVal::str("V2"),
        JsVal::str(""),
        JsVal::Null,
        JsVal::Undefined,
        JsVal::Number(2.0),
        JsVal::array(vec![JsVal::str("v2")]),
    ];
    let results: Vec<Value> = keys
        .iter()
        .map(|k| Value::Bool(matches!(k, JsVal::String(s) if mr::is_factor_generation(s))))
        .collect();
    Ok(json!({
        "MODULE_NAMES": mr::MODULE_NAMES,
        "FACTOR_GENERATION_KEY": mr::FACTOR_GENERATION_KEY,
        "exportKeys": [
            "assertModuleKey", "resolveModules", "listModuleVersions", "MODULE_NAMES",
            "FACTOR_GENERATION_KEY", "isFactorGeneration"
        ],
        "listModuleVersions": jval(&mr::list_module_versions().to_js_val()),
        "isFactorGenerationKeys": keys.iter().map(jval).collect::<Vec<_>>(),
        "isFactorGenerationResults": results,
    }))
}

// ── policy ops ───────────────────────────────────────────────────────

fn op_policy_registry() -> Result<Value, JsThrowError> {
    let mut out = Vec::new();
    for t in richer_strategy::strategy::point_type::point_types() {
        let active = t.active;
        out.push(json!({
            "id": t.id,
            "active": active,
            "label": t.label,
            "condition": match &t.condition { Some(c) => Value::String(c.clone()), None => Value::Null },
            "policy": jval(&t.policy),
        }));
    }
    Ok(Value::Array(out))
}

fn policy_table_rows(policies: &[(String, Value, JsVal)]) -> Value {
    let mut rows = Vec::new();
    for (id, active_v, policy) in policies {
        let act = resolve_gate_activation(policy);
        let usage = richer_strategy::gate_usage(&act);
        let eo = engine_fp_opts(policy);
        let arm_class = eo.prop("armClass");
        let arm_exempt = eo.prop("armExempt");
        let arm_allow = eo.prop("armAllow");
        let arm_add = eo.prop("armAdd");
        let mut activated_ids: Vec<String> = Vec::new();
        for (gid, _) in GATE_ARM_CODES.iter() {
            if gate_activated(gid, &arm_class, &arm_exempt, &arm_allow, &arm_add) {
                activated_ids.push((*gid).to_string());
            }
        }
        rows.push(json!({
            "id": id,
            "active": active_v,
            "policy": jval(policy),
            "activation": jval(&act.to_js_val()),
            "usage": jval(&usage.to_js_val()),
            "engineFpOpts": engine_fp_opts_value(policy),
            "activatedGateIds": activated_ids,
            "activatedGateCount": activated_ids.len(),
        }));
    }
    Value::Array(rows)
}

fn op_policy_table(input: &Value) -> Result<Value, JsThrowError> {
    let entries: Vec<(String, Value, JsVal)> = match input.get("policies") {
        Some(Value::Array(a)) => a
            .iter()
            .map(|p| {
                (
                    p.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    p.get("active").cloned().unwrap_or(Value::Null),
                    p.get("policy").map(dec).unwrap_or_else(JsVal::object),
                )
            })
            .collect(),
        _ => richer_strategy::strategy::point_type::point_types()
            .iter()
            .map(|t| {
                let active = t.active;
                (t.id.clone(), Value::Bool(active), t.policy.clone())
            })
            .collect(),
    };
    Ok(policy_table_rows(&entries))
}

fn op_policy_dormant() -> Result<Value, JsThrowError> {
    let types = richer_strategy::strategy::point_type::point_types();
    let mut activated_by_any: Vec<&str> = Vec::new();
    let mut activated_by_active: Vec<&str> = Vec::new();
    for t in types {
        let eo = engine_fp_opts(&t.policy);
        let arm_class = eo.prop("armClass");
        let arm_exempt = eo.prop("armExempt");
        let arm_allow = eo.prop("armAllow");
        let arm_add = eo.prop("armAdd");
        let active = t.active;
        for (gid, _) in GATE_ARM_CODES.iter() {
            if gate_activated(gid, &arm_class, &arm_exempt, &arm_allow, &arm_add) {
                if !activated_by_any.iter().any(|x| x == gid) {
                    activated_by_any.push(gid);
                }
                if active && !activated_by_active.iter().any(|x| x == gid) {
                    activated_by_active.push(gid);
                }
            }
        }
    }
    let dormant_gate_ids: Vec<&str> = GATE_ARM_CODES
        .iter()
        .map(|(id, _)| *id)
        .filter(|id| !activated_by_any.iter().any(|x| x == id))
        .collect();
    let mut dormant_arm_codes: Vec<&str> = Vec::new();
    for id in &dormant_gate_ids {
        if let Some(codes) = gate_codes(id) {
            for c in codes {
                dormant_arm_codes.push((*c).to_string().leak());
            }
        }
    }
    let mut allowed: Map<String, Value> = Map::new();
    for id in &dormant_gate_ids {
        let codes = match gate_codes(id) {
            Some(c) => JsVal::array(c.iter().map(|s| JsVal::str(*s)).collect()),
            None => JsVal::array(Vec::new()),
        };
        allowed.insert(
            (*id).to_string(),
            Value::Bool(gate_activated(id, &JsVal::Null, &JsVal::Null, &codes, &JsVal::Null)),
        );
    }
    let mut known: Vec<String> = GATE_ARM_CODES
        .iter()
        .flat_map(|(id, codes)| {
            let mut v = vec![(*id).to_string()];
            v.extend(codes.iter().map(|c| (*c).to_string()));
            v
        })
        .collect();
    let mut inert: Vec<String> = Vec::new();
    for t in types {
        for key in ["factorCheckArmExempt", "factorCheckArmActivate"] {
            if let JsVal::Array(items) = t.policy.prop(key) {
                for it in items.iter() {
                    let s = match it {
                        JsVal::String(s) => s.clone(),
                        other => other.js_to_string(),
                    };
                    if !known.iter().any(|x| x == &s) && !inert.iter().any(|x| x == &s) {
                        inert.push(s);
                    }
                }
            }
        }
    }
    let _ = &mut known;
    Ok(json!({
        "dormantGateIds": dormant_gate_ids,
        "dormantArmCodes": dormant_arm_codes,
        "dormantCount": dormant_gate_ids.len(),
        "activatedByAnyCount": activated_by_any.len(),
        "activatedByActiveCount": activated_by_active.len(),
        "allowedUnderAllow": Value::Object(allowed),
        "inertPolicyNames": inert,
    }))
}

fn fp_summary_value(res: &JsVal, include_gate_ids: bool) -> Value {
    let gates = array_of(&res.prop("gates"));
    let has_arm_class = res.has_own("armClass");
    let mut out = json!({
        "pass": jval(&res.prop("pass")),
        "reason": jval(&res.prop("reason")),
        "version": jval(&res.prop("version")),
        "arms": jval(&res.prop("arms")),
        "rawHits": jval(&res.prop("rawHits")),
        "famous": jval(&res.prop("famous")),
        "trace": jval(&res.prop("trace")),
        "gateCount": gates.len(),
        "hasArmClass": has_arm_class,
        "armClass": if has_arm_class { jval(&res.prop("armClass")) } else { Value::Null },
    });
    if include_gate_ids {
        out["gateIds"] = json!(
            gates
                .iter()
                .map(|g| g.prop("id").js_to_string())
                .collect::<Vec<_>>()
        );
    }
    out
}

fn op_policy_probe_type(input: &Value) -> Result<Result<Value, JsThrowError>, JsThrowError> {
    let type_id = input.get("typeId").and_then(|v| v.as_str()).unwrap_or("");
    let t = richer_strategy::strategy::point_type::point_types()
        .iter()
        .find(|t| t.id == type_id)
        .cloned();
    let Some(t) = t else {
        return Err(JsThrowError::error(format!("policy.probeType 找不到 {}", type_id)));
    };
    let active = match &t.active_raw {
        Some(JsVal::Bool(b)) => *b,
        _ => t.active,
    };
    let activation = resolve_gate_activation(&t.policy);
    let usage = richer_strategy::gate_usage(&activation);
    let eo = engine_fp_opts(&t.policy);
    let trend_in = opt_key(input, "trendFactors");
    let trend = if trend_in.js_truthy() { trend_in } else { JsVal::object() };
    let mut fp_opts = eo.clone();
    append_prop(&mut fp_opts, "trendFactors", trend);
    if !matches!(input.get("prune"), Some(Value::Bool(false))) {
        append_prop(&mut fp_opts, "pruneInactiveArms", JsVal::Bool(true));
    }
    let snap = opt_key(input, "snapshot");
    let fp = match evaluate_factor_pre_buy(&snap, &fp_opts) {
        Ok(v) => v,
        Err(e) => return Ok(Err(e)),
    };
    let mut out = Map::new();
    out.insert("typeId".into(), Value::String(t.id.clone()));
    out.insert("active".into(), Value::Bool(active));
    out.insert("activation".into(), jval(&activation.to_js_val()));
    out.insert("usage".into(), jval(&usage.to_js_val()));
    out.insert("engineFpOpts".into(), engine_fp_opts_value(&t.policy));
    out.insert("fp".into(), fp_summary_value(&fp, true));
    if matches!(input.get("decide"), Some(Value::Bool(true))) {
        let prep = dec(&json!({"ok": true, "token": "0xtok", "snapshot": {}, "pull": {"anchorTickCount": 12, "capped": false}, "meta": {}}));
        let af = dec(&json!({"status":"assessed","act":"mid","sbw":"none","wash":null,"path":"mid_full","version":"AF3","model":"factor@AF3","arm":"near_alive","trace":{"idlePct":12}}));
        let cheat = dec(&json!({"status":"analyzed","grade":"healthy","reasons":[],"levels":{"stallBurstWave":null},"model":"factor@CF1"}));
        let bp = dec(&json!({"status":"assessed","assessment":{"bucket":"neutral","prob":null,"rule":"gates_passed"},"anchors":{"exactEqualBlockMaxWallets":2}}));
        let mut fp_wrapped = fp.clone();
        // { status: 'assessed', ...fp } — status first, then fp keys.
        let mut es = vec![("status".to_string(), JsVal::str("assessed"))];
        spread_js_obj(&mut es, &fp_wrapped);
        fp_wrapped = JsVal::object_from(es);
        let decide_in = JsVal::object_pairs([
            ("activation", activation.to_js_val()),
            ("prep", prep),
            ("fp", fp_wrapped),
            ("af", af),
            ("cheat", cheat),
            ("bp", bp),
        ]);
        let dec_out = decide_gate_layer(&decide_in).map_err(|e| e)?;
        let s = dec_out.prop("sections");
        let statuses = vec![
            s.prop("factorCheck").prop("status"),
            s.prop("tpaGate").prop("status"),
            s.prop("actFrontGate").prop("status"),
            s.prop("cheatCheck").prop("status"),
            s.prop("buyPoint").prop("status"),
        ];
        let gate_row_ids: Vec<String> = array_of(&s.prop("factorCheck").prop("gates"))
            .iter()
            .map(|g| g.prop("id").js_to_string())
            .collect();
        out.insert(
            "decide".into(),
            json!({
                "pass": jval(&dec_out.prop("pass")),
                "primary": jval(&dec_out.prop("primary")),
                "reason": jval(&dec_out.prop("reason")),
                "statuses": statuses.iter().map(jval).collect::<Vec<_>>(),
                "faProjection": jval(&dec_out.prop("faProjection")),
                "writeBpRow": jval(&dec_out.prop("writeBpRow")),
                "t189SbwBurst": jval(&dec_out.prop("t189SbwBurst")),
                "skipCheat": jval(&dec_out.prop("skipCheat")),
                "gateRowIds": gate_row_ids,
            }),
        );
    }
    Ok(Ok(Value::Object(out)))
}

// ── bp.buildObservation ──────────────────────────────────────────────

fn op_bp_build_observation(input: &Value) -> Result<Value, JsThrowError> {
    let answers = opt_key(input, "answers");
    let anchors = if input.get("anchors").is_some() {
        Some(opt_key(input, "anchors"))
    } else {
        None
    };
    let obs = build_buy_point_observation(&answers, anchors.as_ref(), false).map_err(|e| e)?;
    Ok(jval(&obs))
}

// ── gl ops ───────────────────────────────────────────────────────────

fn op_gl_call_export(input: &Value) -> Result<Value, JsThrowError> {
    let fname = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
    let args = args_val(input);
    let out: JsVal = match fname {
        "buildGateLayerRows" => build_gate_layer_rows(&arg(&args, 0)).map_err(|e| e)?,
        "buildGateLayerSection" => build_gate_layer_section(&arg(&args, 0)),
        "cheatGateInfo" => cheat_gate_info(&arg(&args, 0)),
        "decideGateLayer" => decide_gate_layer(&arg(&args, 0)).map_err(|e| e)?,
        "fpEffectivePass" => JsVal::Bool(fp_effective_pass_input(&arg(&args, 0))),
        "gateLayerBpPlan" => gate_layer_bp_plan(&arg(&args, 0)),
        "gateUsage" => gate_usage_val(&arg(&args, 0)),
        "resolveGateActivation" => resolve_activation_val(&arg(&args, 0)),
        "stuffingEqWallets" => stuffing_eq_wallets(&arg(&args, 0)),
        "summarizeGateLayer" => summarize_gate_layer(&arg(&args, 0), &arg(&args, 1)),
        _ => return Err(JsThrowError::error(format!("gl.callExport 非函数导出 {}", fname))),
    };
    Ok(jval(&out))
}

fn op_gl_decide_summary(input: &Value) -> Result<Value, JsThrowError> {
    let dec_in = if input.get("input").is_some() {
        opt_key(input, "input")
    } else {
        dec(input)
    };
    let dec_out = decide_gate_layer(&dec_in).map_err(|e| e)?;
    let s = dec_out.prop("sections");
    let gates = array_of(&s.prop("factorCheck").prop("gates"));
    Ok(json!({
        "pass": jval(&dec_out.prop("pass")),
        "primary": jval(&dec_out.prop("primary")),
        "reason": jval(&dec_out.prop("reason")),
        "statuses": {
            "factorCheck": jval(&s.prop("factorCheck").prop("status")),
            "tpaGate": jval(&s.prop("tpaGate").prop("status")),
            "actFrontGate": jval(&s.prop("actFrontGate").prop("status")),
            "cheatCheck": jval(&s.prop("cheatCheck").prop("status")),
            "buyPoint": jval(&s.prop("buyPoint").prop("status")),
        },
        "statusUpdate": jval(&dec_out.prop("statusUpdate")),
        "faProjection": jval(&dec_out.prop("faProjection")),
        "writeBpRow": jval(&dec_out.prop("writeBpRow")),
        "t189SbwBurst": jval(&dec_out.prop("t189SbwBurst")),
        "skipCheat": jval(&dec_out.prop("skipCheat")),
        "gateRowIds": gates.iter().map(|g| g.prop("id").js_to_string()).collect::<Vec<_>>(),
        "sectionsDigest": digest_jsval(&s),
    }))
}

fn op_gl_cheat_compact_probe(input: &Value) -> Result<Value, JsThrowError> {
    let dec_in = if input.get("input").is_some() {
        opt_key(input, "input")
    } else {
        dec(input)
    };
    let dec_out = decide_gate_layer(&dec_in).map_err(|e| e)?;
    let s = dec_out.prop("sections");
    Ok(json!({
        "pass": jval(&dec_out.prop("pass")),
        "skipCheat": jval(&dec_out.prop("skipCheat")),
        "cheatCheck": jval(&s.prop("cheatCheck")),
        "primary": jval(&dec_out.prop("primary")),
    }))
}

fn op_gl_decide_matrix_batch(input: &Value) -> Result<Value, JsThrowError> {
    let spec = input
        .get("matrixSpec")
        .map(dec)
        .unwrap_or_else(JsVal::object);
    let preps = spec.prop("preps").own_entries();
    let policies_v = spec.prop("policies");
    let policies = array_of(&policies_v);
    let fp_by_policy_v = spec.prop("fpStatesByPolicy");
    let af_states = spec.prop("afStates").own_entries();
    let cheat_states = spec.prop("cheatStates").own_entries();
    let bp_states = spec.prop("bpStates").own_entries();

    let mut projections: Vec<Value> = Vec::new();
    let mut reasons: Vec<String> = Vec::new();
    let mut primary_codes: Vec<String> = Vec::new();
    let mut section_statuses: Vec<String> = Vec::new();
    let mut tuples: Vec<Value> = Vec::new();
    let preps_names: Vec<String> = preps.iter().map(|(k, _)| k.clone()).collect();
    let policy_names: Vec<String> = policies
        .iter()
        .map(|p| p.prop("name").js_to_string())
        .collect();
    let fp_names = ["pass", "rejectThin", "rejectWash", "error", "none"];
    let af_names = [
        "reject_low", "reject_ultra", "reject_wash", "burst_exempt", "restart_exempt",
        "high_skip", "high_skip_burst", "mid_full", "fail_open", "insufficient", "fail",
        "error", "none",
    ];
    let cheat_names = ["healthy", "healthyBurst", "unhealthy", "cheat", "fail"];
    let bp_names = [
        "good", "neutral", "poorStuffing", "poorOther", "insufficient", "fail", "error",
        "soClear", "soHit", "none",
    ];

    for (prep_name, prep_v) in preps.iter() {
        let prep = prep_v.clone();
        let prep_ok = prep_name == "ok";
        for (pi, pol) in policies.iter().enumerate() {
            let policy_name = pol.prop("name").js_to_string();
            let policy = pol.prop("policy");
            let activation = resolve_gate_activation(&policy).to_js_val();
            // fpStatesByPolicy can be a JS array of objects or an object keyed by index.
            let fp_states_v = match &fp_by_policy_v {
                JsVal::Array(items) => items
                    .get(pi)
                    .cloned()
                    .unwrap_or_else(JsVal::object),
                _ => fp_by_policy_v.prop(&pi.to_string()),
            };
            let fp_states: Vec<(String, JsVal)> = if prep_ok {
                let entries = fp_states_v.own_entries();
                if entries.is_empty() {
                    vec![("none".to_string(), JsVal::Null)]
                } else {
                    entries
                }
            } else {
                vec![("none".to_string(), JsVal::Null)]
            };
            let af_list: Vec<(String, JsVal)> = if prep_ok {
                af_states.clone()
            } else {
                vec![("none".to_string(), JsVal::Null)]
            };
            let bp_list: Vec<(String, JsVal)> = if prep_ok {
                bp_states.clone()
            } else {
                vec![("none".to_string(), JsVal::Null)]
            };
            for (fp_name, fp_raw) in &fp_states {
                for (af_name, af_raw) in &af_list {
                    for (cheat_name, cheat_raw) in &cheat_states {
                        for (bp_name, bp_raw) in &bp_list {
                            let dec_in = JsVal::object_pairs([
                                ("activation", activation.clone()),
                                ("prep", prep.clone()),
                                ("fp", fp_raw.clone()),
                                ("af", af_raw.clone()),
                                ("cheat", cheat_raw.clone()),
                                ("bp", bp_raw.clone()),
                                (
                                    "trendFactors",
                                    JsVal::object_pairs([("riseLegSec", JsVal::Number(4.2))]),
                                ),
                            ]);
                            let d = decide_gate_layer(&dec_in).map_err(|e| e)?;
                            let s = d.prop("sections");
                            let primary = d.prop("primary");
                            let primary_pairs = if primary.js_truthy() {
                                Value::Array(vec![
                                    Value::String(primary.prop("gate").js_to_string()),
                                    Value::String(primary.prop("code").js_to_string()),
                                ])
                            } else {
                                Value::Null
                            };
                            let primary_code = if primary.js_truthy() {
                                Some(primary.prop("code").js_to_string())
                            } else {
                                None
                            };
                            let statuses = [
                                s.prop("factorCheck").prop("status"),
                                s.prop("tpaGate").prop("status"),
                                s.prop("actFrontGate").prop("status"),
                                s.prop("cheatCheck").prop("status"),
                                s.prop("buyPoint").prop("status"),
                            ];
                            let st_json: Vec<Value> = statuses.iter().map(jval).collect();
                            let status_key: Vec<String> =
                                statuses.iter().map(|x| x.js_to_string()).collect();
                            let status_key = status_key.join("|");
                            let sections_digest = digest_jsval(&s);
                            let row = json!({
                                "prepName": prep_name,
                                "policyName": policy_name,
                                "fpName": fp_name,
                                "afName": af_name,
                                "cheatName": cheat_name,
                                "bpName": bp_name,
                                "pass": jval(&d.prop("pass")),
                                "primary": primary_pairs,
                                "reason": jval(&d.prop("reason")),
                                "faProjection": jval(&d.prop("faProjection")),
                                "writeBpRow": jval(&d.prop("writeBpRow")),
                                "t189SbwBurst": jval(&d.prop("t189SbwBurst")),
                                "skipCheat": jval(&d.prop("skipCheat")),
                                "sectionStatuses": st_json,
                                "sectionsDigest": sections_digest,
                            });
                            let reason_idx = match &row["reason"] {
                                Value::Null => Value::Null,
                                Value::String(rs) => {
                                    let i = if let Some(i) = reasons.iter().position(|x| x == rs) {
                                        i
                                    } else {
                                        reasons.push(rs.clone());
                                        reasons.len() - 1
                                    };
                                    Value::Number((i as i64).into())
                                }
                                _ => Value::Null,
                            };
                            let primary_idx = match &primary_code {
                                Some(code) => {
                                    let i = if let Some(i) =
                                        primary_codes.iter().position(|x| x == code)
                                    {
                                        i
                                    } else {
                                        primary_codes.push(code.clone());
                                        primary_codes.len() - 1
                                    };
                                    Value::Number((i as i64).into())
                                }
                                None => Value::Null,
                            };
                            let fa = if row["faProjection"].is_null() {
                                Value::Null
                            } else {
                                Value::Array(vec![
                                    row["faProjection"]["blocked"].clone(),
                                    row["faProjection"]["reason"].clone(),
                                ])
                            };
                            let prep_idx = preps_names
                                .iter()
                                .position(|x| x == prep_name)
                                .unwrap_or(0);
                            let pol_idx = pi;
                            let fp_idx = fp_names
                                .iter()
                                .position(|x| *x == fp_name.as_str())
                                .unwrap_or(0);
                            let af_idx = af_names
                                .iter()
                                .position(|x| *x == af_name.as_str())
                                .unwrap_or(0);
                            let ch_idx = cheat_names
                                .iter()
                                .position(|x| *x == cheat_name.as_str())
                                .unwrap_or(0);
                            let bp_idx = bp_names
                                .iter()
                                .position(|x| *x == bp_name.as_str())
                                .unwrap_or(0);
                            let status_idx = if let Some(i) =
                                section_statuses.iter().position(|x| x == &status_key)
                            {
                                i
                            } else {
                                section_statuses.push(status_key);
                                section_statuses.len() - 1
                            };
                            tuples.push(json!([
                                prep_idx,
                                pol_idx,
                                fp_idx,
                                af_idx,
                                ch_idx,
                                bp_idx,
                                if row["pass"] == Value::Bool(true) { 1 } else { 0 },
                                primary_idx,
                                reason_idx,
                                fa,
                                if row["writeBpRow"] == Value::Bool(true) { 1 } else { 0 },
                                if row["t189SbwBurst"] == Value::Bool(true) { 1 } else { 0 },
                                if row["skipCheat"] == Value::Bool(true) { 1 } else { 0 },
                                status_idx,
                                row["sectionsDigest"].clone(),
                            ]));
                            projections.push(row);
                        }
                    }
                }
            }
        }
    }
    let digest_all = sha256_hex(
        projections
            .iter()
            .map(canonical_json)
            .collect::<Vec<_>>()
            .join("\n")
            .as_bytes(),
    );
    Ok(json!({
        "count": projections.len(),
        "preps": preps_names,
        "policies": policy_names,
        "fpNames": fp_names,
        "afNames": af_names,
        "cheatNames": cheat_names,
        "bpNames": bp_names,
        "dictionaries": {
            "reasons": reasons,
            "primaryCodes": primary_codes,
            "sectionStatuses": section_statuses,
        },
        "tupleSchema": [
            "prepIdx", "policyIdx", "fpIdx", "afIdx", "cheatIdx", "bpIdx", "pass",
            "primaryCodeIdx", "reasonIdx", "faProjection", "writeBpRow", "t189SbwBurst",
            "skipCheat", "sectionStatusIdx", "sectionsDigest"
        ],
        "tuples": tuples,
        "sectionsDigestAll": digest_all,
    }))
}

// ── service ops (`fr_service_factor_paths`) ──────────────────────────

mod svc {
    use super::*;
    use std::sync::{Arc, Mutex};

    use richer_analysis::buy_point::service::{
        BuyPointCheckService, DbClient as BpDb, EvalBpHooks, PrepareOpts, PullTicks as BpPull,
        ServiceDeps as BpDeps,
    };
    use richer_analysis::buy_point::BpError;
    use richer_analysis::cheat_service::{
        CheatCheckService, PullTicksSource, ServiceDeps as CheatDeps, SleepSink,
    };
    use richer_analysis::tpa_io::Logger;
    use richer_core::Clock;

    const FIXED_NOW_MS: f64 = 1700000000000.0;

    const CHEAT_STAT_KEYS: [&str; 19] = [
        "gateNoted",
        "factorJudged",
        "gateGraded",
        "factorErrors",
        "actFrontNoted",
        "actFrontFactorJudged",
        "skippedInsufficientTicks",
        "cooldownSkipped",
        "errors",
        "gateTimeouts",
        "inflightJoined",
        "stickyReused",
        "stickyBootstrapped",
        "forceRechecks",
        "alwaysRechecks",
        "unblocked",
        "activityExemptions",
        "actFrontJoined",
        "actFrontTimeouts",
    ];

    const BP_STAT_KEYS: [&str; 16] = [
        "gateLayerPrepared",
        "insufficientHistory",
        "skippedInsufficientTicks",
        "errors",
        "analyzed",
        "factorAnswered",
        "rowsWritten",
        "writeFailed",
        "persistSkipped",
        "factorNoted",
        "factorAssessed",
        "factorBlocked",
        "factorInsufficient",
        "factorErrors",
        "gateNoted",
        "gateAssessed",
    ];

    fn pick_stats(js: &JsVal, keys: &[&str]) -> Value {
        let full = jval(js);
        let mut out = Map::new();
        for k in keys {
            let v = full.get(*k).cloned().unwrap_or(Value::Null);
            out.insert((*k).to_string(), v);
        }
        Value::Object(out)
    }

    fn overlay_config(input: &Value) -> JsVal {
        let mut entries: Vec<(String, JsVal)> = vec![
            ("enabled".to_string(), JsVal::Bool(true)),
            ("settleDelayMs".to_string(), JsVal::Number(0.0)),
        ];
        if let Some(c) = input.get("config") {
            let c = dec(c);
            if c.js_truthy() {
                let mut src: Vec<(String, JsVal)> = Vec::new();
                spread_js_obj(&mut src, &c);
                for (k, v) in src {
                    if let Some(pos) = entries.iter().position(|(ek, _)| *ek == k) {
                        entries[pos].1 = v;
                    } else {
                        entries.push((k, v));
                    }
                }
            }
        }
        JsVal::object_from(entries)
    }

    fn token_or_default(input: &Value) -> JsVal {
        match input.get("tokenAddress") {
            Some(v) => {
                let x = dec(v);
                if x.js_truthy() {
                    x
                } else {
                    JsVal::str("0xtok")
                }
            }
            None => JsVal::str("0xtok"),
        }
    }

    fn or_object(input: &Value, key: &str) -> JsVal {
        match input.get(key) {
            Some(v) => {
                let x = dec(v);
                if x.js_truthy() {
                    x
                } else {
                    JsVal::object()
                }
            }
            None => JsVal::object(),
        }
    }

    struct NoopSleepSink;
    impl SleepSink for NoopSleepSink {
        fn sleep_ms(&mut self, _ms: f64) {}
    }

    struct CheatSvcDb {
        tables: Rc<RefCell<Vec<String>>>,
    }

    impl richer_analysis::cheat_service::CheatDb for CheatSvcDb {
        fn pull_ticks_tail(
            &mut self,
            _token: &str,
            _anchor_iso: Option<&str>,
            _limit: f64,
        ) -> Result<Vec<JsVal>, String> {
            self.tables.borrow_mut().push("wss_price_ticks".to_string());
            Ok(Vec::new())
        }
        fn pull_ticks_head(
            &mut self,
            _token: &str,
            _anchor_iso: Option<&str>,
            _limit: f64,
        ) -> Result<Vec<JsVal>, String> {
            self.tables.borrow_mut().push("wss_price_ticks".to_string());
            Ok(Vec::new())
        }
        fn load_create_event_rows(&mut self, _token: &str) -> Result<Vec<JsVal>, String> {
            self.tables.borrow_mut().push("wss_events".to_string());
            Ok(Vec::new())
        }
        fn insert_cheat_detection(&mut self, _row: JsVal) -> Result<(), String> {
            self.tables.borrow_mut().push("cheat_detection".to_string());
            Ok(())
        }
    }

    struct CheatPullStub {
        rows: Vec<JsVal>,
        anchor: JsVal,
        capped: bool,
        error: Option<String>,
    }

    impl PullTicksSource for CheatPullStub {
        fn pull_ticks(&mut self, _token: &str, _anchor_ms: Option<f64>) -> Result<JsVal, String> {
            if let Some(msg) = &self.error {
                return Err(msg.clone());
            }
            Ok(JsVal::object_pairs([
                ("rows", JsVal::array(self.rows.clone())),
                ("anchorTickCount", self.anchor.clone()),
                ("capped", JsVal::Bool(self.capped)),
            ]))
        }
    }

    fn make_cheat(input: &Value) -> Result<(CheatCheckService, Rc<RefCell<Vec<Value>>>), JsThrowError> {
        let cfg = overlay_config(input);
        let spec = input.get("depsSpec").cloned().unwrap_or_else(|| json!({}));
        let factor_mode = spec
            .get("factorMode")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let logs: Rc<RefCell<Vec<Value>>> = Rc::new(RefCell::new(Vec::new()));
        let mut deps = CheatDeps::default();
        deps.factor_mode = factor_mode;
        deps.now = Some(Box::new(|| FIXED_NOW_MS));
        if spec.get("factorJudge").and_then(|v| v.as_str()) == Some("throw") {
            let msg = spec
                .get("throwMessage")
                .and_then(|v| v.as_str())
                .unwrap_or("boom")
                .to_string();
            deps.factor_judge = Some(Box::new(move || Err(msg.clone())));
        }
        if let Some(r) = spec.get("factorJudgeResult") {
            let val = dec(r);
            deps.factor_judge = Some(Box::new(move || Ok(val.clone())));
        }
        if let Some(r) = spec.get("actFrontFactorJudgeFull") {
            let val = dec(r);
            deps.act_front_judge_full = Some(Box::new(move |_s: &JsVal| Ok(val.clone())));
        }
        if spec.get("actFrontFactorJudgeThrow").and_then(|v| v.as_bool()) == Some(true) {
            let msg = spec
                .get("throwMessage")
                .and_then(|v| v.as_str())
                .unwrap_or("boom")
                .to_string();
            deps.act_front_judge_full =
                Some(Box::new(move |_s: &JsVal| Err(msg.clone())));
        }
        deps.sleep = Some(Box::new(NoopSleepSink));
        let logs_for = logs.clone();
        deps.logger = Some(Box::new(move |level: &str, msg: &str| {
            let rest = msg.strip_prefix(" CheatCheck ").unwrap_or(msg);
            logs_for.borrow_mut().push(json!({
                "level": level,
                "args": ["", "CheatCheck", rest]
            }));
        }));
        let svc = CheatCheckService::new(&cfg, deps)?;
        Ok((svc, logs))
    }

    fn cheat_state(svc: &CheatCheckService) -> Value {
        json!({
            "gateBlocked": svc.gate_blocked.len(),
            "lastGrade": svc.last_grade.len(),
            "bootstrapped": svc.bootstrapped.len(),
            "inflight": svc.inflight.len(),
            "actFrontInflight": svc.act_front_inflight.len(),
            "failUntil": svc.fail_until.len(),
            "gateUnhealthyGrades": svc.gate_unhealthy_grades.len(),
            "strongbackerLike": svc.strongbacker_like.len(),
        })
    }

    fn run_cheat_gate_buy_point(input: &Value) -> Result<Value, JsThrowError> {
        let (mut svc, logs) = make_cheat(input)?;
        let calls = match input.get("calls") {
            Some(Value::Array(a)) => a.clone(),
            _ => Vec::new(),
        };
        let mut results: Vec<Value> = Vec::new();
        for c in calls.iter() {
            let token = match c.get("tokenAddress") {
                Some(v) => dec(v),
                None => JsVal::Undefined,
            };
            let token_meta = or_object(c, "tokenMeta");
            let context = or_object(c, "context");
            let opts = or_object(c, "opts");
            let r = svc.gate_buy_point(&token, &token_meta, &context, &opts);
            results.push(jval(&r));
        }
        let stats = pick_stats(&svc.stats.to_jsval(), &CHEAT_STAT_KEYS);
        Ok(json!({
            "results": results,
            "stats": stats,
            "logs": logs.borrow().clone(),
            "dbTables": [],
            "inserts": [],
            "state": cheat_state(&svc),
            "factorMode": svc.factor_mode(),
            "version": jval(&svc.version_js()),
        }))
    }

    fn run_cheat_act_front_prebuilt(input: &Value) -> Result<Value, JsThrowError> {
        let (mut svc, logs) = make_cheat(input)?;
        let token = token_or_default(input);
        let token_meta = or_object(input, "tokenMeta");
        let context = or_object(input, "context");
        let result = if input.get("call").and_then(|v| v.as_str()) == Some("method") {
            let args: Vec<JsVal> = match input.get("methodArgs") {
                Some(Value::Array(a)) => a.iter().map(dec).collect(),
                _ => vec![match input.get("prebuilt") {
                    Some(v) => dec(v),
                    None => JsVal::Undefined,
                }],
            };
            let prebuilt = arg(&args, 0);
            svc.act_front_factor_from_prebuilt(&prebuilt)
        } else {
            let mut entries: Vec<(String, JsVal)> = Vec::new();
            if let Some(opts_v) = input.get("opts") {
                let o = dec(opts_v);
                if o.js_truthy() {
                    spread_js_obj(&mut entries, &o);
                }
            }
            let pb = match input.get("prebuilt") {
                Some(v) => dec(v),
                None => JsVal::Undefined,
            };
            if let Some(pos) = entries.iter().position(|(k, _)| k == "prebuilt") {
                entries[pos].1 = pb;
            } else {
                entries.push(("prebuilt".to_string(), pb));
            }
            let opts = JsVal::object_from(entries);
            svc.evaluate_act_front(&token, &token_meta, &context, &opts)
        };
        let stats = pick_stats(&svc.stats.to_jsval(), &CHEAT_STAT_KEYS);
        let routed = jval(&svc.stats.act_front_routed.to_jsval());
        Ok(json!({
            "result": jval(&result),
            "stats": stats,
            "routed": routed,
            "logs": logs.borrow().clone(),
            "dbTables": [],
            "factorMode": svc.factor_mode(),
        }))
    }

    fn run_cheat_act_front_chain(input: &Value) -> Result<Value, JsThrowError> {
        let cfg = overlay_config(input);
        let spec = input.get("depsSpec").cloned().unwrap_or_else(|| json!({}));
        let token = token_or_default(input);
        let logs: Rc<RefCell<Vec<Value>>> = Rc::new(RefCell::new(Vec::new()));
        let mut deps = CheatDeps::default();
        deps.factor_mode = true;
        deps.now = Some(Box::new(|| FIXED_NOW_MS));
        let pull_mode = spec
            .get("pullMode")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let rows: Vec<JsVal> = match spec.get("rows") {
            Some(Value::Array(a)) => a.iter().map(dec).collect(),
            _ => Vec::new(),
        };
        let capped = matches!(spec.get("capped"), Some(Value::Bool(true)));
        let period = spec
            .get("fewCount")
            .and_then(|v| v.as_u64())
            .unwrap_or(3) as usize;
        let (stub_rows, stub_anchor) = match pull_mode {
            "few" => {
                let mut r = rows;
                r.truncate(period);
                let n = r.len() as f64;
                (r, JsVal::Number(n))
            }
            "rows" => {
                let n = rows.len() as f64;
                (rows, JsVal::Number(n))
            }
            _ => (Vec::new(), JsVal::Number(0.0)),
        };
        let error = if pull_mode == "throw" {
            Some(
                spec.get("throwMessage")
                    .and_then(|v| v.as_str())
                    .unwrap_or("boom")
                    .to_string(),
            )
        } else {
            None
        };
        deps.pull_ticks = Some(Box::new(CheatPullStub {
            rows: stub_rows,
            anchor: stub_anchor,
            capped,
            error,
        }));
        deps.sleep = Some(Box::new(NoopSleepSink));
        let tables: Rc<RefCell<Vec<String>>> = Rc::new(RefCell::new(Vec::new()));
        deps.db = Some(Box::new(CheatSvcDb {
            tables: tables.clone(),
        }));
        let logs_for = logs.clone();
        deps.logger = Some(Box::new(move |level: &str, msg: &str| {
            let rest = msg.strip_prefix(" CheatCheck ").unwrap_or(msg);
            logs_for.borrow_mut().push(json!({
                "level": level,
                "args": ["", "CheatCheck", rest]
            }));
        }));
        let mut svc = CheatCheckService::new(&cfg, deps)?;
        if let Some(fu) = spec.get("failUntil").and_then(|v| v.as_f64()) {
            let key = token.js_to_string().to_lowercase();
            svc.fail_until.insert(key, fu);
        }
        let token_meta = or_object(input, "tokenMeta");
        let context = or_object(input, "context");
        let opts = or_object(input, "opts");
        let result = svc.evaluate_act_front(&token, &token_meta, &context, &opts);
        let stats = pick_stats(&svc.stats.to_jsval(), &CHEAT_STAT_KEYS);
        let routed = jval(&svc.stats.act_front_routed.to_jsval());
        Ok(json!({
            "result": jval(&result),
            "stats": stats,
            "routed": routed,
            "logs": logs.borrow().clone(),
            "dbTables": tables.borrow().clone(),
            "factorMode": svc.factor_mode(),
        }))
    }

    #[derive(Default)]
    struct BpDbState {
        tables: Vec<String>,
        inserts: Vec<(String, Vec<JsVal>)>,
    }

    #[derive(Clone)]
    struct SvcBpDb(Arc<Mutex<BpDbState>>);

    impl SvcBpDb {
        fn db_tables(&self) -> Vec<String> {
            self.0.lock().map(|s| s.tables.clone()).unwrap_or_default()
        }
        fn inserts_value(&self) -> Vec<Value> {
            self.0
                .lock()
                .map(|s| {
                    s.inserts
                        .iter()
                        .map(|(t, rows)| {
                            json!({
                                "table": t,
                                "rows": rows.iter().map(jval).collect::<Vec<_>>()
                            })
                        })
                        .collect()
                })
                .unwrap_or_default()
        }
    }

    impl BpDb for SvcBpDb {
        fn query_arb_bot_page(
            &mut self,
            _after: Option<&str>,
            _limit: usize,
        ) -> Result<Vec<JsVal>, String> {
            if let Ok(mut s) = self.0.lock() {
                s.tables.push("gmgn_wallet_profiles".to_string());
            }
            Ok(Vec::new())
        }
        fn query_participant_profiles(
            &mut self,
            _batch: &[String],
        ) -> Result<Vec<JsVal>, String> {
            if let Ok(mut s) = self.0.lock() {
                s.tables.push("gmgn_wallet_profiles".to_string());
            }
            Ok(Vec::new())
        }
        fn insert_buy_point_analysis(&mut self, row: &JsVal) -> Result<(), String> {
            if let Ok(mut s) = self.0.lock() {
                s.tables.push("buy_point_analyses".to_string());
                s.inserts
                    .push(("buy_point_analyses".to_string(), vec![row.clone()]));
            }
            Ok(())
        }
        fn query_ticks_tail(
            &mut self,
            _token: &str,
            _anchor_iso: Option<&str>,
            _limit: f64,
        ) -> Result<Vec<JsVal>, String> {
            if let Ok(mut s) = self.0.lock() {
                s.tables.push("wss_price_ticks".to_string());
            }
            Ok(Vec::new())
        }
        fn query_ticks_head(
            &mut self,
            _token: &str,
            _anchor_iso: Option<&str>,
            _limit: f64,
        ) -> Result<Vec<JsVal>, String> {
            if let Ok(mut s) = self.0.lock() {
                s.tables.push("wss_price_ticks".to_string());
            }
            Ok(Vec::new())
        }
        fn query_token_create_event(&mut self, _token: &str) -> Result<Option<JsVal>, String> {
            if let Ok(mut s) = self.0.lock() {
                s.tables.push("wss_events".to_string());
            }
            Ok(None)
        }
    }

    #[derive(Clone)]
    struct SvcBpLogger(Rc<RefCell<Vec<Value>>>);

    impl Logger for SvcBpLogger {
        fn log(&mut self, level: &str, message: &str) {
            self.0.borrow_mut().push(json!({
                "level": level,
                "args": ["", "BuyPointCheck", message]
            }));
        }
    }

    struct SvcFixedClock(f64);
    impl Clock for SvcFixedClock {
        fn now_ms(&self) -> f64 {
            self.0
        }
    }

    struct SvcNoopSleeper;
    impl richer_analysis::buy_point::service::Sleeper for SvcNoopSleeper {
        fn sleep_ms(&mut self, _ms: f64) {}
    }

    struct SvcBpPull {
        kind: SvcBpPullKind,
    }
    enum SvcBpPullKind {
        Null,
        Rows {
            rows: Vec<JsVal>,
            anchor: JsVal,
            capped: bool,
            partial: Option<JsVal>,
        },
    }
    impl BpPull for SvcBpPull {
        fn pull(&mut self, _token: &str, _anchor_ms: Option<f64>) -> Result<JsVal, String> {
            match &self.kind {
                SvcBpPullKind::Null => Ok(JsVal::Null),
                SvcBpPullKind::Rows {
                    rows,
                    anchor,
                    capped,
                    partial,
                } => {
                    let mut entries: Vec<(String, JsVal)> = vec![
                        ("rows".to_string(), JsVal::array(rows.clone())),
                        ("anchorTickCount".to_string(), anchor.clone()),
                        ("capped".to_string(), JsVal::Bool(*capped)),
                    ];
                    if let Some(p) = partial {
                        entries.push(("partial".to_string(), p.clone()));
                    }
                    Ok(JsVal::object_from(entries))
                }
            }
        }
    }

    fn pull_from_spec(spec: &Value) -> Option<Box<dyn BpPull>> {
        let mode = spec.get("mode").and_then(|v| v.as_str()).unwrap_or("");
        let rows: Vec<JsVal> = match spec.get("rows") {
            Some(Value::Array(a)) => a.iter().map(dec).collect(),
            _ => Vec::new(),
        };
        let capped = matches!(spec.get("capped"), Some(Value::Bool(true)));
        match mode {
            "absent" | "" => None,
            "null" => Some(Box::new(SvcBpPull {
                kind: SvcBpPullKind::Null,
            })),
            "rows" => {
                let anchor = match spec.get("anchorTickCount") {
                    Some(v) if !v.is_null() => dec(v),
                    _ => JsVal::Number(rows.len() as f64),
                };
                Some(Box::new(SvcBpPull {
                    kind: SvcBpPullKind::Rows {
                        rows,
                        anchor,
                        capped,
                        partial: None,
                    },
                }))
            }
            "partial" => {
                let anchor = match spec.get("anchorTickCount") {
                    Some(v) if !v.is_null() => dec(v),
                    _ => JsVal::Number(rows.len() as f64),
                };
                Some(Box::new(SvcBpPull {
                    kind: SvcBpPullKind::Rows {
                        rows,
                        anchor,
                        capped,
                        partial: Some(JsVal::Bool(true)),
                    },
                }))
            }
            "few" => {
                let n = spec
                    .get("fewCount")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(3) as usize;
                let mut r = rows;
                r.truncate(n);
                let anchor = JsVal::Number(r.len() as f64);
                Some(Box::new(SvcBpPull {
                    kind: SvcBpPullKind::Rows {
                        rows: r,
                        anchor,
                        capped: false,
                        partial: None,
                    },
                }))
            }
            "custom" => {
                let anchor = match spec.get("anchorTickCount") {
                    Some(v) if !v.is_null() => dec(v),
                    _ => JsVal::Number(rows.len() as f64),
                };
                Some(Box::new(SvcBpPull {
                    kind: SvcBpPullKind::Rows {
                        rows,
                        anchor,
                        capped,
                        partial: None,
                    },
                }))
            }
            _ => None,
        }
    }

    struct BpBuilt {
        svc: BuyPointCheckService,
        logs: Rc<RefCell<Vec<Value>>>,
        db: SvcBpDb,
    }

    fn make_bp(input: &Value, pull: Option<Box<dyn BpPull>>) -> BpBuilt {
        let cfg = overlay_config(input);
        let factor_mode = input
            .get("depsSpec")
            .and_then(|d| d.get("factorMode"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let logs: Rc<RefCell<Vec<Value>>> = Rc::new(RefCell::new(Vec::new()));
        let db = SvcBpDb(Arc::new(Mutex::new(BpDbState::default())));
        let deps = BpDeps {
            db: Box::new(db.clone()),
            clock: Box::new(SvcFixedClock(FIXED_NOW_MS)),
            logger: Box::new(SvcBpLogger(logs.clone())),
            arb_bot_wallets: Some(Vec::new()),
            wait_idle: None,
            sleeper: Box::new(SvcNoopSleeper),
            pull_ticks: pull,
            factor_mode,
            prebuy_judge: None,
            deferred_writer: None,
            latency_tracer: None,
        };
        let svc = BuyPointCheckService::new(&cfg, deps);
        BpBuilt { svc, logs, db }
    }

    fn json_field(v: &JsVal, key: &str) -> Value {
        jval(&prop(v, key))
    }

    fn prep_ok_projection(prep: &JsVal) -> Value {
        let snapshot = prop(prep, "snapshot");
        let has_snapshot = snapshot.js_truthy();
        let snapshot_keys = if has_snapshot {
            match &snapshot {
                JsVal::Object(es) => Value::Array(
                    es.iter()
                        .map(|(k, _)| Value::String(k.clone()))
                        .collect(),
                ),
                JsVal::Array(a) => Value::Array(
                    (0..a.len())
                        .map(|i| Value::String(i.to_string()))
                        .collect(),
                ),
                _ => Value::Null,
            }
        } else {
            Value::Null
        };
        let cheat_derived_present = has_snapshot && prop(&snapshot, "cheatDerived").js_truthy();
        let pull = prop(prep, "pull");
        let rows_len = match prop(&pull, "rows") {
            JsVal::Array(a) => a.len() as f64,
            JsVal::String(s) => s.chars().count() as f64,
            _ => 0.0,
        };
        json!({
            "ok": true,
            "token": jval(&prop(prep, "token")),
            "hasSnapshot": has_snapshot,
            "snapshotKeys": snapshot_keys,
            "cheatDerivedPresent": cheat_derived_present,
            "pull": {
                "anchorTickCount": json_field(&pull, "anchorTickCount"),
                "capped": json_field(&pull, "capped"),
                "partial": json_field(&pull, "partial"),
                "fromMem": json_field(&pull, "fromMem"),
                "watermark": json_field(&pull, "watermark"),
                "quoteToken": json_field(&pull, "quoteToken"),
                "rowCount": jsnum::fixture::encode_number(rows_len),
            },
            "meta": jval(&prop(prep, "meta")),
        })
    }

    fn prepbrief(prep: &JsVal) -> Value {
        if !prep.js_truthy() {
            return Value::Null;
        }
        let reason = match prop(prep, "reason") {
            JsVal::Undefined | JsVal::Null => Value::Null,
            other => jval(&other),
        };
        let anchor = match prop(prep, "anchorTickCount") {
            JsVal::Undefined | JsVal::Null => Value::Null,
            other => jval(&other),
        };
        json!({
            "ok": jval(&prop(prep, "ok")),
            "status": jval(&prop(prep, "status")),
            "reason": reason,
            "anchorTickCount": anchor,
        })
    }

    fn run_bp_prepare(input: &Value) -> Result<Value, JsThrowError> {
        let spec = input.get("optsSpec").cloned().unwrap_or_else(|| json!({}));
        let mut built = make_bp(input, pull_from_spec(&spec));
        let token = token_or_default(input);
        let token_meta = or_object(input, "tokenMeta");
        let context = or_object(input, "context");
        let prep = built.svc.prepare_gate_layer(
            &token,
            &token_meta,
            &context,
            &PrepareOpts::empty(),
        );
        let out_prep = if matches!(prop(&prep, "ok"), JsVal::Bool(true)) {
            prep_ok_projection(&prep)
        } else {
            jval(&prep)
        };
        let stats = pick_stats(&built.svc.stats.to_jsval(), &BP_STAT_KEYS);
        Ok(json!({
            "prep": out_prep,
            "stats": stats,
            "logs": built.logs.borrow().clone(),
            "dbTables": built.db.db_tables(),
            "factorMode": built.svc.factor_mode(),
        }))
    }

    fn run_bp_evaluate_factor_bp(input: &Value) -> Result<Value, JsThrowError> {
        let rows: Vec<JsVal> = match input.get("rows") {
            Some(Value::Array(a)) => a.iter().map(dec).collect(),
            _ => Vec::new(),
        };
        let capped = matches!(input.get("capped"), Some(Value::Bool(true)));
        let pull = Some(Box::new(SvcBpPull {
            kind: SvcBpPullKind::Rows {
                anchor: JsVal::Number(rows.len() as f64),
                rows,
                capped,
                partial: None,
            },
        }) as Box<dyn BpPull>);
        let mut built = make_bp(input, pull);
        let token = token_or_default(input);
        let token_meta = or_object(input, "tokenMeta");
        let context = or_object(input, "context");
        let opts = or_object(input, "opts");
        let mode = input
            .get("prebuiltMode")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let mut prep = JsVal::Null;
        if mode != "null" {
            let p = built.svc.prepare_gate_layer(
                &token,
                &token_meta,
                &context,
                &PrepareOpts::empty(),
            );
            if mode == "prepareFail" {
                prep = JsVal::object_pairs([
                    ("ok", JsVal::Bool(false)),
                    ("status", JsVal::str("insufficient_history")),
                    ("reason", JsVal::str("ring_miss")),
                    ("anchorTickCount", JsVal::Number(0.0)),
                ]);
            } else {
                prep = p;
            }
        }
        let prebuilt = if mode == "null" {
            JsVal::Null
        } else {
            prep.clone()
        };
        let result = {
            let mut hooks = EvalBpHooks::none();
            built
                .svc
                .evaluate_factor_bp_hooked(&prebuilt, &context, &opts, &mut hooks)
                .map_err(|e: BpError| JsThrowError {
                    name: e.name,
                    message: e.message,
                })?
        };
        let prep_out = if matches!(prop(&prep, "ok"), JsVal::Bool(true)) {
            let pull = prop(&prep, "pull");
            json!({
                "ok": true,
                "anchorTickCount": json_field(&pull, "anchorTickCount"),
                "capped": json_field(&pull, "capped"),
                "fromMem": json_field(&pull, "fromMem"),
            })
        } else {
            prepbrief(&prep)
        };
        let stats = pick_stats(&built.svc.stats.to_jsval(), &BP_STAT_KEYS);
        Ok(json!({
            "prep": prep_out,
            "result": jval(&result),
            "stats": stats,
            "logs": built.logs.borrow().clone(),
            "dbTables": built.db.db_tables(),
            "inserts": built.db.inserts_value(),
            "factorMode": built.svc.factor_mode(),
            "version": jval(&built.svc.version()),
        }))
    }

    fn cheat_factor_mode_default() -> Value {
        let cfg = JsVal::object_pairs([("enabled", JsVal::Bool(true))]);
        let deps = CheatDeps::default();
        match CheatCheckService::new(&cfg, deps) {
            Ok(svc) => json!({
                "factorMode": svc.factor_mode(),
                "version": jval(&svc.version_js()),
                "enabled": svc.enabled(),
            }),
            Err(_) => json!({"factorMode": false, "version": null, "enabled": true}),
        }
    }

    fn bp_factor_mode_default() -> Value {
        let cfg = JsVal::object_pairs([("enabled", JsVal::Bool(true))]);
        let deps = BpDeps {
            db: Box::new(SvcBpDb(Arc::new(Mutex::new(BpDbState::default())))),
            clock: Box::new(SvcFixedClock(FIXED_NOW_MS)),
            logger: Box::new(SvcBpLogger(Rc::new(RefCell::new(Vec::new())))),
            arb_bot_wallets: Some(Vec::new()),
            wait_idle: None,
            sleeper: Box::new(SvcNoopSleeper),
            pull_ticks: None,
            factor_mode: false,
            prebuy_judge: None,
            deferred_writer: None,
            latency_tracer: None,
        };
        let svc = BuyPointCheckService::new(&cfg, deps);
        json!({
            "factorMode": svc.factor_mode(),
            "version": jval(&svc.version()),
            "enabled": svc.enabled(),
        })
    }

    pub fn run_service_op(op: &str, input: &Value) -> Result<Value, JsThrowError> {
        match op {
            "svc.cheatGateBuyPoint" => run_cheat_gate_buy_point(input),
            "svc.cheatActFrontPrebuilt" => run_cheat_act_front_prebuilt(input),
            "svc.cheatActFrontChain" => run_cheat_act_front_chain(input),
            "svc.bpPrepareGateLayer" => run_bp_prepare(input),
            "svc.bpEvaluateFactorBp" => run_bp_evaluate_factor_bp(input),
            "svc.cheatFactorModeDefault" => Ok(cheat_factor_mode_default()),
            "svc.bpFactorModeDefault" => Ok(bp_factor_mode_default()),
            _ => Err(JsThrowError::error(format!(
                "factor_checks_ops: 未知 svc op {}",
                op
            ))),
        }
    }
}
