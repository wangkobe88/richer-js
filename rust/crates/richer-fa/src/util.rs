//! Small JS semantic helpers used across the T4a implementation.

use richer_core::jsnum::{self, decode_value, parse_float, to_fixed, to_number_value, truthy, JsValue};
use serde_json::Value;

/// JS truthiness for an f64 (`0`, `-0`, `NaN` are falsy).
pub fn js_truthy_f64(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}

/// JS `x || 0`.
pub fn js_or_zero(x: f64) -> f64 {
    if js_truthy_f64(x) {
        x
    } else {
        0.0
    }
}

/// JS `x || fallback`.
pub fn js_or(x: f64, fallback: f64) -> f64 {
    if js_truthy_f64(x) {
        x
    } else {
        fallback
    }
}

/// JS truthiness for an optional string (`None` and empty string are falsy).
pub fn js_truthy_str(s: Option<&String>) -> Option<&str> {
    match s {
        Some(v) if !v.is_empty() => Some(v.as_str()),
        _ => None,
    }
}

/// JS `String(x).toLowerCase()` for a fixture string value (typed path).
pub fn js_lowercase(s: &str) -> String {
    s.to_lowercase()
}

/// JS `Math.max(0, x)` (NaN propagates; `-0` becomes `+0`).
pub fn js_max_zero(x: f64) -> f64 {
    if x.is_nan() {
        f64::NAN
    } else if x > 0.0 {
        x
    } else {
        0.0
    }
}

/// JS `Math.max(...xs)` over f64 inputs: NaN propagates, `+0` wins over `-0`,
/// empty input yields `-Infinity`.
pub fn js_math_max_values(xs: &[f64]) -> f64 {
    let mut acc = f64::NEG_INFINITY;
    for &x in xs {
        if x.is_nan() {
            return f64::NAN;
        }
        if x > acc || (x == 0.0 && acc == 0.0 && x.is_sign_positive()) {
            acc = x;
        }
    }
    acc
}

/// JS `Math.max(a, b)` for two f64 values (NaN propagates; +0 wins over -0).
pub fn js_max2(a: f64, b: f64) -> f64 {
    js_math_max_values(&[a, b])
}

/// JS `Math.max(a, b)` for two integers (no NaN involved).
pub fn js_max_i64(a: i64, b: i64) -> i64 {
    if a >= b {
        a
    } else {
        b
    }
}

/// Decode a fixture / JSON value using JS ToNumber semantics.
pub fn value_to_number(v: &Value) -> f64 {
    let jv = decode_value(v);
    to_number_value(&jv)
}

/// Whether a fixture value is the `$jsUndefined` encoding.
pub fn value_is_js_undefined(v: &Value) -> bool {
    match v {
        Value::Object(m) => {
            m.len() == 1 && m.get("$jsUndefined").and_then(|x| x.as_bool()) == Some(true)
        }
        _ => false,
    }
}

/// Decode a fixture / JSON value; `None` if absent or JS `undefined`/`null`.
pub fn value_is_nullish(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Object(m) => {
            m.len() == 1 && m.get("$jsUndefined").and_then(|x| x.as_bool()) == Some(true)
        }
        _ => false,
    }
}

/// Decode a JSON/fixture value to f64 the way JS reads a numeric property
/// without `|| 0`: missing/null/undefined -> None; numbers/$jsNumber -> Some;
/// other values are coerced with ToNumber (matching JS arithmetic/comparisons).
pub fn value_to_opt_f64(v: Option<&Value>) -> Option<f64> {
    match v {
        None => None,
        Some(Value::Null) => None,
        Some(val) if value_is_nullish(val) => None,
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::Object(m)) if m.len() == 1 && m.contains_key("$jsNumber") => {
            value_strict_number_opt(v)
        }
        Some(other) => Some(value_to_number(other)),
    }
}

/// Decode a fixture value via JS ToNumber; `None` when missing/null/undefined.
pub fn value_to_number_opt(v: Option<&Value>) -> Option<f64> {
    match v {
        None => None,
        Some(Value::Null) => None,
        Some(val) if value_is_nullish(val) => None,
        Some(val) => Some(value_to_number(val)),
    }
}

/// Decode a fixture value that should be a JS number (JSON number or
/// `{"$jsNumber": ...}`). Returns None for non-number values (e.g. strings /
/// booleans / null), matching `typeof === 'number'`.
pub fn value_strict_number_opt(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::Object(m)) if m.len() == 1 && m.contains_key("$jsNumber") => {
            match m.get("$jsNumber").and_then(|x| x.as_str()) {
                Some("NaN") => Some(f64::NAN),
                Some("Infinity") => Some(f64::INFINITY),
                Some("-Infinity") => Some(f64::NEG_INFINITY),
                Some("-0") => Some(-0.0),
                Some(other) => Some(jsnum::string_to_number(other)),
                None => None,
            }
        }
        _ => None,
    }
}

/// JS truthiness for a fixture value (`false`/0/NaN/empty string/null/undefined
/// are falsy; other values truthy).
pub fn value_truthy(v: &Value) -> bool {
    truthy(&decode_value(v))
}

/// Decode a fixture value as a JS string if it is a string; else None.
pub fn value_string_opt(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
}

/// Decode an integer timestamp/block/log-index property: missing/null/undefined
/// -> None; number -> Some(integer part). (Fixture boundary: canonical numbers.)
pub fn value_to_opt_i64(v: Option<&Value>) -> Option<i64> {
    match v {
        None => None,
        Some(Value::Null) => None,
        Some(val) if value_is_nullish(val) => None,
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                Some(i)
            } else if let Some(u) = n.as_u64() {
                i64::try_from(u).ok()
            } else {
                n.as_f64().map(|f| f as i64)
            }
        }
        Some(Value::Object(m)) if m.len() == 1 && m.contains_key("$jsNumber") => {
            let x = value_strict_number_opt(v)?;
            if x.is_finite() {
                Some(x as i64)
            } else {
                None
            }
        }
        Some(other) => {
            let x = value_to_number(other);
            if x.is_finite() {
                Some(x as i64)
            } else {
                None
            }
        }
    }
}

/// Decode a fixture Set value (`{"$jsSet":[...]}` or plain array) to strings.
pub fn decode_string_set(v: &Value) -> Option<Vec<String>> {
    let arr = match v {
        Value::Array(a) => a,
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsSet") => {
            match m.get("$jsSet") {
                Some(Value::Array(a)) => a,
                _ => return None,
            }
        }
        _ => return None,
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match item {
            Value::String(s) => out.push(s.clone()),
            other => out.push(jsnum::to_string_value(&decode_value(other))),
        }
    }
    Some(out)
}

/// Decode a fixture Map value (`{"$jsMap":[[k,v],...]}`) to raw encoded entries.
pub fn decode_map_entries(v: &Value) -> Option<Vec<(Value, Value)>> {
    match v {
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsMap") => {
            let arr = match m.get("$jsMap") {
                Some(Value::Array(a)) => a,
                _ => return None,
            };
            let mut out = Vec::with_capacity(arr.len());
            for pair in arr {
                match pair {
                    Value::Array(p) if p.len() == 2 => {
                        out.push((p[0].clone(), p[1].clone()));
                    }
                    _ => return None,
                }
            }
            Some(out)
        }
        _ => None,
    }
}


/// JS `Math.min(...xs)` over f64 inputs: NaN propagates, `-0` wins over `+0`,
/// empty input yields `+Infinity`.
pub fn js_math_min_values(xs: &[f64]) -> f64 {
    let mut acc = f64::INFINITY;
    for &x in xs {
        if x.is_nan() {
            return f64::NAN;
        }
        if x < acc || (x == 0.0 && acc == 0.0 && x.is_sign_negative()) {
            acc = x;
        }
    }
    acc
}

/// JS `Math.min(a, b)` for two f64 values.
pub fn js_min2(a: f64, b: f64) -> f64 {
    js_math_min_values(&[a, b])
}

/// JS property read `obj[key]` coerced with `Number(...)` / arithmetic:
/// missing or `undefined` -> NaN; `null` -> +0; other values -> ToNumber.
pub fn prop_number(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(x) if value_is_js_undefined(x) => f64::NAN,
        Some(x) => value_to_number(x),
    }
}

/// JS `Number.isFinite(obj[key]) ? obj[key] : -Infinity` (strict number check;
/// strings/null/undefined/NaN/Infinity -> -Infinity).
pub fn prop_strict_finite_or_neg_inf(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        None => f64::NEG_INFINITY,
        Some(x) => match value_strict_number_opt(Some(x)) {
            Some(n) if n.is_finite() => n,
            _ => f64::NEG_INFINITY,
        },
    }
}

/// JS `Number.isFinite(obj[key]) ? obj[key] : null`-style strict number read.
pub fn prop_strict_finite_opt(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        None => None,
        Some(x) => value_strict_number_opt(Some(x)).filter(|n| n.is_finite()),
    }
}

/// JS truthiness of `obj[key]` (missing/undefined falsy).
pub fn prop_truthy(v: &Value, key: &str) -> bool {
    match v.get(key) {
        None => false,
        Some(Value::Null) => false,
        Some(x) if value_is_js_undefined(x) => false,
        Some(x) => value_truthy(x),
    }
}

/// JS `obj[key] == null` (true for missing/undefined/null).
pub fn prop_is_nullish(v: &Value, key: &str) -> bool {
    match v.get(key) {
        None => true,
        Some(Value::Null) => true,
        Some(x) if value_is_js_undefined(x) => true,
        Some(_) => false,
    }
}

/// JS key identity for wallet values (`e.w === null`, Set/Map keys).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum JsKey {
    Null,
    Undef,
    Str(String),
    Other(String),
}

impl JsKey {
    pub fn is_null(&self) -> bool {
        matches!(self, JsKey::Null)
    }
    pub fn is_nullish(&self) -> bool {
        matches!(self, JsKey::Null | JsKey::Undef)
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsKey::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
}

/// Read `obj[key]` as a JS SameValueZero key (missing = `undefined`).
pub fn prop_js_key(v: &Value, key: &str) -> JsKey {
    match v.get(key) {
        None => JsKey::Undef,
        Some(Value::Null) => JsKey::Null,
        Some(x) if value_is_js_undefined(x) => JsKey::Undef,
        Some(Value::String(s)) => JsKey::Str(s.clone()),
        Some(x) => JsKey::Other(jsnum::to_string_value(&decode_value(x))),
    }
}

/// JS `String(value)` for a fixture/state JSON value.
pub fn js_to_string_value(v: &Value) -> String {
    jsnum::to_string_value(&decode_value(v))
}

/// JS `+(x.toFixed(digits))` / `parseFloat(x.toFixed(digits))`.
pub fn round_fixed(x: f64, digits: usize) -> f64 {
    let d = JsValue::Number(digits as f64);
    match to_fixed(x, Some(&d)) {
        Ok(s) => parse_float(&s),
        Err(_) => x,
    }
}
