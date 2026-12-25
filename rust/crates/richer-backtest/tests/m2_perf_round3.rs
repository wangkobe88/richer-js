//! M2 perf round 3 semantic-preservation tests (zero DB/network).
//!
//! Locks the direct JSON conversions, direct FactorMap -> JsVal conversion and
//! debouncer fast paths against their historical reference implementations.

use richer_backtest::js_json::{self, JsonValue};
use richer_core::sell_confirm_debouncer::DebounceMode;
use richer_core::tick_debouncer::TickDebouncer;
use richer_core::js::JsNum;
use richer_engine::factor_adapter::adapter_for_frame;
use richer_engine::r#abstract::lifecycle::{
    factor_map_to_jsval, factor_results_to_jsval,
};
use richer_fa::types::{FactorMap, FactorValue};
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Map, Number, Value};

fn assert_jsonvalue_bits_eq(a: &JsonValue, b: &JsonValue, path: &str) {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => {}
        (JsonValue::Bool(x), JsonValue::Bool(y)) => assert_eq!(x, y, "{path}"),
        (JsonValue::Number(x), JsonValue::Number(y)) => {
            assert_eq!(x.to_bits(), y.to_bits(), "{path} bits: {x} vs {y}")
        }
        (JsonValue::String(x), JsonValue::String(y)) => assert_eq!(x, y, "{path}"),
        (JsonValue::Array(x), JsonValue::Array(y)) => {
            assert_eq!(x.len(), y.len(), "{path} len");
            for (i, (xi, yi)) in x.iter().zip(y.iter()).enumerate() {
                assert_jsonvalue_bits_eq(xi, yi, &format!("{path}[{i}]"));
            }
        }
        (JsonValue::Object(x), JsonValue::Object(y)) => {
            assert_eq!(x.len(), y.len(), "{path} len");
            for (i, ((kx, vx), (ky, vy))) in x.iter().zip(y.iter()).enumerate() {
                assert_eq!(kx, ky, "{path} key[{i}]");
                assert_jsonvalue_bits_eq(vx, vy, &format!("{path}.{kx}"));
            }
        }
        (JsonValue::Raw(x), JsonValue::Raw(y)) => assert_eq!(x, y, "{path}"),
        _ => panic!("kind mismatch at {path}: {a:?} vs {b:?}"),
    }
}

fn assert_jsval_bits_eq(a: &JsVal, b: &JsVal, path: &str) {
    match (a, b) {
        (JsVal::Undefined, JsVal::Undefined) => {}
        (JsVal::Null, JsVal::Null) => {}
        (JsVal::Bool(x), JsVal::Bool(y)) => assert_eq!(x, y, "{path}"),
        (JsVal::Number(x), JsVal::Number(y)) => {
            assert_eq!(x.to_bits(), y.to_bits(), "{path} bits: {x} vs {y}")
        }
        (JsVal::String(x), JsVal::String(y)) => assert_eq!(x, y, "{path}"),
        (JsVal::Array(x), JsVal::Array(y)) => {
            assert_eq!(x.len(), y.len(), "{path} len");
            for (i, (xi, yi)) in x.iter().zip(y.iter()).enumerate() {
                assert_jsval_bits_eq(xi, yi, &format!("{path}[{i}]"));
            }
        }
        (JsVal::Object(x), JsVal::Object(y)) => {
            assert_eq!(x.len(), y.len(), "{path} len");
            for (i, ((kx, vx), (ky, vy))) in x.iter().zip(y.iter()).enumerate() {
                assert_eq!(kx, ky, "{path} key[{i}]");
                assert_jsval_bits_eq(vx, vy, &format!("{path}.{kx}"));
            }
        }
        _ => panic!("kind mismatch at {path}: {a:?} vs {b:?}"),
    }
}

fn edge_serde_values() -> Vec<Value> {
    let mut nums: Vec<Value> = Vec::new();
    for i in [
        0i64,
        1,
        -1,
        2,
        -2,
        9_007_199_254_740_991,
        9_007_199_254_740_992,
        -9_007_199_254_740_992,
        i64::MAX,
        i64::MIN,
    ] {
        nums.push(Value::Number(Number::from(i)));
    }
    for u in [
        0u64,
        1,
        9_007_199_254_740_992,
        18_446_744_073_709_551_615,
    ] {
        nums.push(Value::Number(Number::from(u)));
    }
    for x in [
        -0.0f64,
        0.0,
        0.1,
        -2.5,
        1e-7,
        1.5e-323,
        5e-324,
        1e20,
        1e21,
        -1e21,
        9.223372036854776e18,
        1.8446744073709552e19,
        f64::MAX,
        f64::MIN_POSITIVE,
    ] {
        if let Some(n) = Number::from_f64(x) {
            nums.push(Value::Number(n));
        }
    }
    let mut out: Vec<Value> = vec![
        Value::Null,
        Value::Bool(true),
        Value::Bool(false),
        Value::String(String::new()),
        Value::String("a\"b\\c\n\t\u{0001}".into()),
        Value::String("中文😀".into()),
        json!([1, "x", null, true, {"z": 2}]),
        json!({"a": 1, "b": [null, false], "c": {"d": "e"}}),
    ];
    out.extend(nums);
    out
}

fn lcg_next(s: &mut u64) -> u64 {
    *s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    *s
}

fn random_serde_value(s: &mut u64, depth: usize) -> Value {
    let k = lcg_next(s) % if depth >= 3 { 5 } else { 7 };
    match k {
        0 => Value::Null,
        1 => Value::Bool(lcg_next(s) % 2 == 0),
        2 => Value::String(format!("s{}x", lcg_next(s) % 1000)),
        3 => {
            let bits = lcg_next(s);
            let pick = lcg_next(s) % 6;
            match pick {
                0 => Value::Number(Number::from((bits as i64) / 7)),
                1 => Value::Number(Number::from(bits)),
                2 => Value::Number(Number::from((bits % (1u64 << 56)) as i64 - 70_000_000_000_000_000)),
                3 => {
                    let x = f64::from_bits((bits >> 1) | 0x3ff0_0000_0000_0000);
                    Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
                }
                4 => {
                    let x = (bits % 2_000_000) as f64 / 128.0 - 5000.0;
                    Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
                }
                _ => Value::Number(Number::from(i64::MIN + (bits % 1_000_000) as i64)),
            }
        }
        4 => Value::Number(Number::from(lcg_next(s) as i64)),
        5 => Value::Array(
            (0..(lcg_next(s) % 4))
                .map(|_| random_serde_value(s, depth + 1))
                .collect(),
        ),
        _ => {
            let mut m = Map::new();
            for _ in 0..(lcg_next(s) % 4) {
                let key = format!("k{}", lcg_next(s) % 20);
                m.insert(key, random_serde_value(s, depth + 1));
            }
            Value::Object(m)
        }
    }
}

fn edge_json_values() -> Vec<JsonValue> {
    let mut out: Vec<JsonValue> = vec![
        JsonValue::Null,
        JsonValue::Bool(true),
        JsonValue::Bool(false),
        JsonValue::String(String::new()),
        JsonValue::String("a\"b\\c\n\t\u{0001}".into()),
        JsonValue::String("中文😀".into()),
        JsonValue::Raw("{\"a\":1.0,\"b\":[2,3]}".into()),
        JsonValue::Object(vec![
            ("a".into(), JsonValue::Number(1.0)),
            ("b".into(), JsonValue::Array(vec![JsonValue::Null, JsonValue::Bool(false)])),
        ]),
    ];
    for x in [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        -0.0,
        0.0,
        1.0,
        -1.0,
        3.0,
        3.5,
        -2.5,
        9_007_199_254_740_992.0,
        9_223_372_036_854_775_808.0,
        -9_223_372_036_854_775_808.0,
        1.8446744073709552e19,
        1e20,
        1e21,
        -1e21,
        1e-7,
        5e-324,
        f64::MAX,
    ] {
        out.push(JsonValue::Number(x));
    }
    out
}

fn random_json_value(s: &mut u64, depth: usize) -> JsonValue {
    let k = lcg_next(s) % if depth >= 3 { 5 } else { 7 };
    match k {
        0 => JsonValue::Null,
        1 => JsonValue::Bool(lcg_next(s) % 2 == 0),
        2 => JsonValue::String(format!("s{}x", lcg_next(s) % 1000)),
        3 => {
            let bits = lcg_next(s);
            let pick = lcg_next(s) % 5;
            let x = match pick {
                0 => f64::from_bits((bits >> 1) | 0x3ff0_0000_0000_0000),
                1 => (bits % 2_000_000) as f64 / 128.0 - 5000.0,
                2 => ((bits % 2_000_000) as f64).round(),
                3 => (bits % 10_000) as f64 * 1e16,
                _ => f64::from_bits(bits),
            };
            JsonValue::Number(x)
        }
        4 => JsonValue::Number(lcg_next(s) as f64),
        5 => JsonValue::Array(
            (0..(lcg_next(s) % 4))
                .map(|_| random_json_value(s, depth + 1))
                .collect(),
        ),
        _ => {
            let mut entries = Vec::new();
            for _ in 0..(lcg_next(s) % 4) {
                entries.push((
                    format!("k{}", lcg_next(s) % 20),
                    random_json_value(s, depth + 1),
                ));
            }
            JsonValue::Object(entries)
        }
    }
}

#[test]
fn serde_to_js_matches_legacy_roundtrip_edges_and_random() {
    for (i, v) in edge_serde_values().iter().enumerate() {
        let new = js_json::from_serde_value(v);
        let old = js_json::parse_json(&v.to_string()).unwrap();
        assert_jsonvalue_bits_eq(&new, &old, &format!("edge[{i}] {v}"));
    }
    let mut seed = 0x1234_5678_9abc_def0u64;
    for i in 0..2000 {
        let v = random_serde_value(&mut seed, 0);
        let new = js_json::from_serde_value(&v);
        let old = js_json::parse_json(&v.to_string()).unwrap();
        assert_jsonvalue_bits_eq(&new, &old, &format!("rand[{i}] {v}"));
    }
}

#[test]
fn js_to_serde_matches_legacy_stringify_parse_edges_and_random() {
    for (i, j) in edge_json_values().iter().enumerate() {
        let new = js_json::to_serde_value(j);
        let old = serde_json::from_str::<Value>(&j.stringify()).unwrap_or(Value::Null);
        assert_eq!(
            new.to_string(),
            old.to_string(),
            "edge[{i}] {j:?} new={new} old={old}"
        );
        assert_eq!(new, old, "edge[{i}] value equality");
    }
    let mut seed = 0x0fed_cba9_8765_4321u64;
    for i in 0..2000 {
        let j = random_json_value(&mut seed, 0);
        let new = js_json::to_serde_value(&j);
        let old = serde_json::from_str::<Value>(&j.stringify()).unwrap_or(Value::Null);
        assert_eq!(
            new.to_string(),
            old.to_string(),
            "rand[{i}] new={new} old={old} raw={j:?}"
        );
    }
}

#[test]
fn factor_map_to_jsval_direct_matches_adapter_composition() {
    let mut map = FactorMap::new();
    map.fields.insert("z_num".into(), FactorValue::Number(1.25));
    map.fields.insert("a_str".into(), FactorValue::Str("hello"));
    map.fields.insert("b_bool".into(), FactorValue::Bool(true));
    map.fields.insert("c_null".into(), FactorValue::Null);
    map.fields.insert("d_undef".into(), FactorValue::Undefined);
    map.fields.insert("e_owned".into(), FactorValue::StrOwned("owned✓".into()));
    map.fields.insert("f_negzero".into(), FactorValue::Number(-0.0));
    map.fields.insert("g_nan".into(), FactorValue::Number(f64::NAN));
    map.fields.insert("h_inf".into(), FactorValue::Number(f64::INFINITY));
    for i in 0..80 {
        map.fields.insert(
            format!("dyn_{i}").as_str().to_string().into(),
            FactorValue::Number(i as f64 * 0.5),
        );
    }
    let direct = factor_map_to_jsval(&map);
    let legacy = factor_results_to_jsval(&adapter_for_frame(&map));
    assert_jsval_bits_eq(&direct, &legacy, "factor_map");
}

#[test]
fn tick_debouncer_is_pending_and_advance_match_reference() {
    let mut d = TickDebouncer::new(Some(200.0), Some(1000.0), DebounceMode::Virtual);
    let mut seed = 0xabcd_1234u64;
    let mut now = 1000.0f64;
    for step in 0..200 {
        let token = format!("0xt{}", lcg_next(&mut seed) % 9);
        let payload = if lcg_next(&mut seed) % 3 == 0 {
            None
        } else {
            Some(json!({"timestamp": now, "token": token}))
        };
        let _ = d
            .touch_virtual(&token, payload.as_ref(), Some(&JsNum::number(now)))
            .unwrap();
        // is_pending must equal the snapshot check used by the old replay loop.
        for t in 0..9 {
            let name = format!("0xt{t}");
            let via_snapshot = d.pending_snapshot().iter().any(|(k, _)| *k == name);
            assert_eq!(d.is_pending(&name), via_snapshot, "step {step} {name}");
        }
        // Advance with a small time delta: compare against the reference
        // snapshot-based due calculation (fires in insertion order).
        let advance_now = now + (lcg_next(&mut seed) % 400) as f64;
        let snap = d.pending_snapshot();
        let mut expected_fires: Vec<(String, f64, Option<Value>)> = Vec::new();
        let mut keep_tokens: Vec<String> = Vec::new();
        let debounce = 200.0f64;
        let max_wait = 1000.0f64;
        for (tok, e) in snap {
            let last_touch = e.last_touch.as_ref().map(|n| n.to_number()).unwrap_or(f64::NAN);
            let burst_start = e.burst_start.to_number();
            let silent = advance_now - last_touch;
            let since_burst = advance_now - burst_start;
            let due = (silent >= debounce) || (max_wait > 0.0 && since_burst >= max_wait);
            if due {
                let due_silent = last_touch + debounce;
                let due_burst = burst_start + max_wait;
                let fire_ts = if due_silent < due_burst { due_silent } else { due_burst };
                expected_fires.push((tok, fire_ts, e.tick));
            } else {
                keep_tokens.push(tok);
            }
        }
        let got = d.advance(advance_now);
        assert_eq!(got.len(), expected_fires.len(), "step {step} fire count");
        for (i, (g, e)) in got.iter().zip(expected_fires.iter()).enumerate() {
            assert_eq!(g.token, e.0, "step {step} fire[{i}] token");
            assert_eq!(g.fire_ts.to_number(), e.1, "step {step} fire[{i}] ts");
            assert_eq!(g.tick, e.2, "step {step} fire[{i}] tick");
        }
        let remaining: Vec<String> = d.pending_snapshot().into_iter().map(|(k, _)| k).collect();
        assert_eq!(remaining, keep_tokens, "step {step} remaining order");
        now = advance_now;
    }
}
