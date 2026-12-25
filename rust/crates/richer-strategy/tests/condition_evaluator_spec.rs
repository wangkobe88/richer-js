//! M1-T1 `ConditionEvaluator` spec tests (零 DB 零网络).
//!
//! Covers the minimal examples, error messages/priority, JS numeric helper
//! quirks, hand-constructed AST / Map-vs-Object lookups, Kleene tri-valued
//! logic, compiled-vs-recursive divergence faithful to JS source, validate /
//! collect / extract / score, caching and deep chains.

use std::collections::BTreeMap;
use std::sync::Arc;

use richer_strategy::numeric::{
    js_numeric_literal_regex_str, js_number_parse_str, js_number_to_string, js_parse_float_str,
};
use richer_strategy::{
    AgeRange, Ast, AvailableFactorIds, ComparisonNode, ConditionError, ConditionEvaluator,
    ConditionInput, FactorKeySet, FactorResults, JsValue, KnownKeys, KnownKeysOwned,
};

fn ev() -> ConditionEvaluator {
    ConditionEvaluator::new()
}

fn num(n: f64) -> JsValue {
    JsValue::Number(n)
}

fn s(v: &str) -> JsValue {
    JsValue::String(v.to_string())
}

fn obj(pairs: &[(&str, JsValue)]) -> FactorResults {
    let mut map = BTreeMap::new();
    for (k, v) in pairs {
        map.insert((*k).to_string(), v.clone());
    }
    FactorResults::Object(map.into())
}

fn factor_map(pairs: &[(&str, JsValue)]) -> FactorResults {
    let mut entries = Vec::new();
    for (k, v) in pairs {
        entries.push((JsValue::String((*k).to_string()), v.clone()));
    }
    FactorResults::Map(entries)
}

fn key_set(keys: &[&str]) -> FactorKeySet {
    FactorKeySet::from_strings(keys.iter().copied())
}

fn parse(condition: &str) -> Ast {
    ev().parse_condition(condition).unwrap().as_ref().clone()
}

fn ast_of(condition: &str) -> serde_json::Value {
    ev().parse_condition(condition).unwrap().to_json_value()
}

fn ast_from_fixture(value: &serde_json::Value) -> Ast {
    let v = JsValue::from_fixture_json(value).unwrap();
    Ast::from_js_value(&v)
}

fn expect_err_message(result: Result<impl std::fmt::Debug, ConditionError>) -> ConditionError {
    result.expect_err("expected error")
}

fn assert_bool(
    evaluator: &ConditionEvaluator,
    condition: &str,
    factors: &FactorResults,
    expected: bool,
) {
    let got = evaluator
        .evaluate_str(condition, factors)
        .unwrap_or_else(|e| panic!("evaluate({condition:?}) errored: {e}"));
    assert_eq!(got, expected, "evaluate({condition:?})");
}

fn assert_tri(
    evaluator: &ConditionEvaluator,
    condition: &str,
    factors: &FactorResults,
    known: KnownKeys<'_>,
    expected: Option<bool>,
) {
    let got = evaluator
        .evaluate_tri_str(condition, factors, known)
        .unwrap_or_else(|e| panic!("evaluateTri({condition:?}) errored: {e}"));
    assert_eq!(got, expected, "evaluateTri({condition:?})");
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Parser / AST
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn parse_ast_p1_p22() {
    assert_eq!(
        ast_of("age > 1"),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "age", "right": "1"})
    );
    assert_eq!(
        ast_of("platform != 'flap'"),
        serde_json::json!({"type": "COMPARISON", "operator": "!=", "left": "platform", "right": "flap", "rightString": true})
    );
    assert_eq!(
        ast_of("a = 3"),
        serde_json::json!({"type": "COMPARISON", "operator": "=", "left": "a", "right": "3"})
    );
    assert_eq!(
        ast_of("holders IS NULL"),
        serde_json::json!({"type": "IS_NULL", "operand": "holders"})
    );
    assert_eq!(
        ast_of("a is not null"),
        serde_json::json!({"type": "IS_NOT_NULL", "operand": "a"})
    );
    assert_eq!(
        ast_of("x ISNULL"),
        serde_json::json!({"type": "IS_NULL", "operand": "x"})
    );
    assert_eq!(
        ast_of("x IS NOTNULL"),
        serde_json::json!({"type": "IS_NOT_NULL", "operand": "x"})
    );
    assert_eq!(
        ast_of("(a > 1 OR b IS NULL) AND c == 'flap'"),
        serde_json::json!({
            "type": "AND",
            "left": {
                "type": "OR",
                "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
                "right": {"type": "IS_NULL", "operand": "b"}
            },
            "right": {"type": "COMPARISON", "operator": "==", "left": "c", "right": "flap", "rightString": true}
        })
    );
    assert_eq!(
        ast_of("a > 1 OR b > 2 AND c > 3"),
        serde_json::json!({
            "type": "OR",
            "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
            "right": {
                "type": "AND",
                "left": {"type": "COMPARISON", "operator": ">", "left": "b", "right": "2"},
                "right": {"type": "COMPARISON", "operator": ">", "left": "c", "right": "3"}
            }
        })
    );
    assert_eq!(
        ast_of("(a > 1) AND (b > 2) OR c > 3"),
        serde_json::json!({
            "type": "OR",
            "left": {
                "type": "AND",
                "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
                "right": {"type": "COMPARISON", "operator": ">", "left": "b", "right": "2"}
            },
            "right": {"type": "COMPARISON", "operator": ">", "left": "c", "right": "3"}
        })
    );
    // EOF not checked: trailing garbage ignored
    let p1 = serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"});
    assert_eq!(ast_of("a > 1 garbage"), p1);
    assert_eq!(ast_of("(a > 1) junk"), p1);
    assert_eq!(ast_of("a > 1)"), p1);
    // No word boundary
    assert_eq!(
        ast_of("a > 1 ORb == 2"),
        serde_json::json!({
            "type": "OR",
            "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
            "right": {"type": "COMPARISON", "operator": "==", "left": "b", "right": "2"}
        })
    );
    assert_eq!(
        ast_of("a > 1 ANDb == 2"),
        serde_json::json!({
            "type": "AND",
            "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
            "right": {"type": "COMPARISON", "operator": "==", "left": "b", "right": "2"}
        })
    );
    assert_eq!(
        ast_of("a > 1e+3"),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "1e"})
    );
    assert_eq!(
        ast_of("a > 1E-3"),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "1E-3"})
    );
    assert_eq!(
        ast_of("a > -0.5"),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "-0.5"})
    );
    assert_eq!(
        ast_of("a == ''"),
        serde_json::json!({"type": "COMPARISON", "operator": "==", "left": "a", "right": "", "rightString": true})
    );
    assert_eq!(
        ast_of("a.b.c >= 2"),
        serde_json::json!({"type": "COMPARISON", "operator": ">=", "left": "a.b.c", "right": "2"})
    );
    assert_eq!(
        ast_of("  a > 1  "),
        ast_of("a > 1"),
        "leading/trailing whitespace ignored"
    );
    assert_eq!(
        ast_of("a > .5"),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": ".5"})
    );
    assert_eq!(
        ast_of("a > 1."),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "1."})
    );
    assert_eq!(
        ast_of("a > -1-2"),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "-1-2"})
    );
    assert_eq!(
        ast_of("1 == 1"),
        serde_json::json!({"type": "COMPARISON", "operator": "==", "left": "1", "right": "1"})
    );
    assert_eq!(
        ast_of("a == ' x '"),
        serde_json::json!({"type": "COMPARISON", "operator": "==", "left": "a", "right": " x ", "rightString": true})
    );
    assert_eq!(
        ast_of("a == 'x\ny'"),
        serde_json::json!({"type": "COMPARISON", "operator": "==", "left": "a", "right": "x\ny", "rightString": true})
    );
    // No escapes: value stops at first quote after backslash, tail ignored
    assert_eq!(
        ast_of("a == 'x\\'y'"),
        serde_json::json!({"type": "COMPARISON", "operator": "==", "left": "a", "right": "x\\", "rightString": true})
    );
    // Whitespace kinds: tab, NBSP, LF + AND, CRLF
    assert_eq!(ast_of("a\t>\t1"), ast_of("a > 1"));
    assert_eq!(ast_of("a\u{00a0}>\u{00a0}1"), ast_of("a > 1"));
    assert_eq!(
        ast_of("a > 1\nAND b > 2"),
        ast_of("a > 1 AND b > 2")
    );
    assert_eq!(
        ast_of("a > 1\r\nAND b > 2"),
        ast_of("a > 1 AND b > 2")
    );
    // Non-obvious tails
    assert_eq!(ast_of("a IS NOTNULLX"), serde_json::json!({"type": "IS_NOT_NULL", "operand": "a"}));
    assert_eq!(ast_of("a ISNULLABLE"), serde_json::json!({"type": "IS_NULL", "operand": "a"}));
}

#[test]
fn parse_condition_cache_and_clear() {
    let e = ev();
    let a1 = e.parse_condition("a > 1").unwrap();
    let a2 = e.parse_condition("  a > 1  ").unwrap();
    assert!(Arc::ptr_eq(&a1, &a2), "trimmed strings share cached Arc");
    e.clear_cache();
    let a3 = e.parse_condition("a > 1").unwrap();
    assert!(!Arc::ptr_eq(&a1, &a3), "clearCache drops parse cache");
    // parse_condition_inner bypasses cache
    let inner = e.parse_condition_inner("a > 1").unwrap();
    assert_eq!(inner, *a3);
    // Errors are not cached: repeated calls error identically
    assert_eq!(
        e.parse_condition("a >").unwrap_err().message(),
        "期望右操作数"
    );
    assert_eq!(
        e.parse_condition("a >").unwrap_err().message(),
        "期望右操作数"
    );
}

#[test]
fn parse_condition_raw_non_string_inputs() {
    let e = ev();
    let bad = [
        JsValue::Null,
        JsValue::Undefined,
        JsValue::Bool(false),
        JsValue::Bool(true),
        JsValue::Number(0.0),
        JsValue::Number(f64::NAN),
        JsValue::Number(123.0),
        JsValue::Array(vec![]),
        JsValue::object(),
        JsValue::Map(vec![]),
        JsValue::String(String::new()),
    ];
    for v in bad {
        let err = e.parse_condition_js(&v).unwrap_err();
        assert_eq!(err.name(), "Error");
        assert_eq!(err.message(), "条件表达式必须是字符串", "value {v:?}");
    }
    assert_eq!(
        e.parse_condition_js(&s("a > 1")).unwrap().to_json_value(),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"})
    );
    assert_eq!(
        e.parse_condition_js(&s("   ")).unwrap_err().message(),
        "期望操作数"
    );
    assert_eq!(
        e.parse_condition("").unwrap_err().message(),
        "条件表达式必须是字符串"
    );
}

#[test]
fn parse_errors_exact_messages_and_priority() {
    let e = ev();
    let cases: &[(&str, &str)] = &[
        ("", "条件表达式必须是字符串"),
        ("   ", "期望操作数"),
        ("(a > 1 AND", "期望操作数"),
        ("a > 1 AND (", "期望操作数"),
        ("a > 1 OR", "期望操作数"),
        ("OR a > 1", "期望比较运算符"),
        ("AND a > 1", "期望比较运算符"),
        ("a > 1 AND )", "期望操作数"),
        ("a IS NOT", "IS NOT 后期望 NULL"),
        ("a IS NOT X", "IS NOT 后期望 NULL"),
        ("a IS", "IS 后期望 NULL"),
        ("a IS X", "IS 后期望 NULL"),
        ("a ISNOT NULL", "IS 后期望 NULL"),
        ("a >", "期望右操作数"),
        ("a == '", "字符串字面量未闭合（缺右单引号）"),
        ("a", "期望比较运算符"),
        ("a ! 1", "期望比较运算符"),
        ("NOT a > 1", "期望比较运算符"),
        ("-1 < a", "期望操作数"),
        ("(", "期望操作数"),
        ("a == 'x", "字符串字面量未闭合（缺右单引号）"),
        ("a == \"x", "字符串字面量未闭合（缺右单引号）"),
        ("a > +2", "期望右操作数"),
        ("a !== 1", "期望右操作数"),
        ("a === 1", "期望右操作数"),
        ("a<>1", "期望右操作数"),
        ("(a > 1", "括号不匹配"),
        ("a IS  NOT NULL", "IS 后期望 NULL"),
    ];
    for (input, expected) in cases {
        let err = e.parse_condition(input).unwrap_err();
        assert_eq!(err.name(), "Error");
        assert_eq!(err.message(), *expected, "input {input:?}");
        assert_eq!(err.to_string(), *expected);
    }
    // eof tail accepted
    assert!(e.parse_condition("a > 1)").is_ok());
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Binary evaluation
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn evaluate_truth_table() {
    let e = ev();
    let f = obj(&[
        ("a", num(1.0)),
        ("b", num(2.0)),
        ("c", num(0.0)),
        ("platform", s("flap")),
        ("strnum", s("1")),
        ("booltrue", JsValue::Bool(true)),
        ("boolfalse", JsValue::Bool(false)),
        ("nanv", num(f64::NAN)),
        ("nullv", JsValue::Null),
        ("negzero", num(-0.0)),
        ("inf", num(f64::INFINITY)),
        ("ninf", num(f64::NEG_INFINITY)),
    ]);
    let cases: &[(&str, bool)] = &[
        ("a >= 1", true),
        ("a > 1", false),
        ("a == 1", true),
        ("strnum >= 1", false),
        ("strnum == 1", false),
        ("strnum == '1'", true),
        ("boolfalse == 0", false),
        ("booltrue == 1", false),
        ("booltrue > 0", true),
        ("boolfalse >= 0", true),
        ("negzero == 0", true),
        ("negzero >= 0", true),
        ("nanv == nanv", false),
        ("nanv != nanv", true),
        ("nanv != 3", true),
        ("nanv > 1", false),
        ("nanv IS NULL", false),
        ("nanv IS NOT NULL", true),
        ("missing != 3", false),
        ("nullv != 3", false),
        ("nullv IS NULL", true),
        ("missing IS NULL", true),
        ("missing IS NOT NULL", false),
        ("nullv IS NOT NULL", false),
        ("nullv == nullv", false),
        ("platform != 'flap'", false),
        ("platform == 'flap'", true),
        ("platform != 'fourmeme'", true),
        ("platform > 'a'", false),
        ("a > '3'", false),
        ("a == '2'", false),
        ("a == 12abc", false),
        ("a > Infinity", false),
        ("inf > a", true),
        ("ninf < a", true),
        ("b > a", true),
        ("a > c", true),
        ("a > 1 garbage", false),
        ("a > 1 OR b > 1 AND c > 1", false),
        ("missing IS NULL OR missing >= 5", true),
        ("a == 1 AND b == 2", true),
        ("a == 1 AND b == 3", false),
        ("a == 2 OR b == 2", true),
        ("a > 1e-3", true),
        ("1 == 1", true),
        ("1 = 1", true),
        ("1 != 2", true),
    ];
    for (cond, expected) in cases {
        assert_bool(&e, cond, &f, *expected);
    }
    // parseFloat prefix literal: a == 12abc compares against literal 12
    let f12 = obj(&[("a", num(12.0))]);
    assert_bool(&e, "a == 12abc", &f12, true);
    assert_bool(&e, "a > 1 garbage", &obj(&[("a", num(2.0))]), true);
    assert_bool(
        &e,
        "a > 1 OR b > 1 AND c > 1",
        &obj(&[("a", num(2.0)), ("b", num(0.0)), ("c", num(0.0))]),
        true,
    );
    // String with numeric-looking value still fails relational comparisons
    let sf = obj(&[("x", s("7"))]);
    assert_bool(&e, "x >= 7", &sf, false);
    assert_bool(&e, "x == '7'", &sf, true);
    // Missing key relational/null
    let empty = obj(&[]);
    assert_bool(&e, "a > 0", &empty, false);
    assert_bool(&e, "a == 0", &empty, false);
    assert_bool(&e, "a != 0", &empty, false);
    assert_bool(&e, "a IS NULL", &empty, true);
    // Explicit undefined value in object
    let undef = obj(&[("u", JsValue::Undefined)]);
    assert_bool(&e, "u IS NULL", &undef, true);
    assert_bool(&e, "u > 1", &undef, false);
}

#[test]
fn evaluate_map_vs_object_and_hand_ast() {
    let e = ev();
    // Object key coercion for ToPropertyKey
    let f_obj = obj(&[
        ("true", num(1.0)),
        ("null", num(2.0)),
        ("", num(3.0)),
        ("[object Object]", num(4.0)),
        ("[object Map]", num(5.0)),
        ("a", num(6.0)),
    ]);
    let f_map_str = factor_map(&[("a", num(6.0)), ("true", num(1.0))]);
    let f_map_bool = factor_map(&[("a", num(6.0)), ("true", JsValue::Bool(true))]);

    // operand 'a', right: true (hand AST) -> parseFloat(true)=NaN -> lookup keys
    let ast_right_true = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": true
    }));
    // Object: a=6, right looks up "true" = 1 -> 6 == 1 false
    assert_eq!(e.evaluate_ast(&ast_right_true, &f_obj).unwrap(), false);
    // With a=1: Object hits "true"=1 -> true
    let f_obj_a1 = obj(&[("a", num(1.0)), ("true", num(1.0))]);
    assert_eq!(e.evaluate_ast(&ast_right_true, &f_obj_a1).unwrap(), true);
    // Map with string "true" key -> map.get(true) misses -> undefined -> nullish false
    assert_eq!(e.evaluate_ast(&ast_right_true, &f_map_str).unwrap(), false);
    // Map with boolean true key -> a=6 vs true -> strict false (different types)
    assert_eq!(e.evaluate_ast(&ast_right_true, &f_map_bool).unwrap(), false);
    // Map with boolean true key and a=true -> true
    // construct map with actual bool key
    let f_map_bb = FactorResults::Map(vec![
        (s("a"), JsValue::Bool(true)),
        (JsValue::Bool(true), JsValue::Bool(true)),
    ]);
    assert_eq!(e.evaluate_ast(&ast_right_true, &f_map_bb).unwrap(), true);

    // left true, right 1 -> Object {true:1}: getOperandValue(true) -> lookup "true"=1 == 1 true
    let ast_left_true = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": true, "right": 1
    }));
    assert_eq!(e.evaluate_ast(&ast_left_true, &obj(&[("true", num(1.0))])).unwrap(), true);
    assert_eq!(
        e.evaluate_ast(&ast_left_true, &factor_map(&[("true", num(1.0))])).unwrap(),
        false
    );
    assert_eq!(
        e.evaluate_ast(
            &ast_left_true,
            &FactorResults::Map(vec![(JsValue::Bool(true), num(1.0))])
        )
        .unwrap(),
        true
    );

    // Non-string operands with Object key coercion
    let ast_operand_obj = ast_from_fixture(&serde_json::json!({
        "type": "IS_NULL", "operand": {}
    }));
    assert_eq!(
        e.evaluate_ast(&ast_operand_obj, &obj(&[("[object Object]", num(1.0))]))
            .unwrap(),
        false
    );
    let ast_operand_arr = ast_from_fixture(&serde_json::json!({
        "type": "IS_NULL", "operand": []
    }));
    assert_eq!(
        e.evaluate_ast(&ast_operand_arr, &obj(&[("", num(1.0))]))
            .unwrap(),
        false
    );
    let ast_operand_num5 = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "x", "right": 5
    }));
    // parseFloat(5)=5 literal, not a lookup
    assert_eq!(
        e.evaluate_ast(
            &ast_operand_num5,
            &obj(&[("x", num(5.0)), ("5", num(999.0))])
        )
        .unwrap(),
        true
    );
    // parseFloat(5)=5 literal so IS_NULL with null factors doesn't throw
    let ast_operand_5_isnull = ast_from_fixture(&serde_json::json!({
        "type": "IS_NULL", "operand": 5
    }));
    assert_eq!(
        e.evaluate_ast(&ast_operand_5_isnull, &FactorResults::Null)
            .unwrap(),
        false
    );

    // rightString strict true vs 1
    let ast_rs1 = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "5", "rightString": 1
    }));
    // rightString:1 not active -> right parsed "5" -> literal 5 (not factor lookup)
    assert_eq!(e.evaluate_ast(&ast_rs1, &obj(&[("a", num(5.0))])).unwrap(), true);
    let ast_rs_true_raw = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": 1, "rightString": true
    }));
    // rightString true: right raw number 1
    assert_eq!(e.evaluate_ast(&ast_rs_true_raw, &obj(&[("a", num(1.0))])).unwrap(), true);
    // rightString true with right null -> nullish false
    let ast_rs_null = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": null, "rightString": true
    }));
    assert_eq!(e.evaluate_ast(&ast_rs_null, &obj(&[("a", num(1.0))])).unwrap(), false);
    // rightString true with right undefined
    let ast_rs_undef = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": {"$jsUndefined": true}, "rightString": true
    }));
    assert_eq!(e.evaluate_ast(&ast_rs_undef, &obj(&[("a", JsValue::Undefined)])).unwrap(), false);

    // right number 1 hand AST -> literal 1
    let ast_right_num = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": ">", "left": "a", "right": 1
    }));
    assert_eq!(e.evaluate_ast(&ast_right_num, &obj(&[("a", num(2.0))])).unwrap(), true);
    // right bool true hand AST -> lookup "true"
    let ast_right_bool = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": ">", "left": "a", "right": true
    }));
    assert_eq!(
        e.evaluate_ast(&ast_right_bool, &obj(&[("a", num(2.0)), ("true", num(3.0))]))
            .unwrap(),
        false
    );
    // right null -> lookup "null"
    let ast_right_null = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": null
    }));
    assert_eq!(
        e.evaluate_ast(&ast_right_null, &obj(&[("a", num(2.0)), ("null", num(2.0))]))
            .unwrap(),
        true
    );
    // right undefined -> lookup "undefined"
    let ast_right_undef = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": {"$jsUndefined": true}
    }));
    assert_eq!(
        e.evaluate_ast(
            &ast_right_undef,
            &obj(&[("a", num(2.0)), ("undefined", num(2.0))])
        )
        .unwrap(),
        true
    );
    // right [] -> lookup ""
    let ast_right_arr = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": []
    }));
    assert_eq!(
        e.evaluate_ast(&ast_right_arr, &obj(&[("a", num(2.0)), ("", num(2.0))]))
            .unwrap(),
        true
    );

    // Arrays/objects as strict operands: distinct decoded values are never ===
    let f_arrs = obj(&[("a", JsValue::Array(vec![num(1.0)])), ("b", JsValue::Array(vec![num(1.0)]))]);
    let e_ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "b"
    }));
    // Different factor entries -> distinct array objects -> false
    assert_eq!(e.evaluate_ast(&e_ast, &f_arrs).unwrap(), false);
    // Same factor entry looked up twice -> same reference -> true
    let e_ast_self = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "a"
    }));
    assert_eq!(e.evaluate_ast(&e_ast_self, &f_arrs).unwrap(), true);

    // Unknown / missing operator & malformed nodes
    let f_two = obj(&[("a", num(2.0)), ("b", num(1.0))]);
    let unknown_op = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "~", "left": "a", "right": "b"
    }));
    assert_eq!(e.evaluate_ast(&unknown_op, &f_two).unwrap(), false);
    let missing_op = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "left": "a", "right": "b"
    }));
    assert_eq!(e.evaluate_ast(&missing_op, &f_two).unwrap(), false);
    // malformed nodes all false
    for raw in [
        serde_json::json!(null),
        serde_json::json!(0),
        serde_json::json!(""),
        serde_json::json!(false),
        serde_json::json!(123),
        serde_json::json!({"type": "NOPE"}),
        serde_json::json!({"type": "AND"}),
    ] {
        let ast = ast_from_fixture(&raw);
        assert_eq!(e.evaluate_ast(&ast, &f_two).unwrap(), false, "raw {raw}");
    }
    // Top-level raw non-AST evaluation via evaluate_js
    let e2 = ev();
    assert_eq!(e2.evaluate_js(&JsValue::Null, &f_two).unwrap(), false);
    assert_eq!(e2.evaluate_js(&JsValue::Number(123.0), &f_two).unwrap(), false);
    assert_eq!(
        e2.evaluate_js(&JsValue::from_pairs([("type", "NOPE")]), &f_two)
            .unwrap(),
        false
    );
    // evaluate('a > 1', 5) does not throw (primitive boxing yields undefined)
    assert_eq!(
        e2.evaluate_str("a > 1", &FactorResults::Other(num(5.0)))
            .unwrap(),
        false
    );
}

#[test]
fn evaluate_primitive_factor_results_no_throw() {
    let e = ev();
    // JS: evaluate('a > 1', 5) => false (undefined > 1)
    assert_eq!(
        e.evaluate_str("a > 1", &FactorResults::Other(num(5.0)))
            .unwrap(),
        false
    );
    assert_eq!(
        e.evaluate_str("a IS NULL", &FactorResults::Other(num(5.0)))
            .unwrap(),
        true
    );
    // String boxing property lookup: length=3
    assert_eq!(
        e.evaluate_str("length == 3", &FactorResults::Other(s("abc")))
            .unwrap(),
        true
    );
    // Array boxing lookup: length; numeric operands are literals (never index lookups)
    let arr = FactorResults::Other(JsValue::Array(vec![num(9.0), num(8.0)]));
    assert_eq!(e.evaluate_str("length == 2", &arr).unwrap(), true);
    assert_eq!(e.evaluate_str("1 == 8", &arr).unwrap(), false);
    assert_eq!(e.evaluate_str("2 IS NULL", &arr).unwrap(), false);
}

#[test]
fn evaluate_short_circuit_and_type_errors() {
    let e = ev();
    // AND short-circuit avoids lookup error on null factors
    assert_eq!(
        e.evaluate_str("1 == 2 AND x > 1", &FactorResults::Null)
            .unwrap(),
        false
    );
    // OR short-circuit
    assert_eq!(
        e.evaluate_str("1 == 1 OR x > 1", &FactorResults::Null)
            .unwrap(),
        true
    );
    // non-short-circuited lookup throws T1
    let err = expect_err_message(e.evaluate_str("1 == 1 AND x > 1", &FactorResults::Null));
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "Cannot read properties of null (reading 'x')");
    let err = expect_err_message(e.evaluate_str("1 == 2 OR x > 1", &FactorResults::Null));
    assert_eq!(err.message(), "Cannot read properties of null (reading 'x')");
    let err = expect_err_message(e.evaluate_str("x IS NULL", &FactorResults::Null));
    assert_eq!(err.message(), "Cannot read properties of null (reading 'x')");

    // T2 undefined target
    let err = expect_err_message(e.evaluate_str("x > 1", &FactorResults::Undefined));
    assert_eq!(err.name(), "TypeError");
    assert_eq!(
        err.message(),
        "Cannot read properties of undefined (reading 'x')"
    );
    assert_eq!(err.to_string(), err.message());

    // T1 message shapes for hand-constructed operands
    let make_isnull = |operand: serde_json::Value| {
        ast_from_fixture(&serde_json::json!({"type": "IS_NULL", "operand": operand}))
    };
    let cases: &[(serde_json::Value, &str)] = &[
        (serde_json::json!("a"), "Cannot read properties of null (reading 'a')"),
        (
            serde_json::json!(true),
            "Cannot read properties of null (reading 'true')",
        ),
        (
            serde_json::json!({"$jsUndefined": true}),
            "Cannot read properties of null (reading 'undefined')",
        ),
        (
            serde_json::json!(null),
            "Cannot read properties of null (reading 'null')",
        ),
        (
            serde_json::json!([]),
            "Cannot read properties of null",
        ),
        (
            serde_json::json!({}),
            "Cannot read properties of null (reading '#<Object>')",
        ),
        (
            serde_json::json!({"$jsMap": []}),
            "Cannot read properties of null (reading '#<Map>')",
        ),
        (
            serde_json::json!({"$jsSet": []}),
            "Cannot read properties of null (reading '#<Set>')",
        ),
    ];
    for (operand, expected) in cases {
        let ast = make_isnull(operand.clone());
        let err = expect_err_message(e.evaluate_ast(&ast, &FactorResults::Null));
        assert_eq!(err.name(), "TypeError");
        assert_eq!(err.message(), *expected, "operand {operand}");
    }
    // [1,2] stringifies to "1,2" -> parseFloat = 1 -> numeric literal (no lookup, no throw)
    let ast_arr_numeric = make_isnull(serde_json::json!([1, 2]));
    assert_eq!(
        e.evaluate_ast(&ast_arr_numeric, &FactorResults::Null).unwrap(),
        false
    );
    // undefined target with bool operand
    let ast_true = make_isnull(serde_json::json!(true));
    let err = expect_err_message(e.evaluate_ast(&ast_true, &FactorResults::Undefined));
    assert_eq!(
        err.message(),
        "Cannot read properties of undefined (reading 'true')"
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Tri-valued evaluation
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn evaluate_tri_kleene_table_and_known_keys() {
    let e = ev();
    let f_a1 = obj(&[("a", num(1.0))]);
    let f_a1_b2 = obj(&[("a", num(1.0)), ("b", num(2.0))]);
    let set_a = key_set(&["a"]);
    let set_ab = key_set(&["a", "b"]);
    let set_empty = key_set(&[]);
    let all = KnownKeys::All;

    let cases: &[(&str, &FactorResults, KnownKeys<'_>, Option<bool>)] = &[
        ("a >= 1", &f_a1, KnownKeys::Set(&set_a), Some(true)),
        ("missing > 1", &obj(&[]), KnownKeys::Set(&set_empty), None),
        ("missing IS NULL", &obj(&[]), KnownKeys::Set(&set_empty), None),
        ("missing IS NOT NULL", &obj(&[]), KnownKeys::Set(&set_empty), None),
        ("missing > 1 AND a < 0", &f_a1, KnownKeys::Set(&set_a), Some(false)),
        ("a < 0 AND missing > 1", &f_a1, KnownKeys::Set(&set_a), Some(false)),
        ("missing > 1 AND a >= 1", &f_a1, KnownKeys::Set(&set_a), None),
        ("missing > 1 OR a >= 1", &f_a1, KnownKeys::Set(&set_a), Some(true)),
        ("a >= 1 OR missing > 1", &f_a1, KnownKeys::Set(&set_a), Some(true)),
        ("missing > 1 OR a < 0", &f_a1, KnownKeys::Set(&set_a), None),
        ("(missing > 1 OR a < 0) AND b == 2", &f_a1_b2, KnownKeys::Set(&set_ab), None),
        ("c > 1", &obj(&[("c", JsValue::Null)]), KnownKeys::Set(&key_set(&["c"])), Some(false)),
        ("c IS NULL", &obj(&[("c", JsValue::Null)]), KnownKeys::Set(&key_set(&["c"])), Some(true)),
        ("c IS NOT NULL", &obj(&[("c", JsValue::Null)]), KnownKeys::Set(&key_set(&["c"])), Some(false)),
        ("c > 1", &obj(&[("c", JsValue::Null)]), KnownKeys::Set(&set_empty), None),
        ("c IS NULL", &obj(&[("c", JsValue::Null)]), KnownKeys::Set(&set_empty), None),
        ("a > 1", &f_a1, all, Some(false)),
        ("a > 0", &f_a1, all, Some(true)),
        ("missing IS NULL", &obj(&[]), all, Some(true)),
        ("missing IS NULL", &obj(&[]), KnownKeys::Set(&set_a), None),
        ("a > 1", &obj(&[]), KnownKeys::Set(&set_a), Some(false)),
        ("a IS NULL", &obj(&[]), KnownKeys::Set(&set_a), Some(true)),
        ("a IS NULL", &obj(&[]), all, Some(true)),
        ("platform != 'flap'", &obj(&[("platform", s("flap"))]), KnownKeys::Set(&key_set(&["platform"])), Some(false)),
        ("platform == 'flap'", &obj(&[("platform", s("flap"))]), KnownKeys::Set(&key_set(&["platform"])), Some(true)),
        ("platform > 'a'", &obj(&[("platform", s("flap"))]), KnownKeys::Set(&key_set(&["platform"])), Some(false)),
        ("platform > missing", &obj(&[("platform", s("flap"))]), KnownKeys::Set(&key_set(&["platform"])), None),
        ("platform > 'flap'", &obj(&[("platform", s("flap"))]), KnownKeys::Set(&set_empty), None),
        ("a >= 1", &f_a1, KnownKeys::Set(&set_empty), None),
        ("1 == 1", &obj(&[]), KnownKeys::Set(&set_empty), Some(true)),
        ("a > 1", &obj(&[("a", num(2.0))]), KnownKeys::All, Some(true)),
        // knownKeys null + missing factor => value undefined => nullish false / IS NULL true
        ("missing IS NULL", &obj(&[]), KnownKeys::All, Some(true)),
        // rightString literal bypasses knownKeys
        ("platform == 'flap'", &obj(&[("platform", s("flap"))]), KnownKeys::Set(&key_set(&["platform"])), Some(true)),
        ("platform > 'flap'", &f_a1, KnownKeys::Set(&set_empty), None),
    ];
    for (cond, factors, known, expected) in cases {
        assert_tri(&e, cond, factors, *known, *expected);
    }

    // platform > missing ordering consequences
    let f_platform = obj(&[("platform", s("flap"))]);
    assert_tri(&e, "platform > missing", &f_platform, KnownKeys::Set(&key_set(&["platform"])), None);
    assert_tri(
        &e,
        "platform > missing",
        &f_platform,
        KnownKeys::Set(&key_set(&["platform", "missing"])),
        Some(false),
    );
    assert_tri(&e, "platform > 'flap'", &f_platform, KnownKeys::Set(&key_set(&["platform"])), Some(false));
    assert_tri(&e, "platform > 'flap'", &f_platform, KnownKeys::Set(&set_empty), None);

    // Numeric literal bypasses knownKeys; rightString bypasses knownKeys
    assert_tri(&e, "1 == 1", &obj(&[]), KnownKeys::Set(&set_empty), Some(true));
    assert_tri(&e, "platform == 'flap'", &f_platform, KnownKeys::All, Some(true));
    assert_tri(&e, "platform == 'flap'", &f_platform, KnownKeys::Set(&set_empty), None);

    // factorResults null with tri
    assert_eq!(
        e.evaluate_tri_str("1 == 2 AND x > 1", &FactorResults::Null, all)
            .unwrap(),
        Some(false)
    );
    let err = expect_err_message(e.evaluate_tri_str("1 == 1 AND x > 1", &FactorResults::Null, all));
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "Cannot read properties of null (reading 'x')");
    // knownKeys set excludes x -> unknown before touching null factors
    assert_eq!(
        e.evaluate_tri_str("1 == 1 AND x > 1", &FactorResults::Null, KnownKeys::Set(&set_empty))
            .unwrap(),
        None
    );
    // unknown/falsy AST conditions return Some(false)
    assert_eq!(
        e.evaluate_tri_js(&JsValue::Null, &obj(&[]), all).unwrap(),
        Some(false)
    );
    assert_eq!(
        e.evaluate_tri_js(&JsValue::Number(123.0), &obj(&[]), all).unwrap(),
        Some(false)
    );
    assert_eq!(
        e.evaluate_tri_js(&JsValue::from_pairs([("type", "NOPE")]), &obj(&[]), all).unwrap(),
        Some(false)
    );
}

#[test]
fn evaluate_tri_known_keys_types_and_errors() {
    let e = ev();
    let f = obj(&[("a", num(2.0))]);
    // raw array (truthy, no .has) -> TypeError T3 when reached
    let raw_array = JsValue::Array(vec![s("a")]);
    let err = expect_err_message(e.evaluate_tri_str("a > 1", &f, KnownKeys::Raw(&raw_array)));
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "knownKeys.has is not a function");
    // literal avoids .has
    assert_eq!(
        e.evaluate_tri_str("1 == 1", &f, KnownKeys::Raw(&raw_array)).unwrap(),
        Some(true)
    );
    assert_eq!(
        e.evaluate_tri_str("1 == 2 AND a > 1", &f, KnownKeys::Raw(&raw_array)).unwrap(),
        Some(false)
    );
    // raw truthy number/string/bool/object -> T3 when reached
    for raw in [
        num(5.0),
        s("a"),
        JsValue::Bool(true),
        JsValue::object(),
    ] {
        let err = expect_err_message(e.evaluate_tri_str("a > 1", &f, KnownKeys::Raw(&raw)));
        assert_eq!(err.message(), "knownKeys.has is not a function", "raw {raw:?}");
    }
    // raw falsy values behave like no filter in compiled path (JS quirk)
    for raw in [
        JsValue::Number(0.0),
        JsValue::Bool(false),
        JsValue::String(String::new()),
        num(f64::NAN),
    ] {
        assert_eq!(
            e.evaluate_tri_str("a > 1", &f, KnownKeys::Raw(&raw)).unwrap(),
            Some(true),
            "raw falsy {raw:?}"
        );
    }
    // raw Map knownKeys works via Map.has
    let raw_map = JsValue::Map(vec![(s("a"), num(1.0))]);
    assert_eq!(
        e.evaluate_tri_str("a > 1", &f, KnownKeys::Raw(&raw_map)).unwrap(),
        Some(true)
    );
    let raw_map_miss = JsValue::Map(vec![(s("b"), num(1.0))]);
    assert_eq!(
        e.evaluate_tri_str("a > 1", &f, KnownKeys::Raw(&raw_map_miss)).unwrap(),
        None
    );
    // raw $jsSet via KnownKeysOwned -> Set variant
    let owned = KnownKeysOwned::from_fixture_json(Some(&serde_json::json!({"$jsSet": ["a"]}))).unwrap();
    assert_eq!(
        e.evaluate_tri_str("a > 1", &f, owned.as_known()).unwrap(),
        Some(true)
    );
    // non-string values in Set preserve kinds
    let set_bool = FactorKeySet::from_values([JsValue::Bool(true)]);
    let ast_true_operand = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": true, "right": 1
    }));
    // knownKeys={true} -> operand true known -> lookup Object key "true"
    let f_obj = obj(&[("true", num(1.0))]);
    assert_eq!(
        e.evaluate_tri(ConditionInput::Ast(&ast_true_operand), &f_obj, KnownKeys::Set(&set_bool))
            .unwrap(),
        Some(true)
    );
    let set_str_true = FactorKeySet::from_strings(["true"]);
    assert_eq!(
        e.evaluate_tri(ConditionInput::Ast(&ast_true_operand), &f_obj, KnownKeys::Set(&set_str_true))
            .unwrap(),
        None
    );
}

#[test]
fn evaluate_tri_recursive_oracle_diverges_on_falsy_known_keys_per_js_source() {
    // JS source asymmetry (spec prose claimed equivalence; JS source does not):
    //   _compileTriOperand: `if (knownKeys && !knownKeys.has(operand))` -> falsy = no filter
    //   _getOperandTri:     `if (!knownKeys || !knownKeys.has(operand)) return {known:false}` -> falsy = UNKNOWN
    let e = ev();
    let ast = parse("missing IS NULL");
    let f = obj(&[]);
    assert_eq!(
        e.evaluate_tri_arc(&Arc::new(ast.clone()), &f, KnownKeys::All).unwrap(),
        Some(true)
    );
    assert_eq!(
        e.evaluate_node_tri(&ast, &f, KnownKeys::All).unwrap(),
        None
    );
    let ast2 = parse("a > 1");
    let f2 = obj(&[("a", num(2.0))]);
    assert_eq!(
        e.evaluate_tri_arc(&Arc::new(ast2.clone()), &f2, KnownKeys::All).unwrap(),
        Some(true)
    );
    assert_eq!(e.evaluate_node_tri(&ast2, &f2, KnownKeys::All).unwrap(), None);
    // Falsy raw knownKeys same asymmetry
    let raw0 = num(0.0);
    assert_eq!(
        e.evaluate_tri_str("a > 1", &f2, KnownKeys::Raw(&raw0)).unwrap(),
        Some(true)
    );
    assert_eq!(
        e.evaluate_node_tri(&ast2, &f2, KnownKeys::Raw(&raw0)).unwrap(),
        None
    );
    // With truthy Set both paths agree (E1 covers this)
    let set_a = key_set(&["a"]);
    assert_eq!(
        e.evaluate_tri_arc(&Arc::new(ast2.clone()), &f2, KnownKeys::Set(&set_a)).unwrap(),
        e.evaluate_node_tri(&ast2, &f2, KnownKeys::Set(&set_a)).unwrap()
    );
}

#[test]
fn evaluate_tri_compiled_equals_recursive_except_falsy_known_keys() {
    // Mirrors _test_fa_backtest_speedups E1 (800 rounds x 6 conditions) with a
    // tiny deterministic PRNG. knownKeys is always a Set (truthy), so compiled
    // and recursive oracles must agree bit-for-bit.
    let e = ev();
    let conds = [
        "a >= 1 AND b < 2 OR c IS NULL",
        "(platform != 'flap' OR missing1 IS NOT NULL) AND a > 0",
        "a == 1 AND (b != 2 OR c >= 3) AND missing2 IS NULL",
        "platform == 'flap' AND (c IS NULL OR b <= 0) OR a != 0",
        "(a > b OR b > c) AND (d IS NULL OR d > 1)",
        "missing3 < 10 OR a <= missing4",
    ];
    let asts: Vec<Arc<Ast>> = conds
        .iter()
        .map(|c| e.parse_condition(c).unwrap())
        .collect();

    let mut state: u64 = 5150;
    let mut next = move || -> f64 {
        // mulberry32-like deterministic generator
        state = state.wrapping_add(0x6D2B79F5);
        let mut t = state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as u32) as f64 / 4294967296.0
    };

    for _ in 0..800 {
        let mut map = BTreeMap::new();
        for k in ["a", "b", "c", "d", "missing1", "missing2"] {
            let r = next();
            let v = if r < 0.15 {
                JsValue::Null
            } else if r < 0.25 {
                JsValue::Undefined
            } else if r < 0.35 {
                num(-((next() * 5.0).floor()))
            } else {
                num((next() * 6.0).floor() / 2.0)
            };
            map.insert(k.to_string(), v);
        }
        let pr = next();
        map.insert(
            "platform".to_string(),
            if pr < 0.33 {
                s("flap")
            } else if pr < 0.66 {
                s("fourmeme")
            } else {
                JsValue::Null
            },
        );
        let factors = FactorResults::Object(map.into());
        let mut known = FactorKeySet::new();
        for k in [
            "a", "b", "c", "d", "missing1", "missing2", "missing3", "missing4", "platform",
        ] {
            if next() < 0.72 {
                known.insert_str(k);
            }
        }
        for ast in &asts {
            let compiled = e
                .evaluate_tri_arc(ast, &factors, KnownKeys::Set(&known))
                .unwrap();
            let recursive = e
                .evaluate_node_tri(ast, &factors, KnownKeys::Set(&known))
                .unwrap();
            assert_eq!(compiled, recursive, "condition {ast:?}");
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. validateCondition
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn validate_condition_cases() {
    let e = ev();
    let ast = parse("zzz IS NULL");
    let r = e.validate_condition(&ast, &key_set(&[]));
    assert!(!r.valid);
    assert_eq!(r.errors, vec!["未知因子: zzz".to_string()]);
    let r = e.validate_condition(&ast, &key_set(&["zzz"]));
    assert!(r.valid && r.errors.is_empty());

    let ast = parse("a == 1 AND b != c AND d == '5'");
    let r = e.validate_condition(&ast, &key_set(&["a", "b", "d"]));
    assert!(!r.valid);
    assert_eq!(r.errors, vec!["未知因子: c".to_string()]);

    let ast = parse("a == '5'");
    assert!(e.validate_condition(&ast, &key_set(&["a"])).valid);

    let ast = parse("1 == 1");
    assert!(e.validate_condition(&ast, &key_set(&[])).valid);
    // numeric skip even with Null availableFactorIds (short-circuit before .has)
    assert_eq!(
        e.validate_condition_with(&ast, AvailableFactorIds::Null)
            .unwrap()
            .valid,
        true
    );

    // 12abc / Infinity / 1e treated as numeric by parseFloat -> skipped
    for cond in ["a == 12abc", "a == Infinity", "a == 1e"] {
        let ast = parse(cond);
        let r = e.validate_condition(&ast, &key_set(&["a"]));
        assert!(r.valid, "condition {cond} errors {:?}", r.errors);
    }
    // NaN / abc treated as factor names
    let ast = parse("a == NaN AND b == abc");
    let r = e.validate_condition(&ast, &key_set(&["a", "b"]));
    assert!(!r.valid);
    assert_eq!(
        r.errors,
        vec!["未知因子: NaN".to_string(), "未知因子: abc".to_string()]
    );

    // duplicates preserved in DFS order
    let ast = parse("(x > 1 AND y > 2) OR (x < 3 AND z > 4)");
    let r = e.validate_condition(&ast, &key_set(&[]));
    assert_eq!(
        r.errors,
        vec![
            "未知因子: x".to_string(),
            "未知因子: y".to_string(),
            "未知因子: x".to_string(),
            "未知因子: z".to_string(),
        ]
    );

    // rightString:1 does NOT skip validation; rightString:true does
    let rs1 = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "foo", "rightString": 1
    }));
    let r = e
        .validate_condition_with(&rs1, AvailableFactorIds::Set(&key_set(&["a"])))
        .unwrap();
    assert_eq!(r.errors, vec!["未知因子: foo".to_string()]);
    let rs_true = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "foo bar", "rightString": true
    }));
    let r = e
        .validate_condition_with(&rs_true, AvailableFactorIds::Set(&key_set(&["a"])))
        .unwrap();
    assert!(r.valid);

    // hand-constructed non-string operands and messages
    let missing_right = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": ">", "left": "a"
    }));
    let r = e
        .validate_condition_with(&missing_right, AvailableFactorIds::Set(&key_set(&["a"])))
        .unwrap();
    assert_eq!(r.errors, vec!["未知因子: undefined".to_string()]);

    let is_null_num = ast_from_fixture(&serde_json::json!({
        "type": "IS_NULL", "operand": 5
    }));
    let r = e
        .validate_condition_with(&is_null_num, AvailableFactorIds::Set(&key_set(&[])))
        .unwrap();
    assert_eq!(r.errors, vec!["未知因子: 5".to_string()]);
    // number 5 in Set does NOT match string "5"
    let r = e
        .validate_condition_with(&is_null_num, AvailableFactorIds::Set(&key_set(&["5"])))
        .unwrap();
    assert_eq!(r.errors, vec!["未知因子: 5".to_string()]);
    let r = e
        .validate_condition_with(
            &is_null_num,
            AvailableFactorIds::Set(&FactorKeySet::from_values([num(5.0)])),
        )
        .unwrap();
    assert!(r.valid);

    for (operand, expected) in [
        (serde_json::json!([]), "未知因子: "),
        (serde_json::json!({}), "未知因子: [object Object]"),
        (serde_json::json!({"$jsMap": []}), "未知因子: [object Map]"),
    ] {
        let ast = ast_from_fixture(&serde_json::json!({"type": "IS_NULL", "operand": operand}));
        let r = e
            .validate_condition_with(&ast, AvailableFactorIds::Set(&key_set(&[])))
            .unwrap();
        assert_eq!(r.errors, vec![expected.to_string()], "operand {operand}");
    }
    // Set(['true']).has(true) false
    let ast_bool = ast_from_fixture(&serde_json::json!({
        "type": "IS_NULL", "operand": true
    }));
    let r = e
        .validate_condition_with(&ast_bool, AvailableFactorIds::Set(&key_set(&["true"])))
        .unwrap();
    assert_eq!(r.errors, vec!["未知因子: true".to_string()]);

    // availableFactorIds null -> T4 (only when .has reached)
    let err = e
        .validate_condition_with(&parse("a > 1"), AvailableFactorIds::Null)
        .unwrap_err();
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "Cannot read properties of null (reading 'has')");
    // array -> T5
    let raw_arr = JsValue::Array(vec![s("a")]);
    let err = e
        .validate_condition_with(&parse("a > 1"), AvailableFactorIds::Other(&raw_arr))
        .unwrap_err();
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "availableFactorIds.has is not a function");
    // other falsy primitives still T5 (JS property access on primitive)
    for other in [num(0.0), JsValue::Bool(false), JsValue::String(String::new())] {
        let err = e
            .validate_condition_with(&parse("a > 1"), AvailableFactorIds::Other(&other))
            .unwrap_err();
        assert_eq!(err.message(), "availableFactorIds.has is not a function");
    }
    // explicit undefined -> default new Set() (no throw, reports unknown)
    let r = e
        .validate_condition_with(&parse("a > 1"), AvailableFactorIds::Other(&JsValue::Undefined))
        .unwrap();
    assert_eq!(r.errors, vec!["未知因子: a".to_string()]);
    let r = e
        .validate_condition_with(&parse("1 == 1"), AvailableFactorIds::Other(&JsValue::Undefined))
        .unwrap();
    assert!(r.valid);
    // Map availableFactorIds works
    let raw_map = JsValue::Map(vec![(s("a"), num(1.0))]);
    assert!(e
        .validate_condition_with(&parse("a > 1"), AvailableFactorIds::Other(&raw_map))
        .unwrap()
        .valid);
    // $jsSet decoded owned helper
    let owned = richer_strategy::AvailableFactorIdsOwned::from_fixture_json(Some(
        &serde_json::json!({"$jsSet": ["a", "b"]}),
    ))
    .unwrap();
    assert!(e
        .validate_condition_with(&parse("a > 1 AND b < 2"), owned.as_available())
        .unwrap()
        .valid);
    // $jsUndefined -> default
    let owned = richer_strategy::AvailableFactorIdsOwned::from_fixture_json(Some(
        &serde_json::json!({"$jsUndefined": true}),
    ))
    .unwrap();
    assert_eq!(
        e.validate_condition_with(&parse("a > 1"), owned.as_available())
            .unwrap()
            .errors,
        vec!["未知因子: a".to_string()]
    );

    // non-AST inputs -> valid true (JS-only behavior, still matched by Ast::Invalid)
    for raw in [
        serde_json::json!("unknownVar > 1"),
        serde_json::json!(null),
        serde_json::json!(123),
        serde_json::json!({}),
    ] {
        let v = JsValue::from_fixture_json(&raw).unwrap();
        let r = e
            .validate_condition_js_value(&v, AvailableFactorIds::Empty)
            .unwrap();
        assert!(r.valid, "raw {raw}");
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. collectFactorKeys
// ─────────────────────────────────────────────────────────────────────────────

fn keys(condition: &str) -> Vec<String> {
    ConditionEvaluator::collect_factor_keys(ConditionInput::Str(condition))
        .unwrap()
        .into_iter()
        .collect()
}

#[test]
fn collect_factor_keys_cases() {
    let mut got = keys("a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h");
    got.sort();
    assert_eq!(got, vec!["a", "b", "c", "d", "e", "f", "g", "h"]);
    // AST input same keyset
    let ast = parse("a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h");
    let from_ast = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
    assert_eq!(from_ast.into_iter().collect::<Vec<_>>(), got);

    assert_eq!(keys("1 == 1"), vec!["1"]);
    let mut got = keys("1 == 1 AND a > 2");
    got.sort();
    assert_eq!(got, vec!["1", "a"]);
    let got = keys("d == 12abc AND e == Infinity");
    assert_eq!(got, vec!["12abc", "Infinity", "d", "e"]);
    let mut got = keys("a == 0x10");
    got.sort();
    assert_eq!(got, vec!["0x10", "a"]);
    let mut got = keys("a == 1_0");
    got.sort();
    assert_eq!(got, vec!["1_0", "a"]);
    let mut got = keys("a == .5");
    got.sort();
    assert_eq!(got, vec!["a"]);
    let mut got = keys("a == 1.");
    got.sort();
    assert_eq!(got, vec!["a"]);
    let mut got = keys("a == 1e+3");
    got.sort();
    assert_eq!(got, vec!["1e", "a"]);
    let mut got = keys("a == 1e");
    got.sort();
    assert_eq!(got, vec!["1e", "a"]);
    let mut got = keys("a == 1e3");
    got.sort();
    assert_eq!(got, vec!["a"]);
    // non-ASCII digits: ASCII regex fails -> collected as factor keys (hand AST;
    // the string parser's char classes reject non-ASCII operands).
    let ast_non_ascii = ast_from_fixture(&serde_json::json!({
        "type": "AND",
        "left": {"type": "COMPARISON", "operator": "==", "left": "a", "right": "１２"},
        "right": {"type": "COMPARISON", "operator": "==", "left": "b", "right": "١"}
    }));
    let mut got: Vec<String> = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast_non_ascii))
        .unwrap()
        .into_iter()
        .collect();
    got.sort();
    assert_eq!(got, vec!["a", "b", "١", "１２"]);
    // string syntax error propagates
    let err = ConditionEvaluator::collect_factor_keys(ConditionInput::Str("a >")).unwrap_err();
    assert_eq!(err.message(), "期望右操作数");
    // empty string -> 条件表达式必须是字符串
    let err = ConditionEvaluator::collect_factor_keys(ConditionInput::Str("")).unwrap_err();
    assert_eq!(err.message(), "条件表达式必须是字符串");
    // non-string raw inputs -> empty set
    for raw in [
        serde_json::json!(null),
        serde_json::json!(123),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!({"type": "IS_NULL"}),
        serde_json::json!({"type": "AND"}),
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a"}),
    ] {
        let v = JsValue::from_fixture_json(&raw).unwrap();
        let set = ConditionEvaluator::collect_factor_keys_js_value(&v).unwrap();
        if raw == serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a"}) {
            assert_eq!(set.into_iter().collect::<Vec<_>>(), vec!["a"]);
        } else {
            assert!(set.is_empty(), "raw {raw}");
        }
    }
    // hand AST non-string fields
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": ">",
        "left": {"$jsMap": []}, "right": {"$jsMap": []}
    }));
    let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
    assert_eq!(set.into_iter().collect::<Vec<_>>(), vec!["[object Map]"]);
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": ">", "left": [], "right": [1, 2]
    }));
    let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
    assert_eq!(
        set.into_iter().collect::<Vec<_>>(),
        vec!["".to_string(), "1,2".to_string()]
    );
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": ">", "left": "a", "right": true
    }));
    let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
    assert_eq!(set.into_iter().collect::<Vec<_>>(), vec!["a", "true"]);
    // rightString true skip; rightString 1 not skip
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "foo", "rightString": true
    }));
    let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
    assert_eq!(set.into_iter().collect::<Vec<_>>(), vec!["a"]);
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": "foo", "rightString": 1
    }));
    let mut set: Vec<String> = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast))
        .unwrap()
        .into_iter()
        .collect();
    set.sort();
    assert_eq!(set, vec!["a", "foo"]);
    // hand AST right numeric string not collected
    for right in ["'+1'", "'1e+3'", "' 1'", "'1 '", "'-0'", "'+0'"] {
        let v = JsValue::String(right.trim_matches('\'').to_string());
        let ast = Ast::Comparison(ComparisonNode {
            operator: s(">"),
            left: s("a"),
            right: v,
            right_string: None,
        });
        let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
        assert_eq!(set.into_iter().collect::<Vec<_>>(), vec!["a"]);
    }
    // IS NULL operand non-nullish collected; missing/null not
    let ast = ast_from_fixture(&serde_json::json!({"type": "IS_NULL", "operand": 5}));
    let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
    assert_eq!(set.into_iter().collect::<Vec<_>>(), vec!["5"]);
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "AND", "left": {"type": "IS_NULL", "operand": null}, "right": {"type": "IS_NOT_NULL"}
    }));
    assert!(ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast))
        .unwrap()
        .is_empty());
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. extractBuyRangeFromCondition / _walkBuyRange
// ─────────────────────────────────────────────────────────────────────────────

fn range(condition: &str) -> Option<AgeRange> {
    ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Str(condition))
}

fn range_js(value: serde_json::Value) -> Option<AgeRange> {
    let v = JsValue::from_fixture_json(&value).unwrap();
    ConditionEvaluator::extract_buy_range_from_js_value(&v)
}

fn r(min: Option<f64>, max: Option<f64>) -> Option<AgeRange> {
    Some(AgeRange::new(min, max))
}

#[test]
fn extract_range_cases() {
    assert_eq!(range("age > 1.2"), r(Some(1.2), None));
    assert_eq!(range("age < 3"), r(None, Some(3.0)));
    assert_eq!(range("age <= 3"), r(None, Some(3.0)));
    assert_eq!(range("age > -2"), r(Some(-2.0), None));
    assert_eq!(range("tokenAgeSec < 90"), r(None, Some(1.5)));
    assert_eq!(range("tokenAgeSec <= 120"), r(None, Some(2.0)));
    assert_eq!(range("tokenAgeSec > 30"), r(Some(0.5), None));
    assert_eq!(range("tokenAgeSec < 100"), r(None, Some(100.0 / 60.0)));
    assert_eq!(range("age > 1e-3"), r(Some(0.001), None));
    assert_eq!(range("age < ''"), r(None, Some(0.0)));
    assert_eq!(range("age == 2"), None);
    assert_eq!(range("age = 2"), None);
    assert_eq!(range("age != 2"), None);
    assert_eq!(range("age > abc"), None);
    assert_eq!(range("volume < 5"), None);
    assert_eq!(range("age IS NOT NULL"), None);
    assert_eq!(range("a IS NULL"), None);

    // rightString ignored by extract (OPEN-4)
    assert_eq!(range("age < '3'"), r(None, Some(3.0)));
    assert_eq!(range("age < 'abc'"), None);
    assert_eq!(range("age < ' 3 '"), r(None, Some(3.0)));
    assert_eq!(range("tokenAgeSec < '90'"), r(None, Some(1.5)));
    assert_eq!(range("age < '-0'"), r(None, Some(-0.0)));
    // parser truncation: `age < 1e+3` -> right "1e" -> Number NaN -> null
    assert_eq!(range("age < 1e+3"), None);
    assert_eq!(range("age < 1e-3"), r(None, Some(0.001)));
    assert_eq!(range("age < 1E-3"), r(None, Some(0.001)));
    assert_eq!(range("age < limit"), None);

    // AND / OR envelopes
    assert_eq!(
        range("age >= 1.33 AND age <= 30 AND volume > 5"),
        r(Some(1.33), Some(30.0))
    );
    assert_eq!(
        range("(age > 1 AND x < 2) AND age < 5"),
        r(Some(1.0), Some(5.0))
    );
    assert_eq!(
        range("age < 30 AND (buyVolumeBnb >= 5 OR age < 45)"),
        r(None, Some(30.0))
    );
    assert_eq!(
        range("age > 1 AND (buyVolumeBnb >= 5 OR age < 45)"),
        r(Some(1.0), None)
    );
    assert_eq!(range("tokenAgeSec < 90 OR age < 5"), r(None, Some(5.0)));
    assert_eq!(
        range("(tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600)) AND marketCap < 20000"),
        r(None, Some(10.0))
    );
    assert_eq!(range("age > 1 OR age < 2"), Some(AgeRange::new(None, None)));
    assert_eq!(range("age > 1 OR volume > 5"), None);
    assert_eq!(
        range("(age > 1 OR age < 2) AND age < 5"),
        r(None, Some(5.0))
    );
    assert_eq!(
        range("(age > 1 OR age < 2) AND volume > 5"),
        Some(AgeRange::new(None, None))
    );
    assert_eq!(
        range("volume > 5 AND (age > 1 OR age < 2)"),
        Some(AgeRange::new(None, None))
    );
    assert_eq!(
        range("age < 5 AND (age > 1 OR age < 2)"),
        r(None, Some(5.0))
    );
    assert_eq!(
        range("age > 1 AND age < 2 OR age > 5"),
        r(Some(1.0), None)
    );
    assert_eq!(range("age > 1 OR age < 2 AND age < 5"), Some(AgeRange::new(None, None)));
    assert_eq!(
        range("tokenAgeSec < 90 AND (holderTrendGrowthRatio >= 55 OR holderTrendGrowthRatio IS NULL)"),
        r(None, Some(1.5))
    );

    // Raw non-string / falsy inputs
    for raw in [
        serde_json::json!(""),
        serde_json::json!(null),
        serde_json::json!(123),
        serde_json::json!(true),
        serde_json::json!([]),
        serde_json::json!({}),
        serde_json::json!({"$jsNumber": "NaN"}),
        serde_json::json!({"type": "NOPE"}),
        serde_json::json!({"type": ""}),
    ] {
        assert_eq!(range_js(raw.clone()), None, "raw {raw}");
    }
    assert_eq!(range("   "), None); // syntax error swallowed
    assert_eq!(range("age >"), None);
    assert_eq!(range(""), None);

    // Hand-constructed AST right values: Number(right)
    let hand = |right: serde_json::Value| -> Option<AgeRange> {
        let ast = ast_from_fixture(&serde_json::json!({
            "type": "COMPARISON", "operator": "<", "left": "age", "right": right
        }));
        ConditionEvaluator::walk_buy_range(&ast)
    };
    assert_eq!(hand(serde_json::json!(3)), r(None, Some(3.0)));
    assert_eq!(hand(serde_json::json!(true)), r(None, Some(1.0)));
    assert_eq!(hand(serde_json::json!(null)), r(None, Some(0.0)));
    assert_eq!(hand(serde_json::json!({"$jsUndefined": true})), None);
    assert_eq!(hand(serde_json::json!([])), r(None, Some(0.0)));
    assert_eq!(hand(serde_json::json!([5])), r(None, Some(5.0)));
    assert_eq!(hand(serde_json::json!({})), None);
    assert_eq!(
        hand(serde_json::json!({"$jsNumber": "Infinity"})),
        None
    );
    // rightString:1 still extracts (extract ignores rightString)
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "<", "left": "age", "right": "3", "rightString": 1
    }));
    assert_eq!(
        ConditionEvaluator::walk_buy_range(&ast),
        r(None, Some(3.0))
    );

    // JSON serialization: omit None, keep {} distinct from null, -0 tagged
    let empty_range = AgeRange::new(None, None);
    assert_eq!(empty_range.to_json_value(), serde_json::json!({}));
    let only_min = AgeRange::new(Some(0.05), None);
    assert_eq!(only_min.to_json_value(), serde_json::json!({"minAgeMinutes": 0.05}));
    let negzero = range("age < '-0'").unwrap();
    assert_eq!(
        negzero.to_json_value(),
        serde_json::json!({"maxAgeMinutes": {"$jsNumber": "-0"}})
    );

    // Real-ish condition shapes from spec
    assert_eq!(
        range("tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.3 AND blockGapLe1Pct16 >= 75 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 75 AND currentVsLaunchPct <= 300 AND tradedBlkCount <= 70"),
        r(Some(0.05), None)
    );
    // tokenAgeSec 90 -> 1.5
    assert_eq!(
        range("tokenAgeSec < 90 AND (holderTrendGrowthRatio >= 55 OR holderTrendGrowthRatio IS NULL)"),
        r(None, Some(1.5))
    );
    // epr style ~ {min 0.75, max 20}
    assert_eq!(
        range("age >= 0.75 AND age <= 20"),
        r(Some(0.75), Some(20.0))
    );
}

#[test]
fn extract_hand_ast_operator_and_left_variants() {
    let cond = |left: &str, op: &str, right: serde_json::Value| -> Option<AgeRange> {
        let ast = ast_from_fixture(&serde_json::json!({
            "type": "COMPARISON", "operator": op, "left": left, "right": right
        }));
        ConditionEvaluator::walk_buy_range(&ast)
    };
    assert_eq!(cond("age", "<=", serde_json::json!("3")), r(None, Some(3.0)));
    assert_eq!(cond("age", ">=", serde_json::json!("3")), r(Some(3.0), None));
    assert_eq!(cond("age", ">", serde_json::json!("3")), r(Some(3.0), None));
    assert_eq!(cond("age", "==", serde_json::json!("3")), None);
    assert_eq!(cond("age", "=", serde_json::json!("3")), None);
    assert_eq!(cond("age", "!=", serde_json::json!("3")), None);
    assert_eq!(cond("tokenAgeSec", "<", serde_json::json!("90")), r(None, Some(1.5)));
    assert_eq!(cond("tokenAgeSec", ">=", serde_json::json!("90")), r(Some(1.5), None));
    assert_eq!(cond("tokenAgeSec", "==", serde_json::json!("90")), None);
    // left with non-string kind doesn't match 'age'
    let ast = ast_from_fixture(&serde_json::json!({
        "type": "COMPARISON", "operator": "<", "left": ["age"], "right": "3"
    }));
    assert_eq!(ConditionEvaluator::walk_buy_range(&ast), None);
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. evaluateWithScore
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn evaluate_with_score_cases() {
    let e = ev();
    let score = |cond: &str, f: &FactorResults| e.evaluate_with_score(cond, f).unwrap();
    assert_eq!(
        score("a IS NULL AND b > 1", &obj(&[("a", num(1.0)), ("b", num(2.0))])),
        100.0
    );
    assert_eq!(score("a IS NULL", &obj(&[("a", JsValue::Null)])), 0.0);
    assert_eq!(
        score("a > 1 OR b > 1", &obj(&[("a", num(0.0)), ("b", num(0.0))])),
        0.0
    );
    assert_eq!(
        score("a > 1 OR b > 1", &obj(&[("a", num(2.0)), ("b", num(2.0))])),
        100.0
    );
    // OR does not short-circuit: counts each satisfied leaf
    assert_eq!(
        score("a > 1 OR b > 1", &obj(&[("a", num(2.0)), ("b", num(0.0))])),
        50.0
    );
    // leaf exception swallowed (null factorResults)
    assert_eq!(score("1 == 1", &FactorResults::Null), 100.0);
    assert_eq!(score("a > 1", &FactorResults::Null), 0.0);
    // 2/3 precision
    let got = score(
        "a > 1 AND b > 1 AND c > 1",
        &obj(&[("a", num(2.0)), ("b", num(2.0)), ("c", num(0.0))]),
    );
    assert_eq!(got.to_bits(), (2.0f64 / 3.0f64 * 100.0).to_bits());
    assert!((got - 66.66666666666666).abs() <= 1e-9);
    // parse errors not swallowed
    let err = e.evaluate_with_score("a >", &obj(&[])).unwrap_err();
    assert_eq!(err.message(), "期望右操作数");
    // non-string inputs (AST/null/123/{}) -> 条件表达式必须是字符串
    for raw in [
        serde_json::json!({"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"}),
        serde_json::json!(null),
        serde_json::json!(123),
        serde_json::json!({}),
    ] {
        let v = JsValue::from_fixture_json(&raw).unwrap();
        let err = e.evaluate_with_score_js(&v, &obj(&[])).unwrap_err();
        assert_eq!(err.message(), "条件表达式必须是字符串", "raw {raw}");
    }
    // empty string also expected_string
    let err = e.evaluate_with_score("", &obj(&[])).unwrap_err();
    assert_eq!(err.message(), "条件表达式必须是字符串");
    // IS NULL / IS NOT NULL excluded from denominator; OR leaf order preserved
    assert_eq!(
        score("a IS NULL OR b > 1 OR c > 1", &obj(&[("a", JsValue::Null), ("b", num(2.0)), ("c", num(0.0))])),
        50.0
    );
    // empty leaves via hand AST not exposed as string, but string only IS NULL -> 0
    assert_eq!(score("a IS NOT NULL", &obj(&[])), 0.0);
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Misc: AST serde, error encoding, deep chains, invalid-value handling
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn ast_serde_roundtrip() {
    let ast = parse("(a > 1 OR b IS NULL) AND c == 'flap'");
    let json = serde_json::to_value(&ast).unwrap();
    let decoded: Ast = serde_json::from_value(json.clone()).unwrap();
    assert_eq!(decoded, ast);
    // Deserialize hand AST with fixture tags
    let hand = serde_json::json!({
        "type": "COMPARISON", "operator": "==", "left": "a", "right": 1
    });
    let decoded: Ast = serde_json::from_value(hand).unwrap();
    assert_eq!(evaluate_roundtrip_helper(&decoded), true);
}

fn evaluate_roundtrip_helper(ast: &Ast) -> bool {
    let e = ev();
    e.evaluate_ast(ast, &obj(&[("a", num(1.0))])).unwrap()
}

#[test]
fn error_fixture_encoding_and_display() {
    let err = ConditionError::expected_right_operand();
    let encoded = serde_json::to_value(&err).unwrap();
    assert_eq!(
        encoded,
        serde_json::json!({"$jsThrow": {"name": "Error", "message": "期望右操作数"}})
    );
    assert_eq!(err.to_string(), "期望右操作数");
    let err = ConditionError::type_error("knownKeys.has is not a function");
    assert_eq!(err.name(), "TypeError");
    assert_eq!(
        serde_json::to_value(&err).unwrap(),
        serde_json::json!({"$jsThrow": {"name": "TypeError", "message": "knownKeys.has is not a function"}})
    );
}

#[test]
fn deep_flat_chains_do_not_overflow() {
    let e = ev();
    let mut cond = String::from("a > 1");
    for _ in 0..5000 {
        cond.push_str(" AND a > 1");
    }
    let ast = e.parse_condition(&cond).unwrap();
    let f = obj(&[("a", num(2.0))]);
    assert_eq!(e.evaluate_node(&ast, &f).unwrap(), true);
    assert_eq!(
        e.evaluate_tri_arc(&ast, &f, KnownKeys::All).unwrap(),
        Some(true)
    );
    assert_eq!(
        e.evaluate_node_tri(&ast, &f, KnownKeys::All).unwrap(),
        None // All knownKeys -> recursive oracle sees every factor as unknown
    );
    let known = key_set(&["a"]);
    assert_eq!(
        e.evaluate_node_tri(&ast, &f, KnownKeys::Set(&known)).unwrap(),
        Some(true)
    );
    assert!(e.validate_condition(&ast, &known).valid);
    assert_eq!(
        ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast))
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>(),
        vec!["a"]
    );
    assert_eq!(
        ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Ast(&ast)),
        None
    );
    let mut or_chain = String::from("age < 5");
    for _ in 0..2000 {
        or_chain.push_str(" OR volume > 5");
    }
    assert_eq!(range(&or_chain), None);
    // 2000 age < N OR arms envelope
    let mut or_age = String::from("age < 5");
    for _ in 0..2000 {
        or_age.push_str(" OR age < 10");
    }
    assert_eq!(range(&or_age), r(None, Some(10.0)));
}

#[test]
fn numeric_helpers_public_exports() {
    assert_eq!(js_parse_float_str("12abc"), 12.0);
    assert_eq!(js_number_parse_str("0x10"), 16.0);
    assert!(js_numeric_literal_regex_str("1e-3"));
    assert!(!js_numeric_literal_regex_str("１２"));
    assert_eq!(js_number_to_string(1e21), "1e+21");
}

#[test]
fn known_keys_owned_decoding() {
    assert!(matches!(
        KnownKeysOwned::from_fixture_json(None).unwrap(),
        KnownKeysOwned::All
    ));
    assert!(matches!(
        KnownKeysOwned::from_fixture_json(Some(&serde_json::json!(null))).unwrap(),
        KnownKeysOwned::All
    ));
    assert!(matches!(
        KnownKeysOwned::from_fixture_json(Some(&serde_json::json!({"$jsUndefined": true}))).unwrap(),
        KnownKeysOwned::All
    ));
    assert!(matches!(
        KnownKeysOwned::from_fixture_json(Some(&serde_json::json!({"$jsSet": ["a"]}))).unwrap(),
        KnownKeysOwned::Set(_)
    ));
    assert!(matches!(
        KnownKeysOwned::from_fixture_json(Some(&serde_json::json!(["a"]))).unwrap(),
        KnownKeysOwned::Raw(JsValue::Array(_))
    ));
    assert!(matches!(
        KnownKeysOwned::from_fixture_json(Some(&serde_json::json!({"$jsNumber": "NaN"}))).unwrap(),
        KnownKeysOwned::Raw(JsValue::Number(_))
    ));
}

#[test]
fn parse_real_condition_corpus_shapes() {
    // A few real conditions from the spec (parse / collect / extract / eval).
    let conditions = [
        "tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.3 AND blockGapLe1Pct16 >= 75 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 75 AND currentVsLaunchPct <= 300 AND tradedBlkCount <= 70",
        "age >= 0.75 AND age <= 20 AND actTotalBnb >= 1.4",
        "(boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm') AND currentVsLaunchPct >= 70",
        "age >= 0.75 AND age <= 20 AND (actTotalBnb >= 1.4 OR entryBundleBuyClusters < 2)",
        "age IS NULL OR age < 30",
    ];
    for cond in conditions {
        let e = ev();
        let ast = e.parse_condition(cond).unwrap();
        let keys = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast)).unwrap();
        assert!(!keys.is_empty());
        let _ = ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Ast(&ast));
        let _ = e.validate_condition(&ast, &key_set(&[]));
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. JS ToPrimitive relational comparison (arrays / objects in fuzz domain)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn relational_to_primitive_arrays_objects() {
    let e = ev();
    // Minimal repro from fuzz domain: a < b, a=[], b=[1,2] -> "'' < '1,2'" true
    let f = obj(&[
        ("a", JsValue::Array(vec![])),
        ("b", JsValue::Array(vec![num(1.0), num(2.0)])),
    ]);
    assert_bool(&e, "a < b", &f, true);
    assert_bool(&e, "a > b", &f, false);
    assert_bool(&e, "a <= b", &f, true);
    assert_bool(&e, "a >= b", &f, false);

    // Both stringified -> UTF-16 lexicographic, not numeric
    let f_numish = obj(&[
        ("a", JsValue::Array(vec![num(2.0)])),
        ("b", JsValue::Array(vec![num(10.0)])),
    ]);
    assert_bool(&e, "a < b", &f_numish, false); // "2" < "10" false
    assert_bool(&e, "a > b", &f_numish, true);

    // Array vs number: ToPrimitive array -> string, then ToNumber both
    let f_arr_num = obj(&[
        ("a", JsValue::Array(vec![num(3.0)])),
        ("n", num(5.0)),
    ]);
    assert_bool(&e, "a < n", &f_arr_num, true);
    assert_bool(&e, "a > n", &f_arr_num, false);
    let f_empty_num = obj(&[("a", JsValue::Array(vec![])), ("n", num(0.0))]);
    assert_bool(&e, "a <= n", &f_empty_num, true);
    assert_bool(&e, "a < n", &f_empty_num, false);

    // Array with null/undefined elements joins to empty slots
    let f_holes = obj(&[
        ("a", JsValue::Array(vec![JsValue::Null])),
        ("b", JsValue::Array(vec![num(1.0)])),
    ]);
    assert_bool(&e, "a < b", &f_holes, true); // "" < "1" true

    // Plain objects both stringify to "[object Object]" -> equal strings
    let f_obj = obj(&[
        ("a", JsValue::object()),
        ("b", JsValue::object()),
        ("n", num(0.0)),
    ]);
    assert_bool(&e, "a < b", &f_obj, false);
    assert_bool(&e, "a <= b", &f_obj, true);
    assert_bool(&e, "a >= b", &f_obj, true);
    assert_bool(&e, "a < n", &f_obj, false); // Number("[object Object]") NaN
    assert_bool(&e, "a <= n", &f_obj, false);
    assert_bool(&e, "a >= n", &f_obj, false);

    // Object vs array
    let f_obj_arr = obj(&[
        ("o", JsValue::object()),
        ("a", JsValue::Array(vec![num(1.0)])),
    ]);
    // "[object Object]" vs "1": '[' (0x5B) > '1' (0x31) -> o > a true
    assert_bool(&e, "o > a", &f_obj_arr, true);
    assert_bool(&e, "o < a", &f_obj_arr, false);

    // Map / Set tags
    let f_ms = obj(&[
        ("m", JsValue::Map(vec![])),
        ("s", JsValue::Set(vec![])),
    ]);
    // "[object Map]" < "[object Set]" ('M' < 'S')
    assert_bool(&e, "m < s", &f_ms, true);
    assert_bool(&e, "s > m", &f_ms, true);

    // null / undefined operands still short-circuit false (including !=)
    let f_null = obj(&[
        ("a", JsValue::Array(vec![])),
        ("n", JsValue::Null),
        ("u", JsValue::Undefined),
    ]);
    assert_bool(&e, "a < n", &f_null, false);
    assert_bool(&e, "a > u", &f_null, false);
    assert_bool(&e, "a != n", &f_null, false);

    // Booleans keep ToNumber semantics
    let f_bool = obj(&[("b", JsValue::Bool(true)), ("n", num(0.0)), ("a", JsValue::Array(vec![]))]);
    assert_bool(&e, "b > n", &f_bool, true);
    assert_bool(&e, "a < b", &f_bool, true); // 0 < 1

    // Original string operands still blocked for relational (guard unchanged)
    let f_str = obj(&[("s", s("2")), ("a", JsValue::Array(vec![num(10.0)]))]);
    assert_bool(&e, "s < a", &f_str, false);
    assert_bool(&e, "a > s", &f_str, false);

    // Strict equality rules preserved for aggregates (no ToPrimitive on ==)
    let f_eq = obj(&[
        ("a", JsValue::Array(vec![])),
        ("b", JsValue::Array(vec![])),
        ("n", num(0.0)),
    ]);
    assert_bool(&e, "a == b", &f_eq, false);
    assert_bool(&e, "a != b", &f_eq, true);
    assert_bool(&e, "a == n", &f_eq, false);
    assert_bool(&e, "a != n", &f_eq, true);

    // Same factor entry referenced twice: JS object identity === true for arrays
    let f_same = obj(&[("b", JsValue::Array(vec![num(1.0), s("2")]))]);
    assert_bool(&e, "b == b", &f_same, true);
    assert_bool(&e, "b != b", &f_same, false);
    assert_tri(&e, "b == b", &f_same, KnownKeys::Set(&key_set(&["b"])), Some(true));
    // evaluate_node_tri oracle must preserve this identity too
    let ast_bb = parse("b == b");
    assert_eq!(
        e.evaluate_node_tri(&ast_bb, &f_same, KnownKeys::Set(&key_set(&["b"])))
            .unwrap(),
        Some(true)
    );

    // evaluateTri / evaluateWithScore follow same comparison path
    let f_tri = obj(&[
        ("a", JsValue::Array(vec![])),
        ("b", JsValue::Array(vec![num(1.0), num(2.0)])),
    ]);
    assert_tri(&e, "a < b", &f_tri, KnownKeys::All, Some(true));
    assert_eq!(e.evaluate_with_score("a < b", &f_tri).unwrap(), 100.0);
    // Nested array join + UTF-16 order
    let f_nested = obj(&[
        ("a", JsValue::Array(vec![JsValue::Array(vec![num(1.0), num(2.0)])])),
        ("b", s("1,2")),
    ]);
    // right original string -> blocked
    assert_bool(&e, "a < b", &f_nested, false);
    let f_nested2 = obj(&[
        ("a", JsValue::Array(vec![JsValue::Array(vec![num(1.0), num(2.0)])])),
        ("b", JsValue::Array(vec![num(1.0), num(2.0)])),
    ]);
    // a -> "1,2", b -> "1,2" equal
    assert_bool(&e, "a < b", &f_nested2, false);
    assert_bool(&e, "a <= b", &f_nested2, true);
}

#[test]
fn deep_mixed_nesting_iterative_fallback() {
    // Alternating AND/OR nesting deeper than REC_DEPTH_LIMIT exercises the
    // explicit-stack fallback in both direct AST and compiled plan paths.
    let e = ev();
    let mut cond = String::from("a == 1");
    for i in 0..200 {
        if i % 2 == 0 {
            cond = format!("({cond} OR a == 2)");
        } else {
            cond = format!("({cond} AND a == 1)");
        }
    }
    let ast = parse(&cond);
    let f = obj(&[("a", num(1.0))]);
    assert_eq!(e.evaluate_ast(&ast, &f).unwrap(), true);
    assert_eq!(e.evaluate_str(&cond, &f).unwrap(), true);
    assert_eq!(
        e.evaluate_tri_str(&cond, &f, KnownKeys::Set(&key_set(&["a"])))
            .unwrap(),
        Some(true)
    );
    assert_eq!(
        e.evaluate_node_tri(&ast, &f, KnownKeys::Set(&key_set(&["a"])))
            .unwrap(),
        Some(true)
    );
    // false branch at the innermost position
    let f0 = obj(&[("a", num(9.0))]);
    assert_eq!(e.evaluate_ast(&ast, &f0).unwrap(), false);
    assert_eq!(e.evaluate_str(&cond, &f0).unwrap(), false);
}
