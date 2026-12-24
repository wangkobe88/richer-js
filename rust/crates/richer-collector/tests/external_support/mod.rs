//! Shared helpers for M4 external-market fixture parity tests.
#![allow(dead_code)]

pub mod pool;
pub mod watcher;
pub mod wiring;
pub mod ws;

use std::fs;
use std::path::PathBuf;

use richer_collector::external_market::u256::{I256, U256};
use richer_collector::external_trailing_exit::{
    evaluate_external_trailing_exit, DrawdownInput, PriceInput,
};
use richer_collector::external_trailing_exit::TrailingExitResult;
use richer_core::decimal::{Decimal, DECIMAL20, DECIMAL60};
use richer_core::jsnum;
use serde_json::{json, Map, Value};

pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn fixture_dir() -> PathBuf {
    repo_root().join("rust/fixtures/collector/external-market")
}

pub fn load_fixture(name: &str) -> Value {
    let path = fixture_dir().join(name);
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {e}", path.display()))
}

pub fn read_repo(rel: &str) -> String {
    let path = repo_root().join(rel);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

pub fn fresh_repo_str(rel: &str) -> String {
    read_repo(rel)
}

// ── encoding helpers ──────────────────────────────────────────────────

pub fn enc_dec(d: &Decimal) -> Value {
    json!({
        "$jsDecimal": {
            "str": d.to_string(),
            "precision": d.precision(),
        }
    })
}

pub fn enc_dec_opt(d: Option<&Decimal>) -> Value {
    match d {
        Some(v) => enc_dec(v),
        None => Value::Null,
    }
}

pub fn enc_big_u(v: &U256) -> Value {
    json!({"$jsBigInt": v.to_dec_string()})
}

pub fn enc_big_i(v: &I256) -> Value {
    json!({"$jsBigInt": v.to_dec_string()})
}

pub fn enc_big_dec_str(s: &str) -> Value {
    json!({"$jsBigInt": s})
}

pub fn enc_string(s: &str) -> Value {
    Value::String(s.to_string())
}

pub fn undef() -> Value {
    json!({"$jsUndefined": true})
}

/// Encode a JS number exactly like `encodeExt` (finite normal JSON number using
/// JS `Number::toString` literal, non-finite via `$jsNumber`).
pub fn enc_num(x: f64) -> Value {
    if x.is_nan() {
        json!({"$jsNumber": "NaN"})
    } else if x == f64::INFINITY {
        json!({"$jsNumber": "Infinity"})
    } else if x == f64::NEG_INFINITY {
        json!({"$jsNumber": "-Infinity"})
    } else if x == 0.0 && x.is_sign_negative() {
        json!({"$jsNumber": "-0"})
    } else {
        let s = jsnum::number_to_string(x);
        serde_json::from_str::<Value>(&s).unwrap_or_else(|_| {
            serde_json::Number::from_f64(x)
                .map(Value::Number)
                .unwrap_or(Value::Null)
        })
    }
}

pub fn enc_num_opt(x: Option<f64>) -> Value {
    match x {
        Some(v) => enc_num(v),
        None => Value::Null,
    }
}

pub fn throw_value(msg: &str) -> Value {
    json!({"$jsThrow": {"name": "Error", "message": msg}})
}

// ── deep JSON equality (object key order insensitive) ─────────────────

pub fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => {
            x.as_f64().map(|v| v.to_bits()) == y.as_f64().map(|v| v.to_bits())
                || x.as_f64() == y.as_f64()
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter().all(|(k, v)| y.get(k).map(|w| json_eq(v, w)).unwrap_or(false))
        }
        _ => false,
    }
}

pub fn assert_fixture_case(case: &Value, actual: Result<Value, String>, label: &str) {
    let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("?");
    let has_expect_throw = case.get("expectThrow").map(|v| !v.is_null()).unwrap_or(false);
    let expected = if has_expect_throw {
        case.get("expectThrow").cloned().unwrap_or(Value::Null)
    } else {
        let e = case.get("expected").cloned().unwrap_or(Value::Null);
        // Undefined expectations are encoded by the recorder as missing/undefined;
        // in M4 fixtures expected is always concrete or expectThrow.
        e
    };
    match actual {
        Ok(actual_val) => {
            if has_expect_throw {
                panic!(
                    "[{label}] {id}: expected throw {}, got value {}",
                    expected, actual_val
                );
            }
            if !json_eq(&expected, &actual_val) {
                panic!(
                    "[{label}] {id}: mismatch\nexpected: {}\nactual:   {}",
                    pretty(&expected),
                    pretty(&actual_val)
                );
            }
        }
        Err(err_msg) => {
            let actual_throw = throw_value(&err_msg);
            if !has_expect_throw {
                panic!(
                    "[{label}] {id}: unexpected throw: {err_msg}\nexpected: {}",
                    pretty(&expected)
                );
            }
            if !json_eq(&expected, &actual_throw) {
                panic!(
                    "[{label}] {id}: throw mismatch\nexpected: {}\nactual:   {}",
                    pretty(&expected),
                    pretty(&actual_throw)
                );
            }
        }
    }
}

pub fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_else(|_| "<unprintable>".to_string())
}

// ── fixture input decoding helpers ────────────────────────────────────

pub fn is_undef_marker(v: &Value) -> bool {
    v.as_object()
        .map(|m| m.len() == 1 && m.contains_key("$jsUndefined"))
        .unwrap_or(false)
}

pub fn f64_from_fixture(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => Some(jsnum::string_to_number(s)),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        Value::Object(m) => {
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                match s {
                    "NaN" => Some(f64::NAN),
                    "Infinity" => Some(f64::INFINITY),
                    "-Infinity" => Some(f64::NEG_INFINITY),
                    "-0" => Some(-0.0),
                    _ => None,
                }
            } else if m.len() == 1 && m.contains_key("$jsUndefined") {
                Some(f64::NAN)
            } else if let Some(b) = m.get("$jsBigInt").and_then(|x| x.as_str()) {
                Some(jsnum::string_to_number(b))
            } else {
                Some(f64::NAN)
            }
        }
        _ => None,
    }
}

pub fn decimal_from_fixture(v: &Value, spec: DecimalSpecChoice) -> Result<Decimal, String> {
    let sp = match spec {
        DecimalSpecChoice::P20 => DECIMAL20,
        DecimalSpecChoice::P60 => DECIMAL60,
    };
    match v {
        Value::String(s) => Decimal::from_str_with(sp, s).map_err(|e| e.to_string()),
        Value::Number(n) => Ok(Decimal::from_f64_with(sp, n.as_f64().unwrap_or(f64::NAN))),
        Value::Object(m) => {
            if let Some(spec_obj) = m.get("$jsDecimal") {
                let s = spec_obj.get("str").and_then(|x| x.as_str()).unwrap_or("0");
                return Decimal::from_str_with(sp, s).map_err(|e| e.to_string());
            }
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                let f = match s {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    "-0" => -0.0,
                    _ => jsnum::string_to_number(s),
                };
                return Ok(Decimal::from_f64_with(sp, f));
            }
            if m.len() == 1 && m.contains_key("$jsUndefined") {
                return Err("[DecimalError] Invalid argument: undefined".to_string());
            }
            if m.contains_key("$jsBigInt") {
                let s = m.get("$jsBigInt").and_then(|x| x.as_str()).unwrap_or("0");
                return Decimal::from_str_with(sp, s).map_err(|e| e.to_string());
            }
            Err("[DecimalError] Invalid argument: [object Object]".to_string())
        }
        Value::Null => Err("[DecimalError] Invalid argument: null".to_string()),
        Value::Bool(b) => Err(format!(
            "[DecimalError] Invalid argument: {}",
            if *b { "true" } else { "false" }
        )),
        Value::Array(_) => Err("[DecimalError] Invalid argument: ".to_string()),
    }
}

#[derive(Clone, Copy)]
pub enum DecimalSpecChoice {
    P20,
    P60,
}

pub fn i256_from_fixture(v: &Value) -> I256 {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Object(m) => {
            if let Some(s) = m.get("$jsBigInt").and_then(|x| x.as_str()) {
                s.to_string()
            } else if let Some(s) = m.get("$jsDecimal").and_then(|d| d.get("str")).and_then(|x| x.as_str()) {
                s.to_string()
            } else {
                "0".to_string()
            }
        }
        _ => "0".to_string(),
    };
    parse_i256_str(&s)
}

pub fn parse_i256_str(s: &str) -> I256 {
    let t = s.trim();
    if let Some(rest) = t.strip_prefix('-') {
        let mag = U256::from_dec_str(rest).unwrap_or_else(U256::zero);
        // construct via two's complement? I256 fields private; use helper below.
        i256_neg_from_mag(mag)
    } else {
        let mag = U256::from_dec_str(t.strip_prefix('+').unwrap_or(t)).unwrap_or_else(U256::zero);
        i256_pos_from_mag(mag)
    }
}

// Constructors exposed through helper using serde-free methods? Add in u256.
fn i256_neg_from_mag(mag: U256) -> I256 {
    I256::from_parts(true, mag)
}
fn i256_pos_from_mag(mag: U256) -> I256 {
    I256::from_parts(false, mag)
}

pub fn u256_from_fixture(v: &Value) -> U256 {
    let i = i256_from_fixture(v);
    if i.is_negative() {
        U256::zero()
    } else {
        i.magnitude()
    }
}

pub fn bigint_string_fixture(v: &Value) -> String {
    match v {
        Value::Object(m) => m
            .get("$jsBigInt")
            .and_then(|x| x.as_str())
            .unwrap_or("0")
            .to_string(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => "0".to_string(),
    }
}

// ── decimal.steps runner ──────────────────────────────────────────────

pub fn run_decimal_steps(input: &Value) -> Result<Value, String> {
    let precision = input.get("precision").and_then(|v| v.as_u64()).unwrap_or(20);
    let steps = input.get("steps").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut cur: Option<Decimal> = None;
    let mut results: Vec<Value> = Vec::new();
    for step in steps {
        let op = step.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let outcome: Result<Value, String> = match op {
            "new" => {
                let arg = step.get("value").cloned().unwrap_or_else(undef);
                match decimal_from_fixture(&arg, if precision == 60 { DecimalSpecChoice::P60 } else { DecimalSpecChoice::P20 }) {
                    Ok(d) => {
                        cur = Some(d.clone());
                        Ok(json!({"op": "new", "ok": true, "value": enc_dec(&d)}))
                    }
                    Err(e) => Err(e),
                }
            }
            "newFromCurrent" => {
                let target = step.get("precision").and_then(|v| v.as_u64()).unwrap_or(20);
                let target_spec = if target == 60 { DECIMAL60 } else { DECIMAL20 };
                match &cur {
                    Some(c) => {
                        let d = Decimal::from_decimal_with(target_spec, c);
                        cur = Some(d.clone());
                        Ok(json!({
                            "op": "newFromCurrent",
                            "ok": true,
                            "precision": target,
                            "value": enc_dec(&d)
                        }))
                    }
                    None => Err("no current".to_string()),
                }
            }
            "plus" | "minus" | "times" | "div" | "pow" => {
                let rhs_val = step.get("value").cloned().unwrap_or(Value::Null);
                let rhs = decimal_from_fixture(&rhs_val, if precision == 60 { DecimalSpecChoice::P60 } else { DecimalSpecChoice::P20 })?;
                match &cur {
                    Some(c) => {
                        let out = match op {
                            "plus" => c.plus(&rhs),
                            "minus" => c.minus(&rhs),
                            "times" => c.times(&rhs),
                            "div" => c.div(&rhs),
                            _ => c.pow(&rhs),
                        };
                        cur = Some(out.clone());
                        Ok(json!({"op": op, "ok": true, "value": enc_dec(&out)}))
                    }
                    None => Err("no current".to_string()),
                }
            }
            "gte" | "gt" | "lte" | "lt" | "eq" => {
                let rhs_val = step.get("value").cloned().unwrap_or(Value::Null);
                let rhs = decimal_from_fixture(&rhs_val, if precision == 60 { DecimalSpecChoice::P60 } else { DecimalSpecChoice::P20 })?;
                match &cur {
                    Some(c) => {
                        let b = match op {
                            "gte" => c.gte(&rhs),
                            "gt" => c.gt(&rhs),
                            "lte" => c.lte(&rhs),
                            "lt" => c.lt(&rhs),
                            _ => c.eq(&rhs),
                        };
                        Ok(json!({"op": op, "ok": true, "value": b}))
                    }
                    None => Err("no current".to_string()),
                }
            }
            "isZero" | "isFinite" => match &cur {
                Some(c) => {
                    let b = if op == "isZero" { c.is_zero() } else { c.is_finite() };
                    Ok(json!({"op": op, "ok": true, "value": b}))
                }
                None => Err("no current".to_string()),
            },
            "toNumber" => match &cur {
                Some(c) => Ok(json!({"op": "toNumber", "ok": true, "value": enc_num(c.to_number())})),
                None => Err("no current".to_string()),
            },
            "toFixed" => match &cur {
                Some(c) => {
                    let places = step.get("places").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    Ok(json!({"op": "toFixed", "ok": true, "value": c.to_fixed(places)}))
                }
                None => Err("no current".to_string()),
            },
            "toString" => match &cur {
                Some(c) => Ok(json!({"op": "toString", "ok": true, "value": c.to_string()})),
                None => Err("no current".to_string()),
            },
            _ => Err(format!("decimal.steps: 未知 step.op {op}")),
        };
        match outcome {
            Ok(v) => results.push(v),
            Err(e) => {
                results.push(json!({"op": op, "ok": false, "error": {"name": "Error", "message": e}}));
                break;
            }
        }
    }
    Ok(json!({"precision": precision, "results": results}))
}

// ── trailing exit call ────────────────────────────────────────────────

pub fn decode_price_input(v: &Value, storage: &mut Option<Decimal>) -> PriceInput<'static> {
    // Returns PriceInput with owned storage leak avoided by using a 'static
    // reference to a boxed string where needed; callers can use simpler helpers.
    let _ = (v, storage);
    PriceInput::Undefined
}

pub fn call_trailing_exit(args: &[Value]) -> Result<Value, String> {
    let state_val = args.first().cloned().unwrap_or(Value::Null);
    let price_val = args.get(1).cloned().unwrap_or_else(undef);
    let opts_val = args.get(2).cloned().unwrap_or_else(|| json!({}));

    let state_map: Option<Map<String, Value>> = match &state_val {
        Value::Object(m) if !is_undef_marker(&state_val) => Some(m.clone()),
        Value::Null => None,
        _ => None,
    };

    // Price input: need owned string storage for Str/Decimal.
    enum OwnedPrice {
        Str(String),
        Num(f64),
        Decimal(Decimal),
        Undefined,
        Null,
        Bool(bool),
        Object,
    }
    let owned_price = match &price_val {
        Value::String(s) => OwnedPrice::Str(s.clone()),
        Value::Number(n) => OwnedPrice::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::Null => OwnedPrice::Null,
        Value::Bool(b) => OwnedPrice::Bool(*b),
        Value::Object(m) => {
            if let Some(spec) = m.get("$jsDecimal") {
                let s = spec.get("str").and_then(|x| x.as_str()).unwrap_or("0");
                let prec = spec.get("precision").and_then(|x| x.as_u64()).unwrap_or(20);
                let sp = if prec == 60 { DECIMAL60 } else { DECIMAL20 };
                match Decimal::from_str_with(sp, s) {
                    Ok(d) => OwnedPrice::Decimal(d),
                    Err(_) => OwnedPrice::Object,
                }
            } else if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                let f = match s {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    "-0" => -0.0,
                    _ => jsnum::string_to_number(s),
                };
                OwnedPrice::Num(f)
            } else if m.len() == 1 && m.contains_key("$jsUndefined") {
                OwnedPrice::Undefined
            } else {
                OwnedPrice::Object
            }
        }
        Value::Array(_) => OwnedPrice::Object,
    };

    let opts_map = match &opts_val {
        Value::Object(m) if !is_undef_marker(&opts_val) => Some(m.clone()),
        _ => None,
    };
    let drawdown = match opts_map.as_ref().and_then(|m| m.get("drawdownPct")) {
        None => DrawdownInput::Missing,
        Some(Value::Null) => DrawdownInput::Null,
        Some(Value::Number(n)) => DrawdownInput::Num(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => DrawdownInput::Str(s.clone()),
        Some(Value::Bool(b)) => DrawdownInput::Bool(*b),
        Some(Value::Object(m)) => {
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                let f = match s {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    "-0" => -0.0,
                    _ => jsnum::string_to_number(s),
                };
                DrawdownInput::Num(f)
            } else if m.len() == 1 && m.contains_key("$jsUndefined") {
                DrawdownInput::Undefined
            } else {
                DrawdownInput::Object
            }
        }
        Some(Value::Array(_)) => DrawdownInput::Object,
    };
    let now_ms = match opts_map.as_ref().and_then(|m| m.get("nowMs")) {
        None => None,
        Some(Value::Null) => None,
        Some(v) if is_undef_marker(v) => None,
        Some(v) => Some(v.clone()),
    };

    let price_input = match &owned_price {
        OwnedPrice::Str(s) => PriceInput::Str(s.as_str()),
        OwnedPrice::Num(x) => PriceInput::Num(*x),
        OwnedPrice::Decimal(d) => PriceInput::Decimal(d),
        OwnedPrice::Undefined => PriceInput::Undefined,
        OwnedPrice::Null => PriceInput::Null,
        OwnedPrice::Bool(b) => PriceInput::Bool(*b),
        OwnedPrice::Object => PriceInput::Object,
    };

    match evaluate_external_trailing_exit(state_map.as_ref(), price_input, drawdown, now_ms) {
        Ok(r) => Ok(encode_trailing_result(r)),
        Err(e) => Err(e),
    }
}

pub fn encode_trailing_result(mut r: TrailingExitResult) -> Value {
    let dd = enc_num(r.drawdown_pct);
    r.state.insert("drawdownPct".to_string(), dd.clone());
    json!({
        "state": Value::Object(r.state),
        "shouldSell": r.should_sell,
        "isNewPeak": r.is_new_peak,
        "drawdownPct": dd,
    })
}

// ── pool conversion from fixture JSON ─────────────────────────────────

pub fn pool_from_fixture(v: &Value) -> richer_collector::external_market::PoolInfo {
    use richer_collector::external_market::PoolInfo;
    let gs = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_lowercase();
    let gn = |k: &str| v.get(k).and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    PoolInfo {
        address: gs("address"),
        version: v.get("version").and_then(|x| x.as_u64()).unwrap_or(2) as u32,
        token: gs("token"),
        quote: gs("quote"),
        token0: gs("token0"),
        token1: gs("token1"),
        decimals0: gn("decimals0"),
        decimals1: gn("decimals1"),
        fee_tier: v.get("feeTier").and_then(|x| x.as_u64()).map(|x| x as u32),
        ..Default::default()
    }
}

// ── decode one fixture arg to a JSON log-like value (already JSON) ────

pub fn arg_log(v: &Value) -> Value {
    v.clone()
}

// ── SHA-256 (test-only) ───────────────────────────────────────────────

pub fn sha256_hex(bytes: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut data = bytes.to_vec();
    let bit_len = (bytes.len() as u64) * 8;
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in data.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    h.iter().map(|x| format!("{:08x}", x)).collect()
}

pub fn strip_code_comments(text: &str) -> String {
    // Mirrors harness regex: remove /* ... */ then (^|[^:])//[^\n]*
    let mut out = String::new();
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            let mut j = i + 2;
            let mut closed = false;
            while j + 1 < bytes.len() {
                if bytes[j] == b'*' && bytes[j + 1] == b'/' {
                    j += 2;
                    closed = true;
                    break;
                }
                j += 1;
            }
            if closed {
                i = j;
                continue;
            }
        }
        if i + 1 < bytes.len()
            && bytes[i] == b'/'
            && bytes[i + 1] == b'/'
            && (i == 0 || bytes[i - 1] != b':')
        {
            let mut j = i + 2;
            while j < bytes.len() && bytes[j] != b'\n' {
                j += 1;
            }
            i = j;
            continue;
        }
        if let Some(ch) = text[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

pub fn run_source_scan(input: &Value) -> Result<Value, String> {
    let file = input.get("file").and_then(|v| v.as_str()).unwrap_or("");
    let raw = read_repo(file);
    let strip = input.get("stripComments").and_then(|v| v.as_bool()).unwrap_or(false);
    let text = if strip {
        strip_code_comments(&raw)
    } else {
        raw.clone()
    };
    let mut hits = Map::new();
    for needle in input.get("needles").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
        let n = needle.as_str().unwrap_or("");
        let count = text.matches(n).count();
        hits.insert(n.to_string(), Value::from(count));
    }
    let mut requires: Vec<String> = Vec::new();
    // Match require( '...' / "..." ) with optional whitespace.
    let mut i = 0usize;
    let b = text.as_bytes();
    while let Some(pos) = text[i..].find("require(") {
        let abs = i + pos;
        let mut j = abs + "require(".len();
        while j < b.len() && (b[j] as char).is_whitespace() {
            j += 1;
        }
        if j < b.len() && (b[j] == b'\'' || b[j] == b'"') {
            let quote = b[j];
            j += 1;
            let start = j;
            while j < b.len() && b[j] != quote {
                j += 1;
            }
            if j < b.len() {
                let s = &text[start..j];
                let mut k = j + 1;
                while k < b.len() && (b[k] as char).is_whitespace() {
                    k += 1;
                }
                if k < b.len() && b[k] == b')' {
                    requires.push(s.to_string());
                }
            }
        }
        i = abs + "require(".len();
    }
    requires.sort();
    requires.dedup();
    Ok(json!({
        "file": file,
        "bytes": raw.as_bytes().len(),
        "sha256": sha256_hex(raw.as_bytes()),
        "stripped": strip,
        "needleHits": Value::Object(hits),
        "requires": requires,
    }))
}

/// Extract a string constant from JS source: `const NAME = '0x...'` etc.
pub fn extract_js_const(src: &str, name: &str) -> Option<String> {
    let needle = format!("const {} = ", name);
    let pos = src.find(&needle)?;
    let rest = &src[pos + needle.len()..];
    let bytes = rest.as_bytes();
    if bytes.is_empty() {
        return None;
    }
    let quote = bytes[0];
    if quote == b'\'' || quote == b'"' {
        let end = rest[1..].find(quote as char)?;
        return Some(rest[1..1 + end].to_string());
    }
    None
}

pub fn extract_quote_candidates(src: &str) -> Option<Vec<String>> {
    let pos = src.find("const QUOTE_CANDIDATES = [")?;
    let rest = &src[pos..];
    let open = rest.find('[')?;
    let close = rest[open..].find(']')?;
    let body = &rest[open + 1..open + close];
    let mut out = Vec::new();
    let bytes = body.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\'' || bytes[i] == b'"' {
            let q = bytes[i];
            let start = i + 1;
            let mut j = start;
            while j < bytes.len() && bytes[j] != q {
                j += 1;
            }
            if j < bytes.len() {
                out.push(body[start..j].to_string());
                i = j + 1;
                continue;
            }
        }
        // Identifier entry (e.g. WBNB_LC): capture identifier tokens.
        if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let ident = &body[start..i];
            if ident == "WBNB_LC" {
                out.push("WBNB_LC".to_string());
            }
            continue;
        }
        i += 1;
    }
    Some(out)
}

pub fn run_trader_drift(input: &Value) -> Result<Value, String> {
    let trader_rel = input.get("traderFile").and_then(|v| v.as_str()).unwrap_or("");
    let raw = read_repo(trader_rel);
    let router = extract_js_const(&raw, "PANCAKE_V2_ROUTER").unwrap_or_default();
    let factory = extract_js_const(&raw, "PANCAKE_V2_FACTORY").unwrap_or_default();
    let wbnb = extract_js_const(&raw, "WBNB_ADDRESS").unwrap_or_default();
    let quotes_raw = extract_quote_candidates(&raw).unwrap_or_default();
    let wbnb_lc = wbnb.to_lowercase();
    let quotes: Vec<String> = quotes_raw
        .into_iter()
        .map(|q| if q == "WBNB_LC" { wbnb_lc.clone() } else { q })
        .collect();
    let cc_quotes: Vec<String> = richer_collector::external_market::chain_configs::V2_QUOTE_CANDIDATES
        .iter()
        .map(|s| s.to_string())
        .collect();
    let tail_equals = quotes.len() == cc_quotes.len() + 1
        && quotes.get(1..).map(|t| t.iter().all(|q| cc_quotes.contains(q))).unwrap_or(false)
        && quotes.get(1..).map(|t| t.len() == cc_quotes.len()).unwrap_or(false);
    let sources_has_wbnb = cc_quotes.iter().any(|q| q.to_lowercase() == wbnb_lc);
    let router_match = router.eq_ignore_ascii_case(
        richer_collector::external_market::chain_configs::PANCAKE_V2_ROUTER,
    );
    let factory_match = factory.eq_ignore_ascii_case(
        richer_collector::external_market::chain_configs::PANCAKE_V2_FACTORY,
    );
    let wbnb_match = wbnb.eq_ignore_ascii_case(richer_collector::external_market::chain_configs::WBNB);
    let quote_first = quotes.first().map(|q| q.to_lowercase() == wbnb_lc).unwrap_or(false);
    let chain_cc = |name: &str| -> Value {
        match name {
            "PANCAKE_V2_ROUTER" => json!(richer_collector::external_market::chain_configs::PANCAKE_V2_ROUTER),
            "PANCAKE_V2_FACTORY" => json!(richer_collector::external_market::chain_configs::PANCAKE_V2_FACTORY),
            "WBNB" => json!(richer_collector::external_market::chain_configs::WBNB),
            "V2_QUOTE_CANDIDATES" => json!(richer_collector::external_market::chain_configs::V2_QUOTE_CANDIDATES),
            "PANCAKE_V3_SWAP_ROUTER" => json!(richer_collector::external_market::chain_configs::PANCAKE_V3_SWAP_ROUTER),
            "PANCAKE_V3_FACTORY_CLASSIC" => json!(richer_collector::external_market::chain_configs::PANCAKE_V3_FACTORY_CLASSIC),
            "PANCAKE_V3_FACTORY_ALPHA" => json!(richer_collector::external_market::chain_configs::PANCAKE_V3_FACTORY_ALPHA),
            "PANCAKE_V3_FEE_TIERS" => json!(richer_collector::external_market::chain_configs::PANCAKE_V3_FEE_TIERS),
            "PANCAKE_UNIVERSAL_ROUTER" => json!(richer_collector::external_market::chain_configs::PANCAKE_UNIVERSAL_ROUTER),
            "USDT" => json!(richer_collector::external_market::chain_configs::USDT),
            _ => Value::Null,
        }
    };
    Ok(json!({
        "traderFile": trader_rel,
        "traderSourceSha256": sha256_hex(raw.as_bytes()),
        "traderSourceBytes": raw.as_bytes().len(),
        "extracted": {
            "PANCAKE_V2_ROUTER": router,
            "PANCAKE_V2_FACTORY": factory,
            "WBNB_ADDRESS": wbnb,
            "WBNB_LC_EXPR": "WBNB_ADDRESS.toLowerCase()",
            "QUOTE_CANDIDATES": quotes,
        },
        "comparisons": {
            "quoteCandidatesLength": quotes.len(),
            "sourcesQuoteCandidatesLength": cc_quotes.len(),
            "quoteFirstIsWbnb": quote_first,
            "quoteTailEqualsSources": tail_equals,
            "sourcesHasWbnb": sources_has_wbnb,
            "routerMatch": router_match,
            "factoryMatch": factory_match,
            "wbnbMatch": wbnb_match,
        },
        "chainConfigSources": {
            "PANCAKE_V2_ROUTER": chain_cc("PANCAKE_V2_ROUTER"),
            "PANCAKE_V2_FACTORY": chain_cc("PANCAKE_V2_FACTORY"),
            "WBNB": chain_cc("WBNB"),
            "V2_QUOTE_CANDIDATES": chain_cc("V2_QUOTE_CANDIDATES"),
            "PANCAKE_V3_SWAP_ROUTER": chain_cc("PANCAKE_V3_SWAP_ROUTER"),
            "PANCAKE_V3_FACTORY_CLASSIC": chain_cc("PANCAKE_V3_FACTORY_CLASSIC"),
            "PANCAKE_V3_FACTORY_ALPHA": chain_cc("PANCAKE_V3_FACTORY_ALPHA"),
            "PANCAKE_V3_FEE_TIERS": chain_cc("PANCAKE_V3_FEE_TIERS"),
            "PANCAKE_UNIVERSAL_ROUTER": chain_cc("PANCAKE_UNIVERSAL_ROUTER"),
            "USDT": chain_cc("USDT"),
        },
        "v3AndUniversalRouterNote": "PANCAKE_V3_*/PANCAKE_UNIVERSAL_ROUTER 仅锁 chain-configs 常量（出处 PancakeSwapV3Trader/UniversalRouterTrader），不在 V2 trader 源 drift 锁范围",
    }))
}

// ── chain configs exports ─────────────────────────────────────────────

pub fn chain_configs_exports(names: &[String]) -> Result<Value, String> {
    use richer_collector::external_market::chain_configs as cc;
    let mut out = Map::new();
    for name in names {
        let v = match name.as_str() {
            "CHAINS" => json!({
                "bsc": {
                    "key": cc::BSC.key,
                    "chainId": cc::BSC.chain_id,
                    "ankrChain": cc::BSC.ankr_chain,
                    "explorer": cc::BSC.explorer,
                    "nativeSymbol": cc::BSC.native_symbol,
                    "avgBlockTimeSec": cc::BSC.avg_block_time_sec,
                    "wbnb": cc::BSC.wbnb,
                    "usdt": cc::BSC.usdt,
                    "v2Factory": cc::BSC.v2_factory,
                    "v2Router": cc::BSC.v2_router,
                    "v3SwapRouter": cc::BSC.v3_swap_router,
                    "v3Factories": cc::BSC.v3_factories,
                    "v3FeeTiers": cc::BSC.v3_fee_tiers,
                    "universalRouter": cc::BSC.universal_router,
                    "v2Quotes": cc::BSC.v2_quotes,
                    "v3Quotes": cc::BSC.v3_quotes,
                }
            }),
            "EVENT_SIGS" => json!({
                "V2_SWAP": cc::V2_SWAP_SIG,
                "V2_SYNC": cc::V2_SYNC_SIG,
                "V3_SWAP": cc::V3_SWAP_SIG,
                "V3_SWAP_EXT": cc::V3_SWAP_EXT_SIG,
            }),
            "TOPIC0" => {
                let t = cc::topic0();
                json!({
                    "V2_SWAP": t.v2_swap,
                    "V2_SYNC": t.v2_sync,
                    "V3_SWAP": t.v3_swap,
                    "V3_SWAP_EXT": t.v3_swap_ext,
                })
            }
            "ABI" => json!({
                "ERC20": cc::ABI_ERC20,
                "FACTORY_V2": cc::ABI_FACTORY_V2,
                "FACTORY_V3": cc::ABI_FACTORY_V3,
                "PAIR": cc::ABI_PAIR,
                "POOL_V3": cc::ABI_POOL_V3,
            }),
            "NATIVE_TOKEN_ADDRESS" => json!(cc::NATIVE_TOKEN_ADDRESS),
            "SOURCES" => json!({
                "PANCAKE_V2_ROUTER": cc::PANCAKE_V2_ROUTER,
                "PANCAKE_V2_FACTORY": cc::PANCAKE_V2_FACTORY,
                "WBNB": cc::WBNB,
                "V2_QUOTE_CANDIDATES": cc::V2_QUOTE_CANDIDATES,
                "PANCAKE_V3_SWAP_ROUTER": cc::PANCAKE_V3_SWAP_ROUTER,
                "PANCAKE_V3_FACTORY_CLASSIC": cc::PANCAKE_V3_FACTORY_CLASSIC,
                "PANCAKE_V3_FACTORY_ALPHA": cc::PANCAKE_V3_FACTORY_ALPHA,
                "PANCAKE_V3_FEE_TIERS": cc::PANCAKE_V3_FEE_TIERS,
                "PANCAKE_UNIVERSAL_ROUTER": cc::PANCAKE_UNIVERSAL_ROUTER,
                "USDT": cc::USDT,
            }),
            "DEFAULT_DRAWDOWN_PCT" => json!(25),
            _ => return Err(format!("js.getExports: 缺少导出 {name}")),
        };
        out.insert(name.clone(), v);
    }
    Ok(Value::Object(out))
}

// ── chain-config callExport ───────────────────────────────────────────

pub fn call_chain_config(fn_name: &str, args: &[Value], env: Option<&Value>) -> Result<Value, String> {
    use richer_collector::external_market::chain_configs as cc;
    match fn_name {
        "topicsForVersion" => {
            let arg = args.first().cloned().unwrap_or(Value::Null);
            let version = match &arg {
                Value::Number(n) => n.as_i64(),
                _ => None,
            };
            match version {
                Some(v) => match cc::topics_for_version(v) {
                    Ok(vs) => Ok(json!(vs)),
                    Err(e) => Err(e),
                },
                None => {
                    let disp = match &arg {
                        Value::Null => "null".to_string(),
                        Value::String(s) => s.clone(),
                        Value::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
                        Value::Number(n) => n.to_string(),
                        _ => "[object Object]".to_string(),
                    };
                    Err(format!("未知的池版本: {disp}"))
                }
            }
        }
        "classifyTopic0" => {
            let arg = args.first().cloned().unwrap_or(Value::Null);
            match &arg {
                Value::String(s) => Ok(match cc::classify_topic0(s) {
                    Some(k) => Value::String(k.to_string()),
                    None => Value::Null,
                }),
                _ => Ok(Value::Null),
            }
        }
        "resolveAnkrUrls" => {
            let chain_cfg_val = args.first().cloned().unwrap_or_else(|| json!({}));
            let ankr_chain = chain_cfg_val
                .get("ankrChain")
                .and_then(|x| x.as_str())
                .unwrap_or("bsc");
            let env_val = env.and_then(|e| e.get("ANKR_WS_URL"));
            let env_str: Option<String> = match env_val {
                None => None,
                Some(v) if is_undef_marker(v) => None,
                Some(Value::String(s)) => Some(s.clone()),
                Some(Value::Null) => None,
                Some(v) => Some(swap_decoder_js_string(v)),
            };
            let ws = env_str.unwrap_or_default().trim().to_string();
            if ws.is_empty() {
                return Err("ANKR_WS_URL 环境变量必须设置（形如 wss://rpc.ankr.com/bsc/ws/<key>）".to_string());
            }
            let trimmed = ws.trim_end_matches('/');
            let key = trimmed.split('/').last().unwrap_or("");
            if key.is_empty() || key.len() < 20 {
                return Err("ANKR_WS_URL 格式不符：末段应为 Ankr API key（wss://rpc.ankr.com/<chain>/ws/<key>）".to_string());
            }
            Ok(json!({
                "wsUrl": ws,
                "httpUrl": format!("https://rpc.ankr.com/{}/{}", ankr_chain, key),
            }))
        }
        _ => Err(format!("unknown chain-config fn {fn_name}")),
    }
}

fn swap_decoder_js_string(v: &Value) -> String {
    richer_collector::external_market::swap_decoder::js_string_value(v)
}

pub fn leak_str(_s: &str) -> &'static str {
    "bsc"
}

// ── swap-decoder callExport ───────────────────────────────────────────

pub fn call_swap_decoder(fn_name: &str, args: &[Value]) -> Result<Value, String> {
    use richer_collector::external_market::swap_decoder as sd;
    match fn_name {
        "topicAddress" => {
            let s = args.first().map(sd::js_string_value).unwrap_or_else(|| "undefined".to_string());
            Ok(Value::String(sd::topic_address(&s)))
        }
        "dataWords" => {
            let s = args.first().map(sd::js_string_value).unwrap_or_else(|| "undefined".to_string());
            let words = sd::data_words_checked(&s)?;
            Ok(Value::Array(words.iter().map(enc_big_u).collect()))
        }
        "toInt256" => {
            let v = args.first().cloned().unwrap_or(Value::Null);
            let u = U256::from_dec_str(&bigint_string_fixture(&v)).unwrap_or_else(U256::zero);
            let i = sd::to_int256(u);
            Ok(enc_big_i(&i))
        }
        "parseBlockNumber" => {
            let log = args.first().cloned().unwrap_or(Value::Null);
            let n = sd::parse_block_number_value(&log)?;
            Ok(enc_num(n as f64))
        }
        "parseLogIndex" => {
            let log = args.first().cloned().unwrap_or(Value::Null);
            let n = sd::parse_log_index_value(&log)?;
            Ok(enc_num(n as f64))
        }
        "classifyLog" => {
            let arg = args.first().cloned().unwrap_or(Value::Null);
            let v = if arg.is_null() { None } else { Some(&arg) };
            Ok(match sd::classify_log_value(v) {
                Some(k) => Value::String(k.to_string()),
                None => Value::Null,
            })
        }
        "decodeV2Sync" => {
            let log = args.first().cloned().unwrap_or(Value::Null);
            let d = sd::decode_v2_sync_log(&log)?;
            Ok(json!({
                "reserve0": enc_big_u(&d.reserve0),
                "reserve1": enc_big_u(&d.reserve1),
                "blockTimestampLast": match d.block_timestamp_last { Some(x) => enc_num(x), None => Value::Null },
            }))
        }
        "decodeV2Swap" => {
            let log = args.first().cloned().unwrap_or(Value::Null);
            let d = sd::decode_v2_swap_log(&log)?;
            Ok(json!({
                "sender": d.sender,
                "recipient": d.recipient,
                "amount0In": enc_big_u(&d.amount0_in),
                "amount1In": enc_big_u(&d.amount1_in),
                "amount0Out": enc_big_u(&d.amount0_out),
                "amount1Out": enc_big_u(&d.amount1_out),
            }))
        }
        "decodeV3Swap" => {
            let log = args.first().cloned().unwrap_or(Value::Null);
            let d = sd::decode_v3_swap_log(&log)?;
            Ok(json!({
                "sender": d.sender,
                "recipient": d.recipient,
                "amount0": enc_big_i(&d.amount0),
                "amount1": enc_big_i(&d.amount1),
                "sqrtPriceX96": enc_big_u(&d.sqrt_price_x96),
                "liquidity": enc_big_u(&d.liquidity),
                "tick": enc_num(d.tick),
            }))
        }
        "spotFromReserves" => {
            let pool = sd_pool(args.first().cloned().unwrap_or(Value::Null));
            let r0 = i256_from_fixture(args.get(1).unwrap_or(&Value::Null));
            let r1 = i256_from_fixture(args.get(2).unwrap_or(&Value::Null));
            let spot = sd::spot_from_reserves_dec(&pool, &r0, &r1);
            Ok(match spot {
                Some(d) => enc_dec(&d),
                None => Value::Null,
            })
        }
        "spotFromSqrtPriceX96" => {
            let pool = sd_pool(args.first().cloned().unwrap_or(Value::Null));
            let sv = i256_from_fixture(args.get(1).unwrap_or(&Value::Null));
            let spot = if sv.is_negative() || sv.is_zero() {
                None
            } else {
                sd::spot_from_sqrt_price_x96(&pool, &sv.magnitude())
            };
            Ok(match spot {
                Some(d) => enc_dec(&d),
                None => Value::Null,
            })
        }
        "swapFromV2" => {
            let dec_val = args.first().cloned().unwrap_or(Value::Null);
            let pool = sd_pool(args.get(1).cloned().unwrap_or(Value::Null));
            let decoded = sd::V2SwapDecoded {
                sender: String::new(),
                recipient: String::new(),
                amount0_in: u256_from_fixture(dec_val.get("amount0In").unwrap_or(&Value::Null)),
                amount1_in: u256_from_fixture(dec_val.get("amount1In").unwrap_or(&Value::Null)),
                amount0_out: u256_from_fixture(dec_val.get("amount0Out").unwrap_or(&Value::Null)),
                amount1_out: u256_from_fixture(dec_val.get("amount1Out").unwrap_or(&Value::Null)),
            };
            let r = sd::swap_from_v2(&decoded, &pool)?;
            Ok(json!({
                "side": r.side,
                "amountToken": enc_dec(&r.amount_token),
                "amountQuote": enc_dec(&r.amount_quote),
                "priceQuote": match r.price_quote { Some(d) => enc_dec(&d), None => Value::Null },
            }))
        }
        "swapFromV3" => {
            let dec_val = args.first().cloned().unwrap_or(Value::Null);
            let pool = sd_pool(args.get(1).cloned().unwrap_or(Value::Null));
            let decoded = sd::V3SwapDecoded {
                sender: String::new(),
                recipient: String::new(),
                amount0: i256_from_fixture(dec_val.get("amount0").unwrap_or(&Value::Null)),
                amount1: i256_from_fixture(dec_val.get("amount1").unwrap_or(&Value::Null)),
                sqrt_price_x96: u256_from_fixture(dec_val.get("sqrtPriceX96").unwrap_or(&Value::Null)),
                liquidity: u256_from_fixture(dec_val.get("liquidity").unwrap_or(&Value::Null)),
                tick: f64_from_fixture(dec_val.get("tick").unwrap_or(&Value::Null)).unwrap_or(0.0),
            };
            let r = sd::swap_from_v3(&decoded, &pool)?;
            Ok(json!({
                "side": r.swap.side,
                "amountToken": enc_dec(&r.swap.amount_token),
                "amountQuote": enc_dec(&r.swap.amount_quote),
                "priceQuote": match r.swap.price_quote { Some(d) => enc_dec(&d), None => Value::Null },
                "spot": match r.spot { Some(d) => enc_dec(&d), None => Value::Null },
            }))
        }
        "formatNumeric" => {
            let dv = args.first().cloned().unwrap_or(Value::Null);
            let places = args.get(1).and_then(|v| v.as_i64()).unwrap_or(18) as i32;
            if dv.is_null() || is_undef_marker(&dv) {
                return Ok(Value::Null);
            }
            let d = match dv {
                Value::Object(ref m) if m.contains_key("$jsDecimal") => {
                    match decimal_from_fixture(&dv, DecimalSpecChoice::P60) {
                        Ok(x) => x,
                        Err(_) => return Ok(Value::Null),
                    }
                }
                _ => match decimal_from_fixture(&dv, DecimalSpecChoice::P60) {
                    Ok(x) => x,
                    Err(_) => return Ok(Value::Null),
                },
            };
            Ok(match sd::format_numeric(Some(&d), places) {
                Some(s) => Value::String(s),
                None => Value::Null,
            })
        }
        _ => Err(format!("unknown swap-decoder fn {fn_name}")),
    }
}

fn sd_pool(v: Value) -> richer_collector::external_market::PoolInfo {
    pool_from_fixture(&v)
}

// ── trailing-exit callExport ──────────────────────────────────────────

pub fn call_trailing_export(fn_name: &str, args: &[Value]) -> Result<Value, String> {
    match fn_name {
        "evaluateExternalTrailingExit" => call_trailing_exit(args),
        _ => Err(format!("unknown trailing fn {fn_name}")),
    }
}
