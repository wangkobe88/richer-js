//! M1-T1 `ConditionEvaluator` JS↔Rust fixture parity (零 DB 零网络).
//!
//! Reads the recorded JS-oracle fixtures under
//! `rust/fixtures/strategy/conditions/*.json` (schemaVersion 1, encoding
//! protocol: `docs/rust-migration/specs/richer-strategy/condition-evaluator.md`
//! §3.2), decodes every input with the shared fixture encoding
//! (`$jsNumber` / `$jsUndefined` / `$jsMap` / `$jsSet`), executes the public
//! Rust [`ConditionEvaluator`] API according to each case's op/fields, and
//! compares against `expect` with the repository strict parity contract
//! (`richer_core::compare::compare_json`: non-float exact, float abs/rel
//! ≤ 1e-9, missing ≠ null, key order irrelevant; `$jsNumber`/`$jsUndefined`/
//! `$jsMap`/`$jsSet`/`$jsThrow` are plain nested JSON compared exactly).
//!
//! `jsOnly: true` cases (edge-syntax-eval only, 26 cases: JS prototype-chain
//! Object lookup, non-Set `knownKeys`, non-AST `validateCondition`, T5) are
//! skipped per fixture convention and reported with reasons/counts — never
//! silently ignored. Fixture-declared `skipped` entries (real-conditions: 2
//! `normal` corpora with `condition=null`; edge-syntax-eval: 3 unrepresentable
//! JS shapes) are printed as well.
//!
//! Run:
//!   cargo test --manifest-path rust/Cargo.toml -p richer-strategy \
//!     --test condition_fixtures_parity -- --nocapture

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::{
    AgeRange, Ast, AvailableFactorIdsOwned, ConditionError, ConditionEvaluator, ConditionInput,
    FactorResults, JsValue, KnownKeys, KnownKeysOwned, ValidationResult,
};
use serde_json::{json, Map, Value};

const FIXTURE_DIR_REL: &str = "../../fixtures/strategy/conditions";

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(FIXTURE_DIR_REL)
}

fn load_fixture(file_name: &str) -> Value {
    let path = fixture_dir().join(file_name);
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("无法读取 fixture {}: {e}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("fixture JSON 解析失败 {}: {e}", path.display()))
}

// ─────────────────────────────────────────────────────────────────────────────
// Report / diff accounting
// ─────────────────────────────────────────────────────────────────────────────

struct DiffLine {
    case_id: String,
    path: String,
    expected: Option<String>,
    actual: Option<String>,
    reason: &'static str,
}

struct ParityReport {
    fixture: &'static str,
    total: usize,
    compared: usize,
    passed: usize,
    js_only_skipped: usize,
    fixture_declared_skipped: usize,
    skipped_reasons: BTreeMap<String, usize>,
    diffs: Vec<DiffLine>,
}

impl ParityReport {
    fn new(fixture: &'static str) -> Self {
        Self {
            fixture,
            total: 0,
            compared: 0,
            passed: 0,
            js_only_skipped: 0,
            fixture_declared_skipped: 0,
            skipped_reasons: BTreeMap::new(),
            diffs: Vec::new(),
        }
    }

    fn check(&mut self, case_id: &str, expected: &Value, actual: &Value) {
        self.compared += 1;
        let diffs = compare_json(expected, actual, &CompareOptions::default());
        if diffs.is_empty() {
            self.passed += 1;
            return;
        }
        for d in diffs {
            self.diffs.push(DiffLine {
                case_id: case_id.to_string(),
                path: d.path,
                expected: d.js,
                actual: d.rust,
                reason: d.reason,
            });
        }
    }

    fn skip_js_only(&mut self, case_id: &str, op: &str, group: &str, reason: &str) {
        self.js_only_skipped += 1;
        *self.skipped_reasons.entry(reason.to_string()).or_insert(0) += 1;
        println!("  [skip jsOnly] {case_id} (op={op}, group={group}): {reason}");
    }

    fn finish(self) {
        if !self.diffs.is_empty() {
            println!(
                "[condition_fixtures_parity] {} DIFFS: {}",
                self.fixture,
                self.diffs.len()
            );
            for d in self.diffs.iter().take(100) {
                let expected = d.expected.as_deref().unwrap_or("<missing>");
                let actual = d.actual.as_deref().unwrap_or("<missing>");
                println!(
                    "  [diff] case={} path={} reason={}\n    expected={}\n    actual  ={}",
                    d.case_id, d.path, d.reason, expected, actual
                );
            }
            if self.diffs.len() > 100 {
                println!("  ... {} more diffs omitted", self.diffs.len() - 100);
            }
        }
        println!(
            "[condition_fixtures_parity] {}: total={} compared={} passed={} skipped_jsOnly={} skipped_fixture_declared={} diffs={}",
            self.fixture,
            self.total,
            self.compared,
            self.passed,
            self.js_only_skipped,
            self.fixture_declared_skipped,
            self.diffs.len()
        );
        for (reason, count) in &self.skipped_reasons {
            println!("  [skip-reason] x{count}: {reason}");
        }
        assert!(
            self.diffs.is_empty(),
            "{}: {} fixture parity diff(s) (see listed case id / path / expected / actual)",
            self.fixture,
            self.diffs.len()
        );
    }
}

fn print_fixture_header(fixture: &'static str, data: &Value) {
    let schema_version = data
        .get("schemaVersion")
        .map(Value::to_string)
        .unwrap_or_else(|| "?".into());
    let module = data.get("module").and_then(Value::as_str).unwrap_or("?");
    let baseline = data
        .get("baselineCommit")
        .and_then(Value::as_str)
        .unwrap_or("?");
    let cases = data
        .get("cases")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    println!(
        "[condition_fixtures_parity] loaded fixtures/strategy/conditions/{fixture}.json schemaVersion={schema_version} module={module} baselineCommit={baseline} cases={cases}"
    );
}

fn print_declared_skipped(fixture: &str, data: &Value) -> usize {
    let Some(items) = data.get("skipped").and_then(Value::as_array) else {
        return 0;
    };
    for entry in items {
        let reason = entry
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("?");
        if let Some(id) = entry.get("id").and_then(Value::as_str) {
            let source = entry
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("?");
            println!("  [fixture-declared-skip] {fixture}: source={source} id={id} reason={reason}");
        } else if let Some(case) = entry.get("case").and_then(Value::as_str) {
            println!("  [fixture-declared-skip] {fixture}: case={case} reason={reason}");
        } else {
            let source = entry
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("?");
            println!("  [fixture-declared-skip] {fixture}: source={source} reason={reason}");
        }
    }
    items.len()
}

fn is_js_only(case: &Value) -> bool {
    case.get("jsOnly").and_then(Value::as_bool) == Some(true)
}

fn js_only_reason(case: &Value) -> String {
    if let Some(note) = case.get("note").and_then(Value::as_str) {
        return note.to_string();
    }
    if let Some(reason) = case.get("jsOnlyReason").and_then(Value::as_str) {
        return reason.to_string();
    }
    let group = case
        .get("group")
        .and_then(Value::as_str)
        .unwrap_or("?");
    format!(
        "jsOnly=true（group={group}；JS 弱类型/原型链/非 Set 入参，Rust 强类型 API 不可直接表达）"
    )
}

// ─────────────────────────────────────────────────────────────────────────────
// Fixture encoding decode / encode helpers
// ─────────────────────────────────────────────────────────────────────────────

fn decode_condition(input: &Value) -> Result<JsValue, String> {
    let raw = input
        .get("condition")
        .or_else(|| input.get("value"))
        .ok_or_else(|| "input 缺 condition/value 字段".to_string())?;
    JsValue::from_fixture_json(raw)
}

fn condition_kind(input: &Value, decoded: &JsValue) -> String {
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

fn decode_factors(input: &Value) -> Result<FactorResults, String> {
    match input.get("factors") {
        Some(raw) => FactorResults::from_fixture_json(raw),
        None => Ok(FactorResults::Undefined),
    }
}

fn decode_known(input: &Value) -> Result<KnownKeysOwned, String> {
    KnownKeysOwned::from_fixture_json(input.get("knownKeys"))
}

fn decode_available(input: &Value) -> Result<AvailableFactorIdsOwned, String> {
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

fn encode_score_result(result: Result<f64, ConditionError>) -> Value {
    match result {
        Ok(score) => json!(score),
        Err(e) => e.to_fixture_json(),
    }
}

fn encode_age_range(range: Option<AgeRange>) -> Value {
    match range {
        Some(r) => r.to_json_value(),
        None => Value::Null,
    }
}

/// `collectFactorKeys` returns a JS Set serialized as a sorted array
/// (`Array.from(set).sort()`, i.e. UTF-16 code-unit order).
fn sorted_keys_json(set: std::collections::BTreeSet<String>) -> Value {
    let mut keys: Vec<String> = set.into_iter().collect();
    keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    Value::Array(keys.into_iter().map(Value::String).collect())
}

fn count_ast_nodes(ast: &Ast) -> usize {
    match ast {
        Ast::And { left, right } | Ast::Or { left, right } => {
            1 + count_ast_nodes(left) + count_ast_nodes(right)
        }
        _ => 1,
    }
}

fn ast_of_condition(
    ce: &ConditionEvaluator,
    cond: &JsValue,
) -> Result<Ast, ConditionError> {
    match cond {
        JsValue::String(s) => ce.parse_condition(s).map(|a| a.as_ref().clone()),
        other => Ok(Ast::from_js_value(other)),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// edge-syntax-eval explicit op dispatch
// ─────────────────────────────────────────────────────────────────────────────

fn run_cache_semantics(input: &Value) -> Result<Value, String> {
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
    let tri_before = encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeys::All));

    ce.clear_cache();
    let ast4 = ce
        .parse_condition_js(&first)
        .map_err(|e| format!("cacheSemantics parse first(after clear) 失败: {e}"))?;
    let same_ref_after_clear = Arc::ptr_eq(&ast4, &ast1);
    let tri_after_old =
        encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeys::All));
    let tri_after_new =
        encode_tri_result(ce.evaluate_tri_arc(&ast4, &factors, KnownKeys::All));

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

fn run_clear_cache(input: &Value) -> Result<Value, String> {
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
    let tri_before = encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeys::All));
    let eval_before = encode_bool_result(ce.evaluate_js(&condition, &factors));

    ce.clear_cache();
    let ast3 = ce
        .parse_condition_js(&condition)
        .map_err(|e| format!("clearCache parse(after clear) 失败: {e}"))?;
    let same_ref_after_clear = Arc::ptr_eq(&ast3, &ast1);
    let ast_after_equals_before = ast1.to_json_value() == ast3.to_json_value();
    let eval_after = encode_bool_result(ce.evaluate_js(&condition, &factors));
    let tri_after_old =
        encode_tri_result(ce.evaluate_tri_arc(&ast1, &factors, KnownKeys::All));
    let tri_after_new =
        encode_tri_result(ce.evaluate_tri_arc(&ast3, &factors, KnownKeys::All));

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

fn run_edge_case(ce: &ConditionEvaluator, case: &Value) -> Result<Value, String> {
    let op = case
        .get("op")
        .and_then(Value::as_str)
        .ok_or_else(|| "case 缺 op 字段".to_string())?;
    let input = case
        .get("input")
        .ok_or_else(|| "case 缺 input 字段".to_string())?;
    let expect = case
        .get("expect")
        .ok_or_else(|| "case 缺 expect 字段".to_string())?;

    match op {
        "parseCondition" => {
            let cond = decode_condition(input)?;
            Ok(match ce.parse_condition_js(&cond) {
                Ok(ast) => json!({ "ast": ast.to_json_value() }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "evaluate" => {
            let cond = decode_condition(input)?;
            let factors = decode_factors(input)?;
            Ok(match ce.evaluate_js(&cond, &factors) {
                Ok(value) => json!({ "value": value }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "evaluateNode" => {
            let cond = decode_condition(input)?;
            let factors = decode_factors(input)?;
            let ast = Ast::from_js_value(&cond);
            Ok(match ce.evaluate_node(&ast, &factors) {
                Ok(value) => json!({ "value": value }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "evaluateTri" => {
            let cond = decode_condition(input)?;
            let factors = decode_factors(input)?;
            let known = decode_known(input)?;
            match ce.evaluate_tri_js(&cond, &factors, known.as_known()) {
                Err(e) => Ok(e.to_fixture_json()),
                Ok(value) => {
                    let mut actual = Map::new();
                    actual.insert("tri".to_string(), encode_opt_bool(value));
                    let want_ref = expect.get("triRef").is_some();
                    let want_observed = expect.get("triRefObserved").is_some();
                    if want_ref || want_observed {
                        let ref_value = match ast_of_condition(ce, &cond) {
                            Ok(ast) => {
                                encode_tri_result(ce.evaluate_node_tri(&ast, &factors, known.as_known()))
                            }
                            Err(e) => e.to_fixture_json(),
                        };
                        if want_ref {
                            actual.insert("triRef".to_string(), ref_value.clone());
                        }
                        if want_observed {
                            actual.insert("triRefObserved".to_string(), ref_value);
                        }
                    }
                    Ok(Value::Object(actual))
                }
            }
        }
        "evaluateTriRef" => {
            let cond = decode_condition(input)?;
            let factors = decode_factors(input)?;
            let known = decode_known(input)?;
            Ok(match ast_of_condition(ce, &cond) {
                Err(e) => e.to_fixture_json(),
                Ok(ast) => match ce.evaluate_node_tri(&ast, &factors, known.as_known()) {
                    Ok(value) => json!({ "tri": encode_opt_bool(value) }),
                    Err(e) => e.to_fixture_json(),
                },
            })
        }
        "validateCondition" => {
            let cond = decode_condition(input)?;
            let kind = condition_kind(input, &cond);
            let avail = decode_available(input)?;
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
            let cond = decode_condition(input)?;
            Ok(match ConditionEvaluator::collect_factor_keys_js_value(&cond) {
                Ok(set) => json!({ "keys": sorted_keys_json(set) }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "extractBuyRangeFromCondition" => {
            let cond = decode_condition(input)?;
            let range = ConditionEvaluator::extract_buy_range_from_js_value(&cond);
            Ok(json!({ "range": encode_age_range(range) }))
        }
        "walkBuyRange" => {
            let cond = decode_condition(input)?;
            let range = ConditionEvaluator::walk_buy_range_js(&cond);
            Ok(json!({ "range": encode_age_range(range) }))
        }
        "evaluateWithScore" => {
            let cond = decode_condition(input)?;
            let factors = decode_factors(input)?;
            Ok(match ce.evaluate_with_score_js(&cond, &factors) {
                Ok(score) => json!({ "score": score }),
                Err(e) => e.to_fixture_json(),
            })
        }
        "cacheSemantics" => run_cache_semantics(input),
        "clearCache" => run_clear_cache(input),
        other => Err(format!("未知 op: {other}")),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// real-conditions runner
// ─────────────────────────────────────────────────────────────────────────────

fn run_real_case(
    ce: &ConditionEvaluator,
    condition: &str,
    input: &Value,
    expect: &Value,
) -> Result<Value, String> {
    let parsed = match ce.parse_condition(condition) {
        Ok(ast) => ast,
        Err(e) => return Ok(e.to_fixture_json()),
    };

    let mut actual = Map::new();
    actual.insert("ast".to_string(), parsed.to_json_value());

    let keys = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(parsed.as_ref()))
        .map_err(|e| format!("collectFactorKeys 失败: {e}"))?;
    actual.insert("keys".to_string(), sorted_keys_json(keys));

    let avail = decode_available(input)?;
    let validation = ce.validate_condition_with(parsed.as_ref(), avail.as_available());
    actual.insert(
        "validate".to_string(),
        match validation {
            Ok(v) => json!({ "valid": v.valid, "errors": v.errors }),
            Err(e) => e.to_fixture_json(),
        },
    );

    let range = ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Str(condition));
    actual.insert("range".to_string(), encode_age_range(range));
    actual.insert(
        "astNodeCount".to_string(),
        json!(count_ast_nodes(parsed.as_ref())),
    );

    let frames_in = input
        .get("frames")
        .and_then(Value::as_array)
        .ok_or_else(|| "input 缺 frames 数组".to_string())?;
    let frames_exp = expect
        .get("frames")
        .and_then(Value::as_array)
        .ok_or_else(|| "expect 缺 frames 数组".to_string())?;

    let mut frames_actual = Vec::with_capacity(frames_in.len());
    for (idx, frame) in frames_in.iter().enumerate() {
        let factors = decode_factors(frame)?;
        let known = decode_known(frame)?;
        let mut actual_frame = Map::new();
        actual_frame.insert(
            "id".to_string(),
            frame.get("id").cloned().unwrap_or(Value::Null),
        );
        actual_frame.insert(
            "evaluate".to_string(),
            encode_bool_result(ce.evaluate_str(condition, &factors)),
        );
        actual_frame.insert(
            "evaluateTri".to_string(),
            encode_tri_result(ce.evaluate_tri_str(condition, &factors, known.as_known())),
        );
        actual_frame.insert(
            "score".to_string(),
            encode_score_result(ce.evaluate_with_score(condition, &factors)),
        );

        let exp_frame = frames_exp.get(idx);
        let want_tri_ref = exp_frame
            .map(|f| f.get("triRef").is_some())
            .unwrap_or(false);
        let want_observed = exp_frame
            .map(|f| f.get("triRefObserved").is_some())
            .unwrap_or(false);
        if want_tri_ref || want_observed {
            let ref_value = encode_tri_result(ce.evaluate_node_tri(
                parsed.as_ref(),
                &factors,
                known.as_known(),
            ));
            if want_tri_ref {
                actual_frame.insert("triRef".to_string(), ref_value.clone());
            }
            if want_observed {
                actual_frame.insert("triRefObserved".to_string(), ref_value);
            }
        }
        frames_actual.push(Value::Object(actual_frame));
    }
    actual.insert("frames".to_string(), Value::Array(frames_actual));

    Ok(Value::Object(actual))
}

#[test]
fn real_conditions_parity() {
    let fixture = load_fixture("real-conditions.json");
    print_fixture_header("real-conditions", &fixture);
    let cases = fixture
        .get("cases")
        .and_then(Value::as_array)
        .expect("real-conditions 缺 cases");

    let mut report = ParityReport::new("real-conditions");
    report.total = cases.len();
    report.fixture_declared_skipped = print_declared_skipped("real-conditions", &fixture);

    for case in cases {
        let id = case.get("id").and_then(Value::as_str).expect("case 缺 id");
        if is_js_only(case) {
            report.skip_js_only(id, "real-condition", "-", &js_only_reason(case));
            continue;
        }
        let input = case.get("input").expect("case 缺 input");
        let expect = case.get("expect").expect("case 缺 expect");
        let condition = input
            .get("condition")
            .and_then(Value::as_str)
            .unwrap_or_else(|| panic!("{id}: real-conditions input.condition 应为字符串"));

        let ce = ConditionEvaluator::new();
        let actual = run_real_case(&ce, condition, input, expect)
            .unwrap_or_else(|e| panic!("{id}: harness error: {e}"));
        report.check(id, expect, &actual);
    }

    report.finish();
}

// ─────────────────────────────────────────────────────────────────────────────
// fuzz-corpus runner
// ─────────────────────────────────────────────────────────────────────────────

fn run_fuzz_case(
    ce: &ConditionEvaluator,
    input: &Value,
    expect: &Value,
) -> Result<Value, String> {
    let condition = input
        .get("condition")
        .and_then(Value::as_str)
        .ok_or_else(|| "fuzz case 缺字符串 condition".to_string())?;
    let parsed: Arc<Ast> = match ce.parse_condition(condition) {
        Ok(ast) => ast,
        Err(e) => return Ok(e.to_fixture_json()),
    };

    let factors = decode_factors(input)?;
    let known = decode_known(input)?;
    let avail = decode_available(input)?;

    let mut actual = Map::new();
    actual.insert("ast".to_string(), parsed.to_json_value());

    let validation = ce.validate_condition_with(parsed.as_ref(), avail.as_available());
    actual.insert(
        "validate".to_string(),
        match validation {
            Ok(v) => json!({ "valid": v.valid, "errors": v.errors }),
            Err(e) => e.to_fixture_json(),
        },
    );

    actual.insert(
        "keys".to_string(),
        match ConditionEvaluator::collect_factor_keys(ConditionInput::Str(condition)) {
            Ok(set) => sorted_keys_json(set),
            Err(e) => e.to_fixture_json(),
        },
    );

    let range = ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Str(condition));
    actual.insert("range".to_string(), encode_age_range(range));

    actual.insert(
        "evaluate".to_string(),
        encode_bool_result(ce.evaluate_str(condition, &factors)),
    );
    actual.insert(
        "evaluateAst".to_string(),
        encode_bool_result(ce.evaluate_ast(parsed.as_ref(), &factors)),
    );
    actual.insert(
        "evaluateTri".to_string(),
        encode_tri_result(ce.evaluate_tri_str(condition, &factors, known.as_known())),
    );
    actual.insert(
        "evaluateTriAst".to_string(),
        encode_tri_result(ce.evaluate_tri_arc(&parsed, &factors, known.as_known())),
    );
    actual.insert(
        "score".to_string(),
        encode_score_result(ce.evaluate_with_score(condition, &factors)),
    );

    let want_ref = expect.get("evaluateTriRef").is_some();
    let want_observed = expect.get("evaluateTriRefObserved").is_some();
    if want_ref || want_observed {
        let ref_value =
            encode_tri_result(ce.evaluate_node_tri(parsed.as_ref(), &factors, known.as_known()));
        if want_ref {
            actual.insert("evaluateTriRef".to_string(), ref_value.clone());
        }
        if want_observed {
            actual.insert("evaluateTriRefObserved".to_string(), ref_value);
        }
    }

    Ok(Value::Object(actual))
}

#[test]
fn fuzz_corpus_parity() {
    let fixture = load_fixture("fuzz-corpus.json");
    print_fixture_header("fuzz-corpus", &fixture);
    let cases = fixture
        .get("cases")
        .and_then(Value::as_array)
        .expect("fuzz-corpus 缺 cases");

    let mut report = ParityReport::new("fuzz-corpus");
    report.total = cases.len();
    report.fixture_declared_skipped = print_declared_skipped("fuzz-corpus", &fixture);

    for case in cases {
        let id = case.get("id").and_then(Value::as_str).expect("case 缺 id");
        if is_js_only(case) {
            report.skip_js_only(id, "fuzz", "-", &js_only_reason(case));
            continue;
        }
        let input = case.get("input").expect("case 缺 input");
        let expect = case.get("expect").expect("case 缺 expect");

        let ce = ConditionEvaluator::new();
        let actual = run_fuzz_case(&ce, input, expect)
            .unwrap_or_else(|e| panic!("{id}: harness error: {e}"));
        report.check(id, expect, &actual);
    }

    report.finish();
}

// ─────────────────────────────────────────────────────────────────────────────
// edge-syntax-eval runner
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn edge_syntax_eval_parity() {
    let fixture = load_fixture("edge-syntax-eval.json");
    print_fixture_header("edge-syntax-eval", &fixture);
    if let Some(note) = fixture.get("jsOnlyNote").and_then(Value::as_str) {
        println!("[condition_fixtures_parity] edge-syntax-eval jsOnlyNote: {note}");
    }
    let cases = fixture
        .get("cases")
        .and_then(Value::as_array)
        .expect("edge-syntax-eval 缺 cases");

    let mut report = ParityReport::new("edge-syntax-eval");
    report.total = cases.len();
    report.fixture_declared_skipped = print_declared_skipped("edge-syntax-eval", &fixture);

    for case in cases {
        let id = case.get("id").and_then(Value::as_str).expect("case 缺 id");
        let op = case.get("op").and_then(Value::as_str).unwrap_or("?");
        let group = case.get("group").and_then(Value::as_str).unwrap_or("?");
        if is_js_only(case) {
            report.skip_js_only(id, op, group, &js_only_reason(case));
            continue;
        }
        let expect = case.get("expect").expect("case 缺 expect");

        let ce = ConditionEvaluator::new();
        let actual = run_edge_case(&ce, case)
            .unwrap_or_else(|e| panic!("{id}: harness error: {e}"));
        report.check(id, expect, &actual);
    }

    report.finish();
}
