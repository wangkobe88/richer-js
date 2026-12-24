//! Unified JS value model + coercions / comparisons / predicates.

use std::cmp::Ordering;

use super::bigint::{cmp_biguint_f64, BigInt, BigUint};
use super::string_to_number::{is_js_whitespace, string_to_number};
use super::JsTypeError;

#[derive(Debug, Clone, PartialEq)]
pub enum JsValue {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    BigInt(String),
    Array(Vec<JsValue>),
    Object(Vec<(String, JsValue)>),
}

impl JsValue {
    pub fn tag(&self) -> u8 {
        match self {
            JsValue::Undefined => 0,
            JsValue::Null => 1,
            JsValue::Bool(_) => 2,
            JsValue::Number(_) => 3,
            JsValue::Str(_) => 4,
            JsValue::BigInt(_) => 5,
            JsValue::Array(_) => 6,
            JsValue::Object(_) => 7,
        }
    }

    pub fn is_nullish(&self) -> bool {
        matches!(self, JsValue::Undefined | JsValue::Null)
    }

    /// Strict equality with JS `null` (`=== null`).
    pub fn is_strict_null(&self) -> bool {
        matches!(self, JsValue::Null)
    }
}

fn parse_bigint(s: &str) -> Option<BigInt> {
    BigInt::from_decimal_str(s)
}

fn bigint_canonical(s: &str) -> String {
    match parse_bigint(s) {
        Some(b) => {
            if b.neg {
                format!("-{}", b.mag.to_decimal_string())
            } else {
                b.mag.to_decimal_string()
            }
        }
        None => s.to_string(),
    }
}

pub fn to_number_value(v: &JsValue) -> f64 {
    match v {
        JsValue::Undefined => f64::NAN,
        JsValue::Null => 0.0,
        JsValue::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        JsValue::Number(x) => *x,
        JsValue::Str(s) => string_to_number(s),
        JsValue::BigInt(s) => match parse_bigint(s) {
            Some(b) => b.to_number(),
            None => f64::NAN,
        },
        JsValue::Array(_) => {
            let s = to_string_value(v);
            string_to_number(&s)
        }
        JsValue::Object(_) => f64::NAN,
    }
}

/// Implicit ECMAScript `ToNumber` (used by Math.* / isFinite / isNaN / number
/// parameter coercion): a BigInt operand throws `TypeError: Cannot convert a
/// BigInt value to a number`, unlike explicit `Number(bigint)`.
pub fn to_number_implicit(v: &JsValue) -> Result<f64, JsTypeError> {
    match v {
        JsValue::BigInt(_) => Err(JsTypeError {
            message: "Cannot convert a BigInt value to a number".to_string(),
        }),
        _ => Ok(to_number_value(v)),
    }
}

pub fn to_string_value(v: &JsValue) -> String {
    match v {
        JsValue::Undefined => "undefined".to_string(),
        JsValue::Null => "null".to_string(),
        JsValue::Bool(b) => {
            if *b {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        JsValue::Number(x) => super::number_to_string::number_to_string(*x),
        JsValue::Str(s) => s.clone(),
        JsValue::BigInt(s) => bigint_canonical(s),
        JsValue::Array(items) => {
            let mut out = String::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if item.is_nullish() {
                    // null/undefined join as empty string
                } else {
                    out.push_str(&to_string_value(item));
                }
            }
            out
        }
        JsValue::Object(_) => "[object Object]".to_string(),
    }
}

pub fn truthy(v: &JsValue) -> bool {
    match v {
        JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(b) => *b,
        JsValue::Number(x) => *x != 0.0 && !x.is_nan(),
        JsValue::Str(s) => !s.is_empty(),
        JsValue::BigInt(s) => match parse_bigint(s) {
            Some(b) => !b.mag.is_zero(),
            None => true,
        },
        JsValue::Array(_) | JsValue::Object(_) => true,
    }
}

pub fn number_is_finite_value(v: &JsValue) -> bool {
    matches!(v, JsValue::Number(x) if x.is_finite())
}

pub fn global_is_finite_value(v: &JsValue) -> Result<bool, JsTypeError> {
    Ok(to_number_implicit(v)?.is_finite())
}

pub fn number_is_nan_value(v: &JsValue) -> bool {
    matches!(v, JsValue::Number(x) if x.is_nan())
}

pub fn global_is_nan_value(v: &JsValue) -> Result<bool, JsTypeError> {
    Ok(to_number_implicit(v)?.is_nan())
}

pub fn number_is_integer_value(v: &JsValue) -> bool {
    matches!(v, JsValue::Number(x) if x.is_finite() && x.fract() == 0.0)
}

fn bigint_eq(a: &BigInt, b: &BigInt) -> bool {
    a.neg == b.neg && a.mag.cmp(&b.mag) == Ordering::Equal
}

fn cmp_bigint_f64(a: &BigInt, f: f64) -> Option<Ordering> {
    use Ordering::*;
    if f.is_nan() {
        return None;
    }
    if f == f64::INFINITY {
        return Some(Less);
    }
    if f == f64::NEG_INFINITY {
        return Some(Greater);
    }
    if f == 0.0 {
        return Some(if a.mag.is_zero() {
            Equal
        } else if a.neg {
            Less
        } else {
            Greater
        });
    }
    if f > 0.0 {
        if a.neg {
            return Some(Less);
        }
        cmp_biguint_f64(&a.mag, f)
    } else {
        if !a.neg {
            return Some(Greater);
        }
        cmp_biguint_f64(&a.mag, -f).map(|o| o.reverse())
    }
}

pub fn strict_equal(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Undefined, JsValue::Undefined) => true,
        (JsValue::Null, JsValue::Null) => true,
        (JsValue::Bool(x), JsValue::Bool(y)) => x == y,
        (JsValue::Number(x), JsValue::Number(y)) => x == y,
        (JsValue::Str(x), JsValue::Str(y)) => x == y,
        (JsValue::BigInt(x), JsValue::BigInt(y)) => match (parse_bigint(x), parse_bigint(y)) {
            (Some(a), Some(b)) => bigint_eq(&a, &b),
            _ => x == y,
        },
        // Arrays/objects are reference values; distinct literals are never equal.
        (JsValue::Array(_), JsValue::Array(_)) | (JsValue::Object(_), JsValue::Object(_)) => false,
        _ => false,
    }
}

pub fn object_is(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Number(x), JsValue::Number(y)) => {
            if x.is_nan() && y.is_nan() {
                true
            } else if *x == 0.0 && *y == 0.0 {
                x.is_sign_positive() == y.is_sign_positive()
            } else {
                x == y
            }
        }
        _ => strict_equal(a, b),
    }
}

pub fn same_value_zero(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Number(x), JsValue::Number(y)) => {
            if x.is_nan() && y.is_nan() {
                true
            } else {
                x == y
            }
        }
        _ => strict_equal(a, b),
    }
}

pub fn array_includes(arr: &[JsValue], v: &JsValue) -> bool {
    arr.iter().any(|item| same_value_zero(item, v))
}

pub fn array_index_of(arr: &[JsValue], v: &JsValue) -> i64 {
    for (i, item) in arr.iter().enumerate() {
        if strict_equal(item, v) {
            return i as i64;
        }
    }
    -1
}

pub fn logical_or(a: &JsValue, b: &JsValue) -> JsValue {
    if truthy(a) {
        a.clone()
    } else {
        b.clone()
    }
}

pub fn logical_and(a: &JsValue, b: &JsValue) -> JsValue {
    if truthy(a) {
        b.clone()
    } else {
        a.clone()
    }
}

pub fn nullish_coalesce(a: &JsValue, b: &JsValue) -> JsValue {
    if a.is_nullish() {
        b.clone()
    } else {
        a.clone()
    }
}

// ── Abstract relational comparison (ES IsLessThan) ──

enum Prim {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    BigInt(BigInt),
}

enum Numeric {
    Number(f64),
    BigInt(BigInt),
}

fn to_primitive(v: &JsValue) -> Prim {
    match v {
        JsValue::Undefined => Prim::Undefined,
        JsValue::Null => Prim::Null,
        JsValue::Bool(b) => Prim::Bool(*b),
        JsValue::Number(x) => Prim::Number(*x),
        JsValue::Str(s) => Prim::Str(s.clone()),
        JsValue::BigInt(s) => Prim::BigInt(parse_bigint(s).unwrap_or_else(BigInt::zero)),
        JsValue::Array(_) | JsValue::Object(_) => Prim::Str(to_string_value(v)),
    }
}

fn prim_to_numeric(p: &Prim) -> Numeric {
    match p {
        Prim::Undefined => Numeric::Number(f64::NAN),
        Prim::Null => Numeric::Number(0.0),
        Prim::Bool(b) => Numeric::Number(if *b { 1.0 } else { 0.0 }),
        Prim::Number(x) => Numeric::Number(*x),
        Prim::Str(s) => Numeric::Number(string_to_number(s)),
        Prim::BigInt(b) => Numeric::BigInt(b.clone()),
    }
}

fn utf16_cmp(a: &str, b: &str) -> Ordering {
    let mut ia = a.encode_utf16();
    let mut ib = b.encode_utf16();
    loop {
        match (ia.next(), ib.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => match x.cmp(&y) {
                Ordering::Equal => continue,
                o => return o,
            },
        }
    }
}

fn numeric_cmp(a: &Numeric, b: &Numeric) -> Option<Ordering> {
    match (a, b) {
        (Numeric::Number(x), Numeric::Number(y)) => {
            if x.is_nan() || y.is_nan() {
                None
            } else {
                Some(x.partial_cmp(y).unwrap())
            }
        }
        (Numeric::BigInt(x), Numeric::BigInt(y)) => Some(x.mag.cmp(&y.mag).apply_sign(x.neg, y.neg)),
        (Numeric::BigInt(x), Numeric::Number(y)) => cmp_bigint_f64(x, *y),
        (Numeric::Number(x), Numeric::BigInt(y)) => cmp_bigint_f64(y, *x).map(|o| o.reverse()),
    }
}

trait CmpExt {
    fn apply_sign(self, a_neg: bool, b_neg: bool) -> Ordering;
}
impl CmpExt for Ordering {
    fn apply_sign(self, a_neg: bool, b_neg: bool) -> Ordering {
        match (a_neg, b_neg) {
            (false, false) => self,
            (true, true) => self.reverse(),
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
        }
    }
}

/// Returns `Some(true)` when `a < b`, `Some(false)` when not less (including
/// NaN), `None` for undefined (never expected after primitive coercion).
fn abstract_lt(a: &JsValue, b: &JsValue) -> Option<bool> {
    let px = to_primitive(a);
    let py = to_primitive(b);
    match (&px, &py) {
        (Prim::Str(sx), Prim::Str(sy)) => {
            return Some(utf16_cmp(sx, sy) == Ordering::Less);
        }
        // ES BigInt ↔ String relational: strings are parsed with
        // StringToBigInt; parse failure -> undefined (all relational ops false).
        (Prim::Str(sx), Prim::BigInt(by)) => {
            return string_to_bigint(sx)
                .map(|bx| bx.cmp_signed(by) == Ordering::Less);
        }
        (Prim::BigInt(bx), Prim::Str(sy)) => {
            return string_to_bigint(sy)
                .map(|by| bx.cmp_signed(&by) == Ordering::Less);
        }
        _ => {}
    }
    let nx = prim_to_numeric(&px);
    let ny = prim_to_numeric(&py);
    match numeric_cmp(&nx, &ny) {
        Some(Ordering::Less) => Some(true),
        Some(_) => Some(false),
        None => {
            // NaN comparison: relational returns undefined → false for all ops.
            None
        }
    }
}

pub fn lt(a: &JsValue, b: &JsValue) -> bool {
    abstract_lt(a, b) == Some(true)
}

pub fn gt(a: &JsValue, b: &JsValue) -> bool {
    abstract_lt(b, a) == Some(true)
}

pub fn le(a: &JsValue, b: &JsValue) -> bool {
    abstract_lt(b, a) == Some(false)
}

pub fn ge(a: &JsValue, b: &JsValue) -> bool {
    abstract_lt(a, b) == Some(false)
}

/// StringToBigInt for loose equality (`BigInt == "..."`).
fn string_to_bigint(s: &str) -> Option<BigInt> {
    let t = s.trim_matches(is_js_whitespace);
    if t.is_empty() {
        return Some(BigInt::zero());
    }
    let (neg, body) = if let Some(r) = t.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = t.strip_prefix('+') {
        (false, r)
    } else {
        (false, t)
    };
    if body.is_empty() {
        return None;
    }
    let (radix, digits, allow_sign) = if let Some(r) = body.strip_prefix("0x").or_else(|| body.strip_prefix("0X")) {
        (16, r, false)
    } else if let Some(r) = body.strip_prefix("0b").or_else(|| body.strip_prefix("0B")) {
        (2, r, false)
    } else if let Some(r) = body.strip_prefix("0o").or_else(|| body.strip_prefix("0O")) {
        (8, r, false)
    } else {
        (10, body, true)
    };
    let _ = allow_sign;
    let mag = BigUint::from_radix_digits(digits, radix)?;
    // JS BigInt("+0x10") / BigInt("-0x10") throw; prefixes are unsigned after sign.
    if radix != 10 && (t.starts_with('-') || t.starts_with('+')) {
        return None;
    }
    let neg = neg && !mag.is_zero();
    Some(BigInt { neg, mag })
}

fn primitive_from_value(v: &JsValue) -> Prim {
    to_primitive(v)
}

fn prim_loose_eq(x: &Prim, y: &Prim) -> bool {
    use Prim::*;
    match (x, y) {
        (Undefined, Undefined) | (Undefined, Null) | (Null, Undefined) | (Null, Null) => true,
        (Bool(a), Bool(b)) => a == b,
        (Number(a), Number(b)) => a == b,
        (Str(a), Str(b)) => a == b,
        (BigInt(a), BigInt(b)) => bigint_eq(a, b),
        (Number(n), Str(s)) | (Str(s), Number(n)) => *n == string_to_number(s),
        (BigInt(b), Str(s)) | (Str(s), BigInt(b)) => match string_to_bigint(s) {
            Some(sb) => bigint_eq(b, &sb),
            None => false,
        },
        (BigInt(b), Number(n)) | (Number(n), BigInt(b)) => {
            cmp_bigint_f64(b, *n) == Some(Ordering::Equal)
        }
        (Bool(b), other) | (other, Bool(b)) => {
            let n = if *b { 1.0 } else { 0.0 };
            prim_loose_eq(&Number(n), other)
        }
        (Undefined | Null, _) | (_, Undefined | Null) => false,
    }
}

fn loose_equal_vals(a: &JsValue, b: &JsValue) -> bool {
    if a.tag() == b.tag() {
        return strict_equal(a, b);
    }
    // Object/array (ToPrimitive) vs primitive.
    let a_is_obj = matches!(a, JsValue::Array(_) | JsValue::Object(_));
    let b_is_obj = matches!(b, JsValue::Array(_) | JsValue::Object(_));
    if a_is_obj && b_is_obj {
        return false;
    }
    if a_is_obj {
        return loose_equal_vals(&JsValue::Str(to_string_value(a)), b);
    }
    if b_is_obj {
        return loose_equal_vals(a, &JsValue::Str(to_string_value(b)));
    }
    prim_loose_eq(&primitive_from_value(a), &primitive_from_value(b))
}

pub fn loose_equal(a: &JsValue, b: &JsValue) -> bool {
    loose_equal_vals(a, b)
}

// ── Property read (Value adapter semantics) ──

pub fn get_property(v: &JsValue, key: &str) -> Result<JsValue, JsTypeError> {
    match v {
        JsValue::Null => Err(JsTypeError {
            message: format!("Cannot read properties of null (reading '{}')", key),
        }),
        JsValue::Undefined => Err(JsTypeError {
            message: format!("Cannot read properties of undefined (reading '{}')", key),
        }),
        JsValue::Str(s) => {
            if let Ok(idx) = key.parse::<usize>() {
                let units: Vec<u16> = s.encode_utf16().collect();
                if idx < units.len() {
                    let ch = char::from_u32(units[idx] as u32).unwrap_or('\u{FFFD}');
                    return Ok(JsValue::Str(ch.to_string()));
                }
            }
            Ok(JsValue::Undefined)
        }
        JsValue::Array(a) => {
            if key == "length" {
                return Ok(JsValue::Number(a.len() as f64));
            }
            if let Ok(idx) = key.parse::<usize>() {
                if idx < a.len() {
                    return Ok(a[idx].clone());
                }
            }
            Ok(JsValue::Undefined)
        }
        JsValue::Object(entries) => {
            for (k, val) in entries {
                if k == key {
                    return Ok(val.clone());
                }
            }
            Ok(JsValue::Undefined)
        }
        _ => Ok(JsValue::Undefined),
    }
}
