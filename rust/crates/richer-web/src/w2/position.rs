//! `PositionAnalysisService` W2 endpoints (new TPA signal source + legacy
//! `token_position_analyses` fallback).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use richer_analysis::tpa_gate::resolve_tpa_lines;
use richer_strategy::strategy::value::JsVal;
use richer_strategy::{ConditionEvaluator, ConditionInput, FactorResults};

use super::experiment_data::js_strict_eq;

const HOLDING_FACTOR_KEYS: [&str; 19] = [
    "TPAPre_walletHoldingPct",
    "TPAPre_tokenScore",
    "TPAPre_analyzeDurationMs",
    "TPAPre_analyzedAgeSec",
    "TPAPre_zhuangScore",
    "TPAPre_retailScore",
    "TPAPre_newWalletScore",
    "TPAPre_neutralScore",
    "TPAPre_minZR",
    "TPAPre_gapZR",
    "TPAPre_zhuangRetailRatio",
    "TPAPre_zhuangRetailRatioInfinite",
    "TPAPre_zhuangPct",
    "TPAPre_newWalletPct",
    "TPAPre_retailPct",
    "TPAPre_neutralPct",
    "TPAPre_zhuangHolderCount",
    "TPAPre_gmgnUserPct",
    "TPAPre_gmgnExempt",
];

const SELECT_COLS: &str = "token_address,trigger_no,as_of,trigger_snapshot,verdict,block_reasons,holding_factors,enforce,created_at";

fn failure(msg: &str) -> Value {
    super::obj_req(vec![
        ("success", Value::Bool(false)),
        ("error", Value::String(msg.to_string())),
    ])
}

fn nullish_to_null(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Null) | None => Value::Null,
        Some(x) => x.clone(),
    }
}

fn map_signal_to_analysis(s: &Value) -> Result<Value, String> {
    let md_candidate = s.get("metadata").filter(|v| js::truthy(v));
    let md_obj: Option<&Map<String, Value>> = match md_candidate {
        Some(Value::Object(m)) => Some(m),
        Some(Value::Array(_)) => None,
        _ => None,
    };
    let tg_val = md_obj.and_then(|m| m.get("tpaGate")).filter(|v| {
        js::truthy(v)
            && matches!(v, Value::Object(_) | Value::Array(_))
    });
    let tg_obj: Option<&Map<String, Value>> = match tg_val {
        Some(Value::Object(m)) => Some(m),
        _ => None,
    };
    let hit = matches!(tg_obj.and_then(|m| m.get("hit")), Some(Value::Bool(true)));
    let as_of = match tg_obj.and_then(|m| m.get("asOfMs")) {
        Some(Value::Null) | None => match s.get("created_at") {
            Some(v) if js::truthy(v) => v.clone(),
            _ => Value::Null,
        },
        Some(v) => {
            let ms = js::date_get_time(Some(v));
            if ms.is_nan() {
                return Err("Invalid time value".to_string());
            }
            match js::iso_or_null(ms) {
                Value::String(iso) => Value::String(iso),
                _ => return Err("Invalid time value".to_string()),
            }
        }
    };
    let block_reasons = if hit {
        let code = match tg_obj.and_then(|m| m.get("code")) {
            Some(v) if js::truthy(v) => v.clone(),
            _ => Value::String("tpa_gate_hit".to_string()),
        };
        Value::Array(vec![code])
    } else {
        Value::Array(Vec::new())
    };
    let holding_factors = match md_obj.and_then(|m| m.get("tpaFactors")) {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::Null,
    };
    let created_at = match s.get("created_at") {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::Null,
    };
    Ok(super::obj_req(vec![
        (
            "token_address",
            s.get("token_address").cloned().unwrap_or(Value::Null),
        ),
        ("trigger_no", Value::from(1)),
        ("as_of", as_of),
        ("trigger_snapshot", Value::Null),
        (
            "verdict",
            Value::String(if hit { "block" } else { "approve" }.to_string()),
        ),
        ("block_reasons", block_reasons),
        ("holding_factors", holding_factors),
        ("enforce", Value::Bool(false)),
        ("created_at", created_at),
    ]))
}

/// `_fetchSignalAnalyses` (errors caught → []).
fn fetch_signal_analyses(state: &WebAppState, experiment_id: &str) -> Vec<Value> {
    let mut last_id = Value::from(0);
    let mut rows: Vec<Value> = Vec::new();
    loop {
        let q = Query::select("strategy_signals", "id,token_address,metadata,created_at")
            .eq_str("experiment_id", experiment_id)
            .eq_str("metadata->tpaGate->>status", "assessed")
            .gt("id", last_id.clone())
            .order("id", true)
            .limit(1000);
        let page = match repo::rows(state.db.as_ref(), q) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };
        for s in &page {
            match map_signal_to_analysis(s) {
                Ok(mapped) => rows.push(mapped),
                Err(_) => return Vec::new(),
            }
        }
        if page.len() < 1000 {
            break;
        }
        last_id = page
            .last()
            .and_then(|r| r.get("id"))
            .cloned()
            .unwrap_or(Value::Null);
    }
    rows
}

fn signal_profile_addresses(rows: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for r in rows {
        let addr = match r.get("token_address") {
            Some(v) if js::truthy(v) => v.clone(),
            _ => continue,
        };
        if !out.iter().any(|prev| js_strict_eq(prev, &addr)) {
            out.push(addr);
        }
    }
    out
}

fn get_token_profiles_by_addresses(
    state: &WebAppState,
    addresses: &[Value],
) -> HashMap<String, Value> {
    let mut map: HashMap<String, Value> = HashMap::new();
    if addresses.is_empty() {
        return map;
    }
    for chunk in addresses.chunks(200) {
        let q = Query::select(
            "token_profiles",
            "token_address,category,source,profile,classified_at,peak_mcap_usd",
        )
        .in_list("token_address", chunk.to_vec());
        let rows = match repo::rows(state.db.as_ref(), q) {
            Ok(r) => r,
            Err(_) => return HashMap::new(),
        };
        for r in rows {
            let category = match r.get("category") {
                Some(v) if js::truthy(v) => v.clone(),
                _ => continue,
            };
            let addr = match r.get("token_address").and_then(Value::as_str) {
                Some(a) => a.to_string(),
                None => continue,
            };
            let source = match r.get("source") {
                Some(v) if js::truthy(v) => v.clone(),
                _ => Value::Null,
            };
            let max_mcap = {
                let top = r.get("peak_mcap_usd");
                if matches!(top, Some(Value::Null) | None) {
                    let prof = r.get("profile").filter(|p| js::truthy(p));
                    match prof.and_then(|p| js::prop(Some(p), "max_market_cap_usd")) {
                        Some(Value::Null) | None => Value::Null,
                        Some(x) => x.clone(),
                    }
                } else {
                    top.cloned().unwrap_or(Value::Null)
                }
            };
            let classified_at = match r.get("classified_at") {
                Some(v) if js::truthy(v) => v.clone(),
                _ => Value::Null,
            };
            map.insert(
                addr,
                super::obj_req(vec![
                    ("category", category),
                    ("source", source),
                    ("maxMcap", max_mcap),
                    ("classifiedAt", classified_at),
                ]),
            );
        }
    }
    map
}

fn merge_token_profiles(analyses: &mut [Value], map: &HashMap<String, Value>) {
    if analyses.is_empty() {
        return;
    }
    for a in analyses.iter_mut() {
        let addr = match a.get("token_address").and_then(Value::as_str) {
            Some(s) => s.to_string(),
            None => continue,
        };
        let p = match map.get(&addr) {
            Some(p) => p.clone(),
            None => continue,
        };
        if !js::truthy_opt(p.get("category")) {
            continue;
        }
        if let Some(amap) = a.as_object_mut() {
            amap.insert(
                "token_profile_category".to_string(),
                p.get("category").cloned().unwrap_or(Value::Null),
            );
            amap.insert(
                "token_profile_source".to_string(),
                p.get("source").cloned().unwrap_or(Value::Null),
            );
            amap.insert(
                "token_profile_max_mcap".to_string(),
                p.get("maxMcap").cloned().unwrap_or(Value::Null),
            );
            amap.insert(
                "token_profile_classified_at".to_string(),
                p.get("classifiedAt").cloned().unwrap_or(Value::Null),
            );
        }
    }
}

fn normalize_holding_factors(analyses: &mut [Value]) {
    for a in analyses.iter_mut() {
        let hf = match a.get_mut("holding_factors") {
            Some(Value::Object(m)) => m,
            _ => continue,
        };
        for new_key in HOLDING_FACTOR_KEYS {
            if hf.contains_key(new_key) {
                continue;
            }
            let old_key = &new_key["TPAPre_".len()..];
            if let Some(v) = hf.get(old_key).cloned() {
                hf.insert(new_key.to_string(), v);
            }
        }
    }
}

fn slim_wallet_score_summaries(analyses: &mut [Value]) {
    for a in analyses.iter_mut() {
        let s_opt = a.get("wallet_score_summary").cloned();
        let is_obj = matches!(
            &s_opt,
            Some(Value::Object(_)) | Some(Value::Array(_))
        ) && js::truthy_opt(s_opt.as_ref());
        if is_obj {
            let s = s_opt.unwrap_or(Value::Null);
            let get = |k: &str| js::prop(Some(&s), k);
            let total_score = match get("totalScore") {
                Some(Value::Null) | None => Value::Null,
                Some(v) => v.clone(),
            };
            let holder_count = match get("holderCount") {
                Some(Value::Null) | None => Value::Null,
                Some(v) => v.clone(),
            };
            let penalized = match get("penalized") {
                Some(Value::Null) | None => Value::Bool(false),
                Some(v) => v.clone(),
            };
            let penalty_reason = match get("penaltyReason") {
                Some(Value::Null) | None => Value::Null,
                Some(v) => v.clone(),
            };
            let concentration = match get("concentration") {
                Some(Value::Null) | None => Value::Null,
                Some(v) => v.clone(),
            };
            if let Some(amap) = a.as_object_mut() {
                amap.insert(
                    "wallet_score_summary".to_string(),
                    super::obj_req(vec![
                        ("totalScore", total_score),
                        ("holderCount", holder_count),
                        ("penalized", penalized),
                        ("penaltyReason", penalty_reason),
                        ("concentration", concentration),
                    ]),
                );
            }
        } else {
            let mirror = a
                .get("holding_factors")
                .and_then(|hf| js::prop(Some(hf), "TPAPre_tokenScore"))
                .filter(|v| !matches!(v, Value::Null))
                .cloned();
            if let Some(m) = mirror {
                if let Some(amap) = a.as_object_mut() {
                    amap.insert(
                        "wallet_score_summary".to_string(),
                        super::obj_req(vec![
                            ("totalScore", m),
                            ("holderCount", Value::Null),
                            ("penalized", Value::Null),
                            ("penaltyReason", Value::Null),
                            ("concentration", Value::Null),
                        ]),
                    );
                }
            }
        }
    }
}

fn attach_zhuang_retail(analyses: &mut [Value]) {
    for a in analyses.iter_mut() {
        let hf = a
            .get("holding_factors")
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        let non_null = |k: &str| -> bool {
            match js::prop(Some(&hf), k) {
                Some(Value::Null) | None => false,
                Some(_) => true,
            }
        };
        let has_persisted = non_null("TPAPre_zhuangPct")
            || non_null("TPAPre_zhuangRetailRatio")
            || matches!(
                js::prop(Some(&hf), "TPAPre_zhuangRetailRatioInfinite"),
                Some(Value::Bool(true))
            )
            || non_null("TPAPre_zhuangHolderCount");
        let zr = if has_persisted {
            let f = |k: &str| nullish_to_null(js::prop(Some(&hf), k));
            let inf = matches!(
                js::prop(Some(&hf), "TPAPre_zhuangRetailRatioInfinite"),
                Some(Value::Bool(true))
            );
            super::obj_req(vec![
                ("TPAPre_zhuangPct", f("TPAPre_zhuangPct")),
                ("TPAPre_newWalletPct", f("TPAPre_newWalletPct")),
                ("TPAPre_retailPct", f("TPAPre_retailPct")),
                ("TPAPre_neutralPct", f("TPAPre_neutralPct")),
                ("TPAPre_zhuangRetailRatio", f("TPAPre_zhuangRetailRatio")),
                ("TPAPre_zhuangRetailRatioInfinite", Value::Bool(inf)),
                ("TPAPre_zhuangHolderCount", f("TPAPre_zhuangHolderCount")),
                ("TPAPre_zhuangScore", f("TPAPre_zhuangScore")),
                ("TPAPre_retailScore", f("TPAPre_retailScore")),
                ("TPAPre_newWalletScore", f("TPAPre_newWalletScore")),
                ("TPAPre_neutralScore", f("TPAPre_neutralScore")),
                ("TPAPre_minZR", f("TPAPre_minZR")),
                ("TPAPre_gapZR", f("TPAPre_gapZR")),
                ("source", Value::String("persisted".to_string())),
            ])
        } else {
            Value::Null
        };
        if let Some(amap) = a.as_object_mut() {
            amap.insert("zhuang_retail".to_string(), zr);
        }
    }
}

fn eval_expression(
    evaluator: &ConditionEvaluator,
    ast: &richer_strategy::Ast,
    analysis: &Value,
) -> bool {
    let hf = analysis
        .get("holding_factors")
        .filter(|v| matches!(v, Value::Object(_)))
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let ts = analysis
        .get("trigger_snapshot")
        .filter(|v| js::truthy(v))
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut factors = match hf {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    let analyzed = if factors.is_empty() { 0 } else { 1 };
    factors.insert("TPAAnalyzed".to_string(), Value::from(analyzed));
    let ts_val = |k: &str| nullish_to_null(js::prop(Some(&ts), k));
    factors.insert("ageSeconds".to_string(), ts_val("ageSeconds"));
    factors.insert("tradeCount".to_string(), ts_val("tradeCount"));
    factors.insert("buyBnb".to_string(), ts_val("buyBnb"));
    factors.insert("currentPriceBnb".to_string(), ts_val("currentPriceBnb"));
    factors.insert("blockDiff".to_string(), ts_val("blockDiff"));
    let fr = match FactorResults::from_fixture_json(&Value::Object(factors)) {
        Ok(f) => f,
        Err(_) => return false,
    };
    match evaluator.evaluate(ConditionInput::Ast(ast), &fr) {
        Ok(b) => b,
        Err(_) => false,
    }
}

fn safe_count(state: &WebAppState, q: Query) -> i64 {
    match repo::exec(state.db.as_ref(), q) {
        Ok(r) => r.count.unwrap_or(0),
        Err(_) => 0,
    }
}

fn sig_count_base(experiment_id: &str) -> Query {
    Query::count_head("strategy_signals")
        .eq_str("experiment_id", experiment_id)
        .eq_str("metadata->tpaGate->>status", "assessed")
}

fn fetch_all_rows(
    state: &WebAppState,
    experiment_id: &str,
    select_cols: &str,
    verdict: Option<&Value>,
    search: Option<&Value>,
) -> Result<Vec<Value>, String> {
    let mut last_token: Option<Value> = None;
    let mut rows: Vec<Value> = Vec::new();
    loop {
        let mut q = Query::select("token_position_analyses", select_cols)
            .eq_str("experiment_id", experiment_id)
            .order("token_address", true)
            .limit(1000);
        if let Some(lt) = &last_token {
            if js::truthy(lt) {
                q = q.gt("token_address", lt.clone());
            }
        }
        if let Some(v) = verdict {
            if js::truthy(v) {
                q = q.eq("verdict", v.clone());
            }
        }
        if let Some(v) = search {
            if js::truthy(v) {
                let pattern = format!("%{}%", js::to_string_js(v).trim());
                q = q.ilike("token_address", &pattern);
            }
        }
        let page = match repo::rows(state.db.as_ref(), q) {
            Ok(r) => r,
            Err(err) => return Err(format!("查询持仓分析失败: {}", err.message)),
        };
        let len = page.len();
        if let Some(last) = page.last() {
            last_token = last.get("token_address").cloned();
        }
        rows.extend(page);
        if len < 1000 {
            break;
        }
    }
    Ok(rows)
}

fn category_breakdown_from_rows(
    state: &WebAppState,
    rows: &[Value],
) -> Value {
    let addresses = signal_profile_addresses(rows);
    let profile_map = get_token_profiles_by_addresses(state, &addresses);
    let mut categories: Vec<(String, [i64; 3])> = Vec::new();
    let mut approve_all = 0i64;
    for r in rows {
        let cat = r
            .get("token_address")
            .and_then(Value::as_str)
            .and_then(|a| profile_map.get(a))
            .and_then(|p| p.get("category"))
            .cloned()
            .filter(js::truthy)
            .map(|v| js::to_string_js(&v))
            .unwrap_or_else(|| "__unclassified__".to_string());
        let idx = match categories.iter().position(|(c, _)| *c == cat) {
            Some(i) => i,
            None => {
                categories.push((cat, [0, 0, 0]));
                categories.len() - 1
            }
        };
        categories[idx].1[0] += 1;
        if matches!(r.get("verdict"), Some(Value::String(s)) if s == "approve") {
            categories[idx].1[1] += 1;
            approve_all += 1;
        } else if matches!(r.get("verdict"), Some(Value::String(s)) if s == "block") {
            categories[idx].1[2] += 1;
        }
    }
    let get_cat = |name: &str| -> (i64, i64, i64) {
        categories
            .iter()
            .find(|(c, _)| c == name)
            .map(|(_, v)| (v[0], v[1], v[2]))
            .unwrap_or((0, 0, 0))
    };
    let hm = get_cat("high_mcap");
    let wash = get_cat("wash");
    let high_pass = if hm.0 > 0 {
        let s = js::js_to_fixed((hm.1 as f64 / hm.0 as f64) * 100.0, 1);
        js::js_num_value(s.parse::<f64>().unwrap_or(f64::NAN))
    } else {
        Value::Null
    };
    let wash_share = if approve_all > 0 {
        let s = js::js_to_fixed((wash.1 as f64 / approve_all as f64) * 100.0, 1);
        js::js_num_value(s.parse::<f64>().unwrap_or(f64::NAN))
    } else {
        Value::Null
    };
    let mut cat_obj = Map::new();
    for (name, counts) in &categories {
        cat_obj.insert(
            name.clone(),
            super::obj_req(vec![
                ("total", Value::from(counts[0])),
                ("approve", Value::from(counts[1])),
                ("block", Value::from(counts[2])),
            ]),
        );
    }
    let core = super::obj_req(vec![
        ("highMcapPassRate", high_pass),
        ("washShareOfApproved", wash_share),
        ("highMcapTotal", Value::from(hm.0)),
        ("washApproved", Value::from(wash.1)),
        ("approveAll", Value::from(approve_all)),
    ]);
    super::obj_req(vec![
        ("categories", Value::Object(cat_obj)),
        ("coreMetrics", core),
    ])
}

fn get_verdict_condition(state: &WebAppState, experiment_id: &str) -> Value {
    let q = Query::select("experiments", "config")
        .eq_str("id", experiment_id)
        .single();
    let row = match repo::exec(state.db.as_ref(), q) {
        Ok(mut r) => match r.rows.pop() {
            Some(v) if js::truthy(&v) => v,
            _ => return Value::Null,
        },
        Err(_) => return Value::Null,
    };
    let mut config = row.get("config").cloned().unwrap_or(Value::Null);
    if let Value::String(s) = &config {
        match serde_json::from_str::<Value>(s) {
            Ok(v) => config = v,
            Err(_) => return Value::Null,
        }
    }
    let tpa = if js::truthy(&config) {
        js::prop(Some(&config), "tpaGate").cloned()
    } else {
        None
    };
    let cfg = match tpa {
        Some(v) if js::truthy(&v) => v,
        _ => Value::Object(Map::new()),
    };
    let cfg_js = JsVal::from_json_value(&cfg);
    match resolve_tpa_lines(&cfg_js) {
        Ok(lines) => Value::String(format!(
            "TPAPre_tokenScore <= {} OR TPAPre_zhuangRetailRatio <= {}",
            richer_core::jsnum::number_to_string(lines.score_thr),
            richer_core::jsnum::number_to_string(lines.ratio_thr)
        )),
        Err(_) => Value::Null,
    }
}

/// Combined summary with the exact JS microtask DB-call order:
/// A(sig count) → B(category fetch) → C/D/E(count branches) → F(legacy fetch
/// fallback) → G(profile query) → H(verdictCondition experiment read).
fn build_summary_and_verdict(
    state: &WebAppState,
    experiment_id: &str,
) -> (Value, Value) {
    // Call A
    let sig_total = safe_count(state, sig_count_base(experiment_id));
    // Call B: category fetch (all pages emitted before branch counts).
    let mut cat_rows = fetch_signal_analyses(state, experiment_id);
    // Calls C/D (or C/D/E)
    let base_summary = if sig_total > 0 {
        let approve = safe_count(
            state,
            sig_count_base(experiment_id).eq_str("metadata->tpaGate->>hit", "false"),
        );
        let block = safe_count(
            state,
            sig_count_base(experiment_id).eq_str("metadata->tpaGate->>hit", "true"),
        );
        super::obj_req(vec![
            ("total", Value::from(sig_total)),
            ("approve", Value::from(approve)),
            ("block", Value::from(block)),
        ])
    } else {
        let base = || {
            Query::count_head("token_position_analyses").eq_str("experiment_id", experiment_id)
        };
        let total = safe_count(state, base());
        let approve = safe_count(state, base().eq_str("verdict", "approve"));
        let block = safe_count(state, base().eq_str("verdict", "block"));
        super::obj_req(vec![
            ("total", Value::from(total)),
            ("approve", Value::from(approve)),
            ("block", Value::from(block)),
        ])
    };
    // Call F if category new source returned no rows. `_getCategoryBreakdown`
    // catches any failure → {categories:{}, coreMetrics:{}}.
    let mut cat_failed = false;
    if cat_rows.is_empty() {
        match fetch_all_rows(state, experiment_id, "token_address,verdict", None, None) {
            Ok(rows) => cat_rows = rows,
            Err(_) => {
                cat_failed = true;
                cat_rows = Vec::new();
            }
        }
    }
    let cat = if cat_failed {
        super::obj_req(vec![
            ("categories", Value::Object(Map::new())),
            ("coreMetrics", Value::Object(Map::new())),
        ])
    } else {
        // Call G (profiles) + build categories (failure of profiles silently {}).
        category_breakdown_from_rows(state, &cat_rows)
    };
    // Merge { ...base, ...cat }
    let mut merged = Map::new();
    if let Value::Object(m) = base_summary {
        for (k, v) in m {
            merged.insert(k, v);
        }
    }
    if let Value::Object(m) = cat {
        for (k, v) in m {
            merged.insert(k, v);
        }
    }
    // Call H
    let verdict_condition = get_verdict_condition(state, experiment_id);
    (Value::Object(merged), verdict_condition)
}

fn sort_created_desc(rows: &mut [Value]) {
    rows.sort_by(|a, b| {
        let key = |v: &Value| -> String {
            match v.get("created_at") {
                Some(x) if js::truthy(x) => js::to_string_js(x),
                _ => String::new(),
            }
        };
        let ka = key(a);
        let kb = key(b);
        // JS: String(b.created_at||'').localeCompare(String(a.created_at||''))
        js::string_cmp_js(&kb, &ka)
    });
}

fn slice_rows(rows: &[Value], offset: usize, limit: usize) -> Vec<Value> {
    if offset >= rows.len() {
        return Vec::new();
    }
    let end = (offset + limit).min(rows.len());
    rows[offset..end].to_vec()
}

fn parse_limit(v: Option<&Value>) -> usize {
    let parsed = js::js_parse_int(v, None);
    let x = if parsed.is_nan() || parsed == 0.0 {
        200.0
    } else {
        parsed
    };
    let clamped = x.max(1.0).min(1000.0);
    clamped as usize
}

fn parse_offset(v: Option<&Value>) -> usize {
    let parsed = js::js_parse_int(v, None);
    let x = if parsed.is_nan() || parsed == 0.0 {
        0.0
    } else {
        parsed
    };
    x.max(0.0) as usize
}

pub struct AnalysesOpts {
    pub verdict: Option<Value>,
    pub limit: Option<Value>,
    pub offset: Option<Value>,
    pub profile_category: Option<Value>,
    pub search: Option<Value>,
    pub expression: Option<Value>,
}

fn get_analyses_result(state: &WebAppState, experiment_id: &str, opts: &AnalysesOpts) -> Value {
    let limit = parse_limit(opts.limit.as_ref());
    let offset = parse_offset(opts.offset.as_ref());
    let profile_category: Option<Value> = opts
        .profile_category
        .as_ref()
        .filter(|v| js::truthy(v))
        .cloned();
    let expression: Option<String> = opts
        .expression
        .as_ref()
        .filter(|v| js::truthy(v))
        .map(|v| js::to_string_js(v).trim().to_string())
        .filter(|s| !s.is_empty());
    let mut evaluator: Option<ConditionEvaluator> = None;
    let mut ast: Option<std::sync::Arc<richer_strategy::Ast>> = None;
    let mut expr_error: Option<String> = None;
    if let Some(expr) = &expression {
        let ev = ConditionEvaluator::new();
        match ev.parse_condition(expr) {
            Ok(a) => {
                ast = Some(a);
                evaluator = Some(ev);
            }
            Err(e) => {
                expr_error = Some(if e.message().is_empty() {
                    "表达式语法错误".to_string()
                } else {
                    e.message().to_string()
                });
            }
        }
    }
    // New source first.
    let mut sig_rows = fetch_signal_analyses(state, experiment_id);
    if !sig_rows.is_empty() {
        sort_created_desc(&mut sig_rows);
        let addresses = signal_profile_addresses(&sig_rows);
        let profile_map = get_token_profiles_by_addresses(state, &addresses);
        merge_token_profiles(&mut sig_rows, &profile_map);
        normalize_holding_factors(&mut sig_rows);
        slim_wallet_score_summaries(&mut sig_rows);
        attach_zhuang_retail(&mut sig_rows);
        let mut filtered = sig_rows;
        if let Some(v) = opts.verdict.as_ref().filter(|v| js::truthy(v)) {
            filtered.retain(|a| a.get("verdict").map(|x| js_strict_eq(x, v)).unwrap_or(false));
        }
        if let Some(s) = opts.search.as_ref().filter(|v| js::truthy(v)) {
            let needle = js::to_string_js(s).trim().to_lowercase();
            filtered.retain(|a| {
                let addr = match a.get("token_address") {
                    Some(v) if js::truthy(v) => js::to_string_js(v),
                    _ => String::new(),
                };
                addr.to_lowercase().contains(&needle)
            });
        }
        if let Some(pc) = &profile_category {
            let is_unclassified = matches!(pc, Value::String(s) if s == "__unclassified__");
            filtered.retain(|a| {
                let c = a.get("token_profile_category");
                if is_unclassified {
                    !js::truthy_opt(c)
                } else {
                    c.map(|x| js_strict_eq(x, pc)).unwrap_or(false)
                }
            });
        }
        if let (Some(ev), Some(a)) = (evaluator.as_ref(), ast.as_ref()) {
            filtered.retain(|row| eval_expression(ev, a.as_ref(), row));
        }
        let (summary, verdict_condition) = build_summary_and_verdict(state, experiment_id);
        let filtered_total = filtered.len();
        let analyses = slice_rows(&filtered, offset, limit);
        return super::obj_req(vec![
            ("success", Value::Bool(true)),
            (
                "data",
                super::obj_req(vec![
                    ("analyses", Value::Array(analyses)),
                    ("summary", summary),
                    ("verdictCondition", verdict_condition),
                    ("limit", Value::from(limit)),
                    ("offset", Value::from(offset)),
                    ("filteredTotal", Value::from(filtered_total)),
                    (
                        "exprError",
                        match expr_error {
                            Some(m) => Value::String(m),
                            None => Value::Null,
                        },
                    ),
                ]),
            ),
        ]);
    }
    // Legacy source: memory-filter path (profileCategory || expression).
    if profile_category.is_some() || expression.is_some() {
        let mut all = match fetch_all_rows(
            state,
            experiment_id,
            SELECT_COLS,
            opts.verdict.as_ref(),
            opts.search.as_ref(),
        ) {
            Ok(rows) => rows,
            Err(msg) => return failure(&msg),
        };
        sort_created_desc(&mut all);
        let addresses = signal_profile_addresses(&all);
        let profile_map = get_token_profiles_by_addresses(state, &addresses);
        merge_token_profiles(&mut all, &profile_map);
        normalize_holding_factors(&mut all);
        slim_wallet_score_summaries(&mut all);
        attach_zhuang_retail(&mut all);
        let mut filtered = all;
        if let Some(pc) = &profile_category {
            let is_unclassified = matches!(pc, Value::String(s) if s == "__unclassified__");
            filtered.retain(|a| {
                let c = a.get("token_profile_category");
                if is_unclassified {
                    !js::truthy_opt(c)
                } else {
                    c.map(|x| js_strict_eq(x, pc)).unwrap_or(false)
                }
            });
        }
        if let (Some(ev), Some(a)) = (evaluator.as_ref(), ast.as_ref()) {
            filtered.retain(|row| eval_expression(ev, a.as_ref(), row));
        }
        let (summary, verdict_condition) = build_summary_and_verdict(state, experiment_id);
        let filtered_total = filtered.len();
        let analyses = slice_rows(&filtered, offset, limit);
        return super::obj_req(vec![
            ("success", Value::Bool(true)),
            (
                "data",
                super::obj_req(vec![
                    ("analyses", Value::Array(analyses)),
                    ("summary", summary),
                    ("verdictCondition", verdict_condition),
                    ("limit", Value::from(limit)),
                    ("offset", Value::from(offset)),
                    ("filteredTotal", Value::from(filtered_total)),
                    (
                        "exprError",
                        match expr_error {
                            Some(m) => Value::String(m),
                            None => Value::Null,
                        },
                    ),
                ]),
            ),
        ]);
    }
    // Legacy DB-filter path.
    let mut q = Query::select("token_position_analyses", SELECT_COLS)
        .eq_str("experiment_id", experiment_id)
        .order("created_at", false)
        .range(offset as i64, offset as i64 + limit as i64 - 1);
    if let Some(v) = opts.verdict.as_ref().filter(|v| js::truthy(v)) {
        q = q.eq("verdict", v.clone());
    }
    if let Some(v) = opts.search.as_ref().filter(|v| js::truthy(v)) {
        let pattern = format!("%{}%", js::to_string_js(v).trim());
        q = q.ilike("token_address", &pattern);
    }
    let mut analyses = match repo::rows(state.db.as_ref(), q) {
        Ok(rows) => rows,
        Err(err) => return failure(&format!("查询持仓分析失败: {}", err.message)),
    };
    let addresses = signal_profile_addresses(&analyses);
    let profile_map = get_token_profiles_by_addresses(state, &addresses);
    merge_token_profiles(&mut analyses, &profile_map);
    normalize_holding_factors(&mut analyses);
    slim_wallet_score_summaries(&mut analyses);
    attach_zhuang_retail(&mut analyses);
    let (summary, verdict_condition) = build_summary_and_verdict(state, experiment_id);
    super::obj_req(vec![
        ("success", Value::Bool(true)),
        (
            "data",
            super::obj_req(vec![
                ("analyses", Value::Array(analyses)),
                ("summary", summary),
                ("verdictCondition", verdict_condition),
                ("limit", Value::from(limit)),
                ("offset", Value::from(offset)),
            ]),
        ),
    ])
}

fn get_analysis_result(state: &WebAppState, experiment_id: &str, token_address: &str) -> Value {
    let sig_q = Query::select("strategy_signals", "id,token_address,metadata,created_at")
        .eq_str("experiment_id", experiment_id)
        .eq_str("token_address", token_address)
        .eq_str("metadata->tpaGate->>status", "assessed")
        .order("id", false)
        .limit(1);
    let sig_rows = match repo::rows(state.db.as_ref(), sig_q) {
        Ok(r) => r,
        Err(err) => {
            return failure(&format!("查询持仓分析详情失败: {}", err.message));
        }
    };
    if let Some(s) = sig_rows.first() {
        return match map_signal_to_analysis(s) {
            Ok(a) => super::obj_req(vec![
                ("success", Value::Bool(true)),
                ("data", a),
            ]),
            Err(msg) => failure(&msg),
        };
    }
    let old_q = Query::select("token_position_analyses", "*")
        .eq_str("experiment_id", experiment_id)
        .eq_str("token_address", token_address)
        .order("trigger_no", false)
        .limit(1);
    match repo::rows(state.db.as_ref(), old_q) {
        Ok(mut rows) => {
            let data = if rows.is_empty() {
                Value::Null
            } else {
                rows.remove(0)
            };
            super::obj_req(vec![
                ("success", Value::Bool(true)),
                ("data", data),
            ])
        }
        Err(err) => failure(&format!("查询持仓分析详情失败: {}", err.message)),
    }
}

// ───────────────────────── routes ─────────────────────────

pub fn list_position_analysis(state: &WebAppState, req: &Request) -> Response {
    let experiment_id_val = super::qv(req, "experimentId");
    let exp_id = match &experiment_id_val {
        Some(v) if js::truthy(v) => js::to_string_js(v),
        _ => return super::error_json(400, "缺少必需参数: experimentId"),
    };
    let opts = AnalysesOpts {
        verdict: super::qv(req, "verdict"),
        limit: super::qv(req, "limit"),
        offset: super::qv(req, "offset"),
        profile_category: super::qv(req, "profileCategory"),
        search: super::qv(req, "search"),
        expression: super::qv(req, "expression"),
    };
    let result = get_analyses_result(state, &exp_id, &opts);
    super::json_response(200, &result)
}

pub fn position_analysis_detail(state: &WebAppState, req: &Request) -> Response {
    let exp_val = super::qv(req, "experimentId");
    let tok_val = super::qv(req, "tokenAddress");
    let exp_id = match &exp_val {
        Some(v) if js::truthy(v) => js::to_string_js(v),
        _ => return super::error_json(400, "缺少必需参数: experimentId, tokenAddress"),
    };
    let token = match &tok_val {
        Some(v) if js::truthy(v) => js::to_string_js(v),
        _ => return super::error_json(400, "缺少必需参数: experimentId, tokenAddress"),
    };
    let result = get_analysis_result(state, &exp_id, &token);
    super::json_response(200, &result)
}
