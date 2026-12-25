//! JS value model for hand-constructed ASTs, factor tables and fixture I/O.
//!
//! Original AST fields are `String`, but external (JSON) ASTs may carry
//! non-string values (numbers, booleans, `null`/`undefined`, arrays, objects,
//! Maps, Sets). Per spec §1.4 / OPEN-3/5/7 we preserve the JS value kind rather
//! than eagerly `String()`-normalizing.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashSet};
use std::hash::{Hash, Hasher};

use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::fast::{fast_hash_str, FastBuild};
use crate::numeric::{js_number_parse, js_number_parse_str, js_number_to_string, js_trim};

/// Any JS value needed by `ConditionEvaluator` semantics.
///
/// `PartialEq`/`Eq`/`Hash` implement SameValueZero on numbers (`NaN == NaN`,
/// `-0 == 0`) and structural equality for aggregates (JS identity is not
/// representable from JSON; identity-key fixtures are `jsOnly`).
#[derive(Debug, Clone)]
pub enum JsValue {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<JsValue>),
    Object(BTreeMap<String, JsValue>),
    Map(Vec<(JsValue, JsValue)>),
    Set(Vec<JsValue>),
}

impl JsValue {
    pub fn is_nullish(&self) -> bool {
        matches!(self, JsValue::Null | JsValue::Undefined)
    }

    pub fn is_string(&self) -> bool {
        matches!(self, JsValue::String(_))
    }

    pub fn as_string(&self) -> Option<&str> {
        match self {
            JsValue::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            JsValue::Number(n) => Some(*n),
            _ => None,
        }
    }

    pub fn object() -> Self {
        JsValue::Object(BTreeMap::new())
    }

    pub fn from_pairs<I, K, V>(pairs: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<JsValue>,
    {
        let mut map = BTreeMap::new();
        for (k, v) in pairs {
            map.insert(k.into(), v.into());
        }
        JsValue::Object(map)
    }

    /// Fixture schema v1 decode (mirrors `scripts/rust-parity/strategy-fixtures-encoding.cjs`
    /// `decodeValue`). Zero DB / zero network.
    pub fn from_fixture_json(value: &serde_json::Value) -> Result<JsValue, String> {
        match value {
            serde_json::Value::Null => Ok(JsValue::Null),
            serde_json::Value::Bool(b) => Ok(JsValue::Bool(*b)),
            serde_json::Value::Number(n) => {
                let f = n
                    .as_f64()
                    .ok_or_else(|| format!("schema 错误: 无法转换为 f64 的数字 {n}"))?;
                Ok(JsValue::Number(f))
            }
            serde_json::Value::String(s) => Ok(JsValue::String(s.clone())),
            serde_json::Value::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    out.push(JsValue::from_fixture_json(item)?);
                }
                Ok(JsValue::Array(out))
            }
            serde_json::Value::Object(map) => {
                if map.len() == 1 {
                    let (k, v) = map.iter().next().unwrap();
                    match k.as_str() {
                        "$jsNumber" => {
                            return match v.as_str() {
                                Some("NaN") => Ok(JsValue::Number(f64::NAN)),
                                Some("Infinity") => Ok(JsValue::Number(f64::INFINITY)),
                                Some("-Infinity") => Ok(JsValue::Number(f64::NEG_INFINITY)),
                                Some("-0") => Ok(JsValue::Number(-0.0)),
                                _ => Err(format!(
                                    "schema 错误: 非法 $jsNumber 值 {}",
                                    serde_json::to_string(v).unwrap_or_else(|_| "<unprintable>".into())
                                )),
                            };
                        }
                        "$jsUndefined" => {
                            if v == &serde_json::Value::Bool(true) {
                                return Ok(JsValue::Undefined);
                            }
                            return Err("schema 错误: $jsUndefined 必须为 true".to_string());
                        }
                        "$jsMap" => {
                            let pairs = v
                                .as_array()
                                .ok_or_else(|| "schema 错误: $jsMap 必须是二元组数组".to_string())?;
                            let mut out = Vec::with_capacity(pairs.len());
                            for (i, pair) in pairs.iter().enumerate() {
                                let arr = pair.as_array().filter(|a| a.len() == 2).ok_or_else(|| {
                                    format!("schema 错误: $jsMap[{i}] 必须是 [key, value]")
                                })?;
                                out.push((
                                    JsValue::from_fixture_json(&arr[0])?,
                                    JsValue::from_fixture_json(&arr[1])?,
                                ));
                            }
                            return Ok(JsValue::Map(out));
                        }
                        "$jsSet" => {
                            let items = v
                                .as_array()
                                .ok_or_else(|| "schema 错误: $jsSet 必须是数组".to_string())?;
                            let mut out = Vec::with_capacity(items.len());
                            for item in items {
                                out.push(JsValue::from_fixture_json(item)?);
                            }
                            return Ok(JsValue::Set(out));
                        }
                        "$jsThrow" => {
                            return Err(
                                "schema 错误: $jsThrow 只用于期望输出，不能作为输入解码".to_string()
                            );
                        }
                        _ => {}
                    }
                }
                let mut out = BTreeMap::new();
                for (k, v) in map {
                    out.insert(k.clone(), JsValue::from_fixture_json(v)?);
                }
                Ok(JsValue::Object(out))
            }
        }
    }

    /// Fixture schema v1 encode (mirrors `encodeValue`): special numbers as
    /// `{"$jsNumber":..}`, Undefined as `{"$jsUndefined":true}`, Map/Set tags,
    /// object keys sorted (BTreeMap order).
    pub fn to_fixture_json(&self) -> serde_json::Value {
        match self {
            JsValue::Undefined => serde_json::json!({ "$jsUndefined": true }),
            JsValue::Null => serde_json::Value::Null,
            JsValue::Bool(b) => serde_json::Value::Bool(*b),
            JsValue::Number(n) => number_to_fixture_json(*n),
            JsValue::String(s) => serde_json::Value::String(s.clone()),
            JsValue::Array(items) => {
                serde_json::Value::Array(items.iter().map(|v| v.to_fixture_json()).collect())
            }
            JsValue::Object(map) => {
                let mut out = serde_json::Map::new();
                for (k, v) in map {
                    out.insert(k.clone(), v.to_fixture_json());
                }
                serde_json::Value::Object(out)
            }
            JsValue::Map(entries) => serde_json::json!({
                "$jsMap": entries
                    .iter()
                    .map(|(k, v)| serde_json::json!([k.to_fixture_json(), v.to_fixture_json()]))
                    .collect::<Vec<_>>()
            }),
            JsValue::Set(items) => serde_json::json!({
                "$jsSet": items
                    .iter()
                    .map(|v| v.to_fixture_json())
                    .collect::<Vec<_>>()
            }),
        }
    }
}

fn number_to_fixture_json(n: f64) -> serde_json::Value {
    if n.is_nan() {
        serde_json::json!({ "$jsNumber": "NaN" })
    } else if n == f64::INFINITY {
        serde_json::json!({ "$jsNumber": "Infinity" })
    } else if n == f64::NEG_INFINITY {
        serde_json::json!({ "$jsNumber": "-Infinity" })
    } else if n == 0.0 && n.is_sign_negative() {
        serde_json::json!({ "$jsNumber": "-0" })
    } else if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 {
        // Match JS JSON.stringify: integer-safe numbers print without ".0".
        serde_json::Value::Number(serde_json::Number::from(n as i64))
    } else {
        serde_json::Number::from_f64(n)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null)
    }
}

impl PartialEq for JsValue {
    fn eq(&self, other: &Self) -> bool {
        js_same_value_zero(self, other)
    }
}

impl Eq for JsValue {}

impl Hash for JsValue {
    fn hash<H: Hasher>(&self, state: &mut H) {
        hash_js_value(self, state);
    }
}

fn hash_js_value<H: Hasher>(v: &JsValue, state: &mut H) {
    match v {
        JsValue::Undefined => 0u8.hash(state),
        JsValue::Null => 1u8.hash(state),
        JsValue::Bool(b) => {
            2u8.hash(state);
            b.hash(state);
        }
        JsValue::Number(n) => {
            3u8.hash(state);
            let bits = if n.is_nan() {
                0x7ff8_0000_0000_0000u64
            } else if *n == 0.0 {
                0u64
            } else {
                n.to_bits()
            };
            bits.hash(state);
        }
        JsValue::String(s) => {
            4u8.hash(state);
            s.hash(state);
        }
        JsValue::Array(items) => {
            5u8.hash(state);
            items.len().hash(state);
            for item in items {
                hash_js_value(item, state);
            }
        }
        JsValue::Object(map) => {
            6u8.hash(state);
            map.len().hash(state);
            for (k, val) in map {
                k.hash(state);
                hash_js_value(val, state);
            }
        }
        JsValue::Map(entries) => {
            7u8.hash(state);
            entries.len().hash(state);
            for (k, val) in entries {
                hash_js_value(k, state);
                hash_js_value(val, state);
            }
        }
        JsValue::Set(items) => {
            8u8.hash(state);
            items.len().hash(state);
            for item in items {
                hash_js_value(item, state);
            }
        }
    }
}

/// SameValueZero with structural equality on aggregates (used by `Eq`/`Hash`
/// and `FactorKeySet`). Numbers: `NaN == NaN`, `-0 == 0`.
pub fn js_same_value_zero(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Undefined, JsValue::Undefined) => true,
        (JsValue::Null, JsValue::Null) => true,
        (JsValue::Bool(x), JsValue::Bool(y)) => x == y,
        (JsValue::Number(x), JsValue::Number(y)) => x == y || (x.is_nan() && y.is_nan()),
        (JsValue::String(x), JsValue::String(y)) => x == y,
        (JsValue::Array(x), JsValue::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(a, b)| js_same_value_zero(a, b))
        }
        (JsValue::Object(x), JsValue::Object(y)) => {
            x.len() == y.len()
                && x.iter().zip(y.iter()).all(|((ka, va), (kb, vb))| {
                    ka == kb && js_same_value_zero(va, vb)
                })
        }
        (JsValue::Map(x), JsValue::Map(y)) => {
            x.len() == y.len()
                && x.iter().zip(y.iter()).all(|((ka, va), (kb, vb))| {
                    js_same_value_zero(ka, kb) && js_same_value_zero(va, vb)
                })
        }
        (JsValue::Set(x), JsValue::Set(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(a, b)| js_same_value_zero(a, b))
        }
        _ => false,
    }
}

/// SameValueZero for borrowed JS values where aggregates compare by identity
/// (pointer equality). Used for `Map.get` / `Set.has` key lookups on
/// JSON-decoded data (distinct aggregate objects never match in JS).
pub fn js_same_value_zero_ref(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Undefined, JsValue::Undefined) => true,
        (JsValue::Null, JsValue::Null) => true,
        (JsValue::Bool(x), JsValue::Bool(y)) => x == y,
        (JsValue::Number(x), JsValue::Number(y)) => x == y || (x.is_nan() && y.is_nan()),
        (JsValue::String(x), JsValue::String(y)) => x == y,
        (JsValue::Array(_), JsValue::Array(_))
        | (JsValue::Object(_), JsValue::Object(_))
        | (JsValue::Map(_), JsValue::Map(_))
        | (JsValue::Set(_), JsValue::Set(_)) => std::ptr::eq(a, b),
        _ => false,
    }
}

/// JS strict equality `===` (after nullish short-circuit checks in callers).
///
/// Primitive comparison: no coercion (`false === 0` is false, `NaN === NaN`
/// false, `-0 === 0` true). Aggregates compare by reference identity (pointer
/// equality; distinct decoded objects are never identical).
pub fn js_strict_eq(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Undefined, JsValue::Undefined) => true,
        (JsValue::Null, JsValue::Null) => true,
        (JsValue::Bool(x), JsValue::Bool(y)) => x == y,
        (JsValue::Number(x), JsValue::Number(y)) => x == y,
        (JsValue::String(x), JsValue::String(y)) => x == y,
        (JsValue::Array(_), JsValue::Array(_))
        | (JsValue::Object(_), JsValue::Object(_))
        | (JsValue::Map(_), JsValue::Map(_))
        | (JsValue::Set(_), JsValue::Set(_)) => std::ptr::eq(a, b),
        _ => false,
    }
}

/// JS `ToBoolean`.
pub fn js_truthy(value: &JsValue) -> bool {
    match value {
        JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(b) => *b,
        JsValue::Number(n) => *n != 0.0 && !n.is_nan(),
        JsValue::String(s) => !s.is_empty(),
        JsValue::Array(_) | JsValue::Object(_) | JsValue::Map(_) | JsValue::Set(_) => true,
    }
}

/// JS `ToString` (also `ToPropertyKey` for non-Symbol values).
pub fn js_to_string(value: &JsValue) -> String {
    match value {
        JsValue::Undefined => "undefined".to_string(),
        JsValue::Null => "null".to_string(),
        JsValue::Bool(true) => "true".to_string(),
        JsValue::Bool(false) => "false".to_string(),
        JsValue::Number(n) => js_number_to_string(*n),
        JsValue::String(s) => s.clone(),
        JsValue::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    JsValue::Null | JsValue::Undefined => parts.push(String::new()),
                    other => parts.push(js_to_string(other)),
                }
            }
            parts.join(",")
        }
        JsValue::Object(_) => "[object Object]".to_string(),
        JsValue::Map(_) => "[object Map]".to_string(),
        JsValue::Set(_) => "[object Set]".to_string(),
    }
}

/// JS `ToNumber` (strict; used by relational comparisons and `Number()`).
pub fn js_to_number(value: &JsValue) -> f64 {
    js_number_parse(value)
}

/// JS truthiness of a `ToString` result used in `isNumericLiteral`.
pub fn js_is_numeric_literal(value: &JsValue) -> bool {
    if matches!(value, JsValue::Null | JsValue::Undefined) {
        return false;
    }
    let s = js_to_string(value);
    crate::numeric::js_numeric_literal_regex_str(js_trim(&s))
}

/// JS `ToPrimitive` (hint number) result for relational comparison.
///
/// Only primitive kinds appear; aggregates are stringified first
/// (Array -> `join(',')`, Object -> `"[object Object]"`, Map/Set -> their
/// `Object.prototype.toString` tags). Note that `ConditionEvaluator` blocks
/// relational comparisons when the *original* operand is a string; this path
/// is reached for arrays/objects/bools/numbers (spec fuzz domain fix).
#[derive(Debug, Clone)]
pub enum JsPrimitive<'a> {
    Number(f64),
    Bool(bool),
    Str(Cow<'a, str>),
    Null,
    Undefined,
}

impl JsPrimitive<'_> {
    pub fn to_number(&self) -> f64 {
        match self {
            JsPrimitive::Number(n) => *n,
            JsPrimitive::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            JsPrimitive::Str(s) => js_number_parse_str(s),
            JsPrimitive::Null => 0.0,
            JsPrimitive::Undefined => f64::NAN,
        }
    }
}

/// JS `ToPrimitive(value, hint number)` for `ConditionEvaluator` values.
#[inline]
pub fn js_to_primitive(value: &JsValue) -> JsPrimitive<'_> {
    match value {
        JsValue::Number(n) => JsPrimitive::Number(*n),
        JsValue::Bool(b) => JsPrimitive::Bool(*b),
        JsValue::String(s) => JsPrimitive::Str(Cow::Borrowed(s.as_str())),
        JsValue::Null => JsPrimitive::Null,
        JsValue::Undefined => JsPrimitive::Undefined,
        JsValue::Array(items) => {
            if items.is_empty() {
                JsPrimitive::Str(Cow::Borrowed(""))
            } else {
                JsPrimitive::Str(Cow::Owned(js_to_string(value)))
            }
        }
        JsValue::Object(_) => JsPrimitive::Str(Cow::Borrowed("[object Object]")),
        JsValue::Map(_) => JsPrimitive::Str(Cow::Borrowed("[object Map]")),
        JsValue::Set(_) => JsPrimitive::Str(Cow::Borrowed("[object Set]")),
    }
}

/// JS UTF-16 code-unit string comparison (no allocation).
#[inline]
pub fn js_utf16_cmp(a: &str, b: &str) -> Ordering {
    let mut ai = a.encode_utf16();
    let mut bi = b.encode_utf16();
    loop {
        match (ai.next(), bi.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
            }
        }
    }
}

/// JS relational comparison (`<`, `>`, `<=`, `>=`) after the caller's
/// nullish / original-string guards. Implements `ToPrimitive` + string-vs-
/// number algorithm exactly (including arrays/objects in the fuzz domain).
#[inline]
pub fn js_relational(
    left: &JsValue,
    right: &JsValue,
    op: &str,
) -> bool {
    let lp = js_to_primitive(left);
    let rp = js_to_primitive(right);
    js_relational_primitives(&lp, &rp, op)
}

/// Shared relational core over already-ToPrimitive'd values.
#[inline]
pub fn js_relational_primitives(
    lp: &JsPrimitive<'_>,
    rp: &JsPrimitive<'_>,
    op: &str,
) -> bool {
    let ord: Option<Ordering> = match (lp, rp) {
        (JsPrimitive::Str(a), JsPrimitive::Str(b)) => Some(js_utf16_cmp(a, b)),
        _ => {
            let a = lp.to_number();
            let b = rp.to_number();
            if a.is_nan() || b.is_nan() {
                None
            } else if a < b {
                Some(Ordering::Less)
            } else if a > b {
                Some(Ordering::Greater)
            } else {
                Some(Ordering::Equal)
            }
        }
    };
    match (op, ord) {
        ("<", Some(Ordering::Less)) => true,
        (">", Some(Ordering::Greater)) => true,
        ("<=", Some(Ordering::Less | Ordering::Equal)) => true,
        (">=", Some(Ordering::Greater | Ordering::Equal)) => true,
        _ => false,
    }
}

/// Fast open-addressed plain-JS-object factor table.
///
/// Semantics: string property keys, explicit own-key lookup only (no
/// `Object.prototype` chain — OPEN-7). Entries are hash-indexed once at
/// construction; lookups accept a precomputed Fx hash so compiled plans hash
/// each key once at compile time instead of per evaluation.
#[derive(Debug, Clone)]
pub struct FactorObject {
    entries: Vec<(Cow<'static, str>, JsValue)>,
    slots: Vec<FactorSlot>,
}

#[derive(Debug, Clone, Copy)]
struct FactorSlot {
    hash: u64,
    idx: u32,
}

const EMPTY_SLOT: FactorSlot = FactorSlot {
    hash: 0,
    idx: u32::MAX,
};

impl FactorObject {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
            slots: Vec::new(),
        }
    }

    pub fn from_map(map: BTreeMap<String, JsValue>) -> Self {
        let entries: Vec<(String, JsValue)> = map.into_iter().collect();
        Self::from_entries(entries)
    }

    pub fn from_entries(entries: Vec<(String, JsValue)>) -> Self {
        let converted: Vec<(Cow<'static, str>, JsValue)> =
            entries.into_iter().map(|(k, v)| (Cow::Owned(k), v)).collect();
        Self::from_cow_entries(converted)
    }

    /// Constructor for callers whose keys are already `'static` strings (e.g.
    /// the FA `FactorMap` whose keys are static `Cow::Borrowed` literals):
    /// avoids one heap allocation per key on every evaluation frame.
    pub fn from_cow_entries(entries: Vec<(Cow<'static, str>, JsValue)>) -> Self {
        let n = entries.len();
        let slots = if n == 0 {
            Vec::new()
        } else {
            let cap = (n * 2).next_power_of_two().max(4);
            let mut slots = vec![EMPTY_SLOT; cap];
            let mask = cap - 1;
            for (i, (k, _)) in entries.iter().enumerate() {
                let hash = fast_hash_str(k.as_ref());
                let mut p = (hash as usize) & mask;
                while slots[p].idx != u32::MAX {
                    p = (p + 1) & mask;
                }
                slots[p] = FactorSlot {
                    hash,
                    idx: i as u32,
                };
            }
            slots
        };
        Self { entries, slots }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Lookup with a precomputed `fast_hash_str(key)`.
    #[inline]
    pub fn get_str_prehashed(&self, key: &str, hash: u64) -> Option<&JsValue> {
        if self.slots.is_empty() {
            return None;
        }
        let mask = self.slots.len() - 1;
        let mut p = (hash as usize) & mask;
        loop {
            let slot = unsafe { *self.slots.get_unchecked(p) };
            if slot.idx == u32::MAX {
                return None;
            }
            if slot.hash == hash {
                let (k, v) = unsafe { self.entries.get_unchecked(slot.idx as usize) };
                if k.as_ref() == key {
                    return Some(v);
                }
            }
            p = (p + 1) & mask;
        }
    }

    #[inline]
    pub fn get_str(&self, key: &str) -> Option<&JsValue> {
        self.get_str_prehashed(key, fast_hash_str(key))
    }

    /// JS `ToPropertyKey` lookup for arbitrary JS key values.
    #[inline]
    pub fn get_js_key(&self, key: &JsValue) -> Option<&JsValue> {
        match key {
            JsValue::String(s) => self.get_str(s),
            other => {
                let prop = js_to_string(other);
                self.get_str(&prop)
            }
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&Cow<'static, str>, &JsValue)> {
        self.entries.iter().map(|(k, v)| (k, v))
    }

    pub fn into_map(self) -> BTreeMap<String, JsValue> {
        self.entries
            .into_iter()
            .map(|(k, v)| (k.into_owned(), v))
            .collect()
    }
}

impl Default for FactorObject {
    fn default() -> Self {
        Self::new()
    }
}

impl PartialEq for FactorObject {
    fn eq(&self, other: &Self) -> bool {
        self.entries.len() == other.entries.len()
            && self
                .entries
                .iter()
                .all(|(k, v)| other.get_str(k.as_ref()).map(|w| v == w).unwrap_or(false))
    }
}

impl From<BTreeMap<String, JsValue>> for FactorObject {
    fn from(map: BTreeMap<String, JsValue>) -> Self {
        Self::from_map(map)
    }
}

/// `factorResults` argument:
/// - `Object`: plain JS object (ToPropertyKey lookup, no prototype chain — OPEN-7)
/// - `Map`: JS `Map` (SameValueZero on original key value)
/// - `Null` / `Undefined`: property access on them throws V8 TypeError T1/T2
/// - `Other`: boxed primitive / array / etc. (property lookup implemented for
///   arrays and strings; other primitives yield `undefined`)
#[derive(Debug, Clone, PartialEq)]
pub enum FactorResults {
    Object(FactorObject),
    Map(Vec<(JsValue, JsValue)>),
    Null,
    Undefined,
    Other(JsValue),
}

impl FactorResults {
    pub fn from_js_value(value: &JsValue) -> Self {
        match value {
            JsValue::Object(map) => FactorResults::Object(FactorObject::from_map(map.clone())),
            JsValue::Map(entries) => FactorResults::Map(entries.clone()),
            JsValue::Null => FactorResults::Null,
            JsValue::Undefined => FactorResults::Undefined,
            other => FactorResults::Other(other.clone()),
        }
    }

    pub fn from_fixture_json(value: &serde_json::Value) -> Result<Self, String> {
        let decoded = JsValue::from_fixture_json(value)?;
        Ok(FactorResults::from_js_value(&decoded))
    }

    pub fn from_object_pairs<I, K, V>(pairs: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<JsValue>,
    {
        let mut entries = Vec::new();
        for (k, v) in pairs {
            entries.push((k.into(), v.into()));
        }
        FactorResults::Object(FactorObject::from_entries(entries))
    }

    pub fn empty_object() -> Self {
        FactorResults::Object(FactorObject::new())
    }

    /// 返回附带 `tokenType` 字符串上下文的因子表副本（生命周期分类器产出）。
    /// 不写回原因子表：`tokenType` 只作为点位判据的字符串条件存在。
    pub fn with_token_type(&self, token_type: &str) -> Self {
        let kv = (
            "tokenType".to_string(),
            JsValue::String(token_type.to_string()),
        );
        match self {
            FactorResults::Object(obj) => {
                let mut entries: Vec<(String, JsValue)> = obj
                    .iter()
                    .map(|(k, v)| (k.as_ref().to_string(), v.clone()))
                    .collect();
                if let Some(pos) = entries.iter().position(|(k, _)| k == "tokenType") {
                    entries[pos] = kv;
                } else {
                    entries.push(kv);
                }
                FactorResults::Object(FactorObject::from_entries(entries))
            }
            FactorResults::Map(items) => {
                let mut out = items.clone();
                out.push((JsValue::String("tokenType".to_string()), JsValue::String(token_type.to_string())));
                FactorResults::Map(out)
            }
            _ => FactorResults::Object(FactorObject::from_entries(vec![kv])),
        }
    }
}

/// JS `Set<JsValue>` used for `knownKeys` / `availableFactorIds` in the typed API.
///
/// Membership uses SameValueZero (`-0`/`0`, `NaN` equal) and preserves value
/// kinds (string `"true"` is distinct from boolean `true`). A parallel string
/// index allows allocation-free `contains_str` for compiled plan keys.
#[derive(Debug, Clone, Default)]
pub struct FactorKeySet {
    inner: HashSet<JsValue, FastBuild>,
    strings: HashSet<Box<str>, FastBuild>,
}

impl FactorKeySet {
    pub fn new() -> Self {
        Self {
            inner: HashSet::default(),
            strings: HashSet::default(),
        }
    }

    pub fn from_values<I: IntoIterator<Item = JsValue>>(values: I) -> Self {
        let mut set = Self::new();
        for v in values {
            set.insert(v);
        }
        set
    }

    pub fn from_strings<I, S>(values: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut set = Self::new();
        for s in values {
            set.insert_str(&s.into());
        }
        set
    }

    pub fn insert(&mut self, value: JsValue) {
        match &value {
            JsValue::String(s) => {
                self.strings.insert(s.as_str().into());
            }
            _ => {}
        }
        self.inner.insert(value);
    }

    pub fn insert_str(&mut self, value: &str) {
        self.strings.insert(value.into());
        self.inner.insert(JsValue::String(value.to_string()));
    }

    #[inline]
    pub fn contains(&self, value: &JsValue) -> bool {
        match value {
            JsValue::String(s) => self.strings.contains(s.as_str()),
            _ => self.inner.contains(value),
        }
    }

    #[inline]
    pub fn contains_str(&self, value: &str) -> bool {
        self.strings.contains(value)
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = &JsValue> {
        self.inner.iter()
    }
}

impl FromIterator<JsValue> for FactorKeySet {
    fn from_iter<T: IntoIterator<Item = JsValue>>(iter: T) -> Self {
        Self::from_values(iter)
    }
}

impl Serialize for JsValue {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        self.to_fixture_json().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for JsValue {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let raw = serde_json::Value::deserialize(deserializer)?;
        JsValue::from_fixture_json(&raw).map_err(serde::de::Error::custom)
    }
}

impl Serialize for FactorKeySet {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut arr: Vec<&JsValue> = self.inner.iter().collect();
        arr.sort_by_key(|v| js_to_string(v));
        let mut map = serializer.serialize_map(Some(1))?;
        map.serialize_entry("$jsSet", &arr)?;
        map.end()
    }
}

/// Convenience conversions for tests / consumers.
impl From<&str> for JsValue {
    fn from(s: &str) -> Self {
        JsValue::String(s.to_string())
    }
}

impl From<String> for JsValue {
    fn from(s: String) -> Self {
        JsValue::String(s)
    }
}

impl From<bool> for JsValue {
    fn from(b: bool) -> Self {
        JsValue::Bool(b)
    }
}

impl From<f64> for JsValue {
    fn from(n: f64) -> Self {
        JsValue::Number(n)
    }
}

impl From<i64> for JsValue {
    fn from(n: i64) -> Self {
        JsValue::Number(n as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fixture_roundtrip_special_values() {
        let input = json!({
            "nan": {"$jsNumber": "NaN"},
            "inf": {"$jsNumber": "Infinity"},
            "ninf": {"$jsNumber": "-Infinity"},
            "negzero": {"$jsNumber": "-0"},
            "undef": {"$jsUndefined": true},
            "map": {"$jsMap": [["a", 1], [true, {"$jsNumber": "NaN"}]]},
            "set": {"$jsSet": ["x", 2]},
            "arr": [1, "b", null]
        });
        let decoded = JsValue::from_fixture_json(&input).unwrap();
        let reencoded = decoded.to_fixture_json();
        assert_eq!(reencoded, input);
        assert_eq!(decoded, JsValue::from_fixture_json(&reencoded).unwrap());
    }

    #[test]
    fn fixture_decode_rejects_bad_schema() {
        assert!(JsValue::from_fixture_json(&json!({"$jsNumber": "bogus"})).is_err());
        assert!(JsValue::from_fixture_json(&json!({"$jsUndefined": false})).is_err());
        assert!(JsValue::from_fixture_json(&json!({"$jsMap": [1]})).is_err());
        assert!(JsValue::from_fixture_json(&json!({"$jsSet": 1})).is_err());
        assert!(JsValue::from_fixture_json(&json!({"$jsThrow": {"name": "Error", "message": "x"}})).is_err());
    }

    #[test]
    fn to_string_coercions() {
        assert_eq!(js_to_string(&JsValue::Null), "null");
        assert_eq!(js_to_string(&JsValue::Undefined), "undefined");
        assert_eq!(js_to_string(&JsValue::Bool(true)), "true");
        assert_eq!(js_to_string(&JsValue::Number(-0.0)), "0");
        assert_eq!(
            js_to_string(&JsValue::Array(vec![
                JsValue::Number(1.0),
                JsValue::Null,
                JsValue::String("x".into())
            ])),
            "1,,x"
        );
        assert_eq!(js_to_string(&JsValue::Array(vec![])), "");
        assert_eq!(js_to_string(&JsValue::object()), "[object Object]");
        assert_eq!(js_to_string(&JsValue::Map(vec![])), "[object Map]");
        assert_eq!(js_to_string(&JsValue::Set(vec![])), "[object Set]");
        assert_eq!(
            js_to_string(&JsValue::Array(vec![JsValue::Array(vec![
                JsValue::Number(1.0),
                JsValue::Number(2.0)
            ])])),
            "1,2"
        );
    }

    #[test]
    fn strict_eq_and_same_value_zero() {
        assert!(js_strict_eq(&JsValue::Number(-0.0), &JsValue::Number(0.0)));
        assert!(!js_strict_eq(&JsValue::Number(f64::NAN), &JsValue::Number(f64::NAN)));
        assert!(!js_strict_eq(&JsValue::Bool(false), &JsValue::Number(0.0)));
        assert!(!js_strict_eq(&JsValue::String("2".into()), &JsValue::Number(2.0)));
        assert!(js_same_value_zero(&JsValue::Number(f64::NAN), &JsValue::Number(f64::NAN)));
        assert!(js_same_value_zero(&JsValue::Number(-0.0), &JsValue::Number(0.0)));
        let arr = JsValue::Array(vec![]);
        assert!(js_strict_eq(&arr, &arr));
        // Distinct decoded objects are never identical in JS.
        assert!(!js_strict_eq(&arr, &arr.clone()));
    }

    #[test]
    fn factor_key_set_value_kinds() {
        let set = FactorKeySet::from_strings(["true", "a"]);
        assert!(set.contains_str("true"));
        assert!(!set.contains(&JsValue::Bool(true)));
        let set2 = FactorKeySet::from_values([JsValue::Bool(true)]);
        assert!(set2.contains(&JsValue::Bool(true)));
        assert!(!set2.contains_str("true"));
        let set3 = FactorKeySet::from_values([JsValue::Number(f64::NAN)]);
        assert!(set3.contains(&JsValue::Number(f64::NAN)));
        let set4 = FactorKeySet::from_values([JsValue::Number(0.0)]);
        assert!(set4.contains(&JsValue::Number(-0.0)));
    }
}
