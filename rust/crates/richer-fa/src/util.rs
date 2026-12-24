//! Small JS semantic helpers used across the T4a implementation.

use richer_core::jsnum::{self, decode_value, to_number_value, truthy};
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
