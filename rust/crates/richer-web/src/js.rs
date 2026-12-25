//! JS coercion helpers (truthiness / String / Number / parseInt / parseFloat /
//! toFixed / Date parsing) using `richer-core::jsnum` for V8-exact numerics.

use serde_json::{Map, Value};

use crate::time_fmt::{iso_from_ms, parse_http_date_ms};
use richer_strategy::strategy::value::JsVal;

pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => match n.as_f64() {
            Some(x) => x != 0.0 && !x.is_nan(),
            None => false,
        },
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

pub fn truthy_opt(v: Option<&Value>) -> bool {
    match v {
        Some(x) => truthy(x),
        None => false,
    }
}

pub fn prop<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    match v {
        Some(Value::Object(map)) => map.get(key),
        _ => None,
    }
}

/// JS `String(value)`; `None` represents `undefined`.
pub fn to_string_opt(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => to_string_js(x),
    }
}

pub fn to_string_js(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => {
            if *b {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        Value::Number(n) => match n.as_f64() {
            Some(x) => richer_core::jsnum::number_to_string(x),
            None => n.to_string(),
        },
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => to_string_js(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// JS `String(value)` with ToPrimitive TypeError propagation (shared
/// `richer-strategy` implementation; runtime non-finite markers decode to
/// JS numbers first).
pub fn to_string_js_checked(v: &Value) -> Result<String, String> {
    let jv = richer_strategy::strategy::value::JsVal::from_json_value(v);
    jv.js_to_string_checked()
}

/// JS `String(value || '')` with ToPrimitive TypeError propagation.
pub fn or_empty_string_checked(v: &Value) -> Result<String, String> {
    let jv = richer_strategy::strategy::value::JsVal::from_json_value(v);
    jv.js_or_empty_string_checked()
}

pub fn js_parse_float(v: Option<&Value>) -> f64 {
    let s = to_string_opt(v);
    richer_core::jsnum::parse_float(&s)
}

pub fn js_parse_int(v: Option<&Value>, radix: Option<f64>) -> f64 {
    let s = to_string_opt(v);
    richer_core::jsnum::parse_int(&s, radix)
}

/// JS `Number(value)` (strict whole-string conversion).
pub fn js_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Array(_)) | Some(Value::Object(_)) => {
            let s = to_string_js(v.unwrap_or(&Value::Null));
            {
                let v = Value::String(s);
                js_number(Some(&v))
            }
        }
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return 0.0;
            }
            if t.eq_ignore_ascii_case("infinity") || t == "+Infinity" {
                return f64::INFINITY;
            }
            if t == "-Infinity" {
                return f64::NEG_INFINITY;
            }
            if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                return u64::from_str_radix(hex, 16)
                    .map(|v| v as f64)
                    .unwrap_or(f64::NAN);
            }
            if let Some(bin) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
                return u64::from_str_radix(bin, 2)
                    .map(|v| v as f64)
                    .unwrap_or(f64::NAN);
            }
            if let Some(oct) = t.strip_prefix("0o").or_else(|| t.strip_prefix("0O")) {
                return u64::from_str_radix(oct, 8)
                    .map(|v| v as f64)
                    .unwrap_or(f64::NAN);
            }
            t.parse::<f64>().unwrap_or(f64::NAN)
        }
    }
}

/// JSON serialization helper: JS `number_to_string` / non-finite → null.
pub fn js_num_value(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x == 0.0 {
        // JSON.stringify(-0) === "0".
        return Value::from(0i64);
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 {
        return Value::from(x as i64);
    }
    match serde_json::Number::from_f64(x) {
        Some(n) => Value::Number(n),
        None => Value::Null,
    }
}

// ── JsVal-native helpers (HTTP body / JS value model) ───────────────────────

/// `JSON.stringify` semantics for a `JsVal`: `undefined` object entries are
/// omitted (`None` at top level), `undefined` array items / non-finite numbers
/// become `null`, `-0` becomes `0`.
pub fn jsval_to_value(v: &JsVal) -> Option<Value> {
    match v {
        JsVal::Undefined => None,
        JsVal::Null => Some(Value::Null),
        JsVal::Bool(b) => Some(Value::Bool(*b)),
        JsVal::Number(n) => Some(js_num_value(*n)),
        JsVal::String(s) => Some(Value::String(s.clone())),
        JsVal::Array(items) => Some(Value::Array(
            items
                .iter()
                .map(|item| jsval_to_value(item).unwrap_or(Value::Null))
                .collect(),
        )),
        JsVal::Object(entries) => {
            let mut map = Map::new();
            for (k, val) in entries.iter() {
                if let Some(j) = jsval_to_value(val) {
                    map.insert(k.clone(), j);
                }
            }
            Some(Value::Object(map))
        }
    }
}

/// JS property read on an optional `JsVal` (`None` = `undefined`/missing).
pub fn prop_js<'a>(v: Option<&'a JsVal>, key: &str) -> Option<&'a JsVal> {
    match v {
        Some(JsVal::Object(entries)) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, val)| val),
        _ => None,
    }
}

pub fn truthy_js(v: &JsVal) -> bool {
    v.js_truthy()
}

pub fn truthy_js_opt(v: Option<&JsVal>) -> bool {
    v.map(|x| x.js_truthy()).unwrap_or(false)
}

pub fn to_string_js_val(v: &JsVal) -> String {
    v.js_to_string()
}

/// JS `String(value)`; `None` represents `undefined`.
pub fn to_string_opt_js(v: Option<&JsVal>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => x.js_to_string(),
    }
}

/// JS `Number(value)` on an optional `JsVal` (`None` = `undefined` → NaN).
pub fn js_number_js(v: Option<&JsVal>) -> f64 {
    match v {
        None => f64::NAN,
        Some(x) => x.js_to_number(),
    }
}

pub fn js_parse_float_js(v: Option<&JsVal>) -> f64 {
    let s = to_string_opt_js(v);
    richer_core::jsnum::parse_float(&s)
}

pub fn js_parse_int_js(v: Option<&JsVal>, radix: Option<f64>) -> f64 {
    let s = to_string_opt_js(v);
    richer_core::jsnum::parse_int(&s, radix)
}

// ── Checked (JS ToPrimitive TypeError-propagating) JsVal coercions ──────────
// `String(v)` / `parseFloat(v)` / `parseInt(v)` / `new Date(v)` all invoke
// ToPrimitive; an object with its own non-callable `toString` throws
// `Cannot convert object to primitive value` in JS (route → 500).

/// JS `String(value)`; `None` = `undefined`; checked ToPrimitive.
pub fn to_string_opt_js_checked(v: Option<&JsVal>) -> Result<String, String> {
    match v {
        None => Ok("undefined".to_string()),
        Some(x) => x.js_to_string_checked(),
    }
}

/// JS `parseFloat(value)` with checked ToString.
pub fn js_parse_float_js_checked(v: Option<&JsVal>) -> Result<f64, String> {
    let s = to_string_opt_js_checked(v)?;
    Ok(richer_core::jsnum::parse_float(&s))
}

/// JS `parseInt(value, radix)` with checked ToString.
pub fn js_parse_int_js_checked(
    v: Option<&JsVal>,
    radix: Option<f64>,
) -> Result<f64, String> {
    let s = to_string_opt_js_checked(v)?;
    Ok(richer_core::jsnum::parse_int(&s, radix))
}

/// JS `new Date(value).getTime()` with checked ToPrimitive (own non-callable
/// `toString` object or array element throws TypeError).
pub fn date_get_time_js_checked(v: Option<&JsVal>) -> Result<f64, String> {
    match v {
        None | Some(JsVal::Undefined) => Ok(f64::NAN),
        Some(JsVal::Null) => Ok(0.0),
        Some(JsVal::Bool(b)) => Ok(if *b { 1.0 } else { 0.0 }),
        Some(JsVal::Number(n)) => Ok(if !n.is_finite() || n.abs() > 8_640_000_000_000_000.0 {
            f64::NAN
        } else {
            n.trunc()
        }),
        Some(JsVal::String(s)) => Ok(date_parse_ms(s)),
        Some(JsVal::Array(items)) => {
            let mut parts: Vec<String> = Vec::with_capacity(items.len());
            for item in items.iter() {
                match item {
                    JsVal::Null | JsVal::Undefined => parts.push(String::new()),
                    other => parts.push(other.js_to_string_checked()?),
                }
            }
            Ok(date_parse_ms(&parts.join(",")))
        }
        Some(obj @ JsVal::Object(_)) => {
            let prim = obj.js_to_primitive_checked()?;
            match &prim {
                JsVal::String(s) => Ok(date_parse_ms(s)),
                JsVal::Number(n) => Ok(
                    if !n.is_finite() || n.abs() > 8_640_000_000_000_000.0 {
                        f64::NAN
                    } else {
                        n.trunc()
                    },
                ),
                JsVal::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
                JsVal::Null => Ok(0.0),
                JsVal::Undefined | JsVal::Array(_) | JsVal::Object(_) => Ok(f64::NAN),
            }
        }
    }
}

/// JS `new Date(value).getTime()` on a `JsVal`.
pub fn date_get_time_js(v: Option<&JsVal>) -> f64 {
    match v {
        None | Some(JsVal::Undefined) => f64::NAN,
        Some(JsVal::Null) => 0.0,
        Some(JsVal::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(JsVal::Number(n)) => {
            if !n.is_finite() || n.abs() > 8_640_000_000_000_000.0 {
                f64::NAN
            } else {
                n.trunc()
            }
        }
        Some(JsVal::String(s)) => date_parse_ms(s),
        Some(JsVal::Array(items)) => {
            let mut parts: Vec<String> = Vec::with_capacity(items.len());
            for item in items.iter() {
                match item {
                    JsVal::Null | JsVal::Undefined => parts.push(String::new()),
                    other => parts.push(other.js_to_string()),
                }
            }
            date_parse_ms(&parts.join(","))
        }
        Some(JsVal::Object(_)) => f64::NAN,
    }
}

pub fn js_to_fixed(x: f64, digits: usize) -> String {
    let arg = richer_core::jsnum::JsValue::Number(digits as f64);
    match richer_core::jsnum::to_fixed(x, Some(&arg)) {
        Ok(s) => s,
        Err(_) => richer_core::jsnum::number_to_string(x),
    }
}

/// JS string comparison (`<` / `>`) by UTF-16 code units.
pub fn string_cmp_js(a: &str, b: &str) -> std::cmp::Ordering {
    let mut ia = a.encode_utf16();
    let mut ib = b.encode_utf16();
    loop {
        match (ia.next(), ib.next()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
            }
        }
    }
}

pub fn js_length(s: &str) -> usize {
    s.encode_utf16().count()
}

/// JS `new Date(value).getTime()`.
pub fn date_get_time(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => {
            let t = n.as_f64().unwrap_or(f64::NAN);
            if !t.is_finite() || t.abs() > 8_640_000_000_000_000.0 {
                f64::NAN
            } else {
                t.trunc()
            }
        }
        Some(Value::String(s)) => date_parse_ms(s),
        Some(Value::Array(_)) => {
            let s = to_string_js(v.unwrap_or(&Value::Null));
            date_parse_ms(&s)
        }
        Some(Value::Object(_)) => f64::NAN,
    }
}

pub fn date_parse_ms(s: &str) -> f64 {
    match parse_http_date_ms(s) {
        Some(ms) => ms.trunc(),
        None => f64::NAN,
    }
}

/// `new Date(ms).toISOString()` or JSON null for invalid dates.
pub fn iso_or_null(ms: f64) -> Value {
    match iso_from_ms(ms) {
        Ok(s) => Value::String(s),
        Err(_) => Value::Null,
    }
}

pub fn now_iso(clock: &dyn crate::time_fmt::WebClock) -> String {
    match crate::time_fmt::iso_now(clock) {
        Ok(s) => s,
        Err(_) => "1970-01-01T00:00:00.000Z".to_string(),
    }
}

/// Derive `YYYY-MM-DD` from an ISO timestamp (`split('T')[0]`).
pub fn iso_date_part(ms: f64) -> Option<String> {
    match iso_from_ms(ms) {
        Ok(s) => Some(s.split('T').next().unwrap_or("").to_string()),
        Err(_) => None,
    }
}
