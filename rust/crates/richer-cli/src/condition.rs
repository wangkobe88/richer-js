//! `richer parity condition` / `richer parity condition-bench` — JS↔Rust
//! ConditionEvaluator fixture-op replay + micro benchmark driver.
//!
//! 本模块只做协议分派（与 `richer-strategy/tests/condition_fixtures_parity.rs`
//! 同形的 op 壳子）与批量 I/O；所有语义一律调用 `richer-strategy` 公开 API，
//! 编码复用 `JsValue::from_fixture_json` / `to_fixture_json` /
//! `ConditionError::to_fixture_json` / `FactorResults::from_fixture_json` /
//! `KnownKeysOwned::from_fixture_json` / `AvailableFactorIdsOwned::from_fixture_json`
//! / `AgeRange::to_json_value`（schemaVersion 1）。

use std::collections::BTreeSet;
use std::io::{self, Read, Write};
use std::sync::Arc;
use std::time::Instant;

use richer_strategy::{
    AgeRange, Ast, AvailableFactorIdsOwned, ConditionError, ConditionEvaluator, FactorResults,
    JsValue, KnownKeysOwned, ValidationResult,
};
use serde_json::{json, Map, Value};

// ─────────────────────────────────────────────────────────────────────────────
// Case normalization / decode helpers
// ─────────────────────────────────────────────────────────────────────────────

fn normalize_input(case: &Value) -> Result<Map<String, Value>, String> {
    let mut input: Map<String, Value> = if let Some(inp) = case.get("input") {
        inp.as_object()
            .cloned()
            .ok_or_else(|| "input 必须是对象".to_string())?
    } else {
        case.as_object()
            .cloned()
            .ok_or_else(|| "用例必须是 JSON 对象".to_string())?
    };
    // 平铺形状（{id,op,condition,conditionKind,factorResults,knownKeys}）与
    // {input:{...}} 形状均可；顶层字段只在 input 缺键时回填。
    for key in [
        "condition",
        "value",
        "conditionKind",
        "factors",
        "factorResults",
        "knownKeys",
        "availableFactorIds",
    ] {
        if !input.contains_key(key) {
            if let Some(v) = case.get(key) {
                input.insert(key.to_string(), v.clone());
            }
        }
    }
    if !input.contains_key("factors") {
        if let Some(v) = input.get("factorResults").cloned() {
            input.insert("factors".to_string(), v);
        }
    }
    Ok(input)
}

fn decode_condition(input: &Map<String, Value>) -> Result<JsValue, String> {
    let raw = input
        .get("condition")
        .or_else(|| input.get("value"))
        .ok_or_else(|| "input 缺 condition/value 字段".to_string())?;
    JsValue::from_fixture_json(raw)
}

fn condition_kind(input: &Map<String, Value>, decoded: &JsValue) -> String {
    if let Some(kind) = input.get("conditionKind").and_then(Value::as_str) {
        if !kind.is_empty() {
            return kind.to_string();
        }
    }
    if matches!(decoded, JsValue::String(_)) {
        "string".to_string()
    } else {
        "ast".to_string()
    }
}

fn decode_factors(input: &Map<String, Value>) -> Result<FactorResults, String> {
    match input.get("factors") {
        Some(raw) => FactorResults::from_fixture_json(raw),
        None => Ok(FactorResults::Undefined),
    }
}

fn decode_known(input: &Map<String, Value>) -> Result<KnownKeysOwned, String> {
    KnownKeysOwned::from_fixture_json(input.get("knownKeys"))
}

fn decode_available(input: &Map<String, Value>) -> Result<AvailableFactorIdsOwned, String> {
    AvailableFactorIdsOwned::from_fixture_json(input.get("availableFactorIds"))
}

fn encode_opt_bool(value: Option<bool>) -> Value {
    match value {
        Some(true) => Value::Bool(true),
        Some(false) => Value::Bool(false),
        None => Value::Null,
    }
}

fn encode_tri_result(result: Result<Option<bool>, ConditionError>) -> Value {
    match result {
        Ok(value) => encode_opt_bool(value),
        Err(e) => e.to_fixture_json(),
    }
}

fn encode_bool_result(result: Result<bool, ConditionError>) -> Value {
    match result {
        Ok(value) => Value::Bool(value),
        Err(e) => e.to_fixture_json(),
    }
}

fn encode_age_range(range: Option<AgeRange>) -> Value {
    match range {
        Some(r) => r.to_json_value(),
        None => Value::Null,
    }
}

fn sorted_keys_json(set: BTreeSet<String>) -> Value {
    let mut keys: Vec<String> = set.into_iter().collect();
    keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    Value::Array(keys.into_iter().map(Value::String).collect())
}

fn ast_of_condition(ce: &ConditionEvaluator, cond: &JsValue) -> Result<Ast, ConditionError> {
    match cond {
        JsValue::String(s) => ce.parse_condition(s).map(|a| a.as_ref().clone()),
        other => Ok(Ast::from_js_value(other)),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// cacheSemantics / clearCache (same shapes as fixtures edge-syntax-eval)
// ─────────────────────────────────────────────────────────────────────────────

fn run_cache_semantics(input: &Map<String, Value>) -> Result<Value, String> {
    let first = JsValue::from_fixture_json(
        input
            .get("first")
            .ok_or_else(|| "cacheSemantics 缺 first".to_string())?,
    )?;
    let second = JsValue::from_fixture_json(
        input
            .get("second")
            .ok_or_else(|| "cacheSemantics 缺 second".to_string())?,
    )?;
    let third = JsValue::from_fixture_json(
        input
            .get("third")
            .ok_or_else(|| "cacheSemantics 缺 third".to_string())?,
    )?;
    let broken = JsValue::from_fixture_json(
        input
            .get("broken")
            .ok_or_else(|| "cacheSemantics 缺 broken".to_string())?,
    )?;
    let factors = decode_factors(input)?;

    let ce = ConditionEvaluator::new();
    let ast1 = ce
        .parse_condition_js(&first)
        .map_err(|e| format!("cacheSemantics parse first 失败: {e}"))?;
    let ast2 = ce
        .parse_condition_js(&second)
        .map_err(|e| format!("cacheSemantics parse second 失败: {e}"))?;
    let ast3 = ce
        .parse_condition_js(&third)
        .map_err(|e| format!("cacheSemantics parse third 失败: {e}"))?;
    let same_ref_first_second = Arc::ptr_eq(&ast1, &ast2);
    let same_ref_first_third = Arc::ptr_eq(&ast1, &ast3);
    let tri_before = encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeysOwned::All.as_known()));

    ce.clear_cache();
    let ast4 = ce
        .parse_condition_js(&first)
        .map_err(|e| format!("cacheSemantics parse first(after clear) 失败: {e}"))?;
    let same_ref_after_clear = Arc::ptr_eq(&ast4, &ast1);
    let tri_after_old = encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeysOwned::All.as_known()));
    let tri_after_new = encode_tri_result(ce.evaluate_tri_arc(&ast4, &factors, KnownKeysOwned::All.as_known()));

    let ce2 = ConditionEvaluator::new();
    let e1 = ce2.parse_condition_js(&broken);
    let e2 = ce2.parse_condition_js(&broken);
    let broken_both_throw = e1.is_err() && e2.is_err();
    let broken_second_same_error = match (&e1, &e2) {
        (Err(a), Err(b)) => a.to_fixture_json() == b.to_fixture_json(),
        _ => false,
    };
    let broken_error = match &e1 {
        Err(e) => e.to_fixture_json(),
        Ok(_) => Value::Null,
    };

    Ok(json!({
        "sameRefFirstSecond": same_ref_first_second,
        "sameRefFirstThird": same_ref_first_third,
        "astFirst": ast1.to_json_value(),
        "secondAst": ast2.to_json_value(),
        "triBeforeClear": tri_before,
        "sameRefAfterClear": same_ref_after_clear,
        "astAfterClear": ast4.to_json_value(),
        "astAfterClearEqualsBefore": ast1.to_json_value() == ast4.to_json_value(),
        "triAfterClearOldAst": tri_after_old,
        "triAfterClearNewAst": tri_after_new,
        "brokenBothThrow": broken_both_throw,
        "brokenSecondSameError": broken_second_same_error,
        "brokenError": broken_error,
    }))
}

fn run_clear_cache(input: &Map<String, Value>) -> Result<Value, String> {
    let condition = decode_condition(input)?;
    let factors = decode_factors(input)?;

    let ce = ConditionEvaluator::new();
    let ast1 = ce
        .parse_condition_js(&condition)
        .map_err(|e| format!("clearCache parse 失败: {e}"))?;
    let ast2 = ce
        .parse_condition_js(&condition)
        .map_err(|e| format!("clearCache parse#2 失败: {e}"))?;
    let same_ref_before = Arc::ptr_eq(&ast1, &ast2);
    let tri_before = encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeysOwned::All.as_known()));
    let eval_before = encode_bool_result(ce.evaluate_js(&condition, &factors));

    ce.clear_cache();
    let ast3 = ce
        .parse_condition_js(&condition)
        .map_err(|e| format!("clearCache parse(after clear) 失败: {e}"))?;
    let same_ref_after_clear = Arc::ptr_eq(&ast3, &ast1);
    let ast_after_equals_before = ast1.to_json_value() == ast3.to_json_value();
    let eval_after = encode_bool_result(ce.evaluate_js(&condition, &factors));
    let tri_after_old = encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeysOwned::All.as_known()));
    let tri_after_new = encode_tri_result(ce.evaluate_tri_arc(&ast3, &factors, KnownKeysOwned::All.as_known()));

    Ok(json!({
        "sameRefBefore": same_ref_before,
        "sameRefAfterClear": same_ref_after_clear,
        "astBefore": ast1.to_json_value(),
        "astAfterClear": ast3.to_json_value(),
        "astAfterEqualsBefore": ast_after_equals_before,
        "evaluateBefore": eval_before,
        "evaluateAfterClear": eval_after,
        "triBeforeClear": tri_before,
        "triAfterClearOldAst": tri_after_old,
        "triAfterClearNewAst": tri_after_new,
    }))
}

// ─────────────────────────────────────────────────────────────────────────────
// Op dispatch
// ─────────────────────────────────────────────────────────────────────────────

pub fn run_condition_case(case: &Value) -> Result<Value, String> {
    let input = normalize_input(case)?;
    let op = case
        .get("op")
        .and_then(Value::as_str)
        .unwrap_or("evaluate");

    let ce = ConditionEvaluator::new();
    match op {
        "parseCondition" => {
            let cond = decode_condition(&input)?;
            Ok(match ce.parse_condition_js(&cond) {
                Ok(ast) => json!({ "ast": ast.to_json_value() }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "evaluate" => {
            let cond = decode_condition(&input)?;
            let factors = decode_factors(&input)?;
            Ok(match ce.evaluate_js(&cond, &factors) {
                Ok(value) => json!({ "value": value }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "evaluateNode" => {
            let cond = decode_condition(&input)?;
            let factors = decode_factors(&input)?;
            let ast = Ast::from_js_value(&cond);
            Ok(match ce.evaluate_node(&ast, &factors) {
                Ok(value) => json!({ "value": value }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "evaluateTri" => {
            let cond = decode_condition(&input)?;
            let factors = decode_factors(&input)?;
            let known = decode_known(&input)?;
            match ce.evaluate_tri_js(&cond, &factors, known.as_known()) {
                Ok(value) => Ok(json!({ "tri": encode_opt_bool(value) })),
                Err(e) => Ok(e.to_fixture_json()),
            }
        }
        "evaluateTriRef" => {
            let cond = decode_condition(&input)?;
            let factors = decode_factors(&input)?;
            let known = decode_known(&input)?;
            Ok(match ast_of_condition(&ce, &cond) {
                Err(e) => e.to_fixture_json(),
                Ok(ast) => match ce.evaluate_node_tri(&ast, &factors, known.as_known()) {
                    Ok(value) => json!({ "tri": encode_opt_bool(value) }),
                    Err(e) => e.to_fixture_json(),
                },
            })
        }
        "validateCondition" => {
            let cond = decode_condition(&input)?;
            let kind = condition_kind(&input, &cond);
            let avail = decode_available(&input)?;
            let result: Result<ValidationResult, ConditionError> = if kind == "string" {
                match ce.parse_condition_js(&cond) {
                    Ok(ast) => ce.validate_condition_with(&ast, avail.as_available()),
                    Err(e) => Err(e),
                }
            } else {
                ce.validate_condition_js_value(&cond, avail.as_available())
            };
            Ok(match result {
                Ok(v) => json!({ "valid": v.valid, "errors": v.errors }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "collectFactorKeys" => {
            let cond = decode_condition(&input)?;
            Ok(match ConditionEvaluator::collect_factor_keys_js_value(&cond) {
                Ok(set) => json!({ "keys": sorted_keys_json(set) }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "extractBuyRangeFromCondition" => {
            let cond = decode_condition(&input)?;
            let range = ConditionEvaluator::extract_buy_range_from_js_value(&cond);
            Ok(json!({ "range": encode_age_range(range) }))
        }
        "walkBuyRange" => {
            let cond = decode_condition(&input)?;
            let range = ConditionEvaluator::walk_buy_range_js(&cond);
            Ok(json!({ "range": encode_age_range(range) }))
        }
        "evaluateWithScore" => {
            let cond = decode_condition(&input)?;
            let factors = decode_factors(&input)?;
            Ok(match ce.evaluate_with_score_js(&cond, &factors) {
                Ok(score) => json!({ "score": JsValue::Number(score).to_fixture_json() }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "cacheSemantics" => run_cache_semantics(&input),
        "clearCache" => run_clear_cache(&input),
        other => Err(format!("未知 op: {other}")),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Batch stdin/stdout driver
// ─────────────────────────────────────────────────────────────────────────────

fn read_stdin_all() -> Result<String, String> {
    let mut s = String::new();
    io::stdin()
        .read_to_string(&mut s)
        .map_err(|e| format!("读取 stdin 失败: {e}"))?;
    Ok(s)
}

/// Accepts either a JSON array of case objects or JSONL (one case per line).
fn parse_case_stream(text: &str) -> Result<Vec<Value>, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("stdin 为空".to_string());
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::Array(items)) => Ok(items),
        Ok(v @ Value::Object(_)) => Ok(vec![v]),
        Ok(_) => Err("stdin JSON 顶层必须是数组或对象".to_string()),
        Err(_) => {
            let mut out = Vec::new();
            for (idx, line) in text.lines().enumerate() {
                let line_trimmed = line.trim();
                if line_trimmed.is_empty() {
                    continue;
                }
                let v: Value = serde_json::from_str(line_trimmed)
                    .map_err(|e| format!("stdin JSONL 第 {} 行解析失败: {e}", idx + 1))?;
                out.push(v);
            }
            if out.is_empty() {
                return Err("stdin 无有效 JSONL 用例".to_string());
            }
            Ok(out)
        }
    }
}

/// Returns process exit code: 0 success, 1 per-case harness error, 2 input error.
pub fn run_batch() -> i32 {
    let text = match read_stdin_all() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("richer parity condition: {e}");
            return 2;
        }
    };
    let cases = match parse_case_stream(&text) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("richer parity condition: {e}");
            return 2;
        }
    };

    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut had_error = false;
    for case in &cases {
        let id = case.get("id").cloned().unwrap_or(Value::Null);
        let record = match run_condition_case(case) {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(message) => {
                had_error = true;
                json!({ "id": id, "error": message })
            }
        };
        if let Err(e) = writeln!(out, "{record}") {
            eprintln!("richer parity condition: 写 stdout 失败: {e}");
            return 2;
        }
    }
    if let Err(e) = out.flush() {
        eprintln!("richer parity condition: flush stdout 失败: {e}");
        return 2;
    }
    if had_error {
        1
    } else {
        0
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Micro benchmark driver (`parity condition-bench`)
// ─────────────────────────────────────────────────────────────────────────────

const FNV_OFFSET: u32 = 0x811c9dc5;
const FNV_PRIME: u32 = 0x01000193;

fn fnv_code(hash: &mut u32, code: u8) {
    *hash ^= code as u32;
    *hash = hash.wrapping_mul(FNV_PRIME);
}

struct BenchFrame {
    factors: FactorResults,
    known: KnownKeysOwned,
}

fn bench_hash_hex(hash: u32) -> String {
    format!("0x{:08x}", hash)
}

pub fn run_bench() -> i32 {
    let text = match read_stdin_all() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("richer parity condition-bench: {e}");
            return 2;
        }
    };
    let spec: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("richer parity condition-bench: stdin JSON 解析失败: {e}");
            return 2;
        }
    };
    match run_bench_spec(&spec) {
        Ok(out) => {
            println!("{out}");
            0
        }
        Err(e) => {
            if e.starts_with("BENCH_INPUT:") {
                eprintln!("richer parity condition-bench: {e}");
                2
            } else {
                eprintln!("richer parity condition-bench: {e}");
                1
            }
        }
    }
}

fn run_bench_spec(spec: &Value) -> Result<Value, String> {
    let expressions: Vec<String> = match spec.get("expressions").and_then(Value::as_array) {
        Some(arr) => {
            let mut out = Vec::with_capacity(arr.len());
            for (i, v) in arr.iter().enumerate() {
                let s = v
                    .as_str()
                    .ok_or_else(|| format!("BENCH_INPUT: expressions[{i}] 必须是字符串"))?;
                out.push(s.to_string());
            }
            out
        }
        None => return Err("BENCH_INPUT: 缺 expressions 数组".to_string()),
    };
    if expressions.is_empty() {
        return Err("BENCH_INPUT: expressions 不能为空".to_string());
    }
    let frames_raw = match spec.get("frames").and_then(Value::as_array) {
        Some(arr) if !arr.is_empty() => arr,
        Some(_) => return Err("BENCH_INPUT: frames 不能为空".to_string()),
        None => return Err("BENCH_INPUT: 缺 frames 数组".to_string()),
    };
    let iters = spec.get("iters").and_then(Value::as_u64).unwrap_or(5);
    let warmup = spec.get("warmup").and_then(Value::as_u64).unwrap_or(1);
    if iters == 0 {
        return Err("BENCH_INPUT: iters 必须 ≥1".to_string());
    }
    let valid_modes = ["evaluate", "evaluateTri", "evaluateAst", "evaluateTriAst"];
    let mut modes: Vec<String> = match spec.get("modes") {
        Some(Value::Array(items)) => {
            let mut out = Vec::new();
            for item in items {
                let s = item
                    .as_str()
                    .ok_or_else(|| "BENCH_INPUT: modes 元素必须是字符串".to_string())?;
                if !valid_modes.contains(&s) {
                    return Err(format!("BENCH_INPUT: 未知 mode {s:?}"));
                }
                out.push(s.to_string());
            }
            out
        }
        Some(_) => return Err("BENCH_INPUT: modes 必须是数组".to_string()),
        None => vec!["evaluate".to_string(), "evaluateTri".to_string()],
    };
    if modes.is_empty() {
        modes = vec!["evaluate".to_string(), "evaluateTri".to_string()];
    }

    // Optional pre-parsed ASTs (same order as expressions) for evaluateAst /
    // evaluateTriAst modes (production StrategyEngine holds AST objects).
    let mut asts: Option<Vec<Arc<Ast>>> = None;
    if let Some(ast_raw) = spec.get("astExpressions") {
        let arr = ast_raw
            .as_array()
            .ok_or_else(|| "BENCH_INPUT: astExpressions 必须是数组".to_string())?;
        if arr.len() != expressions.len() {
            return Err(format!(
                "BENCH_INPUT: astExpressions 长度 {} 与 expressions 长度 {} 不符",
                arr.len(),
                expressions.len()
            ));
        }
        let mut decoded = Vec::with_capacity(arr.len());
        for (i, raw) in arr.iter().enumerate() {
            let js = JsValue::from_fixture_json(raw)
                .map_err(|e| format!("BENCH_INPUT: astExpressions[{i}] 解码失败: {e}"))?;
            decoded.push(Arc::new(Ast::from_js_value(&js)));
        }
        asts = Some(decoded);
    }
    let needs_ast = modes
        .iter()
        .any(|m| m == "evaluateAst" || m == "evaluateTriAst");
    if needs_ast && asts.is_none() {
        return Err("BENCH_INPUT: AST 模式需要 astExpressions 数组".to_string());
    }

    let mut frames: Vec<BenchFrame> = Vec::with_capacity(frames_raw.len());
    for (i, fr) in frames_raw.iter().enumerate() {
        let obj = fr
            .as_object()
            .ok_or_else(|| format!("BENCH_INPUT: frames[{i}] 必须是对象"))?;
        let factors_raw = obj
            .get("factors")
            .ok_or_else(|| format!("BENCH_INPUT: frames[{i}] 缺 factors"))?;
        let factors = FactorResults::from_fixture_json(factors_raw)
            .map_err(|e| format!("BENCH_INPUT: frames[{i}].factors 解码失败: {e}"))?;
        let known = KnownKeysOwned::from_fixture_json(obj.get("knownKeys"))
            .map_err(|e| format!("BENCH_INPUT: frames[{i}].knownKeys 解码失败: {e}"))?;
        frames.push(BenchFrame { factors, known });
    }

    let ce = ConditionEvaluator::new();
    for (i, expr) in expressions.iter().enumerate() {
        ce.parse_condition(expr)
            .map_err(|e| format!("BENCH_INPUT: expressions[{i}] 解析失败: {e}"))?;
    }

    let evals_per_iter: u64 = (expressions.len() as u64) * (frames.len() as u64);
    let mut results = Map::new();

    for mode in &modes {
        // Warmup pass (populates tri compiled plan cache + touches parse cache)
        for _ in 0..warmup {
            let _hash = run_bench_pass(&ce, &expressions, &frames, mode, asts.as_deref());
        }
        let mut iters_ns: Vec<u64> = Vec::with_capacity(iters as usize);
        let mut final_hash = 0u32;
        for _ in 0..iters {
            let t0 = Instant::now();
            let hash = run_bench_pass(&ce, &expressions, &frames, mode, asts.as_deref());
            let elapsed = t0.elapsed().as_nanos() as u64;
            iters_ns.push(elapsed);
            final_hash = hash;
        }
        results.insert(
            mode.clone(),
            json!({
                "evalsPerIter": evals_per_iter,
                "itersNs": iters_ns,
                "checksum": bench_hash_hex(final_hash),
            }),
        );
    }

    Ok(json!({
        "expressions": expressions.len(),
        "frames": frames.len(),
        "iters": iters,
        "warmup": warmup,
        "evalsPerIter": evals_per_iter,
        "results": results,
    }))
}

fn run_bench_pass(
    ce: &ConditionEvaluator,
    expressions: &[String],
    frames: &[BenchFrame],
    mode: &str,
    asts: Option<&[Arc<Ast>]>,
) -> u32 {
    let mut hash = FNV_OFFSET;
    match mode {
        "evaluate" => {
            for expr in expressions {
                for fr in frames {
                    let code = match ce.evaluate_str(expr, &fr.factors) {
                        Ok(true) => 1u8,
                        Ok(false) => 0u8,
                        Err(_) => 3u8,
                    };
                    fnv_code(&mut hash, std::hint::black_box(code));
                }
            }
        }
        "evaluateTri" => {
            for expr in expressions {
                for fr in frames {
                    let code = match ce.evaluate_tri_str(expr, &fr.factors, fr.known.as_known()) {
                        Ok(Some(true)) => 1u8,
                        Ok(Some(false)) => 0u8,
                        Ok(None) => 2u8,
                        Err(_) => 3u8,
                    };
                    fnv_code(&mut hash, std::hint::black_box(code));
                }
            }
        }
        "evaluateAst" => {
            let Some(asts) = asts else { return hash; };
            for ast in asts {
                for fr in frames {
                    let code = match ce.evaluate_ast(ast.as_ref(), &fr.factors) {
                        Ok(true) => 1u8,
                        Ok(false) => 0u8,
                        Err(_) => 3u8,
                    };
                    fnv_code(&mut hash, std::hint::black_box(code));
                }
            }
        }
        "evaluateTriAst" => {
            let Some(asts) = asts else { return hash; };
            for ast in asts {
                for fr in frames {
                    let code = match ce.evaluate_tri_arc(ast, &fr.factors, fr.known.as_known()) {
                        Ok(Some(true)) => 1u8,
                        Ok(Some(false)) => 0u8,
                        Ok(None) => 2u8,
                        Err(_) => 3u8,
                    };
                    fnv_code(&mut hash, std::hint::black_box(code));
                }
            }
        }
        _ => {}
        // validated mode; other modes hash nothing here
    }
    hash
}

// ─────────────────────────────────────────────────────────────────────────────
// Unit tests (zero DB / zero network)
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn run(case: Value) -> Value {
        match run_condition_case(&case) {
            Ok(v) => v,
            Err(e) => {
                assert!(false, "case should dispatch: {e}");
                Value::Null
            }
        }
    }

    #[test]
    fn evaluate_and_tri_encodings() {
        let v = run(json!({
            "id": "t1", "op": "evaluate",
            "input": {"condition": "a > 1 AND b == 'x'", "factorResults": {"a": 2, "b": "x"}}
        }));
        assert_eq!(v, json!({"value": true}));

        let tri = run(json!({
            "id": "t2", "op": "evaluateTri",
            "input": {"condition": "a > 1", "factors": {"a": 2}, "knownKeys": null}
        }));
        assert_eq!(tri, json!({"tri": true}));

        let tri_unknown = run(json!({
            "id": "t3", "op": "evaluateTri",
            "input": {"condition": "a > 1", "factors": {"a": 2}, "knownKeys": {"$jsSet": ["b"]}}
        }));
        assert_eq!(tri_unknown, json!({"tri": null}));
    }

    #[test]
    fn throw_encoding_exact() {
        let v = run(json!({"id": "t", "op": "parseCondition", "input": {"condition": "a >"}}));
        assert_eq!(
            v,
            json!({"$jsThrow": {"name": "Error", "message": "期望右操作数"}})
        );
    }

    #[test]
    fn collect_validate_extract_score() {
        let keys = run(json!({
            "id": "k", "op": "collectFactorKeys",
            "input": {"condition": "age >= 0.05 AND marketCap < 6"}
        }));
        assert_eq!(keys, json!({"keys": ["age", "marketCap"]}));

        let val = run(json!({
            "id": "v", "op": "validateCondition",
            "input": {"condition": "a > 1", "availableFactorIds": {"$jsSet": ["a"]}}
        }));
        assert_eq!(val, json!({"valid": true, "errors": []}));

        let range = run(json!({
            "id": "r", "op": "extractBuyRangeFromCondition",
            "input": {"condition": "age >= 0.5 AND tokenAgeSec < 300"}
        }));
        assert_eq!(range, json!({"range": {"minAgeMinutes": 0.5, "maxAgeMinutes": 5}}));

        let score = run(json!({
            "id": "s", "op": "evaluateWithScore",
            "input": {"condition": "a > 1 AND b > 2", "factors": {"a": 2, "b": 1}}
        }));
        assert_eq!(score, json!({"score": 50}));
    }

    #[test]
    fn flat_case_shape_and_null_factors_typeerror() {
        let v = run(json!({
            "id": "f", "op": "evaluate", "condition": "a > 1", "factorResults": null
        }));
        assert_eq!(
            v,
            json!({"$jsThrow": {"name": "TypeError", "message": "Cannot read properties of null (reading 'a')"}})
        );
    }

    #[test]
    fn bench_spec_runs_and_checksum_stable() {
        let asts = vec![
            json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": 1}),
            json!({"type": "COMPARISON", "operator": "==", "left": "b", "right": "x", "rightString": true}),
        ];
        let spec = json!({
            "expressions": ["a > 1", "b == 'x'"],
            "astExpressions": asts,
            "frames": [
                {"factors": {"a": 2, "b": "x"}},
                {"factors": {"a": 0, "b": "y"}}
            ],
            "iters": 2,
            "warmup": 1,
            "modes": ["evaluate", "evaluateTri", "evaluateAst", "evaluateTriAst"]
        });
        let out = match run_bench_spec(&spec) {
            Ok(v) => v,
            Err(e) => {
                assert!(false, "bench failed: {e}");
                Value::Null
            }
        };
        assert_eq!(out["expressions"], 2);
        assert_eq!(out["frames"], 2);
        assert_eq!(out["evalsPerIter"], 4);
        for mode in ["evaluate", "evaluateTri", "evaluateAst", "evaluateTriAst"] {
            let m = &out["results"][mode];
            assert_eq!(m["itersNs"].as_array().map(|a| a.len()).unwrap_or(0), 2, "{mode}");
            assert!(m["checksum"].as_str().map(|s| s.starts_with("0x")).unwrap_or(false), "{mode}");
            assert_eq!(
                m["checksum"], out["results"]["evaluate"]["checksum"],
                "{mode} checksum 应与 evaluate 一致（knownKeys=null 时布尔/三值逐位同）"
            );
        }
    }
}
