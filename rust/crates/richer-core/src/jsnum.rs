//! `richer-core::jsnum` — authoritative ECMAScript numeric semantics
//! (Node v23.4.0 / V8 12.9.202.28).
//!
//! Implements Number→String (zmij shortest + ES notation), String→Number
//! (exact radix/BigInt rounding), parseFloat/parseInt, toFixed/toPrecision/
//! toExponential (exact decimal), Math helpers, V8-fdlibm transcendentals,
//! 32-bit bitwise helpers, comparisons/logical ops and JSON number helpers.

pub mod bigint;
pub mod bitwise;
pub mod fixture;
pub mod json;
pub mod math;
pub mod number_to_string;
pub mod parse;
pub mod string_to_number;
pub mod to_fixed;
pub mod transcendentals;
pub mod value;

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsRangeError {
    pub message: &'static str,
}
impl fmt::Display for JsRangeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message)
    }
}
impl std::error::Error for JsRangeError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsSyntaxError {
    pub message: String,
}
impl fmt::Display for JsSyntaxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for JsSyntaxError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsTypeError {
    pub message: String,
}
impl fmt::Display for JsTypeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for JsTypeError {}

/// Error for Number.prototype formatting methods: either RangeError or the
/// TypeError thrown when coercing a BigInt parameter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsNumberError {
    Range(JsRangeError),
    Type(JsTypeError),
}
impl JsNumberError {
    pub fn name(&self) -> &'static str {
        match self {
            JsNumberError::Range(_) => "RangeError",
            JsNumberError::Type(_) => "TypeError",
        }
    }
    pub fn message(&self) -> &str {
        match self {
            JsNumberError::Range(e) => e.message,
            JsNumberError::Type(e) => &e.message,
        }
    }
}
impl fmt::Display for JsNumberError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
    }
}
impl std::error::Error for JsNumberError {}
impl From<JsRangeError> for JsNumberError {
    fn from(e: JsRangeError) -> Self {
        JsNumberError::Range(e)
    }
}
impl From<JsTypeError> for JsNumberError {
    fn from(e: JsTypeError) -> Self {
        JsNumberError::Type(e)
    }
}

pub use bitwise::{imul, shr_u, to_int32, to_uint32};
pub use fixture::{bits_be, decode_value, encode_number, encode_value};
pub use json::{json_parse_number, json_parse_value, json_stringify_number};
pub use math::{abs, ceil, floor, max, min, round, trunc};
pub use number_to_string::number_to_string;
pub use parse::{parse_float, parse_float_value, parse_int, parse_int_value};
pub use string_to_number::{is_js_whitespace, string_to_number};
pub use to_fixed::{to_exponential, to_fixed, to_fixed_to_f64, to_precision};
pub use transcendentals::{exp, log, log10, log2, pow, sqrt};
pub use value::{
    array_includes, array_index_of, ge, get_property, global_is_finite_value, global_is_nan_value,
    gt, le, logical_and, logical_or, loose_equal, lt, nullish_coalesce, number_is_finite_value,
    number_is_integer_value, number_is_nan_value, object_is, same_value_zero, strict_equal,
    to_number_implicit, to_number_value, to_string_value, truthy, JsValue,
};

/// ToIntegerOrInfinity (ES 7.1.4). Uses implicit ToNumber: BigInt throws
/// `TypeError: Cannot convert a BigInt value to a number`.
pub fn to_integer_or_infinity(v: &JsValue) -> Result<f64, JsTypeError> {
    let n = to_number_implicit(v)?;
    if n.is_nan() || n == 0.0 {
        Ok(0.0)
    } else if n.is_infinite() {
        Ok(n)
    } else {
        Ok(n.trunc())
    }
}

#[derive(Debug, Clone, Copy)]
pub struct NumberConstants {
    pub max_safe_integer: f64,
    pub min_safe_integer: f64,
    pub epsilon: f64,
    pub max_value: f64,
    pub min_value: f64,
    pub positive_infinity: f64,
    pub negative_infinity: f64,
    pub nan: f64,
    pub pi: f64,
    pub e: f64,
}

pub const NUMBER_CONSTANTS: NumberConstants = NumberConstants {
    max_safe_integer: 9_007_199_254_740_991.0,
    min_safe_integer: -9_007_199_254_740_991.0,
    epsilon: f64::from_bits(0x3cb0000000000000),
    max_value: f64::from_bits(0x7fefffffffffffff),
    min_value: f64::from_bits(0x0000000000000001),
    positive_infinity: f64::INFINITY,
    negative_infinity: f64::NEG_INFINITY,
    nan: f64::NAN,
    pi: 3.141592653589793,
    e: 2.718281828459045,
};
