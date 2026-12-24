//! Shared JS-semantics helpers for `richer-analysis` modules.
//!
//! Reuses `richer_core::jsnum` for numeric coercion/formatting/Math.round and
//! `richer_strategy::JsVal` (insertion-ordered JS value model) as the input
//! value representation. Fixture schema v1 markers (`$jsNumber`, `$jsUndefined`,
//! `$jsMap`, `$jsSet`) are decoded here.

use richer_core::jsnum;
use richer_strategy::JsVal;
use serde_json::{Map, Value};

/// Decode a fixture-schema JSON value into an insertion-ordered [`JsVal`].
/// Map/Set markers are represented as a single-entry object with sentinel keys
/// `$jsMap` / `$jsSet` (see [`as_map_entries`] / [`as_set_items`]).
pub fn decode_fixture(v: &Value) -> Result<JsVal, String> {
    match v {
        Value::Null => Ok(JsVal::Null),
        Value::Bool(b) => Ok(JsVal::Bool(*b)),
        Value::Number(n) => n
            .as_f64()
            .map(JsVal::Number)
            .ok_or_else(|| format!("schema 错误: 无法转换为 f64 的数字 {n}")),
        Value::String(s) => Ok(JsVal::String(s.clone())),
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for it in items {
                out.push(decode_fixture(it)?);
            }
            Ok(JsVal::array(out))
        }
        Value::Object(map) => {
            if map.len() == 1 {
                let (k, val) = map.iter().next().map(|(k, v)| (k.as_str(), v)).unwrap_or(("", &Value::Null));
                match k {
                    "$jsNumber" => {
                        let s = val.as_str().unwrap_or("");
                        let n = match s {
                            "NaN" => f64::NAN,
                            "Infinity" => f64::INFINITY,
                            "-Infinity" => f64::NEG_INFINITY,
                            "-0" => -0.0,
                            _ => return Err(format!("schema 错误: 非法 $jsNumber 值 {s}")),
                        };
                        return Ok(JsVal::Number(n));
                    }
                    "$jsUndefined" => {
                        if val == &Value::Bool(true) {
                            return Ok(JsVal::Undefined);
                        }
                        return Err("schema 错误: $jsUndefined 必须为 true".to_string());
                    }
                    "$jsMap" => {
                        let pairs = val
                            .as_array()
                            .ok_or_else(|| "schema 错误: $jsMap 须为数组".to_string())?;
                        let mut out = Vec::with_capacity(pairs.len());
                        for p in pairs {
                            let arr = p
                                .as_array()
                                .ok_or_else(|| "schema 错误: $jsMap 项须为 [k,v]".to_string())?;
                            if arr.len() < 2 {
                                return Err("schema 错误: $jsMap 项须为 [k,v]".to_string());
                            }
                            let k2 = decode_fixture(&arr[0])?;
                            let v2 = decode_fixture(&arr[1])?;
                            out.push(JsVal::array(vec![k2, v2]));
                        }
                        return Ok(JsVal::object_from(vec![("$jsMap".to_string(), JsVal::array(out))]));
                    }
                    "$jsSet" => {
                        let items = val
                            .as_array()
                            .ok_or_else(|| "schema 错误: $jsSet 须为数组".to_string())?;
                        let mut out = Vec::with_capacity(items.len());
                        for it in items {
                            out.push(decode_fixture(it)?);
                        }
                        return Ok(JsVal::object_from(vec![("$jsSet".to_string(), JsVal::array(out))]));
                    }
                    _ => {}
                }
            }
            let mut out = Vec::with_capacity(map.len());
            for (k, val) in map {
                out.push((k.clone(), decode_fixture(val)?));
            }
            Ok(JsVal::object_from(out))
        }
    }
}

/// Extract `$jsMap` entries as ordered `(key, value)` pairs (`None` if not a Map marker).
pub fn as_map_entries(v: &JsVal) -> Option<Vec<(JsVal, JsVal)>> {
    match v {
        JsVal::Object(entries) if entries.len() == 1 && entries[0].0 == "$jsMap" => {
            let items = entries[0].1.as_array()?;
            let mut out = Vec::with_capacity(items.len());
            for pair in items {
                let a = pair.as_array()?;
                if a.len() < 2 {
                    return None;
                }
                out.push((a[0].clone(), a[1].clone()));
            }
            Some(out)
        }
        _ => None,
    }
}

/// Extract `$jsSet` items (order preserved).
pub fn as_set_items(v: &JsVal) -> Option<Vec<JsVal>> {
    match v {
        JsVal::Object(entries) if entries.len() == 1 && entries[0].0 == "$jsSet" => {
            entries[0].1.as_array().map(|a| a.to_vec())
        }
        _ => None,
    }
}

/// Property read (`v[key]`), missing/nullish receivers yield `Undefined`.
pub fn prop(v: &JsVal, key: &str) -> JsVal {
    v.prop(key)
}

/// Whether `v` is a non-null JS object-like value (`typeof v === 'object' && v !== null`).
pub fn is_object_like(v: &JsVal) -> bool {
    matches!(v, JsVal::Object(_) | JsVal::Array(_))
}

/// Compact primitive JS truthiness (delegates to JsVal).
pub fn truthy(v: &JsVal) -> bool {
    v.js_truthy()
}

/// `typeof v === 'number' && Number.isFinite(v)`.
pub fn is_num(v: &JsVal) -> bool {
    matches!(v, JsVal::Number(n) if n.is_finite())
}

/// Strict number value (`None` unless `JsVal::Number`).
pub fn as_number(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) => Some(*n),
        _ => None,
    }
}

/// `Number(v)`.
pub fn to_num(v: &JsVal) -> f64 {
    v.js_to_number()
}

/// `a < b` (JS relational).
pub fn js_lt(a: &JsVal, b: &JsVal) -> bool {
    richer_strategy::strategy::js_lt(a, b)
}

/// `a <= b` (JS relational).
pub fn js_lte(a: &JsVal, b: &JsVal) -> bool {
    richer_strategy::strategy::js_lte(a, b)
}

/// `a > b` (JS relational).
pub fn js_gt(a: &JsVal, b: &JsVal) -> bool {
    js_lt(b, a)
}

/// `a >= b` (JS relational).
pub fn js_gte(a: &JsVal, b: &JsVal) -> bool {
    js_lte(b, a)
}

/// `a === b` (JS strict equality).
pub fn strict_eq(a: &JsVal, b: &JsVal) -> bool {
    a.js_strict_eq(b)
}

/// JS `ToPrimitive` for JSON-like values (`valueOf`/`toString` defaults).
fn to_primitive(v: &JsVal) -> JsVal {
    match v {
        JsVal::Array(_) | JsVal::Object(_) => JsVal::String(v.js_to_string()),
        other => other.clone(),
    }
}

/// JS `a + b` for JSON-like values.
pub fn js_add(a: &JsVal, b: &JsVal) -> JsVal {
    let pa = to_primitive(a);
    let pb = to_primitive(b);
    if matches!(pa, JsVal::String(_)) || matches!(pb, JsVal::String(_)) {
        JsVal::String(format!("{}{}", pa.js_to_string(), pb.js_to_string()))
    } else {
        JsVal::Number(pa.js_to_number() + pb.js_to_number())
    }
}

/// `String(number)` (JS Number::toString).
pub fn num_str(x: f64) -> String {
    jsnum::number_to_string(x)
}

/// `Math.round(x)`.
pub fn round(x: f64) -> f64 {
    jsnum::round(x)
}

/// `Math.floor(x)`.
pub fn floor(x: f64) -> f64 {
    jsnum::floor(x)
}

/// `Math.max(a, b)` with JS NaN/+0 semantics.
pub fn max2(a: f64, b: f64) -> f64 {
    let vals = [jsnum::JsValue::Number(a), jsnum::JsValue::Number(b)];
    jsnum::max(&vals).unwrap_or(f64::NAN)
}

/// `Math.min(a, b)` with JS NaN/-0 semantics.
pub fn min2(a: f64, b: f64) -> f64 {
    let vals = [jsnum::JsValue::Number(a), jsnum::JsValue::Number(b)];
    jsnum::min(&vals).unwrap_or(f64::NAN)
}

/// `_clamp01(x) = Math.max(0, Math.min(1, x))`.
pub fn clamp01(x: f64) -> f64 {
    max2(0.0, min2(1.0, x))
}

/// `_r1.._r4`: `Math.round(x * k) / k`.
pub fn r1(x: f64) -> f64 {
    round(x * 10.0) / 10.0
}
pub fn r2(x: f64) -> f64 {
    round(x * 100.0) / 100.0
}
pub fn r3(x: f64) -> f64 {
    round(x * 1000.0) / 1000.0
}
pub fn r4(x: f64) -> f64 {
    round(x * 10000.0) / 10000.0
}

/// `Number(x.toFixed(d))`.
pub fn to_fixed_num(x: f64, d: u32) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x.is_infinite() {
        return x;
    }
    let dv = jsnum::JsValue::Number(d as f64);
    match jsnum::to_fixed_to_f64(x, Some(&dv)) {
        Ok(v) => v,
        Err(_) => f64::NAN,
    }
}

/// Mutate an object-typed JsVal property (insertion order preserved on overwrite).
pub fn obj_set(v: &mut JsVal, key: &str, val: JsVal) {
    if let JsVal::Object(arc) = v {
        let entries = std::sync::Arc::make_mut(arc);
        if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
            entries[pos].1 = val;
        } else {
            entries.push((key.to_string(), val));
        }
    }
}

/// `x.toFixed(d)` string (JS exact decimal).
pub fn to_fixed_str(x: f64, d: u32) -> String {
    let dv = jsnum::JsValue::Number(d as f64);
    match jsnum::to_fixed(x, Some(&dv)) {
        Ok(s) => s,
        Err(_) => "RangeError".to_string(),
    }
}

/// `Number.prototype.toFixed(d)` called on a JS value (coerces via Number for non-numbers? JS throws for
/// non-number receivers; here we return Err with a V8-like message for non-number receivers).
pub fn to_fixed_value(v: &JsVal, d: u32) -> Result<String, String> {
    match v {
        JsVal::Number(x) => Ok(to_fixed_str(*x, d)),
        _ => Err(format!("{} is not a function", v.js_to_string())),
    }
}

/// JS `v || 0` preserving non-falsy raw values (strings/NaN quirk: NaN is falsy -> 0).
pub fn js_or_zero(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::Number(0.0)
    }
}

/// `+expr.toFixed(d)` at a JS source call site.
///
/// - Number receiver (incl. NaN/±Infinity): exact JS toFixed -> f64.
/// - Null/undefined receiver: V8 "Cannot read properties of <v> (reading 'toFixed')".
/// - Any other receiver (string/bool/object/array): V8
///   `<expr>.toFixed is not a function`, where `expr` is the JS source expression
///   text as V8 renders it (e.g. `buyAmts[Math.floor(...)]`).
pub fn js_to_fixed_expr(
    v: &JsVal,
    d: u32,
    expr: &str,
) -> Result<f64, crate::engine_contract::JsThrowError> {
    match v {
        JsVal::Number(x) => Ok(to_fixed_num(*x, d)),
        JsVal::Null | JsVal::Undefined => Err(crate::engine_contract::JsThrowError::type_error(
            format!(
                "Cannot read properties of {} (reading 'toFixed')",
                if matches!(v, JsVal::Null) { "null" } else { "undefined" }
            ),
        )),
        _ => Err(crate::engine_contract::JsThrowError::type_error(format!(
            "{}.toFixed is not a function",
            expr
        ))),
    }
}

/// `expr.toFixed(d)` string form at a JS source call site (same V8 throw contract
/// as [`js_to_fixed_expr`]).
pub fn js_to_fixed_str_expr(
    v: &JsVal,
    d: u32,
    expr: &str,
) -> Result<String, crate::engine_contract::JsThrowError> {
    match v {
        JsVal::Number(x) => Ok(to_fixed_str(*x, d)),
        JsVal::Null | JsVal::Undefined => Err(crate::engine_contract::JsThrowError::type_error(
            format!(
                "Cannot read properties of {} (reading 'toFixed')",
                if matches!(v, JsVal::Null) { "null" } else { "undefined" }
            ),
        )),
        _ => Err(crate::engine_contract::JsThrowError::type_error(format!(
            "{}.toFixed is not a function",
            expr
        ))),
    }
}

/// Fixture encoder for an f64.
pub fn jnum(x: f64) -> Value {
    jsnum::fixture::encode_number(x)
}

/// Fixture encoder for a JsVal (`$jsNumber`/`$jsUndefined` markers preserved).
pub fn jval(v: &JsVal) -> Value {
    v.to_fixture_json()
}

/// Build a JSON object from ordered entries (values already fixture-encoded).
pub fn jobj(entries: Vec<(&str, Value)>) -> Value {
    let mut m = Map::new();
    for (k, v) in entries {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

/// Build a JSON object from dynamic string keys.
pub fn jobj_dyn(entries: Vec<(String, Value)>) -> Value {
    let mut m = Map::new();
    for (k, v) in entries {
        m.insert(k, v);
    }
    Value::Object(m)
}

/// Fixture marker for JS `undefined`.
pub fn jundef() -> Value {
    let mut m = Map::new();
    m.insert("$jsUndefined".to_string(), Value::Bool(true));
    Value::Object(m)
}

/// `_freshWithin(value, maxSec) = value != null && typeof value === 'number' && Number.isFinite(value) && value <= maxSec`.
pub fn fresh_within(value: &JsVal, max_sec: &JsVal) -> bool {
    if value.is_nullish() {
        return false;
    }
    match value {
        JsVal::Number(n) if n.is_finite() => js_lte(value, max_sec),
        _ => false,
    }
}

/// `_released(recentSell, releaseBnb) = typeof recentSell === 'number' && Number.isFinite(recentSell) && recentSell >= releaseBnb`.
pub fn released(recent_sell: &JsVal, release_bnb: &JsVal) -> bool {
    match recent_sell {
        JsVal::Number(n) if n.is_finite() => js_gte(recent_sell, release_bnb),
        _ => false,
    }
}

/// `legConditionText(leg)` — dual-shape condition text accessor.
pub fn leg_condition_text(leg: Option<&JsVal>) -> Option<String> {
    let leg = leg?;
    if leg.is_nullish() {
        return None;
    }
    let cond = prop(leg, "condition");
    if let JsVal::String(s) = cond {
        return Some(s);
    }
    let ct = prop(leg, "conditionText");
    if let JsVal::String(s) = ct {
        return Some(s);
    }
    None
}

/// `String(v).slice(0, n)` using UTF-16 code units (JS slice semantics).
pub fn js_slice_prefix(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&units)
}

/// JS `/\bchg5Pct\s*>=/` matcher: ASCII word boundary (`[A-Za-z0-9_]`), exact JS `\s` set.
pub fn spike_leg_signature(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let needle: Vec<char> = "chg5Pct".chars().collect();
    let n = chars.len();
    let mut start = 0usize;
    while start + needle.len() <= n {
        if chars[start..start + needle.len()] == needle[..] {
            let boundary = start == 0
                || !(chars[start - 1].is_ascii_alphanumeric() || chars[start - 1] == '_');
            if boundary {
                let mut pos = start + needle.len();
                while pos < n && jsnum::is_js_whitespace(chars[pos]) {
                    pos += 1;
                }
                if pos + 1 < n && chars[pos] == '>' && chars[pos + 1] == '=' {
                    return true;
                }
            }
        }
        start += 1;
    }
    false
}

/// JS `String(v).toLowerCase()` (ASCII + standard Unicode lowercase).
pub fn js_lowercase(s: &str) -> String {
    s.to_lowercase()
}

/// `!!x && x` style helper: returns `x` if truthy else `Null`.
pub fn or_null(v: JsVal) -> JsVal {
    if v.js_truthy() {
        v
    } else {
        JsVal::Null
    }
}

/// `??` (nullish coalescing) on JsVal.
pub fn nullish_coalesce(a: &JsVal, b: JsVal) -> JsVal {
    if a.is_nullish() {
        b
    } else {
        a.clone()
    }
}

/// Is `k in obj` truthy for a factors object key check (own property on objects; index/length on arrays).
pub fn has_prop(v: &JsVal, key: &str) -> bool {
    match v {
        JsVal::Object(_) => v.has_own(key),
        JsVal::Array(items) => {
            key == "length" || key.parse::<usize>().map(|i| i < items.len()).unwrap_or(false)
        }
        _ => false,
    }
}

/// JS `String(v)` for template interpolation.
pub fn str_of(v: &JsVal) -> String {
    v.js_to_string()
}

/// JS `Number(v) || 0`: NaN/±0 → +0, Infinity stays, -0 → +0.
pub fn num_or_zero(v: &JsVal) -> f64 {
    let n = to_num(v);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

/// Object-spread helper `{...entries, ...src}` semantics (JS `...`):
/// Object own entries, Array indices, String UTF-16 code-unit keys, others none.
pub fn spread_js_obj(entries: &mut Vec<(String, JsVal)>, src: &JsVal) {
    fn set_key(entries: &mut Vec<(String, JsVal)>, k: String, v: JsVal) {
        if let Some(pos) = entries.iter().position(|(ek, _)| *ek == k) {
            entries[pos].1 = v;
        } else {
            entries.push((k, v));
        }
    }
    match src {
        JsVal::Object(es) => {
            for (k, v) in es.iter() {
                set_key(entries, k.clone(), v.clone());
            }
        }
        JsVal::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                set_key(entries, i.to_string(), v.clone());
            }
        }
        JsVal::String(s) => {
            for (i, unit) in s.encode_utf16().enumerate() {
                let ch = char::decode_utf16([unit])
                    .next()
                    .and_then(|r| r.ok())
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "\u{FFFD}".to_string());
                set_key(entries, i.to_string(), JsVal::String(ch));
            }
        }
        _ => {}
    }
}
