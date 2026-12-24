//! Small JS semantic helpers shared by the M1 pure modules.
//!
//! Covers the ECMAScript behaviours the JS oracles rely on:
//! - `Number(x)` (`StringToNumber`) / `ToNumber`
//! - `Number::toString` (shortest round-trip, JS exponent thresholds)
//! - `Math.round` (round-half-up toward +∞, `-0` for `[-0.5, 0)`)
//! - `Math.max` / `Math.min` with NaN propagation
//! - truthiness, `hasOwnProperty`, own-property enumeration
//! - `JSON.stringify` for the subset needed by error messages (skips `undefined`
//!   object values, `null` in arrays, non-finite numbers -> `null`)
//!
//! Fixture special-value encodings (spec §13.0.1) are understood when reading:
//! `{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}`, `{"$jsUndefined":true}`.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Number, Value};

/// Whether `v` is the fixture encoding of JS `undefined`.
pub fn is_js_undefined(v: &Value) -> bool {
    matches!(v, Value::Object(m)
        if m.len() == 1 && m.get("$jsUndefined").and_then(|x| x.as_bool()) == Some(true))
}

/// Whether `v` is JS `null` or `undefined` (encoded or actual).
pub fn is_js_nullish(v: &Value) -> bool {
    matches!(v, Value::Null) || is_js_undefined(v)
}

/// The fixture encoding object for JS `undefined`.
pub fn js_undefined_encoded() -> Value {
    let mut m = Map::new();
    m.insert("$jsUndefined".to_string(), Value::Bool(true));
    Value::Object(m)
}

/// Decode a `{"$jsNumber": "..."}` wrapper (or JSON number / `$jsUndefined`).
/// Returns `None` if `v` is not a numeric encoding/number.
pub fn decode_js_number_encoding(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Object(m) => {
            if m.len() == 1 {
                if let Some(Value::String(s)) = m.get("$jsNumber") {
                    return match s.as_str() {
                        "NaN" => Some(f64::NAN),
                        "Infinity" => Some(f64::INFINITY),
                        "-Infinity" => Some(f64::NEG_INFINITY),
                        "-0" => Some(-0.0),
                        other => Some(js_number_parse_str(other)),
                    };
                }
                if is_js_undefined(v) {
                    return Some(f64::NAN);
                }
            }
            None
        }
        _ => None,
    }
}

fn is_js_ws(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

/// JS `Number(string)` (StringToNumber). Does not treat `""` as NaN: `"" -> 0`.
pub fn js_number_parse_str(s: &str) -> f64 {
    let t = s.trim_matches(is_js_ws);
    if t.is_empty() {
        return 0.0;
    }
    // Case-sensitive Infinity literals.
    if t == "Infinity" || t == "+Infinity" {
        return f64::INFINITY;
    }
    if t == "-Infinity" {
        return f64::NEG_INFINITY;
    }
    // Unsigned radix prefixes (JS rejects signed 0x/0b/0o).
    if let Some(rest) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return parse_radix(rest, 16);
    }
    if let Some(rest) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        return parse_radix(rest, 2);
    }
    if let Some(rest) = t.strip_prefix("0o").or_else(|| t.strip_prefix("0O")) {
        return parse_radix(rest, 8);
    }
    // Decimal grammar: [+-]? (digits [. digits?]? | . digits) ([eE] [+-]? digits)?
    let bytes = t.as_bytes();
    let mut i = 0usize;
    if bytes[i] == b'+' || bytes[i] == b'-' {
        i += 1;
        if i == bytes.len() {
            return f64::NAN;
        }
    }
    let mut saw_digit = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        saw_digit = true;
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            saw_digit = true;
            i += 1;
        }
    }
    if !saw_digit {
        return f64::NAN;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return f64::NAN;
        }
    }
    if i != bytes.len() {
        return f64::NAN;
    }
    // Normalize Rust-parse edge shapes (".5", "5.", "+.5").
    let mut norm = String::with_capacity(t.len() + 2);
    let mut body = t;
    if body.starts_with('+') || body.starts_with('-') {
        norm.push(body.as_bytes()[0] as char);
        body = &body[1..];
    }
    if body.starts_with('.') {
        norm.push('0');
    }
    if let Some(epos) = body.find(['e', 'E']) {
        let (mant, exp) = body.split_at(epos);
        if mant.ends_with('.') {
            norm.push_str(mant);
            norm.push('0');
        } else {
            norm.push_str(mant);
        }
        norm.push_str(exp);
    } else if body.ends_with('.') {
        norm.push_str(body);
        norm.push('0');
    } else {
        norm.push_str(body);
    }
    norm.parse::<f64>().unwrap_or(f64::NAN)
}

fn parse_radix(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut acc: f64 = 0.0;
    let base = radix as f64;
    for c in digits.chars() {
        let d = match c.to_digit(radix) {
            Some(d) => d as f64,
            None => return f64::NAN,
        };
        acc = acc * base + d;
    }
    acc
}

fn js_to_string_value_inner(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        Value::Number(n) => js_number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => s.clone(),
        Value::Array(a) => a
            .iter()
            .map(|x| {
                if is_js_nullish(x) {
                    String::new()
                } else {
                    js_to_string_value_inner(x)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => {
            if is_js_undefined(v) {
                "undefined".to_string()
            } else if let Some(x) = decode_js_number_encoding(v) {
                if matches!(v, Value::Object(_)) && is_js_number_object(v) {
                    js_number_to_string(x)
                } else {
                    "[object Object]".to_string()
                }
            } else {
                "[object Object]".to_string()
            }
        }
    }
}

fn is_js_number_object(v: &Value) -> bool {
    match v {
        Value::Object(m) => m.len() == 1 && m.contains_key("$jsNumber"),
        _ => false,
    }
}

/// JS `Number(ToPrimitive(a) + ToPrimitive(b))` for the `+` operator as consumed
/// by numeric contexts (TickDebouncer due-time arithmetic). If either primitive
/// is a string-ish value, JS concatenates then coerces back to number.
pub fn js_plus_then_to_number(a: &JsNum, b: &JsNum) -> f64 {
    fn stringish(v: &JsNum) -> bool {
        match v {
            JsNum::Undefined | JsNum::Null | JsNum::Number(_) => false,
            JsNum::Other(val) => match val {
                Value::String(_) | Value::Array(_) | Value::Object(_) => {
                    !is_js_undefined(val) && !is_js_number_object(val)
                }
                _ => false,
            },
        }
    }
    if stringish(a) || stringish(b) {
        let mut s = String::new();
        s.push_str(&a.to_js_string());
        s.push_str(&b.to_js_string());
        js_number_parse_str(&s)
    } else {
        a.to_number() + b.to_number()
    }
}

/// JS `String(x)` (template literal interpolation semantics).
pub fn js_to_string_value(v: &Value) -> String {
    match v {
        Value::Object(_) if is_js_undefined(v) => "undefined".to_string(),
        Value::Object(_) if is_js_number_object(v) => {
            let x = decode_js_number_encoding(v).unwrap_or(f64::NAN);
            js_number_to_string(x)
        }
        _ => js_to_string_value_inner(v),
    }
}

/// Decode fixture numeric/undefined wrappers to their canonical JSON value
/// (keeps stored fields faithful when inputs use §13.0.1 encodings).
pub fn js_normalize_encoded_value(v: &Value) -> Value {
    if is_js_undefined(v) {
        return js_undefined_encoded();
    }
    if is_js_number_object(v) {
        return JsNum::from_value(v).to_json_value();
    }
    match v {
        Value::Array(a) => Value::Array(a.iter().map(js_normalize_encoded_value).collect()),
        Value::Object(m) => {
            let mut out = Map::new();
            for (k, val) in m {
                out.insert(k.clone(), js_normalize_encoded_value(val));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// JS `Number(x)` (`ToNumber`).
pub fn js_number_parse(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => if *b { 1.0 } else { 0.0 },
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => js_number_parse_str(s),
        Value::Array(_) => {
            // ToPrimitive(array) = array.toString(): "" -> 0, "250" -> 250, "1,2" -> NaN.
            let s = js_to_string_value_inner(v);
            js_number_parse_str(&s)
        }
        Value::Object(m) => {
            if is_js_undefined(v) {
                f64::NAN
            } else if m.len() == 1 && m.contains_key("$jsNumber") {
                decode_js_number_encoding(v).unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
    }
}

/// JS `Number::toString(10)` (shortest round-trip representation with JS exponent
/// thresholds). Non-finite values format as `NaN`/`Infinity`/`-Infinity`, `-0` -> `0`.
pub fn js_number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x == f64::INFINITY {
        return "Infinity".to_string();
    }
    if x == f64::NEG_INFINITY {
        return "-Infinity".to_string();
    }
    if x == 0.0 {
        return "0".to_string();
    }
    let neg = x < 0.0;
    let ax = x.abs();
    let sci = format!("{:e}", ax);
    let (mant, exp_s) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp_s.parse().unwrap_or(0);
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp + 1;
    let mut out = String::new();
    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        if k == 1 {
            out.push_str(&digits);
        } else {
            out.push_str(&digits[..1]);
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        let e = n - 1;
        if e >= 0 {
            out.push('+');
        }
        out.push_str(&e.to_string());
    }
    if neg {
        format!("-{}", out)
    } else {
        out
    }
}

/// JS `Math.round(x)` (half toward +∞; returns `-0` for `[-0.5, 0)`).
pub fn js_math_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let f = x.floor();
    let diff = x - f;
    let r = if diff >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

/// JS `Math.floor(x)`.
pub fn js_math_floor(x: f64) -> f64 {
    x.floor()
}

/// JS `Math.max(a, b)` (NaN propagates; `+0` wins over `-0`).
pub fn js_math_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == 0.0 && b == 0.0 {
        if a.is_sign_positive() || b.is_sign_positive() {
            return 0.0;
        }
        return -0.0;
    }
    if a > b {
        a
    } else {
        b
    }
}

/// JS `Math.min(a, b)` (NaN propagates; `-0` wins over `+0`).
pub fn js_math_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == 0.0 && b == 0.0 {
        if a.is_sign_negative() || b.is_sign_negative() {
            return -0.0;
        }
        return 0.0;
    }
    if a < b {
        a
    } else {
        b
    }
}

/// JS truthiness (`ToBoolean`).
pub fn js_is_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            x != 0.0 && !x.is_nan()
        }
        Value::String(s) => !s.is_empty(),
        Value::Array(_) => true,
        Value::Object(m) => {
            if is_js_undefined(v) {
                false
            } else if m.len() == 1 && m.contains_key("$jsNumber") {
                let x = decode_js_number_encoding(v).unwrap_or(f64::NAN);
                x != 0.0 && !x.is_nan()
            } else {
                true
            }
        }
    }
}

/// JS `Object.prototype.hasOwnProperty.call(v, key)` for JSON shapes.
pub fn js_has_own(v: &Value, key: &str) -> bool {
    match v {
        Value::Object(m) => m.contains_key(key),
        Value::Array(a) => {
            if key == "length" {
                true
            } else {
                key.parse::<usize>().map_or(false, |i| i < a.len())
            }
        }
        _ => false,
    }
}

/// JS property read `v[key]` for JSON shapes (missing/undefined -> None).
pub fn js_get_prop<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(m) => m.get(key),
        Value::Array(a) => key.parse::<usize>().ok().and_then(|i| a.get(i)),
        _ => None,
    }
}

/// JS own enumerable entries of an object/array (insertion/index order).
pub fn js_entries(v: &Value) -> Vec<(String, Value)> {
    match v {
        Value::Object(m) => m.iter().map(|(k, val)| (k.clone(), val.clone())).collect(),
        Value::Array(a) => a
            .iter()
            .enumerate()
            .map(|(i, val)| (i.to_string(), val.clone()))
            .collect(),
        _ => Vec::new(),
    }
}

/// JS `Object.values(v)` for an object/array.
pub fn js_values(v: &Value) -> Vec<Value> {
    js_entries(v).into_iter().map(|(_, val)| val).collect()
}

/// JS `JSON.stringify` for JSON values + fixture encodings (undefined object
/// properties omitted, undefined array items -> `null`, non-finite -> `null`).
pub fn js_json_stringify(v: &Value) -> String {
    match stringify_inner(v) {
        Some(s) => s,
        None => "undefined".to_string(),
    }
}

fn stringify_inner(v: &Value) -> Option<String> {
    match v {
        Value::Null => Some("null".to_string()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        Value::Number(n) => {
            if n.is_i64() {
                Some(n.as_i64().unwrap().to_string())
            } else if n.is_u64() {
                Some(n.as_u64().unwrap().to_string())
            } else {
                let x = n.as_f64().unwrap_or(f64::NAN);
                if x.is_finite() {
                    Some(js_number_to_string(x))
                } else {
                    Some("null".to_string())
                }
            }
        }
        Value::String(s) => Some(serde_json::to_string(s).unwrap()),
        Value::Array(a) => {
            let parts: Vec<String> = a
                .iter()
                .map(|x| stringify_inner(x).unwrap_or_else(|| "null".to_string()))
                .collect();
            Some(format!("[{}]", parts.join(",")))
        }
        Value::Object(m) => {
            if is_js_undefined(v) {
                return None;
            }
            if m.len() == 1 && m.contains_key("$jsNumber") {
                let x = decode_js_number_encoding(v).unwrap_or(f64::NAN);
                return if x.is_finite() {
                    Some(js_number_to_string(x))
                } else {
                    Some("null".to_string())
                };
            }
            // Fixture-codec Set/Map/Error wrappers: JS JSON.stringify(new Set())
            // / new Map() / new Error() is "{}" (no enumerable own properties).
            if m.len() == 1 {
                let only_key = m.keys().next().unwrap();
                if only_key == "$jsSet" || only_key == "$jsMap" || only_key == "$jsThrow" {
                    return Some("{}".to_string());
                }
            }
            let mut parts = Vec::new();
            // serde_json `preserve_order` keeps the input/source insertion order,
            // matching JS JSON.stringify exactly (including arbitrary/nested keys).
            for (k, val) in m {
                if let Some(s) = stringify_inner(val) {
                    parts.push(format!("{}:{}", serde_json::to_string(k).unwrap(), s));
                }
            }
            Some(format!("{{{}}}", parts.join(",")))
        }
    }
}

/// Encode an f64 as a JSON number when possible; non-finite / `-0` use the
/// fixture `$jsNumber` encoding so no precision/signality is lost.
pub fn encode_number_value(x: f64) -> Value {
    if x.is_nan() {
        return js_number_marker("NaN");
    }
    if x == f64::INFINITY {
        return js_number_marker("Infinity");
    }
    if x == f64::NEG_INFINITY {
        return js_number_marker("-Infinity");
    }
    if x == 0.0 {
        if x.is_sign_negative() {
            return js_number_marker("-0");
        }
        return Value::Number(Number::from(0));
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 {
        return Value::Number(Number::from(x as i64));
    }
    match Number::from_f64(x) {
        Some(n) => Value::Number(n),
        None => js_number_marker("NaN"),
    }
}

fn js_number_marker(s: &str) -> Value {
    let mut m = Map::new();
    m.insert("$jsNumber".to_string(), Value::String(s.to_string()));
    Value::Object(m)
}

/// JS-number-ish value preserving the difference between `undefined`, `null`,
/// and a number, plus arbitrary non-number JSON values (`Other`).
#[derive(Debug, Clone)]
pub enum JsNum {
    Undefined,
    Null,
    Number(f64),
    Other(Value),
}

impl PartialEq for JsNum {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (JsNum::Undefined, JsNum::Undefined) => true,
            (JsNum::Null, JsNum::Null) => true,
            (JsNum::Number(a), JsNum::Number(b)) => a == b,
            (JsNum::Other(a), JsNum::Other(b)) => a == b,
            _ => false,
        }
    }
}

impl Default for JsNum {
    fn default() -> Self {
        JsNum::Undefined
    }
}

impl JsNum {
    pub fn from_value(v: &Value) -> Self {
        if is_js_undefined(v) {
            return JsNum::Undefined;
        }
        match v {
            Value::Null => JsNum::Null,
            Value::Number(n) => JsNum::Number(n.as_f64().unwrap_or(f64::NAN)),
            Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
                JsNum::Number(decode_js_number_encoding(v).unwrap_or(f64::NAN))
            }
            other => JsNum::Other(other.clone()),
        }
    }

    pub fn number(x: f64) -> Self {
        JsNum::Number(x)
    }

    pub fn is_undefined(&self) -> bool {
        matches!(self, JsNum::Undefined)
    }

    pub fn is_nullish(&self) -> bool {
        matches!(self, JsNum::Undefined | JsNum::Null)
    }

    /// JS `ToNumber(this)`.
    pub fn to_number(&self) -> f64 {
        match self {
            JsNum::Undefined => f64::NAN,
            JsNum::Null => 0.0,
            JsNum::Number(x) => *x,
            JsNum::Other(v) => js_number_parse(v),
        }
    }

    /// JS `String(this)`.
    pub fn to_js_string(&self) -> String {
        match self {
            JsNum::Undefined => "undefined".to_string(),
            JsNum::Null => "null".to_string(),
            JsNum::Number(x) => js_number_to_string(*x),
            JsNum::Other(v) => js_to_string_value(v),
        }
    }

    /// JS truthiness.
    pub fn is_truthy(&self) -> bool {
        match self {
            JsNum::Undefined | JsNum::Null => false,
            JsNum::Number(x) => *x != 0.0 && !x.is_nan(),
            JsNum::Other(v) => js_is_truthy(v),
        }
    }

    pub fn to_json_value(&self) -> Value {
        match self {
            JsNum::Undefined => js_undefined_encoded(),
            JsNum::Null => Value::Null,
            JsNum::Number(x) => encode_number_value(*x),
            JsNum::Other(v) => v.clone(),
        }
    }
}

impl From<f64> for JsNum {
    fn from(x: f64) -> Self {
        JsNum::Number(x)
    }
}

impl From<Option<f64>> for JsNum {
    fn from(x: Option<f64>) -> Self {
        match x {
            Some(v) => JsNum::Number(v),
            None => JsNum::Undefined,
        }
    }
}

impl Serialize for JsNum {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_json_value().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for JsNum {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let v = Value::deserialize(deserializer)?;
        Ok(JsNum::from_value(&v))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn number_to_string_matches_js_thresholds() {
        assert_eq!(js_number_to_string(0.0), "0");
        assert_eq!(js_number_to_string(-0.0), "0");
        assert_eq!(js_number_to_string(3500.0), "3500");
        assert_eq!(js_number_to_string(123.45), "123.45");
        assert_eq!(js_number_to_string(1e-6), "0.000001");
        assert_eq!(js_number_to_string(1e-7), "1e-7");
        assert_eq!(js_number_to_string(1e20), "100000000000000000000");
        assert_eq!(js_number_to_string(1e21), "1e+21");
        assert_eq!(js_number_to_string(f64::NAN), "NaN");
        assert_eq!(js_number_to_string(f64::INFINITY), "Infinity");
        assert_eq!(js_number_to_string(f64::NEG_INFINITY), "-Infinity");
    }

    #[test]
    fn number_parse_string_grammar() {
        assert_eq!(js_number_parse_str(""), 0.0);
        assert_eq!(js_number_parse_str("   "), 0.0);
        assert_eq!(js_number_parse_str("3500"), 3500.0);
        assert_eq!(js_number_parse_str(" 250 "), 250.0);
        assert_eq!(js_number_parse_str("0x10"), 16.0);
        assert_eq!(js_number_parse_str("0b101"), 5.0);
        assert_eq!(js_number_parse_str("0o17"), 15.0);
        assert_eq!(js_number_parse_str("1e3"), 1000.0);
        assert_eq!(js_number_parse_str(".5"), 0.5);
        assert_eq!(js_number_parse_str("5."), 5.0);
        assert_eq!(js_number_parse_str("+1"), 1.0);
        assert_eq!(js_number_parse_str("Infinity"), f64::INFINITY);
        assert_eq!(js_number_parse_str("-Infinity"), f64::NEG_INFINITY);
        assert!(js_number_parse_str("abc").is_nan());
        assert!(js_number_parse_str("infinity").is_nan());
        assert!(js_number_parse_str("+0x10").is_nan());
        assert!(js_number_parse_str("1e").is_nan());
        assert!(js_number_parse_str("1_0").is_nan());
        assert_eq!(js_number_parse_str("-0").to_bits(), (-0.0_f64).to_bits());
    }

    #[test]
    fn math_round_and_min_max_match_js() {
        assert_eq!(js_math_round(0.5), 1.0);
        assert_eq!(js_math_round(1.5), 2.0);
        assert_eq!(js_math_round(2.5), 3.0);
        assert_eq!(js_math_round(-1.5), -1.0);
        assert_eq!(js_math_round(-2.5), -2.0);
        assert!(js_math_round(-0.5).is_sign_negative());
        assert_eq!(js_math_round(-0.5), 0.0);
        assert!(js_math_max(0.0, f64::NAN).is_nan());
        assert!(js_math_min(f64::NAN, 0.0).is_nan());
        assert!(js_math_max(0.0, -0.0).is_sign_positive());
        assert!(js_math_min(0.0, -0.0).is_sign_negative());
    }

    #[test]
    fn value_coercions_match_js() {
        assert_eq!(js_number_parse(&json!(null)), 0.0);
        assert_eq!(js_number_parse(&json!(true)), 1.0);
        assert_eq!(js_number_parse(&json!("")), 0.0);
        assert_eq!(js_number_parse(&json!([])), 0.0);
        assert_eq!(js_number_parse(&json!([250])), 250.0);
        assert!(js_number_parse(&json!([1, 2])).is_nan());
        assert!(js_number_parse(&json!({})).is_nan());
        assert!(js_number_parse(&json!({"$jsUndefined": true})).is_nan());
        assert!(js_number_parse(&json!({"$jsNumber": "NaN"})).is_nan());
        assert_eq!(js_to_string_value(&json!({})), "[object Object]");
        assert_eq!(js_to_string_value(&json!(null)), "null");
        assert_eq!(js_to_string_value(&json!([1, null, 2])), "1,,2");
        assert!(!js_is_truthy(&json!(0)));
        assert!(!js_is_truthy(&json!({"$jsNumber": "NaN"})));
        assert!(js_is_truthy(&json!({"$jsUndefined": true})) == false);
        assert!(js_is_truthy(&json!([])));
        assert_eq!(
            js_json_stringify(&json!({"bypassDebounce": null, "sellDebounce": {"debounceMs": 0}})),
            "{\"bypassDebounce\":null,\"sellDebounce\":{\"debounceMs\":0}}"
        );
    }
    #[test]
    fn json_stringify_preserves_insertion_order_and_set_map_objects() {
        // Non-canonical key order must be preserved (matches JS JSON.stringify).
        let v = json!({
            "minTicks": 8,
            "debounceMs": 0,
            "nested": {"maxWaitMs": 1, "debounceMs": 2, "a": 3}
        });
        assert_eq!(
            js_json_stringify(&v),
            "{\"minTicks\":8,\"debounceMs\":0,\"nested\":{\"maxWaitMs\":1,\"debounceMs\":2,\"a\":3}}"
        );
        // Fixture-encoded Set/Map/Error wrappers stringify as "{}" in JS.
        assert_eq!(js_json_stringify(&json!({"$jsSet": [1, 2]})), "{}");
        assert_eq!(js_json_stringify(&json!({"$jsMap": [["a", 1]]})), "{}");
        assert_eq!(js_json_stringify(&json!({"x": 1, "$jsSet": [1]})), "{\"x\":1,\"$jsSet\":[1]}");
    }
}
