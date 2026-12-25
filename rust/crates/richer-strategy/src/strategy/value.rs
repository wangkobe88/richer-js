//! Insertion-ordered JS value model for `StrategyEngine` / strategy-library semantics.
//!
//! Why not reuse `crate::js_value::JsValue`? Its `Object` is a `BTreeMap` (sorted keys),
//! while `Object.keys` iteration order and `JSON.stringify` output order are observable
//! in this module (normalization error precedence, unknown-key lists, error messages).
//! `JsVal` preserves object insertion order. Runtime/DB JSON conversion
//! (`from_json_value`) treats every object verbatim — no marker objects are
//! guessed/decoded. Only the dedicated fixture codec (`from_fixture_json` and
//! the fixture-protocol `Deserialize` impl, used by test fixtures) interprets
//! `$jsNumber` / `$jsUndefined`.

use std::collections::HashMap;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer};

use crate::js_value::JsValue;
use crate::numeric::{js_number_parse_str, js_number_to_string, js_trim};

/// V8 TypeError message for ToPrimitive failure on JSON objects.
pub const CANNOT_CONVERT_TO_PRIMITIVE: &str = "Cannot convert object to primitive value";

/// Ordered JS value. `Object` keeps JS property insertion order (unique keys).
#[derive(Debug, Clone)]
pub enum JsVal {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    /// Arrays/objects carry shared identity (`Arc`): JS `===` compares object
    /// identity, and cloning a value must preserve that identity (including
    /// different empty aggregates, which compare unequal).
    Array(Arc<Vec<JsVal>>),
    Object(Arc<Vec<(String, JsVal)>>),
}

impl JsVal {
    pub fn str<S: Into<String>>(s: S) -> Self {
        JsVal::String(s.into())
    }

    pub fn object() -> Self {
        JsVal::Object(Arc::new(Vec::new()))
    }

    pub fn array(items: Vec<JsVal>) -> Self {
        JsVal::Array(Arc::new(items))
    }

    pub fn object_from(entries: Vec<(String, JsVal)>) -> Self {
        JsVal::Object(Arc::new(entries))
    }

    pub fn object_pairs<I, K, V>(pairs: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<JsVal>,
    {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        for (k, v) in pairs {
            insert_ordered(&mut entries, k.into(), v.into());
        }
        JsVal::Object(Arc::new(entries))
    }

    /// Convert a plain `serde_json::Value` (ordinary JSON semantics: every
    /// object/array/string is preserved verbatim; no marker objects are
    /// interpreted — fixture codecs live in `from_fixture_json` only).
    pub fn from_json_value(value: &serde_json::Value) -> JsVal {
        match value {
            serde_json::Value::Null => JsVal::Null,
            serde_json::Value::Bool(b) => JsVal::Bool(*b),
            serde_json::Value::Number(n) => JsVal::Number(n.as_f64().unwrap_or(f64::NAN)),
            serde_json::Value::String(s) => JsVal::String(s.clone()),
            serde_json::Value::Array(items) => {
                JsVal::Array(Arc::new(items.iter().map(JsVal::from_json_value).collect()))
            }
            serde_json::Value::Object(map) => JsVal::Object(Arc::new(
                map.iter()
                    .map(|(k, v)| (k.clone(), JsVal::from_json_value(v)))
                    .collect(),
            )),
        }
    }

    /// Decode fixture schema v1 (mirrors T1 `JsValue::from_fixture_json`).
    /// Fixture-boundary codec only — never call this on user/DB JSON.
    pub fn from_fixture_json(value: &serde_json::Value) -> Result<JsVal, String> {
        match value {
            serde_json::Value::Null => Ok(JsVal::Null),
            serde_json::Value::Bool(b) => Ok(JsVal::Bool(*b)),
            serde_json::Value::Number(n) => Ok(JsVal::Number(
                n.as_f64()
                    .ok_or_else(|| format!("schema 错误: 无法转换为 f64 的数字 {n}"))?,
            )),
            serde_json::Value::String(s) => Ok(JsVal::String(s.clone())),
            serde_json::Value::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    out.push(JsVal::from_fixture_json(item)?);
                }
                Ok(JsVal::Array(Arc::new(out)))
            }
            serde_json::Value::Object(map) => {
                if map.len() == 1 {
                    let (k, v) = map.iter().next().unwrap();
                    match k.as_str() {
                        "$jsNumber" => {
                            return match v.as_str() {
                                Some("NaN") => Ok(JsVal::Number(f64::NAN)),
                                Some("Infinity") => Ok(JsVal::Number(f64::INFINITY)),
                                Some("-Infinity") => Ok(JsVal::Number(f64::NEG_INFINITY)),
                                Some("-0") => Ok(JsVal::Number(-0.0)),
                                _ => Err(
                                    "schema 错误: 非法 $jsNumber 值".to_string(),
                                ),
                            };
                        }
                        "$jsUndefined" => {
                            if v == &serde_json::Value::Bool(true) {
                                return Ok(JsVal::Undefined);
                            }
                            return Err("schema 错误: $jsUndefined 必须为 true".to_string());
                        }
                        _ => {}
                    }
                }
                let mut out = Vec::new();
                for (k, v) in map {
                    out.push((k.clone(), JsVal::from_fixture_json(v)?));
                }
                Ok(JsVal::Object(Arc::new(out)))
            }
        }
    }

    /// Plain conversion from T1 `JsValue` (object keys sorted — BTreeMap order).
    pub fn from_js_value(v: &JsValue) -> JsVal {
        match v {
            JsValue::Undefined => JsVal::Undefined,
            JsValue::Null => JsVal::Null,
            JsValue::Bool(b) => JsVal::Bool(*b),
            JsValue::Number(n) => JsVal::Number(*n),
            JsValue::String(s) => JsVal::String(s.clone()),
            JsValue::Array(items) => JsVal::Array(Arc::new(items.iter().map(JsVal::from_js_value).collect())),
            JsValue::Object(map) => JsVal::Object(Arc::new(
                map.iter()
                    .map(|(k, v)| (k.clone(), JsVal::from_js_value(v)))
                    .collect(),
            )),
            JsValue::Map(entries) => JsVal::Object(Arc::new(
                entries
                    .iter()
                    .map(|(k, v)| (js_to_string_val(&JsVal::from_js_value(k)), JsVal::from_js_value(v)))
                    .collect(),
            )),
            JsValue::Set(items) => JsVal::Array(Arc::new(items.iter().map(JsVal::from_js_value).collect())),
        }
    }

    pub fn to_js_value(&self) -> JsValue {
        match self {
            JsVal::Undefined => JsValue::Undefined,
            JsVal::Null => JsValue::Null,
            JsVal::Bool(b) => JsValue::Bool(*b),
            JsVal::Number(n) => JsValue::Number(*n),
            JsVal::String(s) => JsValue::String(s.clone()),
            JsVal::Array(items) => JsValue::Array(items.iter().map(JsVal::to_js_value).collect()),
            JsVal::Object(entries) => {
                let mut map = std::collections::BTreeMap::new();
                for (k, v) in entries.iter() {
                    map.insert(k.clone(), v.to_js_value());
                }
                JsValue::Object(map)
            }
        }
    }

    /// Fixture schema v1 encoding (`$jsNumber` for non-finite/-0, `$jsUndefined`).
    pub fn to_fixture_json(&self) -> serde_json::Value {
        match self {
            JsVal::Undefined => serde_json::json!({"$jsUndefined": true}),
            JsVal::Null => serde_json::Value::Null,
            JsVal::Bool(b) => serde_json::Value::Bool(*b),
            JsVal::Number(n) => number_to_fixture_json(*n),
            JsVal::String(s) => serde_json::Value::String(s.clone()),
            JsVal::Array(items) => {
                serde_json::Value::Array(items.iter().map(|v| v.to_fixture_json()).collect())
            }
            JsVal::Object(entries) => {
                let mut map = serde_json::Map::new();
                for (k, v) in entries.iter() {
                    map.insert(k.clone(), v.to_fixture_json());
                }
                serde_json::Value::Object(map)
            }
        }
    }

    pub fn is_nullish(&self) -> bool {
        matches!(self, JsVal::Undefined | JsVal::Null)
    }

    pub fn is_object_like(&self) -> bool {
        matches!(self, JsVal::Object(_) | JsVal::Array(_))
    }

    pub fn is_plain_object(&self) -> bool {
        matches!(self, JsVal::Object(_))
    }

    pub fn is_string(&self) -> bool {
        matches!(self, JsVal::String(_))
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsVal::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            JsVal::Number(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[JsVal]> {
        match self {
            JsVal::Array(v) => Some(v.as_slice()),
            _ => None,
        }
    }

    pub fn as_object(&self) -> Option<&[(String, JsVal)]> {
        match self {
            JsVal::Object(v) => Some(v.as_slice()),
            _ => None,
        }
    }

    /// JS property read (null/undefined -> `Undefined` without throwing).
    pub fn prop(&self, key: &str) -> JsVal {
        match self {
            JsVal::Object(entries) => {
                // O(1) fast path for the fixed-shape tick / wallet rows built
                // by cheat & buy-point snapshots (`Tick::to_jsval`,
                // `Wallet::to_jsval`), which otherwise pay a linear key scan on
                // every field read in the 3k-line derived loops. The slot is
                // accepted only when its key matches verbatim; every other
                // object/key keeps the original first-match linear scan.
                let idx = match key {
                    "i" => 0,
                    "dt" => 1,
                    "side" => 2,
                    "bnb" => 3,
                    "tok" => 4,
                    "priceBnb" => 5,
                    "wallet" => 6,
                    "tr" => 7,
                    "se" => 8,
                    "block" => 9,
                    "txHash" => 10,
                    "viaRouter" => 11,
                    "outlier" => 12,
                    "quote" => 13,
                    "senderMissing" => 14,
                    "w" => 0,
                    "buyBnb" => 1,
                    "buyN" => 2,
                    "sellBnb" => 3,
                    "sellN" => 4,
                    "buyTok" => 5,
                    "sellTok" => 6,
                    "maxBuyBnb" => 7,
                    "firstBuyDt" => 8,
                    "firstSellDt" => 9,
                    "lastActDt" => 10,
                    "isCreator" => 11,
                    _ => usize::MAX,
                };
                if idx != usize::MAX {
                    if let Some((k, v)) = entries.get(idx) {
                        if k == key {
                            return v.clone();
                        }
                    }
                }
                entries
                    .iter()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.clone())
                    .unwrap_or(JsVal::Undefined)
            }
            JsVal::Array(items) => {
                if key == "length" {
                    JsVal::Number(items.len() as f64)
                } else if let Ok(idx) = key.parse::<usize>() {
                    items.get(idx).cloned().unwrap_or(JsVal::Undefined)
                } else {
                    JsVal::Undefined
                }
            }
            JsVal::String(s) => {
                if key == "length" {
                    JsVal::Number(s.encode_utf16().count() as f64)
                } else if let Ok(idx) = key.parse::<usize>() {
                    s.chars()
                        .nth(idx)
                        .map(|c| JsVal::String(c.to_string()))
                        .unwrap_or(JsVal::Undefined)
                } else {
                    JsVal::Undefined
                }
            }
            _ => JsVal::Undefined,
        }
    }

    /// Property presence check (`key in obj` / `hasOwnProperty`) for plain objects.
    pub fn has_own(&self, key: &str) -> bool {
        match self {
            JsVal::Object(entries) => entries.iter().any(|(k, _)| k == key),
            JsVal::Array(_) => key == "length" || key.parse::<usize>().is_ok(),
            _ => false,
        }
    }

    pub fn keys(&self) -> Vec<String> {
        match self {
            JsVal::Object(entries) => entries.iter().map(|(k, _)| k.clone()).collect(),
            JsVal::Array(items) => (0..items.len()).map(|i| i.to_string()).collect(),
            _ => Vec::new(),
        }
    }

    pub fn own_entries(&self) -> Vec<(String, JsVal)> {
        match self {
            JsVal::Object(entries) => entries.as_ref().clone(),
            _ => Vec::new(),
        }
    }

    pub fn js_truthy(&self) -> bool {
        match self {
            JsVal::Undefined | JsVal::Null => false,
            JsVal::Bool(b) => *b,
            JsVal::Number(n) => *n != 0.0 && !n.is_nan(),
            JsVal::String(s) => !s.is_empty(),
            JsVal::Array(_) | JsVal::Object(_) => true,
        }
    }

    /// JS `String(value)`.
    pub fn js_to_string(&self) -> String {
        js_to_string_val(self)
    }

    /// JS ToPrimitive / String with V8 TypeError propagation.
    pub fn js_to_primitive_checked(&self) -> Result<JsVal, String> {
        js_to_primitive_val(self)
    }

    /// JS `String(value)` with ToPrimitive TypeError propagation.
    pub fn js_to_string_checked(&self) -> Result<String, String> {
        js_to_string_checked(self)
    }

    /// JS `Number(value)` with ToPrimitive TypeError propagation.
    pub fn js_to_number_checked(&self) -> Result<f64, String> {
        js_to_number_checked(self)
    }

    /// `String(v || '')` with ToPrimitive TypeError propagation.
    pub fn js_or_empty_string_checked(&self) -> Result<String, String> {
        if self.js_truthy() {
            js_to_string_checked(self)
        } else {
            Ok(String::new())
        }
    }

    /// JS `Number(value)` (`ToNumber`).
    pub fn js_to_number(&self) -> f64 {
        match self {
            JsVal::Undefined => f64::NAN,
            JsVal::Null => 0.0,
            JsVal::Bool(true) => 1.0,
            JsVal::Bool(false) => 0.0,
            JsVal::Number(n) => *n,
            _ => js_number_parse_str(&js_to_string_val(self)),
        }
    }

    /// JS `trim()` on this value's string form.
    pub fn js_to_string_trimmed(&self) -> String {
        js_trim(&js_to_string_val(self)).to_string()
    }

    /// `String(v || '')` usage throughout the JS source.
    pub fn js_or_empty_string(&self) -> String {
        if self.js_truthy() {
            self.js_to_string()
        } else {
            String::new()
        }
    }

    /// `JSON.stringify(value)` rendering (used inside error message templates).
    /// Top-level `undefined` renders as `"undefined"` (matching template `${JSON.stringify(undefined)}`).
    pub fn js_json_stringify(&self) -> String {
        match json_stringify_inner(self) {
            Some(s) => s,
            None => "undefined".to_string(),
        }
    }

    /// JS strict equality `===`.
    pub fn js_strict_eq(&self, other: &JsVal) -> bool {
        match (self, other) {
            (JsVal::Undefined, JsVal::Undefined) => true,
            (JsVal::Null, JsVal::Null) => true,
            (JsVal::Bool(a), JsVal::Bool(b)) => a == b,
            (JsVal::Number(a), JsVal::Number(b)) => a == b, // NaN != NaN, +0 == -0
            (JsVal::String(a), JsVal::String(b)) => a == b,
            (JsVal::Array(a), JsVal::Array(b)) => Arc::ptr_eq(a, b),
            (JsVal::Object(a), JsVal::Object(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }
}

fn insert_ordered(entries: &mut Vec<(String, JsVal)>, key: String, value: JsVal) {
    if let Some(slot) = entries.iter_mut().find(|(k, _)| *k == key) {
        slot.1 = value;
    } else {
        entries.push((key, value));
    }
}

/// SameValueZero equality for Sets (`NaN == NaN`, `-0 == +0`) on primitives; aggregates by structure.
impl PartialEq for JsVal {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (JsVal::Undefined, JsVal::Undefined) => true,
            (JsVal::Null, JsVal::Null) => true,
            (JsVal::Bool(a), JsVal::Bool(b)) => a == b,
            (JsVal::Number(a), JsVal::Number(b)) => {
                (a.is_nan() && b.is_nan()) || a == b
            }
            (JsVal::String(a), JsVal::String(b)) => a == b,
            (JsVal::Array(a), JsVal::Array(b)) => {
                a.len() == b.len() && a.iter().zip(b.iter()).all(|(x, y)| x == y)
            }
            (JsVal::Object(a), JsVal::Object(b)) => {
                a.len() == b.len()
                    && a.iter().all(|(k, v)| {
                        b.iter().find(|(bk, _)| bk == k).is_some_and(|(_, bv)| v == bv)
                    })
            }
            _ => false,
        }
    }
}

impl Eq for JsVal {}

impl Hash for JsVal {
    fn hash<H: Hasher>(&self, state: &mut H) {
        std::mem::discriminant(self).hash(state);
        match self {
            JsVal::Undefined | JsVal::Null => {}
            JsVal::Bool(b) => b.hash(state),
            JsVal::Number(n) => {
                if n.is_nan() {
                    f64::NAN.to_bits().hash(state);
                } else if *n == 0.0 {
                    0.0f64.to_bits().hash(state);
                } else {
                    n.to_bits().hash(state);
                }
            }
            JsVal::String(s) => s.hash(state),
            JsVal::Array(items) => items.hash(state),
            JsVal::Object(entries) => {
                entries.len().hash(state);
                for (k, v) in entries.iter() {
                    k.hash(state);
                    v.hash(state);
                }
            }
        }
    }
}

impl From<&str> for JsVal {
    fn from(s: &str) -> Self {
        JsVal::String(s.to_string())
    }
}
impl From<String> for JsVal {
    fn from(s: String) -> Self {
        JsVal::String(s)
    }
}
impl From<bool> for JsVal {
    fn from(b: bool) -> Self {
        JsVal::Bool(b)
    }
}
impl From<f64> for JsVal {
    fn from(n: f64) -> Self {
        JsVal::Number(n)
    }
}
impl From<i64> for JsVal {
    fn from(n: i64) -> Self {
        JsVal::Number(n as f64)
    }
}

pub fn js_to_string_val(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        JsVal::Bool(true) => "true".to_string(),
        JsVal::Bool(false) => "false".to_string(),
        JsVal::Number(n) => js_number_to_string(*n),
        JsVal::String(s) => s.clone(),
        JsVal::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for item in items.iter() {
                match item {
                    JsVal::Null | JsVal::Undefined => parts.push(String::new()),
                    other => parts.push(js_to_string_val(other)),
                }
            }
            parts.join(",")
        }
        JsVal::Object(_) => "[object Object]".to_string(),
    }
}

pub fn number_to_fixture_json(n: f64) -> serde_json::Value {
    if n.is_nan() {
        serde_json::json!({"$jsNumber": "NaN"})
    } else if n == f64::INFINITY {
        serde_json::json!({"$jsNumber": "Infinity"})
    } else if n == f64::NEG_INFINITY {
        serde_json::json!({"$jsNumber": "-Infinity"})
    } else if n == 0.0 && n.is_sign_negative() {
        serde_json::json!({"$jsNumber": "-0"})
    } else if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 {
        serde_json::Value::Number(serde_json::Number::from(n as i64))
    } else {
        serde_json::Number::from_f64(n)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null)
    }
}

fn json_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn json_stringify_inner(v: &JsVal) -> Option<String> {
    match v {
        JsVal::Undefined => None,
        JsVal::Null => Some("null".to_string()),
        JsVal::Bool(true) => Some("true".to_string()),
        JsVal::Bool(false) => Some("false".to_string()),
        JsVal::Number(n) => {
            if n.is_finite() {
                Some(js_number_to_string(*n))
            } else {
                Some("null".to_string())
            }
        }
        JsVal::String(s) => Some(json_quote(s)),
        JsVal::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .map(|item| json_stringify_inner(item).unwrap_or_else(|| "null".to_string()))
                .collect();
            Some(format!("[{}]", parts.join(",")))
        }
        JsVal::Object(entries) => {
            let mut parts = Vec::new();
            for (k, val) in entries.iter() {
                if let Some(sv) = json_stringify_inner(val) {
                    parts.push(format!("{}:{}", json_quote(k), sv));
                }
            }
            Some(format!("{{{}}}", parts.join(",")))
        }
    }
}

/// JS `Number.isInteger(n)` for an already-numeric f64.
pub fn is_js_integer(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0
}

/// JS `Number.isInteger(v)` where `v` must actually be a number primitive (`typeof === 'number'`).
pub fn is_js_integer_value(v: &JsVal) -> bool {
    matches!(v, JsVal::Number(n) if is_js_integer(*n))
}

/// JS Abstract Equals / relational ToPrimitive (`hint: number` / `string`).
/// JSON objects have no callable own methods: an own `toString` property
/// shadows Object.prototype.toString with a non-callable value; valueOf
/// returns the object itself, so OrdinaryToPrimitive throws TypeError.
/// Arrays fall back to Array.prototype.toString/join (elements recursively
/// stringified). Plain objects without own `toString` yield "[object Object]".
pub fn js_to_primitive_val(v: &JsVal) -> Result<JsVal, String> {
    match v {
        JsVal::Undefined | JsVal::Null | JsVal::Bool(_) | JsVal::Number(_) | JsVal::String(_) => {
            Ok(v.clone())
        }
        JsVal::Array(_) => {
            let mut parts: Vec<String> = Vec::new();
            if let JsVal::Array(items) = v {
                for item in items.iter() {
                    match item {
                        JsVal::Null | JsVal::Undefined => parts.push(String::new()),
                        other => parts.push(js_to_string_checked(other)?),
                    }
                }
            }
            Ok(JsVal::String(parts.join(",")))
        }
        JsVal::Object(entries) => {
            if entries.iter().any(|(k, _)| k == "toString") {
                Err(CANNOT_CONVERT_TO_PRIMITIVE.to_string())
            } else {
                Ok(JsVal::String("[object Object]".to_string()))
            }
        }
    }
}

fn primitive_to_string(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        JsVal::Bool(true) => "true".to_string(),
        JsVal::Bool(false) => "false".to_string(),
        JsVal::Number(n) => js_number_to_string(*n),
        JsVal::String(s) => s.clone(),
        JsVal::Array(_) | JsVal::Object(_) => String::new(),
    }
}

fn primitive_to_number(v: &JsVal) -> f64 {
    match v {
        JsVal::Undefined => f64::NAN,
        JsVal::Null => 0.0,
        JsVal::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        JsVal::Number(n) => *n,
        JsVal::String(s) => js_number_parse_str(s),
        JsVal::Array(_) | JsVal::Object(_) => f64::NAN,
    }
}

/// JS `String(value)` with ToPrimitive TypeError propagation.
pub fn js_to_string_checked(v: &JsVal) -> Result<String, String> {
    match v {
        JsVal::Array(_) | JsVal::Object(_) => {
            let prim = js_to_primitive_val(v)?;
            js_to_string_checked(&prim)
        }
        other => Ok(primitive_to_string(other)),
    }
}

/// JS `Number(value)` with ToPrimitive TypeError propagation.
pub fn js_to_number_checked(v: &JsVal) -> Result<f64, String> {
    let prim = js_to_primitive_val(v)?;
    Ok(primitive_to_number(&prim))
}

/// JS relational `a <= b` with ToPrimitive semantics (checked variant).
pub fn js_lte_checked(a: &JsVal, b: &JsVal) -> Result<bool, String> {
    js_relational_checked(a, b, |ord| ord != std::cmp::Ordering::Greater)
}

/// JS relational `a < b` with ToPrimitive semantics (checked variant).
pub fn js_lt_checked(a: &JsVal, b: &JsVal) -> Result<bool, String> {
    js_relational_checked(a, b, |ord| ord == std::cmp::Ordering::Less)
}

/// JS relational `a <= b` (non-throwing wrapper: TypeError -> false).
pub fn js_lte(a: &JsVal, b: &JsVal) -> bool {
    js_lte_checked(a, b).unwrap_or(false)
}

/// JS relational `a < b` (non-throwing wrapper: TypeError -> false).
pub fn js_lt(a: &JsVal, b: &JsVal) -> bool {
    js_lt_checked(a, b).unwrap_or(false)
}

fn js_relational_checked(
    a: &JsVal,
    b: &JsVal,
    accept: impl Fn(std::cmp::Ordering) -> bool,
) -> Result<bool, String> {
    let pa = js_to_primitive_val(a)?;
    let pb = js_to_primitive_val(b)?;
    if let (JsVal::String(sa), JsVal::String(sb)) = (&pa, &pb) {
        return Ok(accept(cmp_utf16(sa, sb)));
    }
    let na = primitive_to_number(&pa);
    let nb = primitive_to_number(&pb);
    if na.is_nan() || nb.is_nan() {
        return Ok(false);
    }
    Ok(accept(
        na.partial_cmp(&nb).unwrap_or(std::cmp::Ordering::Equal),
    ))
}

fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    let ua: Vec<u16> = a.encode_utf16().collect();
    let ub: Vec<u16> = b.encode_utf16().collect();
    ua.cmp(&ub)
}

/// Priority comparator: `(a, b) => a.priority - b.priority` with V8 semantics
/// (NaN diff -> 0/Equal; `-0` -> 0).
pub fn js_priority_compare(a: &JsVal, b: &JsVal) -> std::cmp::Ordering {
    let diff = a.js_to_number() - b.js_to_number();
    if diff.is_nan() {
        std::cmp::Ordering::Equal
    } else if diff < 0.0 {
        std::cmp::Ordering::Less
    } else if diff > 0.0 {
        std::cmp::Ordering::Greater
    } else {
        std::cmp::Ordering::Equal
    }
}

impl fmt::Display for JsVal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.js_to_string())
    }
}

impl From<serde_json::Value> for JsVal {
    fn from(v: serde_json::Value) -> Self {
        JsVal::from_json_value(&v)
    }
}

impl From<&JsVal> for JsVal {
    fn from(v: &JsVal) -> Self {
        v.clone()
    }
}

// ── Deserialization preserving object insertion order (fixture protocol: the
// `$jsNumber`/`$jsUndefined` markers are fixture-only, not runtime JSON) ──────

struct JsValVisitor;

impl<'de> Visitor<'de> for JsValVisitor {
    type Value = JsVal;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }

    fn visit_bool<E>(self, v: bool) -> Result<JsVal, E> {
        Ok(JsVal::Bool(v))
    }
    fn visit_i64<E>(self, v: i64) -> Result<JsVal, E> {
        Ok(JsVal::Number(v as f64))
    }
    fn visit_u64<E>(self, v: u64) -> Result<JsVal, E> {
        Ok(JsVal::Number(v as f64))
    }
    fn visit_f64<E>(self, v: f64) -> Result<JsVal, E> {
        Ok(JsVal::Number(v))
    }
    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<JsVal, E> {
        Ok(JsVal::String(v.to_string()))
    }
    fn visit_string<E>(self, v: String) -> Result<JsVal, E> {
        Ok(JsVal::String(v))
    }
    fn visit_none<E>(self) -> Result<JsVal, E> {
        Ok(JsVal::Null)
    }
    fn visit_unit<E>(self) -> Result<JsVal, E> {
        Ok(JsVal::Null)
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<JsVal, A::Error> {
        let mut out = Vec::new();
        while let Some(item) = seq.next_element::<JsVal>()? {
            out.push(item);
        }
        Ok(JsVal::Array(Arc::new(out)))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<JsVal, A::Error> {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        while let Some((k, v)) = map.next_entry::<String, JsVal>()? {
            insert_ordered(&mut entries, k, v);
        }
        if entries.len() == 1 {
            let (k, v) = &entries[0];
            match k.as_str() {
                "$jsNumber" => {
                    return match v.as_str() {
                        Some("NaN") => Ok(JsVal::Number(f64::NAN)),
                        Some("Infinity") => Ok(JsVal::Number(f64::INFINITY)),
                        Some("-Infinity") => Ok(JsVal::Number(f64::NEG_INFINITY)),
                        Some("-0") => Ok(JsVal::Number(-0.0)),
                        _ => Err(serde::de::Error::custom("schema 错误: 非法 $jsNumber 值")),
                    };
                }
                "$jsUndefined" => {
                    if matches!(v, JsVal::Bool(true)) {
                        return Ok(JsVal::Undefined);
                    }
                    return Err(serde::de::Error::custom("schema 错误: $jsUndefined 必须为 true"));
                }
                _ => {}
            }
        }
        Ok(JsVal::Object(Arc::new(entries)))
    }
}

impl<'de> Deserialize<'de> for JsVal {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(JsValVisitor)
    }
}

/// Convenience: lookup a key in an ordered map vector.
pub fn map_get<'a>(entries: &'a [(String, JsVal)], key: &str) -> Option<&'a JsVal> {
    entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// Ordered map helper for outputs built programmatically.
#[derive(Debug, Clone, Default)]
pub struct OrderedMap(pub Vec<(String, JsVal)>);

impl OrderedMap {
    pub fn new() -> Self {
        Self(Vec::new())
    }
    pub fn insert(&mut self, key: String, value: JsVal) {
        insert_ordered(&mut self.0, key, value);
    }
    pub fn get(&self, key: &str) -> Option<&JsVal> {
        map_get(&self.0, key)
    }
    pub fn contains_key(&self, key: &str) -> bool {
        self.0.iter().any(|(k, _)| k == key)
    }
    pub fn into_js_val(self) -> JsVal {
        JsVal::Object(Arc::new(self.0))
    }
    pub fn to_js_val(&self) -> JsVal {
        JsVal::Object(Arc::new(self.0.clone()))
    }
    pub fn entries(&self) -> &[(String, JsVal)] {
        &self.0
    }
}

impl From<OrderedMap> for JsVal {
    fn from(m: OrderedMap) -> Self {
        m.into_js_val()
    }
}

/// Helper: build an ordered object and drop `undefined` values (JS object spread mimic is not used).
pub fn ordered_object(pairs: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::Object(Arc::new(
        pairs
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    ))
}

/// Lookup helper for a `HashMap<String, ...>` from a JsVal object's string keys.
pub fn js_string_map(v: &JsVal) -> HashMap<String, JsVal> {
    match v {
        JsVal::Object(entries) => entries.iter().cloned().collect(),
        _ => HashMap::new(),
    }
}
