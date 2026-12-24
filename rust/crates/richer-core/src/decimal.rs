//! Decimal primitives.
//!
//! Two layers live here:
//! 1. The legacy `rust_decimal` compatibility helpers (`parse_decimal`,
//!    `decimal_to_f64`) kept for existing callers.
//! 2. The JS-`decimal.js`-faithful arbitrary precision implementation
//!    (`Decimal` + `DecimalSpec`) used by the external-market / trailing-exit
//!    line. It implements the exact semantics required by the external-market
//!    spec: constructors preserve all input digits, arithmetic rounds per step
//!    with ROUND_HALF_UP at precision 20/60, comparisons use all stored digits,
//!    `toString` follows decimal.js exponent thresholds (-7/21), `toNumber`
//!    reuses `richer_core::jsnum`'s correctly-rounded string conversion and
//!    `toFixed` uses ROUND_HALF_UP.

use std::cmp::Ordering;
use std::fmt;

use rust_decimal::Decimal as RustDecimal;
use std::str::FromStr;

use crate::error::{RicherError, RicherResult};
use crate::jsnum;

pub use rust_decimal::prelude::ToPrimitive;

pub fn parse_decimal(s: &str) -> RicherResult<RustDecimal> {
    RustDecimal::from_str(s.trim()).map_err(|e| RicherError::Parse(format!("decimal {s:?}: {e}")))
}

pub fn decimal_to_f64(d: RustDecimal) -> f64 {
    d.to_f64().unwrap_or(0.0)
}

// ─────────────────────────── decimal.js faithful Decimal ───────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rounding {
    HalfUp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DecimalSpec {
    pub precision: u32,
    pub rounding: Rounding,
    pub to_exp_neg: i32,
    pub to_exp_pos: i32,
}

pub const DECIMAL20: DecimalSpec = DecimalSpec {
    precision: 20,
    rounding: Rounding::HalfUp,
    to_exp_neg: -7,
    to_exp_pos: 21,
};

pub const DECIMAL60: DecimalSpec = DecimalSpec {
    precision: 60,
    rounding: Rounding::HalfUp,
    to_exp_neg: -7,
    to_exp_pos: 21,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecimalError {
    message: String,
}

impl DecimalError {
    pub fn invalid_argument(input: &str) -> Self {
        Self {
            message: format!("[DecimalError] Invalid argument: {input}"),
        }
    }
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for DecimalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for DecimalError {}

#[derive(Clone, Debug, PartialEq, Eq)]
enum DecKind {
    /// `neg` + non-empty coefficient `digits` (big-endian, leading and trailing
    /// digit non-zero) * 10^exp10. Zero is represented with `digits` empty and
    /// `neg` tracking negative zero (for valueOf/toNumber parity).
    Finite {
        neg: bool,
        digits: Vec<u8>,
        exp10: i64,
    },
    NaN,
    Inf { neg: bool },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decimal {
    spec: DecimalSpec,
    kind: DecKind,
}

impl Decimal {
    pub fn spec(&self) -> DecimalSpec {
        self.spec
    }

    pub fn precision(&self) -> u32 {
        self.spec.precision
    }

    pub fn zero(spec: DecimalSpec) -> Self {
        Self {
            spec,
            kind: DecKind::Finite {
                neg: false,
                digits: Vec::new(),
                exp10: 0,
            },
        }
    }

    pub fn nan(spec: DecimalSpec) -> Self {
        Self {
            spec,
            kind: DecKind::NaN,
        }
    }

    pub fn infinity(spec: DecimalSpec, neg: bool) -> Self {
        Self {
            spec,
            kind: DecKind::Inf { neg },
        }
    }

    pub fn invalid_argument(spec: DecimalSpec, input: &str) -> Self {
        // Only used to satisfy infallible constructors; callers wanting the
        // error use `from_str_with`.
        let _ = (spec, input);
        Self::nan(spec)
    }

    pub fn from_i64_with(spec: DecimalSpec, v: i64) -> Self {
        if v == 0 {
            return Self::zero(spec);
        }
        let neg = v < 0;
        let mut mag = v.unsigned_abs();
        let mut digits = Vec::new();
        while mag > 0 {
            digits.push((mag % 10) as u8);
            mag /= 10;
        }
        digits.reverse();
        let mut d = Decimal {
            spec,
            kind: DecKind::Finite {
                neg,
                digits,
                exp10: 0,
            },
        };
        d.normalize();
        d
    }

    pub fn from_f64_with(spec: DecimalSpec, x: f64) -> Self {
        if x.is_nan() {
            return Self::nan(spec);
        }
        if x.is_infinite() {
            return Self::infinity(spec, x < 0.0);
        }
        let s = jsnum::number_to_string(x);
        let mut d = match Self::from_str_with(spec, &s) {
            Ok(v) => v,
            Err(_) => return Self::nan(spec),
        };
        if x == 0.0 && x.is_sign_negative() {
            if let DecKind::Finite { neg, .. } = &mut d.kind {
                *neg = true;
            }
        }
        d
    }

    /// `new D(this)` / `new D(other)` across precision instances: digits are
    /// preserved verbatim (constructors never round to precision).
    pub fn from_decimal_with(spec: DecimalSpec, other: &Decimal) -> Self {
        let mut d = other.clone();
        d.spec = spec;
        d
    }

    pub fn from_str_with(spec: DecimalSpec, s: &str) -> Result<Self, DecimalError> {
        parse_decimal_string(spec, s)
    }

    pub fn from_str_default(s: &str) -> Result<Self, DecimalError> {
        Self::from_str_with(DECIMAL20, s)
    }

    pub fn is_zero(&self) -> bool {
        matches!(&self.kind, DecKind::Finite { digits, .. } if digits.is_empty())
    }

    pub fn is_finite(&self) -> bool {
        matches!(self.kind, DecKind::Finite { .. })
    }

    pub fn is_nan(&self) -> bool {
        matches!(self.kind, DecKind::NaN)
    }

    pub fn is_negative(&self) -> bool {
        match &self.kind {
            DecKind::Finite { neg, .. } => *neg,
            DecKind::Inf { neg } => *neg,
            DecKind::NaN => false,
        }
    }

    fn normalize(&mut self) {
        if let DecKind::Finite { digits, exp10, .. } = &mut self.kind {
            // Remove leading zeros (do not change exponent: integer value is
            // unchanged).
            if let Some(pos) = digits.iter().position(|&d| d != 0) {
                if pos > 0 {
                    digits.drain(0..pos);
                }
            } else {
                digits.clear();
                *exp10 = 0;
                return;
            }
            // Remove trailing zeros, each removed multiplies exponent by 10.
            while digits.last() == Some(&0) {
                digits.pop();
                *exp10 += 1;
            }
            if digits.is_empty() {
                *exp10 = 0;
            }
        }
    }

    fn finite_parts(&self) -> Option<(bool, &[u8], i64)> {
        match &self.kind {
            DecKind::Finite { neg, digits, exp10 } => Some((*neg, digits.as_slice(), *exp10)),
            _ => None,
        }
    }

    fn top_exp(digits: &[u8], exp10: i64) -> i64 {
        if digits.is_empty() {
            0
        } else {
            exp10 + digits.len() as i64 - 1
        }
    }

    fn round_finite(&self, neg: bool, mut digits: Vec<u8>, exp10: i64) -> Decimal {
        let p = self.spec.precision.max(1) as usize;
        if digits.is_empty() {
            return Decimal {
                spec: self.spec,
                kind: DecKind::Finite {
                    neg,
                    digits: Vec::new(),
                    exp10: 0,
                },
            };
        }
        // Trim leading zeros first (should already be normalized).
        if let Some(pos) = digits.iter().position(|&d| d != 0) {
            if pos > 0 {
                digits.drain(0..pos);
            }
        } else {
            return Decimal {
                spec: self.spec,
                kind: DecKind::Finite {
                    neg,
                    digits: Vec::new(),
                    exp10: 0,
                },
            };
        }
        let mut result_exp10 = exp10;
        if digits.len() > p {
            let drop = digits.len() - p;
            let round_digit = digits[p];
            let round_up = round_digit >= 5;
            digits.truncate(p);
            result_exp10 += drop as i64;
            if round_up {
                let mut i = digits.len();
                let mut carry = true;
                while i > 0 && carry {
                    i -= 1;
                    if digits[i] == 9 {
                        digits[i] = 0;
                    } else {
                        digits[i] += 1;
                        carry = false;
                    }
                }
                if carry {
                    digits.insert(0, 1);
                }
            }
        }
        let mut out = Decimal {
            spec: self.spec,
            kind: DecKind::Finite {
                neg,
                digits,
                exp10: result_exp10,
            },
        };
        out.normalize();
        out
    }

    pub fn plus(&self, other: &Decimal) -> Decimal {
        self.add_signed(other, false)
    }

    pub fn minus(&self, other: &Decimal) -> Decimal {
        self.add_signed(other, true)
    }

    fn add_signed(&self, other: &Decimal, subtract_other: bool) -> Decimal {
        let spec = self.spec;
        let negate_other = |n: bool| if subtract_other { !n } else { n };
        match (&self.kind, &other.kind) {
            (DecKind::NaN, _) | (_, DecKind::NaN) => Decimal::nan(spec),
            (DecKind::Inf { neg: a }, DecKind::Inf { neg: b }) => {
                let bn = negate_other(*b);
                if *a == bn {
                    Decimal::infinity(spec, *a)
                } else {
                    Decimal::nan(spec)
                }
            }
            (DecKind::Inf { neg: a }, _) => Decimal::infinity(spec, *a),
            (_, DecKind::Inf { neg: b }) => Decimal::infinity(spec, negate_other(*b)),
            (
                DecKind::Finite {
                    neg: na,
                    digits: da,
                    exp10: ea,
                },
                DecKind::Finite {
                    neg: nb,
                    digits: db,
                    exp10: eb,
                },
            ) => {
                let nb = negate_other(*nb);
                if da.is_empty() && db.is_empty() {
                    // -0 + -0 rules: keep a negative zero only if both operands
                    // contribute negative sign (JS IEEE-ish).
                    let zero_neg = *na && nb;
                    return Decimal {
                        spec,
                        kind: DecKind::Finite {
                            neg: zero_neg,
                            digits: Vec::new(),
                            exp10: 0,
                        },
                    };
                }
                if da.is_empty() {
                    // `0 ± other`: constructor copy keeps all digits; the
                    // operation itself still rounds to the instance precision.
                    return self.round_finite(nb, db.clone(), *eb);
                }
                if db.is_empty() {
                    // `self ± 0`: must still round self to instance precision
                    // (decimal.js plus/minus always finalise the result).
                    return self.round_finite(*na, da.clone(), *ea);
                }
                if *na == nb {
                    let (digits, exp10) = add_mag(da, *ea, db, *eb);
                    self.round_finite(*na, digits, exp10)
                } else {
                    match cmp_mag(da, *ea, db, *eb) {
                        Ordering::Equal => Decimal::zero(spec),
                        Ordering::Greater => {
                            let (digits, exp10) = sub_mag(da, *ea, db, *eb);
                            self.round_finite(*na, digits, exp10)
                        }
                        Ordering::Less => {
                            let (digits, exp10) = sub_mag(db, *eb, da, *ea);
                            self.round_finite(nb, digits, exp10)
                        }
                    }
                }
            }
        }
    }

    fn with_sign(&self, neg: bool) -> Decimal {
        let mut d = self.clone();
        d.spec = self.spec;
        match &mut d.kind {
            DecKind::Finite { neg: n, .. } => *n = neg,
            DecKind::Inf { neg: n } => *n = neg,
            DecKind::NaN => {}
        }
        d
    }

    pub fn times(&self, other: &Decimal) -> Decimal {
        let spec = self.spec;
        match (&self.kind, &other.kind) {
            (DecKind::NaN, _) | (_, DecKind::NaN) => Decimal::nan(spec),
            (DecKind::Inf { neg: a }, DecKind::Finite { neg: b, digits, .. }) => {
                if digits.is_empty() {
                    Decimal::nan(spec)
                } else {
                    Decimal::infinity(spec, *a != *b)
                }
            }
            (DecKind::Finite { neg: a, digits, .. }, DecKind::Inf { neg: b }) => {
                if digits.is_empty() {
                    Decimal::nan(spec)
                } else {
                    Decimal::infinity(spec, *a != *b)
                }
            }
            (DecKind::Inf { neg: a }, DecKind::Inf { neg: b }) => {
                Decimal::infinity(spec, *a != *b)
            }
            (
                DecKind::Finite {
                    neg: na,
                    digits: da,
                    exp10: ea,
                },
                DecKind::Finite {
                    neg: nb,
                    digits: db,
                    exp10: eb,
                },
            ) => {
                let neg = *na != *nb;
                if da.is_empty() || db.is_empty() {
                    return Decimal {
                        spec,
                        kind: DecKind::Finite {
                            neg,
                            digits: Vec::new(),
                            exp10: 0,
                        },
                    };
                }
                let digits = mul_digits(da, db);
                let exp10 = ea.saturating_add(*eb);
                self.round_finite(neg, digits, exp10)
            }
        }
    }

    pub fn div(&self, other: &Decimal) -> Decimal {
        let spec = self.spec;
        match (&self.kind, &other.kind) {
            (DecKind::NaN, _) | (_, DecKind::NaN) => Decimal::nan(spec),
            (DecKind::Inf { .. }, DecKind::Inf { .. }) => Decimal::nan(spec),
            (DecKind::Inf { neg: a }, DecKind::Finite { neg: b, .. }) => {
                Decimal::infinity(spec, *a != *b)
            }
            (DecKind::Finite { neg: a, .. }, DecKind::Inf { neg: b }) => Decimal {
                spec,
                kind: DecKind::Finite {
                    neg: *a != *b,
                    digits: Vec::new(),
                    exp10: 0,
                },
            },
            (
                DecKind::Finite {
                    neg: na,
                    digits: da,
                    exp10: ea,
                },
                DecKind::Finite {
                    neg: nb,
                    digits: db,
                    exp10: eb,
                },
            ) => {
                let neg = *na != *nb;
                if db.is_empty() {
                    if da.is_empty() {
                        return Decimal::nan(spec);
                    }
                    return Decimal::infinity(spec, neg);
                }
                if da.is_empty() {
                    return Decimal {
                        spec,
                        kind: DecKind::Finite {
                            neg,
                            digits: Vec::new(),
                            exp10: 0,
                        },
                    };
                }
                divide_decimal(spec, neg, da, *ea, db, *eb)
            }
        }
    }

    /// Integer power (`decimal.js` pow with an integer exponent; no fractional
    /// exponents are implemented by contract).
    pub fn pow_int(&self, exp: i64) -> Decimal {
        let spec = self.spec;
        // decimal.js: x^0 === 1 for every x (including NaN / ±0 / ±Infinity),
        // matching JS Math.pow(x, 0) in P.toPower's early return.
        if exp == 0 {
            return Decimal::from_i64_with(spec, 1);
        }
        match &self.kind {
            DecKind::NaN => Decimal::nan(spec),
            DecKind::Finite { digits, .. } if digits.is_empty() => {
                if exp > 0 {
                    let neg = match &self.kind {
                        DecKind::Finite { neg, .. } => *neg,
                        _ => false,
                    };
                    Decimal {
                        spec,
                        kind: DecKind::Finite {
                            // (-0)^even -> +0; (-0)^odd -> -0 (Math.pow rules).
                            neg: neg && exp % 2 != 0,
                            digits: Vec::new(),
                            exp10: 0,
                        },
                    }
                } else {
                    let neg = match &self.kind {
                        DecKind::Finite { neg, .. } => *neg,
                        _ => false,
                    };
                    Decimal::infinity(spec, neg && exp % 2 != 0)
                }
            }
            DecKind::Finite { neg, .. } if self.eq_i64(1) => Decimal::from_i64_with(spec, 1),
            DecKind::Finite { neg, .. } if self.eq_i64(-1) => {
                let odd = exp % 2 != 0;
                Decimal::from_i64_with(spec, if odd { -1 } else { 1 })
                    .with_sign(*neg && odd)
            }
            DecKind::Inf { neg } => {
                if exp == 0 {
                    Decimal::from_i64_with(spec, 1)
                } else if exp > 0 {
                    Decimal::infinity(spec, *neg && exp % 2 != 0)
                } else {
                    Decimal {
                        spec,
                        kind: DecKind::Finite {
                            neg: *neg && exp % 2 != 0,
                            digits: Vec::new(),
                            exp10: 0,
                        },
                    }
                }
            }
            DecKind::Finite { .. } => {
                if exp == 0 {
                    return Decimal::from_i64_with(spec, 1);
                }
                let k = if exp < 0 {
                    match exp.checked_neg() {
                        Some(v) => v as u64,
                        None => u64::MAX,
                    }
                } else {
                    exp as u64
                };
                let raw = pow_positive_raw(spec, self, k);
                if exp < 0 {
                    let one = Decimal::from_i64_with(spec, 1);
                    one.div(&raw)
                } else {
                    let (neg, digits, exp10) = match raw.finite_parts() {
                        Some((neg, digits, exp10)) => (neg, digits.to_vec(), exp10),
                        None => return raw,
                    };
                    raw.round_finite(neg, digits, exp10)
                }
            }
        }
    }

    pub fn pow(&self, exp: &Decimal) -> Decimal {
        match to_integral_i64(exp) {
            Some(e) => self.pow_int(e),
            None => {
                if exp.is_nan() || self.is_nan() {
                    Decimal::nan(self.spec)
                } else {
                    // Contract only requires integer exponents; non-integers
                    // are outside the supported surface.
                    Decimal::nan(self.spec)
                }
            }
        }
    }

    fn eq_i64(&self, v: i64) -> bool {
        matches!(exact_i64_value(self), Some(x) if x == v)
    }

    pub fn cmp(&self, other: &Decimal) -> Option<Ordering> {
        match (&self.kind, &other.kind) {
            (DecKind::NaN, _) | (_, DecKind::NaN) => None,
            (DecKind::Inf { neg: a }, DecKind::Inf { neg: b }) => {
                if a == b {
                    Some(Ordering::Equal)
                } else if *a {
                    Some(Ordering::Less)
                } else {
                    Some(Ordering::Greater)
                }
            }
            (DecKind::Inf { neg: a }, DecKind::Finite { .. }) => {
                Some(if *a { Ordering::Less } else { Ordering::Greater })
            }
            (DecKind::Finite { .. }, DecKind::Inf { neg: b }) => {
                Some(if *b { Ordering::Greater } else { Ordering::Less })
            }
            (
                DecKind::Finite {
                    neg: na,
                    digits: da,
                    exp10: ea,
                },
                DecKind::Finite {
                    neg: nb,
                    digits: db,
                    exp10: eb,
                },
            ) => {
                let sa = if da.is_empty() { 0 } else if *na { -1 } else { 1 };
                let sb = if db.is_empty() { 0 } else if *nb { -1 } else { 1 };
                if sa != sb {
                    return Some(sa.cmp(&sb));
                }
                if sa == 0 {
                    return Some(Ordering::Equal);
                }
                let mag = cmp_mag(da, *ea, db, *eb);
                Some(if sa > 0 { mag } else { mag.reverse() })
            }
        }
    }

    fn cmp_f64(&self, v: f64) -> Option<Ordering> {
        if v.is_nan() {
            return None;
        }
        let other = Decimal::from_f64_with(self.spec, v);
        // decimal.js compares with a decimal converted from the shortest
        // Number::toString representation (no rounding).
        self.cmp(&other)
    }

    pub fn eq(&self, other: &Decimal) -> bool {
        self.cmp(other) == Some(Ordering::Equal)
    }
    pub fn eq_f64(&self, v: f64) -> bool {
        self.cmp_f64(v) == Some(Ordering::Equal)
    }
    pub fn gt(&self, other: &Decimal) -> bool {
        self.cmp(other) == Some(Ordering::Greater)
    }
    pub fn gt_f64(&self, v: f64) -> bool {
        self.cmp_f64(v) == Some(Ordering::Greater)
    }
    pub fn gte(&self, other: &Decimal) -> bool {
        matches!(self.cmp(other), Some(Ordering::Greater) | Some(Ordering::Equal))
    }
    pub fn gte_f64(&self, v: f64) -> bool {
        matches!(self.cmp_f64(v), Some(Ordering::Greater) | Some(Ordering::Equal))
    }
    pub fn lt(&self, other: &Decimal) -> bool {
        self.cmp(other) == Some(Ordering::Less)
    }
    pub fn lt_f64(&self, v: f64) -> bool {
        self.cmp_f64(v) == Some(Ordering::Less)
    }
    pub fn lte(&self, other: &Decimal) -> bool {
        matches!(self.cmp(other), Some(Ordering::Less) | Some(Ordering::Equal))
    }
    pub fn lte_f64(&self, v: f64) -> bool {
        matches!(self.cmp_f64(v), Some(Ordering::Less) | Some(Ordering::Equal))
    }

    pub fn to_number(&self) -> f64 {
        jsnum::string_to_number(&self.value_of())
    }

    /// decimal.js `valueOf` (negative zero keeps its sign).
    pub fn value_of(&self) -> String {
        match &self.kind {
            DecKind::NaN => "NaN".to_string(),
            DecKind::Inf { neg } => {
                if *neg {
                    "-Infinity".to_string()
                } else {
                    "Infinity".to_string()
                }
            }
            DecKind::Finite { neg, digits, exp10 } => {
                let s = finite_to_string(digits, *exp10, self.spec, self.spec.to_exp_neg, self.spec.to_exp_pos);
                if *neg {
                    format!("-{s}")
                } else {
                    s
                }
            }
        }
    }

    pub fn to_fixed(&self, dp: i32) -> String {
        if dp < 0 {
            return self.to_string();
        }
        match &self.kind {
            DecKind::NaN => "NaN".to_string(),
            DecKind::Inf { neg } => {
                if *neg {
                    "-Infinity".to_string()
                } else {
                    "Infinity".to_string()
                }
            }
            DecKind::Finite { neg, digits, exp10 } => {
                let places = dp as usize;
                let mut out = finite_to_fixed(digits, *exp10, places, self.spec);
                // decimal.js: sign check uses the pre-rounded value (non-zero).
                if *neg && !digits.is_empty() {
                    out.insert(0, '-');
                }
                out
            }
        }
    }
}

impl fmt::Display for Decimal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.kind {
            DecKind::NaN => f.write_str("NaN"),
            DecKind::Inf { neg } => f.write_str(if *neg { "-Infinity" } else { "Infinity" }),
            DecKind::Finite { neg, digits, exp10 } => {
                let s = finite_to_string(digits, *exp10, self.spec, self.spec.to_exp_neg, self.spec.to_exp_pos);
                if *neg && !digits.is_empty() {
                    f.write_str("-")?;
                }
                f.write_str(&s)
            }
        }
    }
}

fn finite_to_string(digits: &[u8], exp10: i64, spec: DecimalSpec, to_exp_neg: i32, to_exp_pos: i32) -> String {
    let _ = spec;
    if digits.is_empty() {
        return "0".to_string();
    }
    let len = digits.len() as i64;
    let e = exp10 + len - 1;
    let digits_str: String = digits.iter().map(|d| (b'0' + d) as char).collect();
    let is_exp = e <= to_exp_neg as i64 || e >= to_exp_pos as i64;
    if is_exp {
        let mut out = String::new();
        out.push(digits_str.chars().next().unwrap_or('0'));
        if len > 1 {
            out.push('.');
            out.push_str(&digits_str[1..]);
        }
        out.push('e');
        if e < 0 {
            out.push_str(&e.to_string());
        } else {
            out.push('+');
            out.push_str(&e.to_string());
        }
        out
    } else if e < 0 {
        let zeros = (-e - 1).max(0) as usize;
        let mut out = String::with_capacity(2 + zeros + digits_str.len());
        out.push_str("0.");
        out.extend(std::iter::repeat('0').take(zeros));
        out.push_str(&digits_str);
        out
    } else if e >= len - 1 {
        let zeros = (e - (len - 1)).max(0) as usize;
        let mut out = digits_str;
        out.extend(std::iter::repeat('0').take(zeros));
        out
    } else {
        let k = (e + 1) as usize;
        format!("{}.{}", &digits_str[..k], &digits_str[k..])
    }
}

fn finite_to_fixed(digits: &[u8], exp10: i64, places: usize, spec: DecimalSpec) -> String {
    let _ = spec;
    if digits.is_empty() {
        return format_places(&[], places);
    }
    // scaled = value * 10^places = int(digits) * 10^(exp10 + places)
    let shift = exp10 + places as i64;
    if shift >= 0 {
        let mut all = digits.to_vec();
        all.extend(std::iter::repeat(0).take(shift as usize));
        return format_places(&all, places);
    }
    let drop = (-shift) as usize;
    let l = digits.len();
    let (mut kept, round_up): (Vec<u8>, bool) = if drop >= l {
        if drop == l {
            let first = digits.first().copied().unwrap_or(0);
            if first >= 5 {
                (vec![1], true)
            } else {
                (Vec::new(), false)
            }
        } else {
            (Vec::new(), false)
        }
    } else {
        let keep_len = l - drop;
        let round_digit = digits[keep_len];
        (digits[..keep_len].to_vec(), round_digit >= 5)
    };
    if round_up && !(kept.len() == 1 && kept[0] == 1 && drop >= l) {
        // Round happened via drop==l shortcut? Above already handled by
        // starting from empty -> increment would be wrong; branch guards it.
        if !kept.is_empty() {
            let mut i = kept.len();
            let mut carry = true;
            while i > 0 && carry {
                i -= 1;
                if kept[i] == 9 {
                    kept[i] = 0;
                } else {
                    kept[i] += 1;
                    carry = false;
                }
            }
            if carry {
                kept.insert(0, 1);
            }
        }
    }
    format_places(&kept, places)
}

fn format_places(int_digits: &[u8], places: usize) -> String {
    // Normalize leading zeros from kept.
    let mut digits: Vec<u8> = int_digits.to_vec();
    if let Some(pos) = digits.iter().position(|&d| d != 0) {
        if pos > 0 {
            digits.drain(0..pos);
        }
    } else {
        digits.clear();
    }
    if places == 0 {
        if digits.is_empty() {
            return "0".to_string();
        }
        return digits.iter().map(|d| (b'0' + d) as char).collect();
    }
    let s: String = digits.iter().map(|d| (b'0' + d) as char).collect();
    if digits.is_empty() {
        format!("0.{}", "0".repeat(places))
    } else if digits.len() > places {
        let cut = digits.len() - places;
        format!("{}.{}", &s[..cut], &s[cut..])
    } else {
        format!("0.{}{}", "0".repeat(places - digits.len()), s)
    }
}

fn parse_error_display(input: &str) -> &str {
    // decimal.js strips the single leading sign from the raw input before
    // building its Invalid argument message (e.g. "+-1" -> "-1", "-abc" -> "abc").
    if input.starts_with('+') || input.starts_with('-') {
        &input[1..]
    } else {
        input
    }
}

fn invalid_arg_like_js(_input: &str, display: &str) -> DecimalError {
    DecimalError::invalid_argument(display)
}

/// decimal.js accepts underscores only between two ASCII decimal digits
/// (including exponent digits; radix underscore `0x1_f` is rejected as well).
fn underscores_valid(body: &str) -> bool {
    let b = body.as_bytes();
    for (i, &c) in b.iter().enumerate() {
        if c == b'_' {
            if i == 0 || i + 1 >= b.len() {
                return false;
            }
            if !b[i - 1].is_ascii_digit() || !b[i + 1].is_ascii_digit() {
                return false;
            }
        }
    }
    true
}

fn parse_decimal_string(spec: DecimalSpec, input: &str) -> Result<Decimal, DecimalError> {
    if input == "NaN" || input == "+NaN" || input == "-NaN" {
        return Ok(Decimal::nan(spec));
    }
    if input == "Infinity" || input == "+Infinity" {
        return Ok(Decimal::infinity(spec, false));
    }
    if input == "-Infinity" {
        return Ok(Decimal::infinity(spec, true));
    }
    if input.is_empty() {
        return Err(DecimalError::invalid_argument(input));
    }
    let display = parse_error_display(input);
    let (neg, body) = if let Some(b) = input.strip_prefix('-') {
        (true, b)
    } else if let Some(b) = input.strip_prefix('+') {
        (false, b)
    } else {
        (false, input)
    };
    if !underscores_valid(body) {
        return Err(invalid_arg_like_js(input, display));
    }
    // Radix prefixes (decimal.js parseOther accepts a leading sign before radix).
    if let Some(rest) = body.strip_prefix("0x").or_else(|| body.strip_prefix("0X")) {
        return radix_to_decimal(spec, rest, 16, neg, display);
    }
    if let Some(rest) = body.strip_prefix("0b").or_else(|| body.strip_prefix("0B")) {
        return radix_to_decimal(spec, rest, 2, neg, display);
    }
    if let Some(rest) = body.strip_prefix("0o").or_else(|| body.strip_prefix("0O")) {
        return radix_to_decimal(spec, rest, 8, neg, display);
    }
    parse_decimal_grammar(spec, input, display)
}

fn radix_to_decimal(spec: DecimalSpec, rest: &str, radix: u32, neg: bool, original_display: &str) -> Result<Decimal, DecimalError> {
    let cleaned: String = rest.chars().filter(|&c| c != '_').collect();
    if cleaned.is_empty() {
        return Err(DecimalError::invalid_argument(original_display));
    }
    match jsnum::bigint::BigUint::from_radix_digits(&cleaned, radix) {
        Some(v) => match parse_decimal_grammar(spec, &v.to_decimal_string(), &v.to_decimal_string()) {
            Ok(d) => Ok(d.with_sign(neg)),
            Err(_) => Err(DecimalError::invalid_argument(original_display)),
        },
        None => Err(DecimalError::invalid_argument(original_display)),
    }
}

const DECIMAL_JS_MAX_E: i64 = 9_000_000_000_000_000;

fn parse_decimal_grammar(spec: DecimalSpec, input: &str, display: &str) -> Result<Decimal, DecimalError> {
    let cleaned: String = input.chars().filter(|&c| c != '_').collect();
    let s = cleaned.as_str();
    let bytes = s.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    let mut neg = false;
    if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
        neg = bytes[i] == b'-';
        i += 1;
    }
    let int_start = i;
    while i < n && bytes[i].is_ascii_digit() {
        i += 1;
    }
    let int_part = &s[int_start..i];
    let mut frac_part = "";
    if i < n && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < n && bytes[i].is_ascii_digit() {
            i += 1;
        }
        frac_part = &s[frac_start..i];
    }
    if int_part.is_empty() && frac_part.is_empty() {
        return Err(DecimalError::invalid_argument(display));
    }
    let mut exp: i64 = 0;
    if i < n && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        let mut exp_neg = false;
        if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
            exp_neg = bytes[i] == b'-';
            i += 1;
        }
        let exp_start = i;
        while i < n && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return Err(DecimalError::invalid_argument(display));
        }
        let exp_str = &s[exp_start..i];
        let parsed: i64 = match exp_str.parse() {
            Ok(v) => v,
            Err(_) => {
                // Outside i64: decimal.js clamps to its max/min exponent
                // boundary, yielding Infinity / 0.
                DECIMAL_JS_MAX_E + 1
            }
        };
        exp = if exp_neg { -parsed } else { parsed };
    }
    if i != n {
        return Err(DecimalError::invalid_argument(display));
    }
    let mut digits: Vec<u8> = Vec::with_capacity(int_part.len() + frac_part.len());
    for b in int_part.bytes().chain(frac_part.bytes()) {
        digits.push(b - b'0');
    }
    let mut exp10 = -((frac_part.len() as i64).saturating_sub(0)) + exp;
    // Normalize leading/trailing zeros.
    if let Some(pos) = digits.iter().position(|&d| d != 0) {
        if pos > 0 {
            digits.drain(0..pos);
        }
    } else {
        digits.clear();
        exp10 = 0;
    }
    while digits.last() == Some(&0) {
        digits.pop();
        exp10 += 1;
    }
    if digits.is_empty() {
        exp10 = 0;
        return Ok(Decimal {
            spec,
            kind: DecKind::Finite { neg, digits, exp10 },
        });
    }
    if !digits.is_empty() {
        let top = exp10.saturating_add(digits.len() as i64 - 1);
        if top > DECIMAL_JS_MAX_E {
            return Ok(Decimal::infinity(spec, neg));
        }
        if top < -DECIMAL_JS_MAX_E {
            return Ok(Decimal {
                spec,
                kind: DecKind::Finite {
                    neg,
                    digits: Vec::new(),
                    exp10: 0,
                },
            });
        }
    }
    Ok(Decimal {
        spec,
        kind: DecKind::Finite { neg, digits, exp10 },
    })
}

fn cmp_mag(a: &[u8], ea: i64, b: &[u8], eb: i64) -> Ordering {
    if a.is_empty() && b.is_empty() {
        return Ordering::Equal;
    }
    if a.is_empty() {
        return Ordering::Less;
    }
    if b.is_empty() {
        return Ordering::Greater;
    }
    let ta = Decimal::top_exp(a, ea);
    let tb = Decimal::top_exp(b, eb);
    if ta != tb {
        return ta.cmp(&tb);
    }
    let low = ea.min(eb);
    let mut pos = ta;
    while pos >= low {
        let da = digit_at(a, ea, pos);
        let db = digit_at(b, eb, pos);
        if da != db {
            return da.cmp(&db);
        }
        // Avoid pathological iterations for huge exponent gaps when the
        // remaining digits are all zero on both sides.
        if pos == low {
            break;
        }
        // Fast skip: if both operands have no digits below their lows and we
        // reached min low, loop ends.
        if pos < ta - 1_000_000 {
            break;
        }
        pos -= 1;
    }
    Ordering::Equal
}

fn digit_at(digits: &[u8], exp10: i64, pos: i64) -> u8 {
    if digits.is_empty() {
        return 0;
    }
    let top = exp10 + digits.len() as i64 - 1;
    if pos > top || pos < exp10 {
        return 0;
    }
    let idx = (top - pos) as usize;
    digits.get(idx).copied().unwrap_or(0)
}

fn align_span(ea: i64, la: usize, eb: i64, lb: usize) -> Option<(i64, i64, usize)> {
    let ta = ea + la as i64 - 1;
    let tb = eb + lb as i64 - 1;
    let high = ta.max(tb);
    let low = ea.min(eb);
    let span_i = high.checked_sub(low)?.checked_add(1)?;
    if span_i <= 0 || span_i > 2_000_000 {
        return None;
    }
    Some((high, low, span_i as usize))
}

fn add_mag(a: &[u8], ea: i64, b: &[u8], eb: i64) -> (Vec<u8>, i64) {
    if a.is_empty() {
        return (b.to_vec(), eb);
    }
    if b.is_empty() {
        return (a.to_vec(), ea);
    }
    match align_span(ea, a.len(), eb, b.len()) {
        None => {
            // Far-apart exponents: the larger operand dominates within any
            // precision used by this crate (<= 60 significant digits). Keep
            // the dominant operand unchanged.
            let ta = ea + a.len() as i64 - 1;
            let tb = eb + b.len() as i64 - 1;
            if ta >= tb {
                (a.to_vec(), ea)
            } else {
                (b.to_vec(), eb)
            }
        }
        Some((high, low, span)) => {
            let mut av = vec![0u8; span];
            let mut bv = vec![0u8; span];
            let ta = ea + a.len() as i64 - 1;
            let tb = eb + b.len() as i64 - 1;
            for i in 0..a.len() {
                let pos = ta - i as i64;
                av[(high - pos) as usize] = a[i];
            }
            for i in 0..b.len() {
                let pos = tb - i as i64;
                bv[(high - pos) as usize] = b[i];
            }
            let mut out = vec![0u8; span];
            let mut carry = 0u8;
            for i in (0..span).rev() {
                let s = av[i] + bv[i] + carry;
                out[i] = s % 10;
                carry = s / 10;
            }
            if carry > 0 {
                out.insert(0, carry);
            }
            (out, low)
        }
    }
}

fn sub_mag(a: &[u8], ea: i64, b: &[u8], eb: i64) -> (Vec<u8>, i64) {
    if b.is_empty() {
        return (a.to_vec(), ea);
    }
    match align_span(ea, a.len(), eb, b.len()) {
        None => (a.to_vec(), ea),
        Some((high, low, span)) => {
            let mut av = vec![0u8; span];
            let mut bv = vec![0u8; span];
            let ta = ea + a.len() as i64 - 1;
            let tb = eb + b.len() as i64 - 1;
            for i in 0..a.len() {
                let pos = ta - i as i64;
                av[(high - pos) as usize] = a[i];
            }
            for i in 0..b.len() {
                let pos = tb - i as i64;
                bv[(high - pos) as usize] = b[i];
            }
            let mut out = vec![0u8; span];
            let mut borrow: i8 = 0;
            for i in (0..span).rev() {
                let mut v = av[i] as i8 - bv[i] as i8 - borrow;
                if v < 0 {
                    v += 10;
                    borrow = 1;
                } else {
                    borrow = 0;
                }
                out[i] = v as u8;
            }
            (out, low)
        }
    }
}

fn mul_digits(a: &[u8], b: &[u8]) -> Vec<u8> {
    if a.is_empty() || b.is_empty() {
        return Vec::new();
    }
    let m = a.len();
    let n = b.len();
    let mut buf = vec![0u64; m + n];
    for i in (0..m).rev() {
        let mut carry = 0u64;
        for j in (0..n).rev() {
            let idx = i + j + 1;
            let sum = buf[idx] + (a[i] as u64) * (b[j] as u64) + carry;
            buf[idx] = sum % 10;
            carry = sum / 10;
        }
        let mut idx = i;
        let mut c = carry;
        while c > 0 {
            let sum = buf[idx] + c;
            buf[idx] = sum % 10;
            c = sum / 10;
            if idx == 0 {
                break;
            }
            idx -= 1;
        }
    }
    let digits: Vec<u8> = buf.into_iter().map(|v| v as u8).collect();
    strip_leading(digits)
}

fn div_step(rem: &mut Vec<u8>, divisor: &[u8]) -> u8 {
    let mut q = 0u8;
    while cmp_digits_same_scale(rem, divisor) != Ordering::Less {
        *rem = sub_same_scale(rem, divisor);
        q += 1;
        if q == 10 {
            break;
        }
    }
    q
}

/// Normalize a big-endian digit vector by removing leading zeros.
fn strip_leading(v: Vec<u8>) -> Vec<u8> {
    if let Some(pos) = v.iter().position(|&d| d != 0) {
        v[pos..].to_vec()
    } else {
        Vec::new()
    }
}

fn cmp_digits_same_scale(a: &[u8], b: &[u8]) -> Ordering {
    let a = strip_leading_ref(a);
    let b = strip_leading_ref(b);
    if a.len() != b.len() {
        return a.len().cmp(&b.len());
    }
    a.cmp(b)
}

fn strip_leading_ref(a: &[u8]) -> &[u8] {
    if let Some(pos) = a.iter().position(|&d| d != 0) {
        &a[pos..]
    } else {
        &[]
    }
}

fn sub_same_scale(a: &[u8], b: &[u8]) -> Vec<u8> {
    let n = a.len().max(b.len());
    let mut out = vec![0u8; n];
    let mut borrow: i8 = 0;
    for k in 0..n {
        let ia = a.len().checked_sub(1 + k).map(|i| a[i]).unwrap_or(0) as i8;
        let ib = b.len().checked_sub(1 + k).map(|i| b[i]).unwrap_or(0) as i8;
        let mut v = ia - ib - borrow;
        if v < 0 {
            v += 10;
            borrow = 1;
        } else {
            borrow = 0;
        }
        out[n - 1 - k] = v as u8;
    }
    strip_leading(out)
}

fn mul10_add_digit(rem: &mut Vec<u8>, digit: u8) {
    // rem = rem * 10 + digit (digit 0..9)
    let mut carry = digit;
    for i in (0..rem.len()).rev() {
        let v = rem[i] * 10 + carry;
        rem[i] = v % 10;
        carry = v / 10;
    }
    if carry > 0 {
        let mut extra = vec![0u8; 16];
        let mut idx = extra.len();
        let mut c = carry;
        while c > 0 && idx > 0 {
            idx -= 1;
            extra[idx] = c % 10;
            c /= 10;
        }
        let mut newv = extra[idx..].to_vec();
        newv.extend_from_slice(rem);
        *rem = strip_leading(newv);
    } else {
        let v = strip_leading(std::mem::take(rem));
        *rem = v;
    }
}

fn increment_digits(digits: &mut Vec<u8>) {
    let mut i = digits.len();
    let mut carry = true;
    while i > 0 && carry {
        i -= 1;
        if digits[i] == 9 {
            digits[i] = 0;
        } else {
            digits[i] += 1;
            carry = false;
        }
    }
    if carry {
        digits.insert(0, 1);
    }
}

fn finish_div_digits(neg: bool, mut digits: Vec<u8>, first_exp: i64, round_up: bool, spec: DecimalSpec) -> Decimal {
    if digits.is_empty() {
        return Decimal {
            spec,
            kind: DecKind::Finite {
                neg,
                digits: Vec::new(),
                exp10: 0,
            },
        };
    }
    let mut top = first_exp;
    if round_up {
        let before = digits.len();
        increment_digits(&mut digits);
        if digits.len() > before {
            top += 1;
        }
    }
    // Normalize trailing zeros.
    let mut exp10 = top - (digits.len() as i64 - 1);
    if let Some(pos) = digits.iter().position(|&d| d != 0) {
        if pos > 0 {
            digits.drain(0..pos);
            exp10 = top - (digits.len() as i64 - 1);
        }
    } else {
        return Decimal {
            spec,
            kind: DecKind::Finite {
                neg,
                digits: Vec::new(),
                exp10: 0,
            },
        };
    }
    while digits.last() == Some(&0) {
        digits.pop();
        exp10 += 1;
    }
    Decimal {
        spec,
        kind: DecKind::Finite { neg, digits, exp10 },
    }
}

fn divide_decimal(
    spec: DecimalSpec,
    neg: bool,
    a: &[u8],
    ea: i64,
    b: &[u8],
    eb: i64,
) -> Decimal {
    let p = spec.precision.max(1) as usize;
    let e_base = ea - eb;
    let divisor = strip_leading(b.to_vec());
    if divisor.is_empty() {
        return Decimal::nan(spec);
    }
    let mut rem: Vec<u8> = Vec::new();
    let mut int_q: Vec<u8> = Vec::with_capacity(a.len());
    for &d in a {
        mul10_add_digit(&mut rem, d);
        let q = div_step(&mut rem, &divisor);
        int_q.push(q);
    }
    // Locate first non-zero integer quotient digit.
    let first_nonzero = int_q.iter().position(|&d| d != 0);
    if let Some(k) = first_nonzero {
        let int_sig = &int_q[k..];
        let first_exp = e_base + (int_q.len() as i64 - 1 - k as i64);
        if int_sig.len() >= p {
            let mut kept = int_sig[..p].to_vec();
            let round_up = if int_sig.len() > p {
                int_sig[p] >= 5
            } else {
                // Next digit is fractional (or exact integer with remainder).
                // Round half-up iff 2*rem >= divisor.
                twice_gte(&rem, &divisor)
            };
            // If int_sig.len() == p and round_up due to remainder, kept is
            // already p digits; increment handled in finish.
            return finish_div_digits(neg, kept.split_off(0), first_exp, round_up, spec);
        }
        // Collect fractional digits to reach p significant digits.
        let mut digits: Vec<u8> = int_sig.to_vec();
        let first = first_exp;
        let mut frac_pos: i64 = -1;
        while digits.len() < p {
            mul10_add_digit(&mut rem, 0);
            let q = div_step(&mut rem, &divisor);
            digits.push(q);
            if rem.is_empty() {
                // Exact termination; trim trailing zeros later.
                break;
            }
            frac_pos -= 1;
        }
        let _ = frac_pos;
        if digits.len() < p {
            return finish_div_digits(neg, digits, first, false, spec);
        }
        // digits.len() == p; decide rounding from remainder.
        let round_up = !rem.is_empty() && twice_gte(&rem, &divisor);
        return finish_div_digits(neg, digits, first, round_up, spec);
    }
    // Integer quotient is zero: generate fractional digits, skipping leading
    // zeros until first significant digit.
    let mut digits: Vec<u8> = Vec::new();
    let mut first_exp: i64 = 0;
    let mut started = false;
    let mut pos: i64 = 0;
    loop {
        if started && digits.len() >= p {
            break;
        }
        if rem.is_empty() && started {
            break;
        }
        if rem.is_empty() && !started {
            // A is nonzero but remainder should not be zero before we found a
            // significant digit (unless exact zero, handled by caller).
            return Decimal {
                spec,
                kind: DecKind::Finite {
                    neg,
                    digits: Vec::new(),
                    exp10: 0,
                },
            };
        }
        mul10_add_digit(&mut rem, 0);
        let q = div_step(&mut rem, &divisor);
        pos -= 1;
        if !started {
            if q == 0 {
                if rem.is_empty() {
                    return Decimal {
                        spec,
                        kind: DecKind::Finite {
                            neg,
                            digits: Vec::new(),
                            exp10: 0,
                        },
                    };
                }
                continue;
            }
            started = true;
            first_exp = e_base + pos;
            digits.push(q);
            if rem.is_empty() {
                break;
            }
            continue;
        }
        digits.push(q);
        if rem.is_empty() {
            break;
        }
    }
    if !started {
        return Decimal {
            spec,
            kind: DecKind::Finite {
                neg,
                digits: Vec::new(),
                exp10: 0,
            },
        };
    }
    if digits.len() < p {
        return finish_div_digits(neg, digits, first_exp, false, spec);
    }
    let round_up = !rem.is_empty() && twice_gte(&rem, &divisor);
    finish_div_digits(neg, digits, first_exp, round_up, spec)
}

fn twice_gte(rem: &[u8], divisor: &[u8]) -> bool {
    // Compare 2*rem >= divisor.
    if rem.is_empty() {
        return false;
    }
    // Multiply rem by 2 as decimal digits.
    let mut doubled = vec![0u8; rem.len() + 1];
    let mut carry = 0u8;
    for i in (0..rem.len()).rev() {
        let v = rem[i] * 2 + carry;
        doubled[i + 1] = v % 10;
        carry = v / 10;
    }
    doubled[0] = carry;
    let doubled = strip_leading(doubled);
    cmp_digits_same_scale(&doubled, divisor) != Ordering::Less
}

fn pow_positive_raw(spec: DecimalSpec, base: &Decimal, exp: u64) -> Decimal {
    if exp == 0 {
        return Decimal::from_i64_with(spec, 1);
    }
    let (neg, base_digits, base_exp) = match base.finite_parts() {
        Some(v) => (v.0, v.1.to_vec(), v.2),
        None => return base.clone(),
    };
    if base_digits.is_empty() {
        return Decimal::zero(spec);
    }
    // decimal.js intPow: base-1e7 word arrays with truncate(..., k) where
    // k = ceil(precision / 7 + 4); fractional word alignment is anchored at the
    // top decimal exponent (e mod 7 + 1 digits in the first word). Result `r`
    // truncation sets isTruncated; if truncated and the last kept word is zero
    // the word is bumped by 1. `x` truncation does not affect isTruncated.
    let k_words = ((spec.precision as usize + 6) / 7) + 4;
    let mut result_digits: Vec<u8> = vec![1];
    let mut result_exp: i64 = 0;
    let mut b_digits = base_digits;
    let mut b_exp = base_exp;
    let mut n = exp;
    let mut is_truncated = false;
    while n > 0 {
        if n & 1 == 1 {
            result_digits = mul_digits(&result_digits, &b_digits);
            result_exp = result_exp.saturating_add(b_exp);
            normalize_digits_in_place(&mut result_digits, &mut result_exp);
            if truncate_words(&mut result_digits, &mut result_exp, k_words) {
                is_truncated = true;
            }
        }
        n >>= 1;
        if n == 0 {
            break;
        }
        b_digits = mul_digits(&b_digits, &b_digits);
        b_exp = b_exp.saturating_mul(2);
        normalize_digits_in_place(&mut b_digits, &mut b_exp);
        truncate_words(&mut b_digits, &mut b_exp, k_words);
    }
    if is_truncated {
        bump_zero_last_word(&mut result_digits);
    }
    let neg_out = neg && (exp % 2 != 0);
    Decimal {
        spec,
        kind: DecKind::Finite {
            neg: neg_out,
            digits: result_digits,
            exp10: result_exp,
        },
    }
}

/// Mirror decimal.js `times` trailing-zero removal for internal digit vectors.
fn normalize_digits_in_place(digits: &mut Vec<u8>, exp10: &mut i64) {
    if let Some(pos) = digits.iter().position(|&d| d != 0) {
        if pos > 0 {
            digits.drain(0..pos);
        }
    } else {
        digits.clear();
        *exp10 = 0;
        return;
    }
    while digits.last() == Some(&0) {
        digits.pop();
        *exp10 = exp10.saturating_add(1);
    }
}

/// Truncate a big-endian significant-digit vector to `k_words` base-1e7 words
/// preserving decimal.js top-exponent alignment. Returns whether words were
/// dropped (decimal.js `truncate` returns true whenever length > k).
fn truncate_words(digits: &mut Vec<u8>, exp10: &mut i64, k_words: usize) -> bool {
    let len = digits.len();
    if len == 0 {
        return false;
    }
    let top_exp = *exp10 + len as i64 - 1;
    let first_size = top_exp.rem_euclid(7) as usize + 1;
    if len <= first_size {
        return false;
    }
    let words = 1 + (len - first_size + 6) / 7;
    if words <= k_words {
        return false;
    }
    let keep_len = first_size + (k_words - 1) * 7;
    let drop = len - keep_len;
    digits.truncate(keep_len);
    *exp10 = exp10.saturating_add(drop as i64);
    true
}

fn bump_zero_last_word(digits: &mut Vec<u8>) {
    if digits.is_empty() {
        return;
    }
    // Last base-1e7 word covers the trailing 7 digits (first word is always
    // non-zero, so k=1 cannot satisfy the zero condition).
    let start = digits.len().saturating_sub(7);
    if digits[start..].iter().all(|&d| d == 0) {
        if let Some(last) = digits.last_mut() {
            *last = 1;
        }
    }
}

fn exact_i64_value(d: &Decimal) -> Option<i64> {
    match &d.kind {
        DecKind::Finite { neg, digits, exp10 } => {
            if digits.is_empty() {
                return Some(0);
            }
            if *exp10 < 0 {
                return None;
            }
            let mut digits = digits.clone();
            digits.extend(std::iter::repeat(0).take(*exp10 as usize));
            if digits.len() > 19 {
                return None;
            }
            let mut v: i128 = 0;
            for x in digits {
                v = v * 10 + x as i128;
            }
            if *neg {
                v = -v;
            }
            if v >= i64::MIN as i128 && v <= i64::MAX as i128 {
                Some(v as i64)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn to_integral_i64(d: &Decimal) -> Option<i64> {
    exact_i64_value(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_valid_and_invalid() {
        assert_eq!(parse_decimal("0.001").unwrap().to_string(), "0.001");
        assert!(parse_decimal("not-a-number").is_err());
    }

    #[test]
    fn f64_conversion() {
        let d = parse_decimal("100.8267").unwrap();
        assert!((decimal_to_f64(d) - 100.8267).abs() < 1e-12);
    }

    #[test]
    fn decimal_ctor_preserves_all_digits() {
        let d = Decimal::from_str_with(DECIMAL20, "0.123456789012345678901234567890").unwrap();
        assert_eq!(d.to_string(), "0.12345678901234567890123456789");
        let d60 = Decimal::from_str_with(DECIMAL60, "0.123456789012345678901234567890").unwrap();
        let d20 = Decimal::from_decimal_with(DECIMAL20, &d60);
        assert_eq!(d20.to_string(), "0.12345678901234567890123456789");
        let d52 = Decimal::from_str_with(DECIMAL20, "1000000000000000000000000000000000000000000000000001").unwrap();
        assert_eq!(d52.to_string(), "1.000000000000000000000000000000000000000000000000001e+51");
        let d61 = Decimal::from_str_with(DECIMAL20, "1000000000000000000000000000000000000000000000000000000000001").unwrap();
        assert_eq!(d61.to_string(), "1.000000000000000000000000000000000000000000000000000000000001e+60");
    }

    #[test]
    fn decimal_number_input_via_js_number_to_string() {
        assert_eq!(Decimal::from_f64_with(DECIMAL20, 0.1).to_string(), "0.1");
        assert_eq!(Decimal::from_f64_with(DECIMAL20, 0.001).to_string(), "0.001");
        assert_eq!(Decimal::from_f64_with(DECIMAL20, 1e-7).to_string(), "1e-7");
        assert_eq!(Decimal::from_f64_with(DECIMAL20, 1e21).to_string(), "1e+21");
        let d = Decimal::from_str_with(DECIMAL20, "25.1").unwrap();
        assert!(d.eq_f64(25.1));
        assert_eq!(Decimal::from_f64_with(DECIMAL20, -0.0).to_string(), "0");
        assert_eq!(Decimal::from_f64_with(DECIMAL20, -0.0).value_of(), "-0");
        assert!(Decimal::from_f64_with(DECIMAL20, f64::NAN).is_nan());
        assert!(!Decimal::from_f64_with(DECIMAL20, f64::INFINITY).is_finite());
    }

    #[test]
    fn decimal_rounding_half_up_20_60_per_step() {
        let a = Decimal::from_str_with(DECIMAL20, "0.33333333333333333333").unwrap();
        let b = Decimal::from_str_with(DECIMAL20, "0.25").unwrap();
        let denom = Decimal::from_str_with(DECIMAL20, "0.33333333333333333333").unwrap();
        let c = a.minus(&b).div(&denom).times(&Decimal::from_str_with(DECIMAL20, "100").unwrap());
        assert_eq!(c.to_string(), "24.999999999999999999");
        assert!(!c.gte_f64(25.0));
        assert_eq!(c.to_number(), 25.0);
        assert_eq!(Decimal::from_str_with(DECIMAL20, "24.999999999999999999").unwrap().gte_f64(25.0), false);
        // 60 digit tie chain
        let a60 = Decimal::from_str_with(DECIMAL60, "0.33333333333333333333").unwrap();
        let c60 = a60
            .minus(&Decimal::from_str_with(DECIMAL60, "0.25").unwrap())
            .div(&Decimal::from_str_with(DECIMAL60, "0.33333333333333333333").unwrap())
            .times(&Decimal::from_str_with(DECIMAL60, "100").unwrap());
        assert_eq!(
            c60.to_string(),
            "24.9999999999999999992499999999999999999924999999999999999999"
        );
        assert!(!c60.gte_f64(25.0));
        let t = Decimal::from_str_with(DECIMAL20, "99999999999999999999").unwrap();
        assert_eq!(t.times(&t).to_string(), "9.9999999999999999998e+39");
    }

    #[test]
    fn decimal_to_string_exp_boundaries() {
        for (s, expected) in [
            ("1e-7", "1e-7"),
            ("1e-6", "0.000001"),
            ("1e21", "1e+21"),
            ("1e20", "100000000000000000000"),
            ("1e-400", "1e-400"),
            ("100.5000", "100.5"),
            ("-0", "0"),
        ] {
            assert_eq!(Decimal::from_str_with(DECIMAL20, s).unwrap().to_string(), expected);
        }
    }

    #[test]
    fn decimal_to_number_correct_rounding() {
        assert_eq!(Decimal::from_str_with(DECIMAL20, "33.333333333333333333").unwrap().to_number(), 33.333333333333336);
        assert_eq!(Decimal::from_str_with(DECIMAL20, "8.333333333333333333").unwrap().to_number(), 8.333333333333334);
        assert_eq!(Decimal::from_str_with(DECIMAL20, "1e-400").unwrap().to_number(), 0.0);
        assert_eq!(Decimal::from_str_with(DECIMAL20, "24.999999999999999999").unwrap().to_number(), 25.0);
    }

    #[test]
    fn decimal_to_fixed_half_up() {
        assert_eq!(Decimal::from_str_with(DECIMAL20, "1.005").unwrap().to_fixed(2), "1.01");
        assert_eq!(Decimal::from_str_with(DECIMAL20, "2.5").unwrap().to_fixed(0), "3");
        assert_eq!(Decimal::from_str_with(DECIMAL20, "1.005").unwrap().to_fixed(18), "1.005000000000000000");
        assert_eq!(Decimal::from_str_with(DECIMAL20, "-2.5").unwrap().to_fixed(0), "-3");
        assert_eq!(Decimal::from_str_with(DECIMAL20, "-0.0001").unwrap().to_fixed(2), "-0.00");
        assert_eq!(Decimal::from_str_with(DECIMAL20, "-0.005").unwrap().to_fixed(2), "-0.01");
        assert_eq!(Decimal::from_str_with(DECIMAL20, "1e-400").unwrap().to_fixed(18), "0.000000000000000000");
    }

    #[test]
    fn decimal_pow_integer_and_60bit_sqrt() {
        assert_eq!(Decimal::from_i64_with(DECIMAL20, 10).pow_int(-12).to_string(), "1e-12");
        assert_eq!(Decimal::from_i64_with(DECIMAL20, 10).pow_int(-36).to_string(), "1e-36");
        assert_eq!(Decimal::from_i64_with(DECIMAL20, 2).pow_int(192).to_string(), "6.2771017353866807638e+57");
        assert_eq!(
            Decimal::from_i64_with(DECIMAL60, 2).pow_int(192).to_string(),
            "6.277101735386680763835789423207666416102355444464034512896e+57"
        );
        let d48 = Decimal::from_str_with(DECIMAL60, "123456789012345678901234567890123456789012345678").unwrap();
        assert_eq!(
            d48.pow_int(2).to_string(),
            "1.52415787532388367504953515625666819450083828731534827034278e+94"
        );
        assert_eq!(Decimal::from_i64_with(DECIMAL20, 10).pow_int(0).to_string(), "1");
        assert_eq!(Decimal::from_i64_with(DECIMAL20, 10).pow_int(-1).to_string(), "0.1");
        assert_eq!(Decimal::from_i64_with(DECIMAL20, 2).pow_int(3).to_string(), "8");
    }

    #[test]
    fn decimal_compare_full_digits_and_number_threshold() {
        assert!(!Decimal::from_str_with(DECIMAL20, "24.999999999999999999").unwrap().gte_f64(25.0));
        assert!(Decimal::from_str_with(DECIMAL20, "25.000000000000000000").unwrap().gte_f64(25.0));
        assert!(Decimal::from_str_with(DECIMAL20, "25.0").unwrap().eq_f64(25.0));
        assert!(Decimal::from_str_with(DECIMAL20, "25.1").unwrap().eq_f64(25.1));
        assert!(!Decimal::from_str_with(DECIMAL20, "25.1").unwrap().gt_f64(25.1));
    }

    #[test]
    fn decimal_invalid_ctor_errors() {
        assert_eq!(
            Decimal::from_str_with(DECIMAL20, "").unwrap_err().to_string(),
            "[DecimalError] Invalid argument: "
        );
        assert_eq!(
            Decimal::from_str_with(DECIMAL20, "abc").unwrap_err().to_string(),
            "[DecimalError] Invalid argument: abc"
        );
    }

    #[test]
    fn decimal_nan_infinity_isfinite_false() {
        let nan = Decimal::from_str_with(DECIMAL20, "NaN").unwrap();
        assert!(!nan.is_finite());
        assert!(!nan.is_zero());
        assert!(!nan.is_nan() == false);
        let inf = Decimal::from_str_with(DECIMAL20, "Infinity").unwrap();
        assert!(!inf.is_finite());
        let neg_inf = Decimal::from_str_with(DECIMAL20, "-Infinity").unwrap();
        assert!(!neg_inf.is_finite());
        let neg_zero = Decimal::from_str_with(DECIMAL20, "-0").unwrap();
        assert!(neg_zero.is_zero());
        assert_eq!(neg_zero.to_string(), "0");
    }


    #[test]
    fn decimal_tie_249999999999999999() {
        let raw = Decimal::from_str_with(DECIMAL20, "0.33333333333333333333")
            .unwrap()
            .minus(&Decimal::from_str_with(DECIMAL20, "0.25").unwrap())
            .div(&Decimal::from_str_with(DECIMAL20, "0.33333333333333333333").unwrap())
            .times(&Decimal::from_i64_with(DECIMAL20, 100));
        assert_eq!(raw.to_string(), "24.999999999999999999");
        assert!(!raw.gte_f64(25.0));
        assert_eq!(raw.to_number(), 25.0);
        let literal = Decimal::from_str_with(DECIMAL20, "24.999999999999999999").unwrap();
        assert!(!literal.gte_f64(25.0));
        assert_eq!(literal.to_string(), literal.value_of());
    }

    // Deterministic JS decimal.js oracle vectors (fixed-seed generator run in
    // Node with decimal.js precision 20/60, ROUND_HALF_UP, toExpNeg=-7,
    // toExpPos=21). Covers plus/minus/times/div/pow/cmp, toFixed, number ctor,
    // toString boundaries and pow(192)/48-digit pow(2) per spec §8.4.4.
    const DECIMAL_FUZZ_VECTORS_JSON: &str = r#"[{"prec":20,"a":"0.123456789012345678901234567890","b":"0","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0","op":"minus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0","b":"0.123456789012345678901234567890","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0","b":"0.123456789012345678901234567890","op":"minus","res":"-0.1234567890123456789","vof":"-0.1234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"-0","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"-0","op":"minus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"-0","b":"0.123456789012345678901234567890","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"-0","b":"0.123456789012345678901234567890","op":"minus","res":"-0.1234567890123456789","vof":"-0.1234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"0","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"0","op":"minus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"minus","res":"-0.1234567890123456789","vof":"-0.1234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"-0","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"-0","op":"minus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"-0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"-0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"minus","res":"-0.1234567890123456789","vof":"-0.1234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":20,"a":"100000000000000000001","b":"0","op":"plus","res":"100000000000000000000","vof":"100000000000000000000","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"100000000000000000001","b":"0","op":"minus","res":"100000000000000000000","vof":"100000000000000000000","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"0","b":"100000000000000000001","op":"plus","res":"100000000000000000000","vof":"100000000000000000000","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"0","b":"100000000000000000001","op":"minus","res":"-100000000000000000000","vof":"-100000000000000000000","num":-100000000000000000000,"isfinite":true},{"prec":20,"a":"100000000000000000001","b":"-0","op":"plus","res":"100000000000000000000","vof":"100000000000000000000","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"100000000000000000001","b":"-0","op":"minus","res":"100000000000000000000","vof":"100000000000000000000","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"-0","b":"100000000000000000001","op":"plus","res":"100000000000000000000","vof":"100000000000000000000","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"-0","b":"100000000000000000001","op":"minus","res":"-100000000000000000000","vof":"-100000000000000000000","num":-100000000000000000000,"isfinite":true},{"prec":20,"a":"99999999999999999999","b":"0","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"99999999999999999999","b":"0","op":"minus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"0","b":"99999999999999999999","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"0","b":"99999999999999999999","op":"minus","res":"-99999999999999999999","vof":"-99999999999999999999","num":-100000000000000000000,"isfinite":true},{"prec":20,"a":"99999999999999999999","b":"-0","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"99999999999999999999","b":"-0","op":"minus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"-0","b":"99999999999999999999","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":20,"a":"-0","b":"99999999999999999999","op":"minus","res":"-99999999999999999999","vof":"-99999999999999999999","num":-100000000000000000000,"isfinite":true},{"prec":20,"a":"1e+51","b":"0","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"1e+51","b":"0","op":"minus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"0","b":"1e+51","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"0","b":"1e+51","op":"minus","res":"-1e+51","vof":"-1e+51","num":-1e+51,"isfinite":true},{"prec":20,"a":"1e+51","b":"-0","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"1e+51","b":"-0","op":"minus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"-0","b":"1e+51","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"-0","b":"1e+51","op":"minus","res":"-1e+51","vof":"-1e+51","num":-1e+51,"isfinite":true},{"prec":20,"a":"1e-30","b":"0","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":20,"a":"1e-30","b":"0","op":"minus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":20,"a":"0","b":"1e-30","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":20,"a":"0","b":"1e-30","op":"minus","res":"-1e-30","vof":"-1e-30","num":-1e-30,"isfinite":true},{"prec":20,"a":"1e-30","b":"-0","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":20,"a":"1e-30","b":"-0","op":"minus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":20,"a":"-0","b":"1e-30","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":20,"a":"-0","b":"1e-30","op":"minus","res":"-1e-30","vof":"-1e-30","num":-1e-30,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000001","b":"0","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000001","b":"0","op":"minus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"0","b":"1000000000000000000000000000000000000000000000000001","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"0","b":"1000000000000000000000000000000000000000000000000001","op":"minus","res":"-1e+51","vof":"-1e+51","num":-1e+51,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000001","b":"-0","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000001","b":"-0","op":"minus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"-0","b":"1000000000000000000000000000000000000000000000000001","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":20,"a":"-0","b":"1000000000000000000000000000000000000000000000000001","op":"minus","res":"-1e+51","vof":"-1e+51","num":-1e+51,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"0","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"0","op":"minus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":20,"a":"0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":20,"a":"0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"minus","res":"-1e+60","vof":"-1e+60","num":-1e+60,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"-0","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":20,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"-0","op":"minus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":20,"a":"-0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":20,"a":"-0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"minus","res":"-1e+60","vof":"-1e+60","num":-1e+60,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"plus","res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"minus","res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"0","b":"123456789012345678901234567890","op":"plus","res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"0","b":"123456789012345678901234567890","op":"minus","res":"-1.234567890123456789e+29","vof":"-1.234567890123456789e+29","num":-1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"-0","op":"plus","res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"-0","op":"minus","res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"-0","b":"123456789012345678901234567890","op":"plus","res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"-0","b":"123456789012345678901234567890","op":"minus","res":"-1.234567890123456789e+29","vof":"-1.234567890123456789e+29","num":-1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"plus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"-0","op":"plus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"-0","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"plus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"minus","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"-0","op":"plus","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"-0","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0","op":"plus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0","op":"minus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0","b":"0.123456789012345678901234567890","op":"plus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0","b":"0.123456789012345678901234567890","op":"minus","res":"-0.12345678901234567890123456789","vof":"-0.12345678901234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"-0","op":"plus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"-0","op":"minus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"-0","b":"0.123456789012345678901234567890","op":"plus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"-0","b":"0.123456789012345678901234567890","op":"minus","res":"-0.12345678901234567890123456789","vof":"-0.12345678901234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"0","op":"plus","res":"0.12345678901234567890123456789012345678901234567890123456789","vof":"0.12345678901234567890123456789012345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"0","op":"minus","res":"0.12345678901234567890123456789012345678901234567890123456789","vof":"0.12345678901234567890123456789012345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"plus","res":"0.12345678901234567890123456789012345678901234567890123456789","vof":"0.12345678901234567890123456789012345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"minus","res":"-0.12345678901234567890123456789012345678901234567890123456789","vof":"-0.12345678901234567890123456789012345678901234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"-0","op":"plus","res":"0.12345678901234567890123456789012345678901234567890123456789","vof":"0.12345678901234567890123456789012345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","b":"-0","op":"minus","res":"0.12345678901234567890123456789012345678901234567890123456789","vof":"0.12345678901234567890123456789012345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"-0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"plus","res":"0.12345678901234567890123456789012345678901234567890123456789","vof":"0.12345678901234567890123456789012345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"-0","b":"0.12345678901234567890123456789012345678901234567890123456789012345","op":"minus","res":"-0.12345678901234567890123456789012345678901234567890123456789","vof":"-0.12345678901234567890123456789012345678901234567890123456789","num":-0.12345678901234568,"isfinite":true},{"prec":60,"a":"100000000000000000001","b":"0","op":"plus","res":"100000000000000000001","vof":"100000000000000000001","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"100000000000000000001","b":"0","op":"minus","res":"100000000000000000001","vof":"100000000000000000001","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"0","b":"100000000000000000001","op":"plus","res":"100000000000000000001","vof":"100000000000000000001","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"0","b":"100000000000000000001","op":"minus","res":"-100000000000000000001","vof":"-100000000000000000001","num":-100000000000000000000,"isfinite":true},{"prec":60,"a":"100000000000000000001","b":"-0","op":"plus","res":"100000000000000000001","vof":"100000000000000000001","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"100000000000000000001","b":"-0","op":"minus","res":"100000000000000000001","vof":"100000000000000000001","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"-0","b":"100000000000000000001","op":"plus","res":"100000000000000000001","vof":"100000000000000000001","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"-0","b":"100000000000000000001","op":"minus","res":"-100000000000000000001","vof":"-100000000000000000001","num":-100000000000000000000,"isfinite":true},{"prec":60,"a":"99999999999999999999","b":"0","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"99999999999999999999","b":"0","op":"minus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"0","b":"99999999999999999999","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"0","b":"99999999999999999999","op":"minus","res":"-99999999999999999999","vof":"-99999999999999999999","num":-100000000000000000000,"isfinite":true},{"prec":60,"a":"99999999999999999999","b":"-0","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"99999999999999999999","b":"-0","op":"minus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"-0","b":"99999999999999999999","op":"plus","res":"99999999999999999999","vof":"99999999999999999999","num":100000000000000000000,"isfinite":true},{"prec":60,"a":"-0","b":"99999999999999999999","op":"minus","res":"-99999999999999999999","vof":"-99999999999999999999","num":-100000000000000000000,"isfinite":true},{"prec":60,"a":"1e+51","b":"0","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"1e+51","b":"0","op":"minus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"0","b":"1e+51","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"0","b":"1e+51","op":"minus","res":"-1e+51","vof":"-1e+51","num":-1e+51,"isfinite":true},{"prec":60,"a":"1e+51","b":"-0","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"1e+51","b":"-0","op":"minus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"-0","b":"1e+51","op":"plus","res":"1e+51","vof":"1e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"-0","b":"1e+51","op":"minus","res":"-1e+51","vof":"-1e+51","num":-1e+51,"isfinite":true},{"prec":60,"a":"1e-30","b":"0","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":60,"a":"1e-30","b":"0","op":"minus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":60,"a":"0","b":"1e-30","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":60,"a":"0","b":"1e-30","op":"minus","res":"-1e-30","vof":"-1e-30","num":-1e-30,"isfinite":true},{"prec":60,"a":"1e-30","b":"-0","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":60,"a":"1e-30","b":"-0","op":"minus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":60,"a":"-0","b":"1e-30","op":"plus","res":"1e-30","vof":"1e-30","num":1e-30,"isfinite":true},{"prec":60,"a":"-0","b":"1e-30","op":"minus","res":"-1e-30","vof":"-1e-30","num":-1e-30,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000001","b":"0","op":"plus","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000001","b":"0","op":"minus","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"0","b":"1000000000000000000000000000000000000000000000000001","op":"plus","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"0","b":"1000000000000000000000000000000000000000000000000001","op":"minus","res":"-1.000000000000000000000000000000000000000000000000001e+51","vof":"-1.000000000000000000000000000000000000000000000000001e+51","num":-1e+51,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000001","b":"-0","op":"plus","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000001","b":"-0","op":"minus","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"-0","b":"1000000000000000000000000000000000000000000000000001","op":"plus","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51","num":1e+51,"isfinite":true},{"prec":60,"a":"-0","b":"1000000000000000000000000000000000000000000000000001","op":"minus","res":"-1.000000000000000000000000000000000000000000000000001e+51","vof":"-1.000000000000000000000000000000000000000000000000001e+51","num":-1e+51,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"0","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"0","op":"minus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":60,"a":"0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":60,"a":"0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"minus","res":"-1e+60","vof":"-1e+60","num":-1e+60,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"-0","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":60,"a":"1000000000000000000000000000000000000000000000000000000000001","b":"-0","op":"minus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":60,"a":"-0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"plus","res":"1e+60","vof":"1e+60","num":1e+60,"isfinite":true},{"prec":60,"a":"-0","b":"1000000000000000000000000000000000000000000000000000000000001","op":"minus","res":"-1e+60","vof":"-1e+60","num":-1e+60,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"plus","res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"minus","res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"0","b":"123456789012345678901234567890","op":"plus","res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"0","b":"123456789012345678901234567890","op":"minus","res":"-1.2345678901234567890123456789e+29","vof":"-1.2345678901234567890123456789e+29","num":-1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"-0","op":"plus","res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"-0","op":"minus","res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"-0","b":"123456789012345678901234567890","op":"plus","res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"-0","b":"123456789012345678901234567890","op":"minus","res":"-1.2345678901234567890123456789e+29","vof":"-1.2345678901234567890123456789e+29","num":-1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"plus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"-0","op":"plus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"-0","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"plus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"minus","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"-0","op":"plus","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"-0","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0","op":"minus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0","op":"times","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0","op":"plus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0","op":"minus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0","op":"times","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"-0","op":"plus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"-0","op":"minus","res":"0.1234567890123456789","vof":"0.1234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"-0","op":"times","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"-0","op":"plus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"-0","op":"minus","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789","num":0.12345678901234568,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"-0","op":"times","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.25","op":"plus","res":"0.3734567890123456789","vof":"0.3734567890123456789","num":0.3734567890123457,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.25","op":"minus","res":"-0.1265432109876543211","vof":"-0.1265432109876543211","num":-0.1265432109876543,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.25","op":"times","res":"0.030864197253086419725","vof":"0.030864197253086419725","num":0.03086419725308642,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.25","op":"div","res":"0.4938271560493827156","vof":"0.4938271560493827156","num":0.4938271560493827,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.25","op":"plus","res":"0.37345678901234567890123456789","vof":"0.37345678901234567890123456789","num":0.3734567890123457,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.25","op":"minus","res":"-0.12654321098765432109876543211","vof":"-0.12654321098765432109876543211","num":-0.1265432109876543,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.25","op":"times","res":"0.0308641972530864197253086419725","vof":"0.0308641972530864197253086419725","num":0.03086419725308642,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.25","op":"div","res":"0.49382715604938271560493827156","vof":"0.49382715604938271560493827156","num":0.4938271560493827,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"plus","res":"0.2469135780246913578","vof":"0.2469135780246913578","num":0.24691357802469135,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"times","res":"0.01524157875323883675","vof":"0.01524157875323883675","num":0.015241578753238836,"isfinite":true},{"prec":20,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"div","res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"plus","res":"0.24691357802469135780246913578","vof":"0.24691357802469135780246913578","num":0.24691357802469135,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"minus","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"times","res":"0.0152415787532388367504953515625361987875019051998750190521","vof":"0.0152415787532388367504953515625361987875019051998750190521","num":0.015241578753238836,"isfinite":true},{"prec":60,"a":"0.123456789012345678901234567890","b":"0.123456789012345678901234567890","op":"div","res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"plus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"minus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"times","res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"plus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"minus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"times","res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"-0","op":"plus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"-0","op":"minus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"-0","op":"times","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"-0","op":"plus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"-0","op":"minus","res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"-0","op":"times","res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.25","op":"plus","res":"0.58333333333333333333","vof":"0.58333333333333333333","num":0.5833333333333334,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.25","op":"minus","res":"0.08333333333333333333","vof":"0.08333333333333333333","num":0.08333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.25","op":"times","res":"0.083333333333333333333","vof":"0.083333333333333333333","num":0.08333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.25","op":"div","res":"1.3333333333333333333","vof":"1.3333333333333333333","num":1.3333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.25","op":"plus","res":"0.58333333333333333333","vof":"0.58333333333333333333","num":0.5833333333333334,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.25","op":"minus","res":"0.08333333333333333333","vof":"0.08333333333333333333","num":0.08333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.25","op":"times","res":"0.0833333333333333333325","vof":"0.0833333333333333333325","num":0.08333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.25","op":"div","res":"1.33333333333333333332","vof":"1.33333333333333333332","num":1.3333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"plus","res":"0.45679012234567901223","vof":"0.45679012234567901223","num":0.456790122345679,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"minus","res":"0.20987654432098765443","vof":"0.20987654432098765443","num":0.20987654432098765,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"times","res":"0.0411522630041152263","vof":"0.0411522630041152263","num":0.041152263004115223,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"div","res":"2.7000000243000002211","vof":"2.7000000243000002211","num":2.7000000243000004,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"plus","res":"0.45679012234567901223123456789","vof":"0.45679012234567901223123456789","num":0.456790122345679,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"minus","res":"0.20987654432098765442876543211","vof":"0.20987654432098765442876543211","num":0.20987654432098765,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"times","res":"0.0411522630041152262999999999999588477369958847737","vof":"0.0411522630041152262999999999999588477369958847737","num":0.041152263004115223,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0.123456789012345678901234567890","op":"div","res":"2.70000002430000022110300201204271830958846661725501921702068","vof":"2.70000002430000022110300201204271830958846661725501921702068","num":2.7000000243000004,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":-5,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":20,"a":"-0","b":"0","op":"pow","exp":-2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-0","b":"0","op":"pow","exp":-1,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":20,"a":"-0","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":1,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":3,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":4,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":12,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":32,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":64,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":100,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":192,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-0","b":"0","op":"pow","exp":256,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":-5,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"0","b":"0","op":"pow","exp":-2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"0","b":"0","op":"pow","exp":-1,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"0","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":1,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":3,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":4,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":12,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":32,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":64,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":100,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":192,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"0","b":"0","op":"pow","exp":256,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":-5,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":-2,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":-1,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":1,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":2,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":3,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":4,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":12,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":32,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":64,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":100,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":192,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"NaN","b":"0","op":"pow","exp":256,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":-5,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":-2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":-1,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":1,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":3,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":4,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":12,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":32,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":64,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":100,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":192,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"Infinity","b":"0","op":"pow","exp":256,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":-5,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":-2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":-1,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":1,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":3,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":4,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":12,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":32,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":64,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":100,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":192,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"-Infinity","b":"0","op":"pow","exp":256,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":20,"a":"1","b":"0","op":"pow","exp":-5,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":-2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":-1,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":1,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":3,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":4,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":12,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":32,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":64,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":100,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":192,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1","b":"0","op":"pow","exp":256,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":-5,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":-2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":-1,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":1,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":3,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":4,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":12,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":32,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":64,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":100,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":192,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-1","b":"0","op":"pow","exp":256,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":-5,"res":"0.03125","vof":"0.03125","num":0.03125,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":-2,"res":"0.25","vof":"0.25","num":0.25,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":-1,"res":"0.5","vof":"0.5","num":0.5,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":1,"res":"2","vof":"2","num":2,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":2,"res":"4","vof":"4","num":4,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":3,"res":"8","vof":"8","num":8,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":4,"res":"16","vof":"16","num":16,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":12,"res":"4096","vof":"4096","num":4096,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":32,"res":"4294967296","vof":"4294967296","num":4294967296,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":64,"res":"18446744073709551616","vof":"18446744073709551616","num":18446744073709552000,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":100,"res":"1.2676506002282294015e+30","vof":"1.2676506002282294015e+30","num":1.2676506002282294e+30,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":192,"res":"6.2771017353866807638e+57","vof":"6.2771017353866807638e+57","num":6.277101735386681e+57,"isfinite":true},{"prec":20,"a":"2","b":"0","op":"pow","exp":256,"res":"1.1579208923731619542e+77","vof":"1.1579208923731619542e+77","num":1.157920892373162e+77,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":-5,"res":"-0.03125","vof":"-0.03125","num":-0.03125,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":-2,"res":"0.25","vof":"0.25","num":0.25,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":-1,"res":"-0.5","vof":"-0.5","num":-0.5,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":1,"res":"-2","vof":"-2","num":-2,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":2,"res":"4","vof":"4","num":4,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":3,"res":"-8","vof":"-8","num":-8,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":4,"res":"16","vof":"16","num":16,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":12,"res":"4096","vof":"4096","num":4096,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":32,"res":"4294967296","vof":"4294967296","num":4294967296,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":64,"res":"18446744073709551616","vof":"18446744073709551616","num":18446744073709552000,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":100,"res":"1.2676506002282294015e+30","vof":"1.2676506002282294015e+30","num":1.2676506002282294e+30,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":192,"res":"6.2771017353866807638e+57","vof":"6.2771017353866807638e+57","num":6.277101735386681e+57,"isfinite":true},{"prec":20,"a":"-2","b":"0","op":"pow","exp":256,"res":"1.1579208923731619542e+77","vof":"1.1579208923731619542e+77","num":1.157920892373162e+77,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":-5,"res":"0.00001","vof":"0.00001","num":0.00001,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":-2,"res":"0.01","vof":"0.01","num":0.01,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":-1,"res":"0.1","vof":"0.1","num":0.1,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":1,"res":"10","vof":"10","num":10,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":2,"res":"100","vof":"100","num":100,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":3,"res":"1000","vof":"1000","num":1000,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":4,"res":"10000","vof":"10000","num":10000,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":12,"res":"1000000000000","vof":"1000000000000","num":1000000000000,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":32,"res":"1e+32","vof":"1e+32","num":1e+32,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":64,"res":"1e+64","vof":"1e+64","num":1e+64,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":100,"res":"1e+100","vof":"1e+100","num":1e+100,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":192,"res":"1e+192","vof":"1e+192","num":1e+192,"isfinite":true},{"prec":20,"a":"10","b":"0","op":"pow","exp":256,"res":"1e+256","vof":"1e+256","num":1e+256,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":-5,"res":"100000","vof":"100000","num":100000,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":-2,"res":"100","vof":"100","num":100,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":-1,"res":"10","vof":"10","num":10,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":1,"res":"0.1","vof":"0.1","num":0.1,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":2,"res":"0.01","vof":"0.01","num":0.01,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":3,"res":"0.001","vof":"0.001","num":0.001,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":4,"res":"0.0001","vof":"0.0001","num":0.0001,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":12,"res":"1e-12","vof":"1e-12","num":1e-12,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":32,"res":"1e-32","vof":"1e-32","num":1e-32,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":64,"res":"1e-64","vof":"1e-64","num":1e-64,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":100,"res":"1e-100","vof":"1e-100","num":1e-100,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":192,"res":"1e-192","vof":"1e-192","num":1e-192,"isfinite":true},{"prec":20,"a":"0.1","b":"0","op":"pow","exp":256,"res":"1e-256","vof":"1e-256","num":1e-256,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":-5,"res":"-32","vof":"-32","num":-32,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":-2,"res":"4","vof":"4","num":4,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":-1,"res":"-2","vof":"-2","num":-2,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":1,"res":"-0.5","vof":"-0.5","num":-0.5,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":2,"res":"0.25","vof":"0.25","num":0.25,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":3,"res":"-0.125","vof":"-0.125","num":-0.125,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":4,"res":"0.0625","vof":"0.0625","num":0.0625,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":12,"res":"0.000244140625","vof":"0.000244140625","num":0.000244140625,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":32,"res":"2.3283064365386962891e-10","vof":"2.3283064365386962891e-10","num":2.3283064365386963e-10,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":64,"res":"5.42101086242752217e-20","vof":"5.42101086242752217e-20","num":5.421010862427522e-20,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":100,"res":"7.8886090522101180541e-31","vof":"7.8886090522101180541e-31","num":7.888609052210118e-31,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":192,"res":"1.593091911132452277e-58","vof":"1.593091911132452277e-58","num":1.5930919111324523e-58,"isfinite":true},{"prec":20,"a":"-0.5","b":"0","op":"pow","exp":256,"res":"8.6361685550944446254e-78","vof":"8.6361685550944446254e-78","num":8.636168555094445e-78,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-6,"res":"729.00000000000000004","vof":"729.00000000000000004","num":729,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-3,"res":"27.000000000000000001","vof":"27.000000000000000001","num":27,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-2,"res":"9.0000000000000000002","vof":"9.0000000000000000002","num":9,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-1,"res":"3","vof":"3","num":3,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":1,"res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":2,"res":"0.11111111111111111111","vof":"0.11111111111111111111","num":0.1111111111111111,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":3,"res":"0.037037037037037037036","vof":"0.037037037037037037036","num":0.037037037037037035,"isfinite":true},{"prec":20,"a":"0.33333333333333333333","b":"0","op":"pow","exp":6,"res":"0.0013717421124828532235","vof":"0.0013717421124828532235","num":0.0013717421124828531,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-6,"res":"2.8242955173219545191e-175","vof":"2.8242955173219545191e-175","num":2.8242955173219544e-175,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-3,"res":"5.3144101434890725972e-88","vof":"5.3144101434890725972e-88","num":5.314410143489072e-88,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-2,"res":"6.5610001180980016061e-59","vof":"6.5610001180980016061e-59","num":6.561000118098002e-59,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-1,"res":"8.1000000729000006634e-30","vof":"8.1000000729000006634e-30","num":8.1000000729e-30,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":1,"res":"1.234567890123456789e+29","vof":"1.234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":2,"res":"1.524157875323883675e+58","vof":"1.524157875323883675e+58","num":1.5241578753238838e+58,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":3,"res":"1.8816763723536577725e+87","vof":"1.8816763723536577725e+87","num":1.8816763723536578e+87,"isfinite":true},{"prec":20,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":6,"res":"3.5407059702740213329e+174","vof":"3.5407059702740213329e+174","num":3.5407059702740214e+174,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":-5,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":60,"a":"-0","b":"0","op":"pow","exp":-2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-0","b":"0","op":"pow","exp":-1,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":60,"a":"-0","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":1,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":3,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":4,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":12,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":32,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":64,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":100,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":192,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-0","b":"0","op":"pow","exp":256,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":-5,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"0","b":"0","op":"pow","exp":-2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"0","b":"0","op":"pow","exp":-1,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"0","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":1,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":3,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":4,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":12,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":32,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":64,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":100,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":192,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"0","b":"0","op":"pow","exp":256,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":-5,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":-2,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":-1,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":1,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":2,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":3,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":4,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":12,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":32,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":64,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":100,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":192,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"NaN","b":"0","op":"pow","exp":256,"res":"NaN","vof":"NaN","num":"NaN","isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":-5,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":-2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":-1,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":1,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":3,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":4,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":12,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":32,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":64,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":100,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":192,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"Infinity","b":"0","op":"pow","exp":256,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":-5,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":-2,"res":"0","vof":"0","num":0,"isfinite":true},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":-1,"res":"0","vof":"-0","num":0,"isfinite":true},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":1,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":2,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":3,"res":"-Infinity","vof":"-Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":4,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":12,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":32,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":64,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":100,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":192,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"-Infinity","b":"0","op":"pow","exp":256,"res":"Infinity","vof":"Infinity","num":null,"isfinite":false},{"prec":60,"a":"1","b":"0","op":"pow","exp":-5,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":-2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":-1,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":1,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":3,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":4,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":12,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":32,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":64,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":100,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":192,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":256,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":-5,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":-2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":-1,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":1,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":2,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":3,"res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":4,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":12,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":32,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":64,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":100,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":192,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-1","b":"0","op":"pow","exp":256,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":-5,"res":"0.03125","vof":"0.03125","num":0.03125,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":-2,"res":"0.25","vof":"0.25","num":0.25,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":-1,"res":"0.5","vof":"0.5","num":0.5,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":1,"res":"2","vof":"2","num":2,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":2,"res":"4","vof":"4","num":4,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":3,"res":"8","vof":"8","num":8,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":4,"res":"16","vof":"16","num":16,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":12,"res":"4096","vof":"4096","num":4096,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":32,"res":"4294967296","vof":"4294967296","num":4294967296,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":64,"res":"18446744073709551616","vof":"18446744073709551616","num":18446744073709552000,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":100,"res":"1.267650600228229401496703205376e+30","vof":"1.267650600228229401496703205376e+30","num":1.2676506002282294e+30,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":192,"res":"6.277101735386680763835789423207666416102355444464034512896e+57","vof":"6.277101735386680763835789423207666416102355444464034512896e+57","num":6.277101735386681e+57,"isfinite":true},{"prec":60,"a":"2","b":"0","op":"pow","exp":256,"res":"1.15792089237316195423570985008687907853269984665640564039458e+77","vof":"1.15792089237316195423570985008687907853269984665640564039458e+77","num":1.157920892373162e+77,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":-5,"res":"-0.03125","vof":"-0.03125","num":-0.03125,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":-2,"res":"0.25","vof":"0.25","num":0.25,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":-1,"res":"-0.5","vof":"-0.5","num":-0.5,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":1,"res":"-2","vof":"-2","num":-2,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":2,"res":"4","vof":"4","num":4,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":3,"res":"-8","vof":"-8","num":-8,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":4,"res":"16","vof":"16","num":16,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":12,"res":"4096","vof":"4096","num":4096,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":32,"res":"4294967296","vof":"4294967296","num":4294967296,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":64,"res":"18446744073709551616","vof":"18446744073709551616","num":18446744073709552000,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":100,"res":"1.267650600228229401496703205376e+30","vof":"1.267650600228229401496703205376e+30","num":1.2676506002282294e+30,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":192,"res":"6.277101735386680763835789423207666416102355444464034512896e+57","vof":"6.277101735386680763835789423207666416102355444464034512896e+57","num":6.277101735386681e+57,"isfinite":true},{"prec":60,"a":"-2","b":"0","op":"pow","exp":256,"res":"1.15792089237316195423570985008687907853269984665640564039458e+77","vof":"1.15792089237316195423570985008687907853269984665640564039458e+77","num":1.157920892373162e+77,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":-5,"res":"0.00001","vof":"0.00001","num":0.00001,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":-2,"res":"0.01","vof":"0.01","num":0.01,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":-1,"res":"0.1","vof":"0.1","num":0.1,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":1,"res":"10","vof":"10","num":10,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":2,"res":"100","vof":"100","num":100,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":3,"res":"1000","vof":"1000","num":1000,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":4,"res":"10000","vof":"10000","num":10000,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":12,"res":"1000000000000","vof":"1000000000000","num":1000000000000,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":32,"res":"1e+32","vof":"1e+32","num":1e+32,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":64,"res":"1e+64","vof":"1e+64","num":1e+64,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":100,"res":"1e+100","vof":"1e+100","num":1e+100,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":192,"res":"1e+192","vof":"1e+192","num":1e+192,"isfinite":true},{"prec":60,"a":"10","b":"0","op":"pow","exp":256,"res":"1e+256","vof":"1e+256","num":1e+256,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":-5,"res":"100000","vof":"100000","num":100000,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":-2,"res":"100","vof":"100","num":100,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":-1,"res":"10","vof":"10","num":10,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":1,"res":"0.1","vof":"0.1","num":0.1,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":2,"res":"0.01","vof":"0.01","num":0.01,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":3,"res":"0.001","vof":"0.001","num":0.001,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":4,"res":"0.0001","vof":"0.0001","num":0.0001,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":12,"res":"1e-12","vof":"1e-12","num":1e-12,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":32,"res":"1e-32","vof":"1e-32","num":1e-32,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":64,"res":"1e-64","vof":"1e-64","num":1e-64,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":100,"res":"1e-100","vof":"1e-100","num":1e-100,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":192,"res":"1e-192","vof":"1e-192","num":1e-192,"isfinite":true},{"prec":60,"a":"0.1","b":"0","op":"pow","exp":256,"res":"1e-256","vof":"1e-256","num":1e-256,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":-5,"res":"-32","vof":"-32","num":-32,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":-2,"res":"4","vof":"4","num":4,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":-1,"res":"-2","vof":"-2","num":-2,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":1,"res":"-0.5","vof":"-0.5","num":-0.5,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":2,"res":"0.25","vof":"0.25","num":0.25,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":3,"res":"-0.125","vof":"-0.125","num":-0.125,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":4,"res":"0.0625","vof":"0.0625","num":0.0625,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":12,"res":"0.000244140625","vof":"0.000244140625","num":0.000244140625,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":32,"res":"2.3283064365386962890625e-10","vof":"2.3283064365386962890625e-10","num":2.3283064365386963e-10,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":64,"res":"5.42101086242752217003726400434970855712890625e-20","vof":"5.42101086242752217003726400434970855712890625e-20","num":5.421010862427522e-20,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":100,"res":"7.88860905221011805411728565282786229673206435109023004770279e-31","vof":"7.88860905221011805411728565282786229673206435109023004770279e-31","num":7.888609052210118e-31,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":192,"res":"1.59309191113245227702888039776771180559110455519261878607389e-58","vof":"1.59309191113245227702888039776771180559110455519261878607389e-58","num":1.5930919111324523e-58,"isfinite":true},{"prec":60,"a":"-0.5","b":"0","op":"pow","exp":256,"res":"8.6361685550944446253863518628003995711160003644362813850237e-78","vof":"8.6361685550944446253863518628003995711160003644362813850237e-78","num":8.636168555094445e-78,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-6,"res":"729.000000000000000043740000000000000001530900000000000000041","vof":"729.000000000000000043740000000000000001530900000000000000041","num":729,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-3,"res":"27.0000000000000000008100000000000000000162000000000000000003","vof":"27.0000000000000000008100000000000000000162000000000000000003","num":27,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-2,"res":"9.00000000000000000018000000000000000000270000000000000000004","vof":"9.00000000000000000018000000000000000000270000000000000000004","num":9,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":-1,"res":"3.0000000000000000000300000000000000000003","vof":"3.0000000000000000000300000000000000000003","num":3,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":1,"res":"0.33333333333333333333","vof":"0.33333333333333333333","num":0.3333333333333333,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":2,"res":"0.1111111111111111111088888888888888888889","vof":"0.1111111111111111111088888888888888888889","num":0.1111111111111111,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":3,"res":"0.037037037037037037035925925925925925925937037037037037037037","vof":"0.037037037037037037035925925925925925925937037037037037037037","num":0.037037037037037035,"isfinite":true},{"prec":60,"a":"0.33333333333333333333","b":"0","op":"pow","exp":6,"res":"0.0013717421124828532235116598079561042524026063100137174211248","vof":"0.0013717421124828532235116598079561042524026063100137174211248","num":0.0013717421124828531,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-6,"res":"2.8242955173219545191177267731876909213707487217075677907993e-175","vof":"2.8242955173219545191177267731876909213707487217075677907993e-175","num":2.8242955173219544e-175,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-3,"res":"5.31441014348907259715220626006092064833967565232433053869665e-88","vof":"5.31441014348907259715220626006092064833967565232433053869665e-88","num":5.314410143489072e-88,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-2,"res":"6.56100011809800160613281945193492302135419577391551890692151e-59","vof":"6.56100011809800160613281945193492302135419577391551890692151e-59","num":6.561000118098002e-59,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":-1,"res":"8.10000007290000066339000603685715493539929991213362920041603e-30","vof":"8.10000007290000066339000603685715493539929991213362920041603e-30","num":8.1000000729e-30,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":1,"res":"1.2345678901234567890123456789e+29","vof":"1.2345678901234567890123456789e+29","num":1.2345678901234568e+29,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":2,"res":"1.52415787532388367504953515625361987875019051998750190521e+58","vof":"1.52415787532388367504953515625361987875019051998750190521e+58","num":1.5241578753238838e+58,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":3,"res":"1.88167637235365777254671604058964172625747722984940942620769e+87","vof":"1.88167637235365777254671604058964172625747722984940942620769e+87","num":1.8816763723536578e+87,"isfinite":true},{"prec":60,"a":"123456789012345678901234567890","b":"0","op":"pow","exp":6,"res":"3.54070597027402133287568549962454830645006073088221504134092e+174","vof":"3.54070597027402133287568549962454830645006073088221504134092e+174","num":3.5407059702740214e+174,"isfinite":true},{"prec":20,"a":"90806838241352155928397819305","b":"1633447785420835312392696809740533001828517500357144","op":"div","res":"5.5592127922201703808e-23","vof":"5.5592127922201703808e-23","num":5.55921279222017e-23,"isfinite":true},{"prec":20,"a":"899364090380809545693","b":"-756147e2","op":"minus","res":"899364090380885160390","vof":"899364090380885160390","num":899364090380885200000,"isfinite":true},{"prec":20,"a":"192.3212182602","b":"-334063e11","op":"minus","res":"33406300000000192.321","vof":"33406300000000192.321","num":33406300000000190,"isfinite":true},{"prec":60,"a":"-783621e-3","b":"280542e-12","op":"plus","res":"-783.620999719458","vof":"-783.620999719458","num":-783.620999719458,"isfinite":true},{"prec":60,"a":"405276872401615184113614884144465260033541451643512","b":"3114647635725301709881045988439580238266228314832752328494","op":"times","res":"1.26229465243983551190769416023609493295822310187920150618457e+108","vof":"1.26229465243983551190769416023609493295822310187920150618457e+108","num":1.2622946524398356e+108,"isfinite":true},{"prec":60,"a":"-389557.257635","b":"303505e0","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"78773952e16","b":"-606233","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-696258.946499","b":"1861159e-12","op":"minus","res":"-696258.946500861159","vof":"-696258.946500861159","num":-696258.9465008612,"isfinite":true},{"prec":60,"a":"252619","b":"587908e-7","op":"minus","res":"252618.9412092","vof":"252618.9412092","num":252618.9412092,"isfinite":true},{"prec":20,"a":"-5.9","b":"8608404099307770e-7","op":"minus","res":"-860840415.830777","vof":"-860840415.830777","num":-860840415.830777,"isfinite":true},{"prec":20,"a":"784347","b":"525098534619358366050784519569","op":"div","res":"1.4937139380298779809e-24","vof":"1.4937139380298779809e-24","num":1.493713938029878e-24,"isfinite":true},{"prec":20,"a":"0.22","b":"221480e6","op":"times","res":"48725600000","vof":"48725600000","num":48725600000,"isfinite":true},{"prec":60,"a":"108386.52073","b":"0","op":"pow","exp":-1,"res":"0.00000922623951082519447157827408563223468645795324811327210133983","vof":"0.00000922623951082519447157827408563223468645795324811327210133983","num":0.000009226239510825194,"isfinite":true},{"prec":60,"a":"639699e6","b":"30447116033359.619727","op":"plus","res":"31086815033359.619727","vof":"31086815033359.619727","num":31086815033359.62,"isfinite":true},{"prec":20,"a":"478262.505366","b":"387574189742803681087379042856400032815867533426098193730","op":"div","res":"1.2339895638648630689e-51","vof":"1.2339895638648630689e-51","num":1.2339895638648631e-51,"isfinite":true},{"prec":20,"a":"3345e1","b":"4.44048411657704202052997","op":"div","res":"7532.962425228763985","vof":"7532.962425228763985","num":7532.962425228764,"isfinite":true},{"prec":60,"a":"153282e0","b":"87.486554","op":"minus","res":"153194.513446","vof":"153194.513446","num":153194.513446,"isfinite":true},{"prec":60,"a":"86542140239403.0884721679","b":"895.524565257683","op":"minus","res":"86542140238507.563906910217","vof":"86542140238507.563906910217","num":86542140238507.56,"isfinite":true},{"prec":20,"a":"-1.906146777772009959579","b":"-747691","op":"times","res":"1425208.7904191318987","vof":"1425208.7904191318987","num":1425208.790419132,"isfinite":true},{"prec":60,"a":"396411217624876680077241493431242918683556732027994","b":"59031579809823687077589e20","op":"div","res":"67152398.5808877615469854311649594034215887299479233676579739","vof":"67152398.5808877615469854311649594034215887299479233676579739","num":67152398.58088776,"isfinite":true},{"prec":60,"a":"624417256883941430218994398843934648","b":"0.779154075","op":"plus","res":"6.24417256883941430218994398843934648779154075e+35","vof":"6.24417256883941430218994398843934648779154075e+35","num":6.244172568839414e+35,"isfinite":true},{"prec":20,"a":"464879e-9","b":"60728097900497002597604589190791330067224664","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"3373388033450857232232","b":"0","op":"pow","exp":1,"res":"3.373388033450857232232e+21","vof":"3.373388033450857232232e+21","num":3.3733880334508575e+21,"isfinite":true},{"prec":20,"a":"819641942763485388761993512099614876404110217","b":"0","op":"pow","exp":4,"res":"4.5133259187010854691e+179","vof":"4.5133259187010854691e+179","num":4.5133259187010857e+179,"isfinite":true},{"prec":60,"a":"1679785436.977085","b":"0.3288937","op":"plus","res":"1679785437.3059787","vof":"1679785437.3059787","num":1679785437.3059788,"isfinite":true},{"prec":20,"a":"5980509856458792264887925","b":"-34.6","op":"minus","res":"5.9805098564587922649e+24","vof":"5.9805098564587922649e+24","num":5.980509856458792e+24,"isfinite":true},{"prec":60,"a":"-7.4509855332236588452680","b":"297194e-4","op":"times","res":"-221.4388194560872066860577992","vof":"-221.4388194560872066860577992","num":-221.4388194560872,"isfinite":true},{"prec":60,"a":"-5708297095.061059","b":"959627417142326638838306004496183517271874","op":"plus","res":"9.59627417142326638838306004496177808974778938941e+41","vof":"9.59627417142326638838306004496177808974778938941e+41","num":9.596274171423266e+41,"isfinite":true},{"prec":60,"a":"6202338223649780628897282240926318948276582811","b":"-917383.93129","op":"plus","res":"6.20233822364978062889728224092631894827566542706871e+45","vof":"6.20233822364978062889728224092631894827566542706871e+45","num":6.20233822364978e+45,"isfinite":true},{"prec":20,"a":"-942777.212031","b":"0","op":"pow","exp":3,"res":"-837967605468947654.21","vof":"-837967605468947654.21","num":-837967605468947700,"isfinite":true},{"prec":20,"a":"-048459.662537777531264","b":"953928e3","op":"times","res":"-46227028965337.044844","vof":"-46227028965337.044844","num":-46227028965337.05,"isfinite":true},{"prec":60,"a":"-2.59308","b":"620110.12396","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-51.89951332774","b":"-0.99594","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-537021.84997","b":"-0.112559334608","op":"minus","res":"-537021.737410665392","vof":"-537021.737410665392","num":-537021.7374106654,"isfinite":true},{"prec":60,"a":"42466716752699858286e-6","b":"14189e-11","op":"div","res":"299293232452603131200.225526816548030164211713299034463316654","vof":"299293232452603131200.225526816548030164211713299034463316654","num":299293232452603150000,"isfinite":true},{"prec":20,"a":"2101578e19","b":"0.5","op":"times","res":"1.050789e+25","vof":"1.050789e+25","num":1.050789e+25,"isfinite":true},{"prec":20,"a":"-.777","b":"655953.775258","op":"times","res":"-509676.083375466","vof":"-509676.083375466","num":-509676.083375466,"isfinite":true},{"prec":60,"a":"-497792.105646","b":"27596084603463439472271332885388119015880","op":"times","res":"-1.373711306234322647927941782726035655086615851165848e+46","vof":"-1.373711306234322647927941782726035655086615851165848e+46","num":-1.3737113062343227e+46,"isfinite":true},{"prec":60,"a":"870015589459588628685355253e-8","b":"-99797.230667","op":"minus","res":"8700155894595986084.08421953","vof":"8700155894595986084.08421953","num":8700155894595986000,"isfinite":true},{"prec":60,"a":"395014","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"7.8318","b":"0","op":"pow","exp":-2,"res":"0.016303348916354645186","vof":"0.016303348916354645186","num":0.016303348916354644,"isfinite":true},{"prec":20,"a":"5307025640046368771716812317","b":"0","op":"pow","exp":1,"res":"5.3070256400463687717e+27","vof":"5.3070256400463687717e+27","num":5.307025640046369e+27,"isfinite":true},{"prec":20,"a":"8038373023754e11","b":"-834723.213903","op":"plus","res":"8.0383730237539999917e+23","vof":"8.0383730237539999917e+23","num":8.038373023754e+23,"isfinite":true},{"prec":60,"a":"-134253.777021","b":"0","op":"pow","exp":2,"res":"18024076644.404387634441","vof":"18024076644.404387634441","num":18024076644.40439,"isfinite":true},{"prec":60,"a":"172998","b":"-877831","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"5084032511399391323120e-20","b":"217611","op":"div","res":"0.000233629389663178392779776757608760586551231325622326077266315","vof":"0.000233629389663178392779776757608760586551231325622326077266315","num":0.0002336293896631784,"isfinite":true},{"prec":20,"a":"63911638057157818228153224479103","b":"86454e-3","op":"div","res":"7.3925599807016237801e+29","vof":"7.3925599807016237801e+29","num":7.392559980701624e+29,"isfinite":true},{"prec":60,"a":"-636006.233831","b":"0","op":"pow","exp":2,"res":"404503929471.892648936561","vof":"404503929471.892648936561","num":404503929471.89264,"isfinite":true},{"prec":20,"a":"491437589771169292320076602958357496028907","b":"-279377","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-742372","b":"-779.68425794","op":"times","res":"578815761.93543368","vof":"578815761.93543368","num":578815761.9354336,"isfinite":true},{"prec":60,"a":"-.78","b":"-954131e-2","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"15428660170469989712247562357037913167900761986204350324523459792","b":"0","op":"pow","exp":3,"res":"3.67269311055576349067586810318030526920091469916845547185093e+192","vof":"3.67269311055576349067586810318030526920091469916845547185093e+192","num":3.6726931105557636e+192,"isfinite":true},{"prec":20,"a":"-870780","b":"9248863367520002061e11","op":"plus","res":"9.248863367520002061e+29","vof":"9.248863367520002061e+29","num":9.248863367520002e+29,"isfinite":true},{"prec":60,"a":"57e-17","b":"12870487778355852266488e4","op":"plus","res":"1.2870487778355852266488000000000000000000057e+26","vof":"1.2870487778355852266488000000000000000000057e+26","num":1.2870487778355852e+26,"isfinite":true},{"prec":20,"a":"-735892e-1","b":"-738878","op":"times","res":"54373440917.6","vof":"54373440917.6","num":54373440917.6,"isfinite":true},{"prec":60,"a":"-165905.825950","b":"0","op":"pow","exp":3,"res":"-4566515235437737.049032928294875","vof":"-4566515235437737.049032928294875","num":-4566515235437737,"isfinite":true},{"prec":60,"a":"670752","b":"0","op":"pow","exp":1,"res":"670752","vof":"670752","num":670752,"isfinite":true},{"prec":60,"a":"772000e-2","b":"5534769958584823152e-2","op":"plus","res":"55347699585855951.52","vof":"55347699585855951.52","num":55347699585855950,"isfinite":true},{"prec":20,"a":"30816752389325866623508514836e-1","b":"-30078","op":"plus","res":"3.0816752389325866624e+27","vof":"3.0816752389325866624e+27","num":3.081675238932587e+27,"isfinite":true},{"prec":20,"a":"-0.814764","b":"-2080457814506.76","op":"plus","res":"-2080457814507.574764","vof":"-2080457814507.574764","num":-2080457814507.5747,"isfinite":true},{"prec":20,"a":"-0.91278488305","b":"-400729","op":"minus","res":"400728.08721511695","vof":"400728.08721511695","num":400728.08721511695,"isfinite":true},{"prec":20,"a":"45367801610477149369808814885459","b":"-2390507774315.68199452","op":"times","res":"-1.0845208245345714352e+44","vof":"-1.0845208245345714352e+44","num":-1.0845208245345715e+44,"isfinite":true},{"prec":60,"a":"-667612e11","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"19271364724734355e20","b":"0","op":"pow","exp":-1,"res":"5.1890461017351973837e-37","vof":"5.1890461017351973837e-37","num":5.189046101735197e-37,"isfinite":true},{"prec":60,"a":"-99780e11","b":"-677726","op":"minus","res":"-9977999999322274","vof":"-9977999999322274","num":-9977999999322274,"isfinite":true},{"prec":60,"a":"-485772.212373","b":"-0805894974299910176999.5","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"78456486626749885320795531234806320042670418881005731797088399917","b":"644008","op":"times","res":"5.05266050395199401456748884794651485580400911227187393231793e+70","vof":"5.05266050395199401456748884794651485580400911227187393231793e+70","num":5.052660503951994e+70,"isfinite":true},{"prec":60,"a":"-586362","b":"0.5509939652","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"519588","b":"-175390.851734","op":"minus","res":"694978.851734","vof":"694978.851734","num":694978.851734,"isfinite":true},{"prec":20,"a":"504915376998410724591","b":".093","op":"minus","res":"504915376998410724590","vof":"504915376998410724590","num":504915376998410750000,"isfinite":true},{"prec":60,"a":"935537","b":"0","op":"pow","exp":1,"res":"935537","vof":"935537","num":935537,"isfinite":true},{"prec":20,"a":"-16199.88050","b":"-579383e3","op":"plus","res":"-579399199.8805","vof":"-579399199.8805","num":-579399199.8805,"isfinite":true},{"prec":60,"a":"860534055e-4","b":"0.07138292491","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"7808658992770645419043","b":"-282974.924908","op":"minus","res":"7.808658992770645702017924908e+21","vof":"7.808658992770645702017924908e+21","num":7.808658992770645e+21,"isfinite":true},{"prec":60,"a":"9885381.375","b":"178956.237818","op":"plus","res":"10064337.612818","vof":"10064337.612818","num":10064337.612818,"isfinite":true},{"prec":20,"a":"-174290521.8759114778656","b":"-261085.536830","op":"times","res":"45504734468353.206844","vof":"45504734468353.206844","num":45504734468353.2,"isfinite":true},{"prec":20,"a":"-754350e-3","b":"57335078976950387191984713","op":"plus","res":"5.7335078976950387192e+25","vof":"5.7335078976950387192e+25","num":5.733507897695039e+25,"isfinite":true},{"prec":60,"a":"496232269440904357861855394998053449455409020177098","b":"-0.6991","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"506862839706462189633212698135649","b":"0","op":"pow","exp":-3,"res":"7.6794239308700389587416657721155699790533502531472374031249e-99","vof":"7.6794239308700389587416657721155699790533502531472374031249e-99","num":7.67942393087004e-99,"isfinite":true},{"prec":60,"a":"1","b":"624374e-8","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-664.8","b":"-814691.224100","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"3682275243182924006499","b":"0","op":"pow","exp":2,"res":"1.355915096655786213e+43","vof":"1.355915096655786213e+43","num":1.355915096655786e+43,"isfinite":true},{"prec":20,"a":"95230848503442827262452936288840088626638550948165132374551242","b":"-81.6257342","op":"minus","res":"9.5230848503442827262e+61","vof":"9.5230848503442827262e+61","num":9.523084850344283e+61,"isfinite":true},{"prec":60,"a":"-370761e8","b":"-.44713","op":"plus","res":"-37076100000000.44713","vof":"-37076100000000.44713","num":-37076100000000.445,"isfinite":true},{"prec":20,"a":"2032435591017179678070649908692024093190209823179939138792537152","b":"0","op":"pow","exp":1,"res":"2.0324355910171796781e+63","vof":"2.0324355910171796781e+63","num":2.0324355910171798e+63,"isfinite":true},{"prec":20,"a":"-0.975368640618","b":"0","op":"pow","exp":-8,"res":"1.2208145403846475472","vof":"1.2208145403846475472","num":1.2208145403846475,"isfinite":true},{"prec":20,"a":"4137597951497461521843180007393294711878906296236880110","b":"0","op":"pow","exp":2,"res":"1.7119716808235989948e+109","vof":"1.7119716808235989948e+109","num":1.711971680823599e+109,"isfinite":true},{"prec":60,"a":"5955e-10","b":"5537057276450e-14","op":"times","res":"3.297317608125975e-8","vof":"3.297317608125975e-8","num":3.297317608125975e-8,"isfinite":true},{"prec":60,"a":"17621513931186.2156","b":"-50131e-8","op":"div","res":"-35150932419433515.3896790409128084418822684566435937842851728","vof":"-35150932419433515.3896790409128084418822684566435937842851728","num":-35150932419433516,"isfinite":true},{"prec":60,"a":"-0.213076232467","b":"578345237919986212363014254581","op":"times","res":"-1.23231624361221405730896454701935875681327e+29","vof":"-1.23231624361221405730896454701935875681327e+29","num":-1.232316243612214e+29,"isfinite":true},{"prec":20,"a":"3341586217999026792235238186e-19","b":"0","op":"pow","exp":-2,"res":"8.9555993856811402897e-18","vof":"8.9555993856811402897e-18","num":8.95559938568114e-18,"isfinite":true},{"prec":60,"a":"494018e11","b":"0","op":"pow","exp":4,"res":"5.9562249642865508136976e+66","vof":"5.9562249642865508136976e+66","num":5.956224964286551e+66,"isfinite":true},{"prec":60,"a":"4827607.257110453990416164","b":"70088224276608295719626846032933026426914851","op":"minus","res":"-7.00882242766082957196268460329330264220872437428895460095838e+43","vof":"-7.00882242766082957196268460329330264220872437428895460095838e+43","num":-7.00882242766083e+43,"isfinite":true},{"prec":20,"a":"50723e-4","b":"7436.959139010570907076316","op":"plus","res":"7442.0314390105709071","vof":"7442.0314390105709071","num":7442.0314390105705,"isfinite":true},{"prec":20,"a":"04482914617048.0043285769","b":"-82170830575.937528010","op":"minus","res":"4565085447623.9418566","vof":"4565085447623.9418566","num":4565085447623.941,"isfinite":true},{"prec":20,"a":"1","b":"-170502","op":"times","res":"-170502","vof":"-170502","num":-170502,"isfinite":true},{"prec":20,"a":"3875589903317575759223582105646472245026485721","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"1.4976","b":"0.62","op":"minus","res":"0.8776","vof":"0.8776","num":0.8776,"isfinite":true},{"prec":60,"a":"211351.433647","b":"778466303095029004441591927333031","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"162918.62","b":"-406545.5703077","op":"times","res":"-66233843281.643459374","vof":"-66233843281.643459374","num":-66233843281.64346,"isfinite":true},{"prec":20,"a":"-457320.262503","b":"394792634245972035688540130e-12","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-162464","b":"847508","op":"div","res":"-0.191696125582295388362115755839472901730721125936274347852764","vof":"-0.191696125582295388362115755839472901730721125936274347852764","num":-0.1916961255822954,"isfinite":true},{"prec":60,"a":"919321.727559","b":"8559362688830844109651360e-14","op":"times","res":"78688080939000189.6080890750039383024","vof":"78688080939000189.6080890750039383024","num":78688080939000200,"isfinite":true},{"prec":20,"a":"21593915769358e-4","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-960069e11","b":"296910292700759636690551509648e3","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"4685.185997","b":"31419253428240856790724747389703759","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"816188168.2","b":"0","op":"pow","exp":-2,"res":"1.5011338230924465484e-18","vof":"1.5011338230924465484e-18","num":1.5011338230924466e-18,"isfinite":true},{"prec":20,"a":"550527.808167","b":"707551","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"332196415296892e-3","b":"0","op":"pow","exp":1,"res":"332196415296.892","vof":"332196415296.892","num":332196415296.892,"isfinite":true},{"prec":20,"a":"0.565952607198","b":"163031","op":"minus","res":"-163030.434047392802","vof":"-163030.434047392802","num":-163030.4340473928,"isfinite":true},{"prec":60,"a":"0.13","b":"091929694.1169","op":"minus","res":"-91929693.9869","vof":"-91929693.9869","num":-91929693.9869,"isfinite":true},{"prec":20,"a":"350.06330896","b":"0","op":"pow","exp":11,"res":"9.6741436050082225818e+27","vof":"9.6741436050082225818e+27","num":9.674143605008222e+27,"isfinite":true},{"prec":20,"a":"1","b":"-174342","op":"times","res":"-174342","vof":"-174342","num":-174342,"isfinite":true},{"prec":60,"a":"324127537405.88435888216126","b":"57444541010806406093234337151022207137796","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-419075.342992","b":"-291516","op":"plus","res":"-710591.342992","vof":"-710591.342992","num":-710591.342992,"isfinite":true},{"prec":20,"a":"-700043e-10","b":"0.45382246","op":"div","res":"-0.00015425481585904761082","vof":"-0.00015425481585904761082","num":-0.0001542548158590476,"isfinite":true},{"prec":60,"a":"9705960314012544995694483649997432","b":"1818414212146632730687897e-13","op":"div","res":"5.3375959389113478441419502357265913633705977840701853391043e+22","vof":"5.3375959389113478441419502357265913633705977840701853391043e+22","num":5.337595938911348e+22,"isfinite":true},{"prec":60,"a":"6624622717171692985080764982997160170007028853741","b":"-24700016516.7421","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-920624","b":"3053148067239785469e1","op":"times","res":"-2.8108013862545602576e+25","vof":"-2.8108013862545602576e+25","num":-2.8108013862545603e+25,"isfinite":true},{"prec":60,"a":"49523551573147887724093089236325403946077683162422154730","b":"516.331907997761","op":"minus","res":"4.95235515731478877240930892363254039460776831624221542136681e+55","vof":"4.95235515731478877240930892363254039460776831624221542136681e+55","num":4.952355157314788e+55,"isfinite":true},{"prec":20,"a":"-962982","b":"857182.590622","op":"times","res":"-825451405482.354804","vof":"-825451405482.354804","num":-825451405482.3549,"isfinite":true},{"prec":60,"a":"766269e-9","b":"98658387513220610524347607740262927984035022288458831243","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-841.58387959","b":"9347746336000278852761e-3","op":"times","res":"-7.86691262687432236022843676304799e+21","vof":"-7.86691262687432236022843676304799e+21","num":-7.866912626874323e+21,"isfinite":true},{"prec":60,"a":"579093343017075809054934762432121589745304","b":"196080468940271765535059700e11","op":"plus","res":"5.79112951063969836231488268402121589745304e+41","vof":"5.79112951063969836231488268402121589745304e+41","num":5.791129510639698e+41,"isfinite":true},{"prec":60,"a":"773064.675869","b":"978151e5","op":"div","res":"0.00000790332654026832258005154623365922030443152437609326167432227","vof":"0.00000790332654026832258005154623365922030443152437609326167432227","num":0.000007903326540268323,"isfinite":true},{"prec":20,"a":"-.160","b":"0.7125285","op":"cmp","ga":false,"ge":false},{"prec":20,"a":".0","b":"-0.330796789378","op":"minus","res":"0.330796789378","vof":"0.330796789378","num":0.330796789378,"isfinite":true},{"prec":20,"a":"7736546.737","b":"-689071e10","op":"div","res":"-1.1227503025087400282e-9","vof":"-1.1227503025087400282e-9","num":-1.1227503025087401e-9,"isfinite":true},{"prec":60,"a":"-393239.206665","b":"-6.113745560404","op":"plus","res":"-393245.320410560404","vof":"-393245.320410560404","num":-393245.3204105604,"isfinite":true},{"prec":20,"a":"0.746060110629","b":"0","op":"pow","exp":6,"res":"0.17244194866232133847","vof":"0.17244194866232133847","num":0.17244194866232135,"isfinite":true},{"prec":60,"a":"716561.873016","b":"1","op":"plus","res":"716562.873016","vof":"716562.873016","num":716562.873016,"isfinite":true},{"prec":60,"a":"-87764e10","b":"33702733138571812656571880398800072673463382524192","op":"div","res":"-2.60406180232180089912970820732116571498303368910650998557406e-35","vof":"-2.60406180232180089912970820732116571498303368910650998557406e-35","num":-2.604061802321801e-35,"isfinite":true},{"prec":60,"a":"-0.37733964","b":"-525963","op":"minus","res":"525962.62266036","vof":"525962.62266036","num":525962.62266036,"isfinite":true},{"prec":20,"a":"-684976.700489","b":"-0.9472","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"9075101547613949134087605720430866526568099888098467","b":"464097e-6","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-798309","b":"5077084047461e8","op":"plus","res":"507708404746099201691","vof":"507708404746099201691","num":507708404746099200000,"isfinite":true},{"prec":60,"a":"655341115065052.94","b":"0","op":"pow","exp":2,"res":"4.294719770947069574714880850026436e+29","vof":"4.294719770947069574714880850026436e+29","num":4.2947197709470694e+29,"isfinite":true},{"prec":60,"a":"-263949e-1","b":"882688e2","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-215280.726862","b":"-781395","op":"times","res":"168219283566.33249","vof":"168219283566.33249","num":168219283566.3325,"isfinite":true},{"prec":20,"a":"9958237928222999691391360397496876688887868414350862676255889765","b":"594435163965273e-9","op":"times","res":"5.9195267956684393216e+69","vof":"5.9195267956684393216e+69","num":5.919526795668439e+69,"isfinite":true},{"prec":20,"a":"847138718946107132528843376792153288141","b":"0","op":"pow","exp":-2,"res":"1.3934485444972058973e-78","vof":"1.3934485444972058973e-78","num":1.393448544497206e-78,"isfinite":true},{"prec":60,"a":"0.5","b":"525649887041120239339319854e-9","op":"times","res":"262824943520560119.669659927","vof":"262824943520560119.669659927","num":262824943520560130,"isfinite":true},{"prec":20,"a":"35949398864461281754038213935782707147333290401","b":"-539802.710341","op":"div","res":"-6.6597292262114810599e+40","vof":"-6.6597292262114810599e+40","num":-6.659729226211481e+40,"isfinite":true},{"prec":60,"a":"248801e-1","b":"689826178e15","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"46857493506736851968692270773466432272766544885","b":"1.55980","op":"minus","res":"4.6857493506736851969e+46","vof":"4.6857493506736851969e+46","num":4.685749350673685e+46,"isfinite":true},{"prec":60,"a":"91487572711852545956793130339839981790106442990405808","b":"63139540875663005687571942438055911798660512154715142420018693563","op":"minus","res":"-6.31395408755715181148600898920991186683206721729250359770283e+64","vof":"-6.31395408755715181148600898920991186683206721729250359770283e+64","num":-6.313954087557152e+64,"isfinite":true},{"prec":20,"a":"107349e-3","b":"299533e-8","op":"plus","res":"107.35199533","vof":"107.35199533","num":107.35199533,"isfinite":true},{"prec":60,"a":"610999.417573","b":"-30555e-2","op":"minus","res":"611304.967573","vof":"611304.967573","num":611304.967573,"isfinite":true},{"prec":20,"a":"-886903e-10","b":"90438e1","op":"minus","res":"-904380.0000886903","vof":"-904380.0000886903","num":-904380.0000886903,"isfinite":true},{"prec":60,"a":"28079287e9","b":"-0769966424.2217522","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"854057e1","b":"780061.213712","op":"plus","res":"9320631.213712","vof":"9320631.213712","num":9320631.213712,"isfinite":true},{"prec":20,"a":"-842125790333.04680","b":"-344061.136780","op":"times","res":"289742756733744016.81","vof":"289742756733744016.81","num":289742756733744000,"isfinite":true},{"prec":20,"a":"-446413.564037","b":"424851","op":"times","res":"-189659249094.683487","vof":"-189659249094.683487","num":-189659249094.6835,"isfinite":true},{"prec":60,"a":"4776372082484219040009383","b":"0","op":"pow","exp":4,"res":"5.20466288847582833341902600394018796784534917758124684295923e+98","vof":"5.20466288847582833341902600394018796784534917758124684295923e+98","num":5.2046628884758284e+98,"isfinite":true},{"prec":60,"a":"91421838154379097935294","b":"37429276324780884373570200014769473426","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"324364","b":"192154.346489","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"2622401726329e-16","b":"0","op":"pow","exp":2,"res":"6.8769908142533194118e-8","vof":"6.8769908142533194118e-8","num":6.87699081425332e-8,"isfinite":true},{"prec":60,"a":"842041272926e-13","b":"-153204","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"6334570961690255244e-16","b":"897489.774175","op":"plus","res":"898123.2312711690255244","vof":"898123.2312711690255244","num":898123.231271169,"isfinite":true},{"prec":20,"a":"-508609e12","b":"1","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"690278","b":"-45959e11","op":"div","res":"-1.5019430361844252486e-10","vof":"-1.5019430361844252486e-10","num":-1.5019430361844252e-10,"isfinite":true},{"prec":20,"a":"952149574927707231878897749601533489395721495328005683404","b":"495738425454661957861971806683203","op":"div","res":"1.9206693006588141059e+24","vof":"1.9206693006588141059e+24","num":1.920669300658814e+24,"isfinite":true},{"prec":20,"a":"0.176","b":"-639753e-2","op":"div","res":"-0.000027510617378894667161","vof":"-0.000027510617378894667161","num":-0.000027510617378894666,"isfinite":true},{"prec":20,"a":"7237568292488665303471780756298072500","b":"17757423922175012100e-8","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"0.5","b":"838325982114219877970139943e6","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-1.3095","b":"-889993","op":"minus","res":"889991.6905","vof":"889991.6905","num":889991.6905,"isfinite":true},{"prec":20,"a":"477339203174180079870787374462662099316664065336","b":"-450529.998071","op":"minus","res":"4.7733920317418007987e+47","vof":"4.7733920317418007987e+47","num":4.773392031741801e+47,"isfinite":true},{"prec":20,"a":"231368.469198","b":"0","op":"pow","exp":2,"res":"53531368539.025874763","vof":"53531368539.025874763","num":53531368539.02587,"isfinite":true},{"prec":60,"a":"-0.77397512","b":"489508","op":"div","res":"-0.0000015811286434542438530115953161133219477516199939531121043987","vof":"-0.0000015811286434542438530115953161133219477516199939531121043987","num":-0.0000015811286434542439,"isfinite":true},{"prec":20,"a":"-921358","b":"439225e-7","op":"minus","res":"-921358.0439225","vof":"-921358.0439225","num":-921358.0439225,"isfinite":true},{"prec":20,"a":"-4460.73219860307778246801","b":"7.685805","op":"div","res":"-580.38581496708253494","vof":"-580.38581496708253494","num":-580.3858149670825,"isfinite":true},{"prec":20,"a":"-820312e0","b":"0.4228743848","op":"div","res":"-1939847.9299898233041","vof":"-1939847.9299898233041","num":-1939847.9299898234,"isfinite":true},{"prec":60,"a":"98358164062330343103e1","b":"0","op":"pow","exp":-2,"res":"1.03366348004251962144852730443513719701878820458063635788528e-42","vof":"1.03366348004251962144852730443513719701878820458063635788528e-42","num":1.0336634800425197e-42,"isfinite":true},{"prec":60,"a":"383606e8","b":"-684256.45587","op":"plus","res":"38360599315743.54413","vof":"38360599315743.54413","num":38360599315743.55,"isfinite":true},{"prec":60,"a":"591300","b":"0.936404032","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"8499811445870076e16","b":"662987e-10","op":"plus","res":"8.49981144587007600000000000000000000662987e+31","vof":"8.49981144587007600000000000000000000662987e+31","num":8.499811445870075e+31,"isfinite":true},{"prec":20,"a":"-898009e11","b":"6.89","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-842776e9","b":"32690676184e-13","op":"times","res":"-2755091731164.6784","vof":"-2755091731164.6784","num":-2755091731164.678,"isfinite":true},{"prec":20,"a":"67732929291918627858179080319","b":"872519e-6","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"59610209952396319955106746431970810363080272104819644648","b":"110103e13","op":"times","res":"6.563262946388692016e+73","vof":"6.563262946388692016e+73","num":6.563262946388693e+73,"isfinite":true},{"prec":20,"a":"3491400.4","b":"-181023e-5","op":"minus","res":"3491402.21023","vof":"3491402.21023","num":3491402.21023,"isfinite":true},{"prec":60,"a":"0.59","b":"0.43815768138","op":"minus","res":"0.15184231862","vof":"0.15184231862","num":0.15184231862,"isfinite":true},{"prec":20,"a":"-0.0719","b":"-979638","op":"times","res":"70435.9722","vof":"70435.9722","num":70435.9722,"isfinite":true},{"prec":20,"a":"40531155504200e20","b":"-183271.541337","op":"plus","res":"4.05311555042e+33","vof":"4.05311555042e+33","num":4.05311555042e+33,"isfinite":true},{"prec":60,"a":"-337411","b":"-518823.665649","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-373327","b":"651742.78553","op":"div","res":"-0.572813398611553327338908303389010434850958065502776874290259","vof":"-0.572813398611553327338908303389010434850958065502776874290259","num":-0.5728133986115533,"isfinite":true},{"prec":60,"a":"4884375483e6","b":"287543.103019","op":"div","res":"16986585425.6892222412717886591626439235995507965691270114213","vof":"16986585425.6892222412717886591626439235995507965691270114213","num":16986585425.689222,"isfinite":true},{"prec":20,"a":"77920963191918140938365","b":"430130e6","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"89798","b":"428626.604841","op":"div","res":"0.20950169444873999228","vof":"0.20950169444873999228","num":0.20950169444874,"isfinite":true},{"prec":20,"a":"0.438134","b":"-.9444176074152367268","op":"minus","res":"1.3825516074152367268","vof":"1.3825516074152367268","num":1.3825516074152366,"isfinite":true},{"prec":20,"a":"786227993e-19","b":"0","op":"pow","exp":-7,"res":"5.38468723580040967e+70","vof":"5.38468723580040967e+70","num":5.3846872358004094e+70,"isfinite":true},{"prec":20,"a":"-0.66","b":"3544181643157627783829049082222499097007565184313","op":"minus","res":"-3.5441816431576277838e+48","vof":"-3.5441816431576277838e+48","num":-3.544181643157628e+48,"isfinite":true},{"prec":20,"a":"631305e12","b":"267703","op":"div","res":"2358229082229.1868227","vof":"2358229082229.1868227","num":2358229082229.187,"isfinite":true},{"prec":20,"a":"-0.8579920018","b":"-397668e-3","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-259291","b":"9579797156396433489151436360171907040073964783","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-175313","b":"-843743.6812932","op":"times","res":"147919235998.5547716","vof":"147919235998.5547716","num":147919235998.55478,"isfinite":true},{"prec":60,"a":"293797","b":"170926e-7","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"0.037384547","b":"0","op":"pow","exp":-2,"res":"715.510077551764680436051812993671025039311138168677230949364","vof":"715.510077551764680436051812993671025039311138168677230949364","num":715.5100775517647,"isfinite":true},{"prec":20,"a":"278004437470959826258976111e1","b":"329795170024177016430420184266","op":"div","res":"0.0084296091252815966476","vof":"0.0084296091252815966476","num":0.008429609125281597,"isfinite":true},{"prec":60,"a":"-932640","b":"0","op":"pow","exp":4,"res":"7.5658225645786300416e+23","vof":"7.5658225645786300416e+23","num":7.56582256457863e+23,"isfinite":true},{"prec":60,"a":"-64724299720867293.93886","b":"95877752175389198664042420427176262250669671732468107617292677","op":"plus","res":"9.58777521753891986640424204271762622506696716677438078964254e+61","vof":"9.58777521753891986640424204271762622506696716677438078964254e+61","num":9.58777521753892e+61,"isfinite":true},{"prec":60,"a":"354485","b":"-857003.500457","op":"plus","res":"-502518.500457","vof":"-502518.500457","num":-502518.500457,"isfinite":true},{"prec":60,"a":"563578","b":"0.1543","op":"times","res":"86960.0854","vof":"86960.0854","num":86960.0854,"isfinite":true},{"prec":60,"a":"0.546703514","b":"355808669299762768682513382","op":"times","res":"1.94521849817844225005099216291424348e+26","vof":"1.94521849817844225005099216291424348e+26","num":1.9452184981784422e+26,"isfinite":true},{"prec":20,"a":"1815521936475e-11","b":"912000","op":"times","res":"16557560.060652","vof":"16557560.060652","num":16557560.060652,"isfinite":true},{"prec":60,"a":"328888.536285","b":"-862258.576936","op":"times","res":"-283586961267.66810012276","vof":"-283586961267.66810012276","num":-283586961267.6681,"isfinite":true},{"prec":20,"a":"-820228e-6","b":"814692","op":"div","res":"-0.0000010067952060410560064","vof":"-0.0000010067952060410560064","num":-0.000001006795206041056,"isfinite":true},{"prec":20,"a":"729362.795165","b":"-661164e-1","op":"minus","res":"795479.195165","vof":"795479.195165","num":795479.195165,"isfinite":true},{"prec":20,"a":"495888e1","b":"75.8271701494651","op":"minus","res":"4958804.1728298505349","vof":"4958804.1728298505349","num":4958804.172829851,"isfinite":true},{"prec":20,"a":"44680918e1","b":"267697e-2","op":"times","res":"1196094770584.6","vof":"1196094770584.6","num":1196094770584.6,"isfinite":true},{"prec":20,"a":"9676383e-8","b":"-881778e10","op":"times","res":"-853242164897400","vof":"-853242164897400","num":-853242164897400,"isfinite":true},{"prec":60,"a":"475230193002584749920887433","b":"0","op":"pow","exp":3,"res":"1.07327762409888483372912622427183446800056701664421382663263e+80","vof":"1.07327762409888483372912622427183446800056701664421382663263e+80","num":1.0732776240988848e+80,"isfinite":true},{"prec":60,"a":"-663316e6","b":"5882953485565121613889193","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-.89481573","b":"-826158e7","op":"minus","res":"8261579999999.1051843","vof":"8261579999999.1051843","num":8261579999999.105,"isfinite":true},{"prec":60,"a":"625520e1","b":"60e6","op":"times","res":"375312000000000","vof":"375312000000000","num":375312000000000,"isfinite":true},{"prec":60,"a":"-125383","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"-960650e-11","b":"144977627972251393991365787e-4","op":"minus","res":"-1.4497762797225139399e+22","vof":"-1.4497762797225139399e+22","num":-1.449776279722514e+22,"isfinite":true},{"prec":20,"a":"-873858252513860.7","b":"-0.531175895628129724988043","op":"div","res":"1645139133206524.5707","vof":"1645139133206524.5707","num":1645139133206524.5,"isfinite":true},{"prec":60,"a":"-0226.4","b":"7161939264452460e12","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"693286.996752","b":"-306618","op":"minus","res":"999904.996752","vof":"999904.996752","num":999904.996752,"isfinite":true},{"prec":60,"a":"7149602519e10","b":"0","op":"pow","exp":-3,"res":"2.73624074845352127573261685661736805956990655637223895235887e-60","vof":"2.73624074845352127573261685661736805956990655637223895235887e-60","num":2.736240748453521e-60,"isfinite":true},{"prec":20,"a":"484870e10","b":"473145e-12","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"470556.670982","b":"-0.83","op":"minus","res":"470557.500982","vof":"470557.500982","num":470557.500982,"isfinite":true},{"prec":60,"a":"3548114653122248610084322418027585363501805192995745563498588077","b":"-519544e0","op":"plus","res":"3.54811465312224861008432241802758536350180519299574556349807e+63","vof":"3.54811465312224861008432241802758536350180519299574556349807e+63","num":3.548114653122249e+63,"isfinite":true},{"prec":20,"a":"870693.336684","b":"7208688549373670275e10","op":"div","res":"1.2078387500312390819e-23","vof":"1.2078387500312390819e-23","num":1.207838750031239e-23,"isfinite":true},{"prec":20,"a":"-691306.756582","b":"0","op":"pow","exp":3,"res":"-330378977415927542.32","vof":"-330378977415927542.32","num":-330378977415927550,"isfinite":true},{"prec":20,"a":"1690090731899479284951728890049648966862116514","b":"-872831e3","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"383057260018473022927504021526546","b":"0","op":"pow","exp":1,"res":"3.8305726001847302293e+32","vof":"3.8305726001847302293e+32","num":3.83057260018473e+32,"isfinite":true},{"prec":60,"a":"917789928338932439227097607752360658","b":"-463803e1","op":"minus","res":"9.17789928338932439227097607756998688e+35","vof":"9.17789928338932439227097607756998688e+35","num":9.177899283389324e+35,"isfinite":true},{"prec":60,"a":"-74508","b":"37231454661087888872975283284e-18","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-24040775474328648869.3888","b":"38e4","op":"plus","res":"-24040775474328268869","vof":"-24040775474328268869","num":-24040775474328270000,"isfinite":true},{"prec":60,"a":"780179322799302640425e-13","b":"-0.6965543707","op":"minus","res":"78017932.9764846347425","vof":"78017932.9764846347425","num":78017932.97648464,"isfinite":true},{"prec":20,"a":"960367048900e-18","b":"0","op":"pow","exp":3,"res":"8.8575120485586819919e-19","vof":"8.8575120485586819919e-19","num":8.857512048558682e-19,"isfinite":true},{"prec":20,"a":"-481545e-5","b":"74.623364386","op":"plus","res":"69.807914386","vof":"69.807914386","num":69.807914386,"isfinite":true},{"prec":20,"a":"3254808921514481434136e10","b":"143542e-6","op":"minus","res":"3.2548089215144814341e+31","vof":"3.2548089215144814341e+31","num":3.2548089215144816e+31,"isfinite":true},{"prec":20,"a":"-0.235760019394","b":"488121","op":"minus","res":"-488121.235760019394","vof":"-488121.235760019394","num":-488121.2357600194,"isfinite":true},{"prec":20,"a":"-57.83","b":"0.562419","op":"times","res":"-32.52469077","vof":"-32.52469077","num":-32.52469077,"isfinite":true},{"prec":20,"a":"-59936457978.279618840828263","b":"0","op":"pow","exp":-3,"res":"-4.6443696402626849243e-33","vof":"-4.6443696402626849243e-33","num":-4.644369640262685e-33,"isfinite":true},{"prec":60,"a":"1","b":"0","op":"pow","exp":-1,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"324583","b":"0","op":"pow","exp":-1,"res":"0.00000308087607792151776279102725651066137166764741221813834982116","vof":"0.00000308087607792151776279102725651066137166764741221813834982116","num":0.0000030808760779215176,"isfinite":true},{"prec":20,"a":"-686246e12","b":"90638564149384594e6","op":"minus","res":"-9.0639250395384594e+22","vof":"-9.0639250395384594e+22","num":-9.06392503953846e+22,"isfinite":true},{"prec":20,"a":"9959.078714017","b":"307920.683453","op":"times","res":"3066606324.1823389711","vof":"3066606324.1823389711","num":3066606324.182339,"isfinite":true},{"prec":20,"a":"388993e12","b":"-330864","op":"times","res":"-1.28703779952e+23","vof":"-1.28703779952e+23","num":-1.28703779952e+23,"isfinite":true},{"prec":20,"a":"457128.885449","b":"865485.509823","op":"div","res":"0.52817624357741956317","vof":"0.52817624357741956317","num":0.5281762435774195,"isfinite":true},{"prec":60,"a":"-909615","b":"-81137764240.57403092","op":"plus","res":"-81138673855.57403092","vof":"-81138673855.57403092","num":-81138673855.57404,"isfinite":true},{"prec":60,"a":"735187e-7","b":"7881.6700","op":"minus","res":"-7881.5964813","vof":"-7881.5964813","num":-7881.5964813,"isfinite":true},{"prec":20,"a":"783221714470801897e-18","b":"4.62","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-437572.428061","b":"502224","op":"times","res":"-219759375110.507664","vof":"-219759375110.507664","num":-219759375110.50766,"isfinite":true},{"prec":20,"a":"951136e3","b":"76632.3488522","op":"div","res":"12411.677499725943863","vof":"12411.677499725943863","num":12411.677499725944,"isfinite":true},{"prec":20,"a":"288290030.34504626170462973","b":"4154703956471827860849414407013945466908380910138648315098","op":"div","res":"6.9388826102994347816e-50","vof":"6.9388826102994347816e-50","num":6.938882610299435e-50,"isfinite":true},{"prec":20,"a":"0800.004945","b":"-352781","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"974367890950011868737e2","b":"3964487504634351707458856968732705254454031070763","op":"times","res":"3.86286932858824867757675013992337744318203985384707815026822e+71","vof":"3.86286932858824867757675013992337744318203985384707815026822e+71","num":3.8628693285882487e+71,"isfinite":true},{"prec":60,"a":"-43118","b":"0.1265","op":"times","res":"-5454.427","vof":"-5454.427","num":-5454.427,"isfinite":true},{"prec":20,"a":"-9772.659024121692","b":"-651300","op":"minus","res":"641527.340975878308","vof":"641527.340975878308","num":641527.3409758783,"isfinite":true},{"prec":60,"a":"0.7734259","b":"9373332112365461144209458789e13","op":"times","res":"7.2495778250051579143752304523952351e+40","vof":"7.2495778250051579143752304523952351e+40","num":7.249577825005158e+40,"isfinite":true},{"prec":60,"a":"8991685947193553721435581458694061685073357293411174355","b":"118333981499396390807392398980472167390612873840","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"1","b":"-596654.76789","op":"minus","res":"596655.76789","vof":"596655.76789","num":596655.76789,"isfinite":true},{"prec":60,"a":"-0.874878372","b":"0.7260692","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-0.3388787997","b":"220137","op":"div","res":"-0.00000153939955436841603183472110549339729350359094563839790675806","vof":"-0.00000153939955436841603183472110549339729350359094563839790675806","num":-0.000001539399554368416,"isfinite":true},{"prec":20,"a":"-267172e2","b":"29488e-7","op":"plus","res":"-26717199.9970512","vof":"-26717199.9970512","num":-26717199.9970512,"isfinite":true},{"prec":20,"a":"3574802478995417588918e1","b":"-690054","op":"plus","res":"3.5748024789954175199e+22","vof":"3.5748024789954175199e+22","num":3.5748024789954176e+22,"isfinite":true},{"prec":20,"a":"7169e14","b":"-978862e-2","op":"times","res":"-7.017461678e+21","vof":"-7.017461678e+21","num":-7.017461678e+21,"isfinite":true},{"prec":60,"a":"-.0100528103","b":"117496070261277426305106565e-16","op":"times","res":"-118116570.53320934023174662192296195","vof":"-118116570.53320934023174662192296195","num":-118116570.53320934,"isfinite":true},{"prec":20,"a":"-952982.115484","b":"643861e-3","op":"minus","res":"-953625.976484","vof":"-953625.976484","num":-953625.976484,"isfinite":true},{"prec":60,"a":"6390289234772.25813","b":"0.5","op":"plus","res":"6390289234772.75813","vof":"6390289234772.75813","num":6390289234772.758,"isfinite":true},{"prec":20,"a":"7776022851507.216530","b":"38802688674.2174837554","op":"times","res":"3.0173059383063541333e+23","vof":"3.0173059383063541333e+23","num":3.017305938306354e+23,"isfinite":true},{"prec":60,"a":"364878.856871","b":"683183646604399144206068033161058","op":"div","res":"5.34086052388026347756397636620582358382523984116123316827054e-28","vof":"5.34086052388026347756397636620582358382523984116123316827054e-28","num":5.340860523880264e-28,"isfinite":true},{"prec":20,"a":"5956413860789042833135e-1","b":"1","op":"times","res":"595641386078904283310","vof":"595641386078904283310","num":595641386078904300000,"isfinite":true},{"prec":20,"a":"0.1764666019","b":"582100e-8","op":"times","res":"0.0010272120896599","vof":"0.0010272120896599","num":0.0010272120896599,"isfinite":true},{"prec":20,"a":"-75632.996592","b":"0","op":"pow","exp":-6,"res":"5.3423477558507134605e-30","vof":"5.3423477558507134605e-30","num":5.342347755850713e-30,"isfinite":true},{"prec":20,"a":"-471259","b":"-.9696407801304590617243","op":"plus","res":"-471259.96964078013046","vof":"-471259.96964078013046","num":-471259.9696407801,"isfinite":true},{"prec":20,"a":"958383134872466041006590e17","b":"786205e-2","op":"minus","res":"9.5838313487246604101e+40","vof":"9.5838313487246604101e+40","num":9.58383134872466e+40,"isfinite":true},{"prec":60,"a":"653602e-7","b":"-884844","op":"div","res":"-7.38663538431633146633756910822698690390622527812812201924859e-8","vof":"-7.38663538431633146633756910822698690390622527812812201924859e-8","num":-7.386635384316331e-8,"isfinite":true},{"prec":60,"a":"22810.996635","b":"62e7","op":"div","res":"0.0000367919300564516129032258064516129032258064516129032258064516","vof":"0.0000367919300564516129032258064516129032258064516129032258064516","num":0.00003679193005645161,"isfinite":true},{"prec":20,"a":"-162612","b":"3687064154842582e-15","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-606846e-1","b":"814150973903303955073352361250","op":"times","res":"-4.9406426190932439192e+34","vof":"-4.9406426190932439192e+34","num":-4.940642619093244e+34,"isfinite":true},{"prec":60,"a":"0.6417483","b":"9014640510823496.7","op":"plus","res":"9014640510823497.3417483","vof":"9014640510823497.3417483","num":9014640510823498,"isfinite":true},{"prec":20,"a":"21558835149025260189","b":"810287e7","op":"times","res":"1.7468843856398231003e+32","vof":"1.7468843856398231003e+32","num":1.746884385639823e+32,"isfinite":true},{"prec":60,"a":"407178.721862","b":"-326954e8","op":"minus","res":"32695400407178.721862","vof":"32695400407178.721862","num":32695400407178.723,"isfinite":true},{"prec":60,"a":"64893971696210644300000084316e16","b":"71137.469953","op":"plus","res":"6.48939716962106443000000843160000000000071137469953e+44","vof":"6.48939716962106443000000843160000000000071137469953e+44","num":6.489397169621065e+44,"isfinite":true},{"prec":60,"a":"115788","b":"13235938e-6","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-411929.59074","b":"730756e-12","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"921305e11","b":"-6566263545283.325","op":"times","res":"-6.049531435587253739125e+29","vof":"-6.049531435587253739125e+29","num":-6.0495314355872536e+29,"isfinite":true},{"prec":60,"a":"-492500.350823","b":"0.73","op":"times","res":"-359525.25610079","vof":"-359525.25610079","num":-359525.25610079,"isfinite":true},{"prec":60,"a":"-0.0913","b":"-50613e8","op":"minus","res":"5061299999999.9087","vof":"5061299999999.9087","num":5061299999999.909,"isfinite":true},{"prec":60,"a":"0.0561167","b":"947785e-10","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-26593.4292347376","b":"26419","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"63669853232064713775045409021007409","b":"2626224964247e-9","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"582290271620796233003277691069312457648685060309821717840722054","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"252214.28520","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"360425","b":"0","op":"pow","exp":-3,"res":"2.1357739179899748155e-17","vof":"2.1357739179899748155e-17","num":2.1357739179899747e-17,"isfinite":true},{"prec":60,"a":"43e8","b":"89.98","op":"plus","res":"4300000089.98","vof":"4300000089.98","num":4300000089.98,"isfinite":true},{"prec":60,"a":"877237.353366","b":"-240209.182802","op":"div","res":"-3.65197259793806706545326903243223331899672710331541307667847","vof":"-3.65197259793806706545326903243223331899672710331541307667847","num":-3.6519725979380673,"isfinite":true},{"prec":60,"a":".08","b":"0.82","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-583650.871387","b":"1787417116213542347513183014","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"650064.239150","b":"302414.905105","op":"plus","res":"952479.144255","vof":"952479.144255","num":952479.144255,"isfinite":true},{"prec":20,"a":"-501255.1941344","b":"777573","op":"plus","res":"276317.8058656","vof":"276317.8058656","num":276317.8058656,"isfinite":true},{"prec":20,"a":"660319708e10","b":"317363537785303528890685e11","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"6900519729752309600522522320800357413338235348206013965929818","b":"8402957488029234378e-1","op":"times","res":"5.7984773934415638745e+78","vof":"5.7984773934415638745e+78","num":5.798477393441564e+78,"isfinite":true},{"prec":20,"a":"0.23319612","b":"0","op":"pow","exp":3,"res":"0.012681305369258399829","vof":"0.012681305369258399829","num":0.0126813053692584,"isfinite":true},{"prec":60,"a":"-909199.892191","b":"0.46","op":"plus","res":"-909199.432191","vof":"-909199.432191","num":-909199.432191,"isfinite":true},{"prec":60,"a":"-166800e9","b":"418267.959510","op":"div","res":"-398787418.944080333771201034733543795751021569804200563686634","vof":"-398787418.944080333771201034733543795751021569804200563686634","num":-398787418.94408035,"isfinite":true},{"prec":60,"a":"403663743203515950752326","b":"-696167","op":"times","res":"-2.81017377114762088887394534442e+29","vof":"-2.81017377114762088887394534442e+29","num":-2.810173771147621e+29,"isfinite":true},{"prec":20,"a":"0.33024","b":"415319e-3","op":"plus","res":"415.64924","vof":"415.64924","num":415.64924,"isfinite":true},{"prec":20,"a":"78421e-4","b":"0","op":"pow","exp":2,"res":"61.49853241","vof":"61.49853241","num":61.49853241,"isfinite":true},{"prec":60,"a":"71686777328219433832412610554042147199076748566041299","b":"0","op":"pow","exp":1,"res":"7.1686777328219433832412610554042147199076748566041299e+52","vof":"7.1686777328219433832412610554042147199076748566041299e+52","num":7.168677732821944e+52,"isfinite":true},{"prec":60,"a":"-468955","b":"0","op":"pow","exp":-1,"res":"-0.00000213240076339947329701144033009563817423846637737096309880479","vof":"-0.00000213240076339947329701144033009563817423846637737096309880479","num":-0.0000021324007633994735,"isfinite":true},{"prec":20,"a":"882481990850009213198640","b":"734232705613302068525427476145615005490","op":"minus","res":"-7.3423270561330118604e+38","vof":"-7.3423270561330118604e+38","num":-7.342327056133013e+38,"isfinite":true},{"prec":60,"a":"-0.062","b":"0","op":"pow","exp":6,"res":"5.6800235584e-8","vof":"5.6800235584e-8","num":5.6800235584e-8,"isfinite":true},{"prec":20,"a":"-0.979492056184","b":"491166276127e9","op":"plus","res":"491166276127000000000","vof":"491166276127000000000","num":491166276127000000000,"isfinite":true},{"prec":20,"a":"188890","b":"0.468867301","op":"plus","res":"188890.468867301","vof":"188890.468867301","num":188890.468867301,"isfinite":true},{"prec":20,"a":"287543","b":"47e7","op":"times","res":"135145210000000","vof":"135145210000000","num":135145210000000,"isfinite":true},{"prec":20,"a":"705449","b":"837737e11","op":"plus","res":"83773700000705449","vof":"83773700000705449","num":83773700000705460,"isfinite":true},{"prec":20,"a":"13986500722260450345042972402965","b":"492978.853759","op":"minus","res":"1.3986500722260450345e+31","vof":"1.3986500722260450345e+31","num":1.398650072226045e+31,"isfinite":true},{"prec":20,"a":"7064160902.8791005381388375","b":"714127712239219927546171163e-15","op":"times","res":"5.0447130644627943393e+21","vof":"5.0447130644627943393e+21","num":5.044713064462794e+21,"isfinite":true},{"prec":20,"a":"434417.38083","b":"0.2","op":"minus","res":"434417.18083","vof":"434417.18083","num":434417.18083,"isfinite":true},{"prec":60,"a":"953874.873608","b":"0","op":"pow","exp":4,"res":"8.27876654652782098226922515083552100504685776896e+23","vof":"8.27876654652782098226922515083552100504685776896e+23","num":8.278766546527821e+23,"isfinite":true},{"prec":60,"a":"-7.270658","b":"0","op":"pow","exp":1,"res":"-7.270658","vof":"-7.270658","num":-7.270658,"isfinite":true},{"prec":60,"a":"447397","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"630669","b":"1582708884979873048682373144692413196475157874040707992723625","op":"times","res":"9.98165429781371555739463588790019538207791341263379269063016e+65","vof":"9.98165429781371555739463588790019538207791341263379269063016e+65","num":9.981654297813716e+65,"isfinite":true},{"prec":60,"a":"118527","b":"0.99995","op":"times","res":"118521.07365","vof":"118521.07365","num":118521.07365,"isfinite":true},{"prec":20,"a":"845494e-7","b":"0","op":"pow","exp":-5,"res":"231444.75860042217865","vof":"231444.75860042217865","num":231444.75860042218,"isfinite":true},{"prec":60,"a":"843783.946425","b":"698645.59051","op":"minus","res":"145138.355915","vof":"145138.355915","num":145138.355915,"isfinite":true},{"prec":60,"a":"-2.88011373","b":"0","op":"pow","exp":11,"res":"-113111.304950925914079928876158232673702083916901777862683679","vof":"-113111.304950925914079928876158232673702083916901777862683679","num":-113111.30495092591,"isfinite":true},{"prec":60,"a":"51.692","b":"0","op":"pow","exp":7,"res":"986196256297.405744904140097896448","vof":"986196256297.405744904140097896448","num":986196256297.4058,"isfinite":true},{"prec":20,"a":".840500184351","b":"877848","op":"plus","res":"877848.840500184351","vof":"877848.840500184351","num":877848.8405001843,"isfinite":true},{"prec":20,"a":"-934670e-6","b":"237898736315072522066182435043733063541","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"0504651106716356.5530971139","b":"0","op":"pow","exp":2,"res":"2.5467273951004349013477922125112496631420450957321e+29","vof":"2.5467273951004349013477922125112496631420450957321e+29","num":2.5467273951004348e+29,"isfinite":true},{"prec":60,"a":"-4396.55493200179251514343","b":"6060163855923208e-19","op":"div","res":"-7254844.97866274182257618634099837951667060461736864447412014","vof":"-7254844.97866274182257618634099837951667060461736864447412014","num":-7254844.978662741,"isfinite":true},{"prec":60,"a":"6312.950525133559373809","b":"6894151016959707161387946e-10","op":"plus","res":"689415101702283.666663928159373809","vof":"689415101702283.666663928159373809","num":689415101702283.6,"isfinite":true},{"prec":20,"a":"570499085237454128025491018440391691090","b":"-23434","op":"times","res":"-1.3369075563454500036e+43","vof":"-1.3369075563454500036e+43","num":-1.33690755634545e+43,"isfinite":true},{"prec":60,"a":"19868","b":"-184638","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-584145","b":"40894","op":"div","res":"-14.2843693451362058003619112828287768376778989582823886144667","vof":"-14.2843693451362058003619112828287768376778989582823886144667","num":-14.284369345136206,"isfinite":true},{"prec":60,"a":"9595258697914380429e17","b":"121467e9","op":"plus","res":"9.59525869791438042900121467e+35","vof":"9.59525869791438042900121467e+35","num":9.59525869791438e+35,"isfinite":true},{"prec":20,"a":"-94099e-8","b":"-0.215362789575","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-0.0314223","b":"408676e9","op":"div","res":"-7.68880482338086895242196752439585392829527547494836985778465e-17","vof":"-7.68880482338086895242196752439585392829527547494836985778465e-17","num":-7.688804823380869e-17,"isfinite":true},{"prec":60,"a":"902435.41640612","b":"0","op":"pow","exp":-1,"res":"0.0000011081125383824401411924677941262391451284218641308790484561","vof":"0.0000011081125383824401411924677941262391451284218641308790484561","num":0.0000011081125383824402,"isfinite":true},{"prec":60,"a":"7226053316298552859424263899289302768710323782","b":"636634","op":"div","res":"1.13504043395397557457255878562711114529075163783272649591445e+40","vof":"1.13504043395397557457255878562711114529075163783272649591445e+40","num":1.1350404339539755e+40,"isfinite":true},{"prec":60,"a":"0.4522844","b":"-723167","op":"div","res":"-6.25421790540774122713010964272429466499439271980054399606177e-7","vof":"-6.25421790540774122713010964272429466499439271980054399606177e-7","num":-6.254217905407741e-7,"isfinite":true},{"prec":20,"a":"-391404.45490","b":"2844649512845669467280072864","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"47489024044413408674382683305787394689370393909318330507843010436","b":"7654044218964117883484643717e3","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"56232542185865447721010e15","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"0.9720065426","b":"-157931e4","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"19678.236594","b":"638994e7","op":"plus","res":"6389940019678.236594","vof":"6389940019678.236594","num":6389940019678.236,"isfinite":true},{"prec":20,"a":"452425e-5","b":"0","op":"pow","exp":-1,"res":"0.22103111012875062165","vof":"0.22103111012875062165","num":0.22103111012875062,"isfinite":true},{"prec":20,"a":"2e-13","b":"0","op":"pow","exp":11,"res":"2.048e-140","vof":"2.048e-140","num":2.048e-140,"isfinite":true},{"prec":20,"a":"-143097e-5","b":"60263157e16","op":"div","res":"-2.3745354064341501392e-24","vof":"-2.3745354064341501392e-24","num":-2.3745354064341502e-24,"isfinite":true},{"prec":60,"a":"761024","b":"0.279347944073","op":"minus","res":"761023.720652055927","vof":"761023.720652055927","num":761023.7206520559,"isfinite":true},{"prec":60,"a":"47292e0","b":"166667","op":"div","res":"0.283751432497135005729988540022919954160091679816640366719267","vof":"0.283751432497135005729988540022919954160091679816640366719267","num":0.283751432497135,"isfinite":true},{"prec":60,"a":"539937194e12","b":"0","op":"pow","exp":-2,"res":"3.43015313924330636743183060654130217171910916283782751949047e-42","vof":"3.43015313924330636743183060654130217171910916283782751949047e-42","num":3.430153139243306e-42,"isfinite":true},{"prec":20,"a":"-178005.23019","b":"0","op":"pow","exp":3,"res":"-5640249154627532.9621","vof":"-5640249154627532.9621","num":-5640249154627533,"isfinite":true},{"prec":20,"a":"2509.924163269039208939781","b":"74.530145509601499","op":"times","res":"187065.01310650628223","vof":"187065.01310650628223","num":187065.0131065063,"isfinite":true},{"prec":60,"a":"-481410","b":"274216.311115","op":"div","res":"-1.75558484483480540602851804211865582699183266270378512891986","vof":"-1.75558484483480540602851804211865582699183266270378512891986","num":-1.7555848448348055,"isfinite":true},{"prec":60,"a":"0.1","b":"484840390e19","op":"plus","res":"4.8484039000000000000000000001e+27","vof":"4.8484039000000000000000000001e+27","num":4.8484039e+27,"isfinite":true},{"prec":20,"a":"0.4555313298","b":"0","op":"pow","exp":-1,"res":"2.1952386906934540334","vof":"2.1952386906934540334","num":2.1952386906934542,"isfinite":true},{"prec":20,"a":"-34354130927296.9923373521","b":"-997005e8","op":"minus","res":"65346369072703.007663","vof":"65346369072703.007663","num":65346369072703.01,"isfinite":true},{"prec":20,"a":"87029480030395244169131562727651357037910381106567628","b":"2874155927045989273402046e2","op":"minus","res":"8.7029480030395244169e+52","vof":"8.7029480030395244169e+52","num":8.702948003039524e+52,"isfinite":true},{"prec":60,"a":"-300015","b":"-0.36","op":"times","res":"108005.4","vof":"108005.4","num":108005.4,"isfinite":true},{"prec":60,"a":"5118027155922592097039302006e-3","b":"52370033447736220e-17","op":"div","res":"9.77281628248382789123254685459083690767598019884134197463517e+24","vof":"9.77281628248382789123254685459083690767598019884134197463517e+24","num":9.772816282483828e+24,"isfinite":true},{"prec":20,"a":"464444.413421","b":"470009283e8","op":"div","res":"9.8816008581047536459e-12","vof":"9.8816008581047536459e-12","num":9.881600858104754e-12,"isfinite":true},{"prec":60,"a":"91238015e-20","b":"8e2","op":"plus","res":"800.00000000000091238015","vof":"800.00000000000091238015","num":800.0000000000009,"isfinite":true},{"prec":60,"a":"-618506e0","b":"-871072","op":"times","res":"538763258432","vof":"538763258432","num":538763258432,"isfinite":true},{"prec":20,"a":".688","b":"0","op":"pow","exp":6,"res":"0.106054873287491584","vof":"0.106054873287491584","num":0.10605487328749158,"isfinite":true},{"prec":20,"a":"-758596","b":"2228857923937394942e12","op":"plus","res":"2.228857923937394942e+30","vof":"2.228857923937394942e+30","num":2.2288579239373948e+30,"isfinite":true},{"prec":60,"a":"-831.955041185277","b":"0","op":"pow","exp":9,"res":"-1.90940791732647152172452987280784607873147953134104518052627e+26","vof":"-1.90940791732647152172452987280784607873147953134104518052627e+26","num":-1.9094079173264715e+26,"isfinite":true},{"prec":20,"a":"554808.609204","b":"-815535.991837","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"7743e3","b":"-.9315","op":"plus","res":"7742999.0685","vof":"7742999.0685","num":7742999.0685,"isfinite":true},{"prec":60,"a":"-943356","b":"300e1","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"7406216690079846147e5","b":"-07.97865","op":"minus","res":"7.406216690079846147e+23","vof":"7.406216690079846147e+23","num":7.406216690079846e+23,"isfinite":true},{"prec":20,"a":"0.648","b":"456730.397638","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"557217187.180086644","b":"0.25","op":"times","res":"139304296.795021661","vof":"139304296.795021661","num":139304296.79502165,"isfinite":true},{"prec":20,"a":"261375e7","b":"0","op":"pow","exp":3,"res":"1.7856327287109375e+37","vof":"1.7856327287109375e+37","num":1.7856327287109376e+37,"isfinite":true},{"prec":60,"a":"9816822939588156388e8","b":"0.62186145666","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"58668988373897620468467330792581087043144685","b":"298348e-2","op":"div","res":"1.96646159430925028719707625968939248941319147438561679649269e+40","vof":"1.96646159430925028719707625968939248941319147438561679649269e+40","num":1.9664615943092502e+40,"isfinite":true},{"prec":20,"a":"5312531763250338713004401969628822","b":"705671479208285292134600091126136384076318621352","op":"minus","res":"-7.056714792082799796e+47","vof":"-7.056714792082799796e+47","num":-7.0567147920828e+47,"isfinite":true},{"prec":20,"a":"0.519609459","b":"0","op":"pow","exp":-1,"res":"1.924522317058127304","vof":"1.924522317058127304","num":1.9245223170581274,"isfinite":true},{"prec":60,"a":"-119.973","b":"0","op":"pow","exp":8,"res":"42920833817205663.150444365323508154656481","vof":"42920833817205663.150444365323508154656481","num":42920833817205660,"isfinite":true},{"prec":60,"a":"54918067420263696855865053919220994797672772803420086399","b":"0.77478765883","op":"plus","res":"5.49180674202636968558650539192209947976727728034200863997748e+55","vof":"5.49180674202636968558650539192209947976727728034200863997748e+55","num":5.49180674202637e+55,"isfinite":true},{"prec":60,"a":"4058779221246370137386544e7","b":"0","op":"pow","exp":-1,"res":"2.46379501197140737121368113625803935574237286542978295584235e-32","vof":"2.46379501197140737121368113625803935574237286542978295584235e-32","num":2.4637950119714075e-32,"isfinite":true},{"prec":60,"a":"288180","b":"716328e-3","op":"times","res":"206431403.04","vof":"206431403.04","num":206431403.04,"isfinite":true},{"prec":60,"a":"-1","b":"503998e-3","op":"minus","res":"-504.998","vof":"-504.998","num":-504.998,"isfinite":true},{"prec":60,"a":"22203661838521e4","b":"617562e4","op":"times","res":"1.3712137812320705802e+27","vof":"1.3712137812320705802e+27","num":1.3712137812320705e+27,"isfinite":true},{"prec":60,"a":"758e-12","b":"792468","op":"div","res":"9.56505499275680532210764346320608529303391430316429180736635e-16","vof":"9.56505499275680532210764346320608529303391430316429180736635e-16","num":9.565054992756806e-16,"isfinite":true},{"prec":60,"a":"1052110454366043452246419","b":"99481e-4","op":"div","res":"1.05759939522727299911180929021622219318261778631095385048401e+23","vof":"1.05759939522727299911180929021622219318261778631095385048401e+23","num":1.057599395227273e+23,"isfinite":true},{"prec":20,"a":"-608102e-3","b":"0.1432","op":"minus","res":"-608.2452","vof":"-608.2452","num":-608.2452,"isfinite":true},{"prec":60,"a":"898559348009657838038613415693181759187237328284","b":"974055.561534","op":"div","res":"9.22492908509812023848579819316939494041851313310916356127626e+41","vof":"9.22492908509812023848579819316939494041851313310916356127626e+41","num":9.22492908509812e+41,"isfinite":true},{"prec":20,"a":"-0.01","b":"860574e0","op":"div","res":"-1.1620151201407432714e-8","vof":"-1.1620151201407432714e-8","num":-1.1620151201407432e-8,"isfinite":true},{"prec":20,"a":"-0.6033113678","b":"-0.1464092","op":"div","res":"4.1207203358805320977","vof":"4.1207203358805320977","num":4.120720335880532,"isfinite":true},{"prec":60,"a":"878470","b":"74704495398910611753538833151849643366","op":"plus","res":"7.4704495398910611753538833151850521836e+37","vof":"7.4704495398910611753538833151850521836e+37","num":7.470449539891061e+37,"isfinite":true},{"prec":20,"a":"0.415085","b":"795939.5122294202706327444","op":"minus","res":"-795939.09714442027063","vof":"-795939.09714442027063","num":-795939.0971444203,"isfinite":true},{"prec":20,"a":"0.99","b":"92204954841592857490186342241486279165053421323977279358441","op":"div","res":"1.0736950109685640931e-59","vof":"1.0736950109685640931e-59","num":1.0736950109685641e-59,"isfinite":true},{"prec":20,"a":"1675062418487652650712608769898415227246795195553352007904234","b":"0","op":"pow","exp":-1,"res":"5.9699267857902292083e-61","vof":"5.9699267857902292083e-61","num":5.969926785790229e-61,"isfinite":true},{"prec":60,"a":"-.6199153556179514119911","b":"0","op":"pow","exp":5,"res":"-0.0915507635816039369392903871823333106916070629400411483770056","vof":"-0.0915507635816039369392903871823333106916070629400411483770056","num":-0.09155076358160394,"isfinite":true},{"prec":20,"a":"-0.44798","b":"7714155590789287037304938293561399539681874523525581051225","op":"div","res":"-5.8072461039661783549e-59","vof":"-5.8072461039661783549e-59","num":-5.807246103966178e-59,"isfinite":true},{"prec":20,"a":"97621967049025628650336763472762206112253273","b":"0","op":"pow","exp":-1,"res":"1.0243596090394298878e-44","vof":"1.0243596090394298878e-44","num":1.0243596090394299e-44,"isfinite":true},{"prec":60,"a":"967958e10","b":"0","op":"pow","exp":1,"res":"9679580000000000","vof":"9679580000000000","num":9679580000000000,"isfinite":true},{"prec":60,"a":"6819220721384721957325762560531081152332644795752769449414","b":"5.456934397907296","op":"div","res":"1.24964315568826614221479735387849933361551787487262045302055e+57","vof":"1.24964315568826614221479735387849933361551787487262045302055e+57","num":1.2496431556882661e+57,"isfinite":true},{"prec":60,"a":"4e2","b":"-143212","op":"minus","res":"143612","vof":"143612","num":143612,"isfinite":true},{"prec":60,"a":"3675088130947762833695703428821398646543725211147","b":"-152158.480558","op":"times","res":"-5.59195825921751729244482677462454722814490926437205244380026e+53","vof":"-5.59195825921751729244482677462454722814490926437205244380026e+53","num":-5.591958259217517e+53,"isfinite":true},{"prec":20,"a":"-723782.929417","b":"52816837037489431743487745e19","op":"minus","res":"-5.2816837037489431743e+44","vof":"-5.2816837037489431743e+44","num":-5.281683703748943e+44,"isfinite":true},{"prec":60,"a":"749072969665413946000745042672563959383","b":"-920094e2","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-0.169","b":"521781","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"0.62764231698","b":"-123369e-2","op":"plus","res":"-1233.06235768302","vof":"-1233.06235768302","num":-1233.06235768302,"isfinite":true},{"prec":60,"a":"80334090220870858836399518e16","b":"486663","op":"times","res":"3.9095629349159674773898698628434e+47","vof":"3.9095629349159674773898698628434e+47","num":3.9095629349159675e+47,"isfinite":true},{"prec":20,"a":"3433157160756338780424975990784365189470567456028184","b":"-8146e-7","op":"times","res":"-2.7966498231521135705e+48","vof":"-2.7966498231521135705e+48","num":-2.7966498231521136e+48,"isfinite":true},{"prec":20,"a":"39562324.482899636264","b":"-1902168763449713886.48435","op":"plus","res":"-1902168763410151562","vof":"-1902168763410151562","num":-1902168763410151700,"isfinite":true},{"prec":60,"a":"940020592139529980586273675069338243923437776970","b":"336415","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"0.72711036","b":"-501246.607767","op":"plus","res":"-501245.88065664","vof":"-501245.88065664","num":-501245.88065664,"isfinite":true},{"prec":60,"a":"26644266806859137e-5","b":"-154538e1","op":"div","res":"-172412.395701116469735599011246424827550505377318200054355563","vof":"-172412.395701116469735599011246424827550505377318200054355563","num":-172412.39570111647,"isfinite":true},{"prec":60,"a":"6179719240676322.32300262","b":"0","op":"pow","exp":4,"res":"1.45839436641716086554729043843397315951643820169022820458937e+63","vof":"1.45839436641716086554729043843397315951643820169022820458937e+63","num":1.4583943664171608e+63,"isfinite":true},{"prec":60,"a":"-0.12","b":"791918830.09577509633128","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"700439.88539","b":"-809222","op":"div","res":"-0.865571975786619740936356154429810361062848019455724139976422","vof":"-0.865571975786619740936356154429810361062848019455724139976422","num":-0.8655719757866197,"isfinite":true},{"prec":60,"a":"-0.196046029","b":"632848e6","op":"plus","res":"632847999999.803953971","vof":"632847999999.803953971","num":632847999999.804,"isfinite":true},{"prec":60,"a":"8022650839e11","b":"758903763850459977291695e-9","op":"plus","res":"802265842803763850459.977291695","vof":"802265842803763850459.977291695","num":802265842803763800000,"isfinite":true},{"prec":20,"a":"197119","b":"14319","op":"minus","res":"182800","vof":"182800","num":182800,"isfinite":true},{"prec":60,"a":"0.656223718","b":"845362","op":"times","res":"554746.594695916","vof":"554746.594695916","num":554746.594695916,"isfinite":true},{"prec":60,"a":"70024654186871967950077540662162603410384","b":"41873566526831175797378665159e-19","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"45311938882586482411788","b":"111015","op":"times","res":"5.03030489505033834494464482e+27","vof":"5.03030489505033834494464482e+27","num":5.030304895050339e+27,"isfinite":true},{"prec":60,"a":"592744","b":"0.5195","op":"minus","res":"592743.4805","vof":"592743.4805","num":592743.4805,"isfinite":true},{"prec":20,"a":"-.2","b":"501892","op":"plus","res":"501891.8","vof":"501891.8","num":501891.8,"isfinite":true},{"prec":20,"a":"-0.5","b":"-523499.815901","op":"minus","res":"523499.315901","vof":"523499.315901","num":523499.315901,"isfinite":true},{"prec":60,"a":"5897287115958859e-18","b":"410466","op":"div","res":"1.43672974520638956697996910828180653208791958408248186207871e-8","vof":"1.43672974520638956697996910828180653208791958408248186207871e-8","num":1.4367297452063895e-8,"isfinite":true},{"prec":20,"a":"163e18","b":"-7.9441523615987390458164","op":"minus","res":"163000000000000000010","vof":"163000000000000000010","num":163000000000000000000,"isfinite":true},{"prec":20,"a":"661524.158049","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"370354","b":"8696e6","op":"minus","res":"-8695629646","vof":"-8695629646","num":-8695629646,"isfinite":true},{"prec":60,"a":"-0.60717","b":"138751.26011","op":"times","res":"-84245.6026009887","vof":"-84245.6026009887","num":-84245.6026009887,"isfinite":true},{"prec":60,"a":"-0.38","b":"-465.45","op":"minus","res":"465.07","vof":"465.07","num":465.07,"isfinite":true},{"prec":20,"a":"0.5071394","b":"708183e7","op":"minus","res":"-7081829999999.4928606","vof":"-7081829999999.4928606","num":-7081829999999.493,"isfinite":true},{"prec":20,"a":"5764339e-12","b":"-164217","op":"div","res":"-3.5101962646985391281e-11","vof":"-3.5101962646985391281e-11","num":-3.510196264698539e-11,"isfinite":true},{"prec":60,"a":"6413730e-15","b":"-880963","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-4077734.97411941","b":"-251388e9","op":"div","res":"1.62208815620451652425732334081181281524973347972059127722883e-8","vof":"1.62208815620451652425732334081181281524973347972059127722883e-8","num":1.6220881562045164e-8,"isfinite":true},{"prec":60,"a":"2815113202561151075022801541755035339823703768392544287168","b":"-906580.356615","op":"times","res":"-2.55212633108948307293906204098065175134930107357943216516795e+63","vof":"-2.55212633108948307293906204098065175134930107357943216516795e+63","num":-2.552126331089483e+63,"isfinite":true},{"prec":60,"a":"298757e-5","b":"0","op":"pow","exp":3,"res":"26.665778623604093","vof":"26.665778623604093","num":26.665778623604094,"isfinite":true},{"prec":60,"a":"051863.21478252371315565","b":"-12622e5","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"80718.2211","b":"897020837634913747926e14","op":"div","res":"8.9984778182881193458e-31","vof":"8.9984778182881193458e-31","num":8.998477818288119e-31,"isfinite":true},{"prec":60,"a":"-99.7","b":"-266942.548842","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-121352","b":"3209849611805081295972685870368596339432045453626593","op":"times","res":"-3.89521670091770225428877375740969902982757579888494313736e+56","vof":"-3.89521670091770225428877375740969902982757579888494313736e+56","num":-3.895216700917702e+56,"isfinite":true},{"prec":60,"a":"935696404914023e-14","b":"4973e18","op":"minus","res":"-4.97299999999999999999064303595085977e+21","vof":"-4.97299999999999999999064303595085977e+21","num":-4.973e+21,"isfinite":true},{"prec":60,"a":"-931280","b":"-971841","op":"div","res":"0.958263748905427945517836765479126729578192317467569283452746","vof":"0.958263748905427945517836765479126729578192317467569283452746","num":0.958263748905428,"isfinite":true},{"prec":20,"a":"572851.630464","b":"-0.6050887529","op":"div","res":"-946723.31574252931383","vof":"-946723.31574252931383","num":-946723.3157425293,"isfinite":true},{"prec":20,"a":"-884292.74143232877842","b":"5602071994228e-4","op":"plus","res":"559322906.68136767122","vof":"559322906.68136767122","num":559322906.6813676,"isfinite":true},{"prec":20,"a":"1","b":"459224117966092209869976e-6","op":"times","res":"459224117966092209.87","vof":"459224117966092209.87","num":459224117966092200,"isfinite":true},{"prec":20,"a":"-453565","b":"71851000500893282874041756018296443853115978141837801845","op":"plus","res":"7.1851000500893282874e+55","vof":"7.1851000500893282874e+55","num":7.185100050089329e+55,"isfinite":true},{"prec":20,"a":"34e-5","b":"0","op":"pow","exp":-4,"res":"74831479508147.651489","vof":"74831479508147.651489","num":74831479508147.66,"isfinite":true},{"prec":20,"a":"790194.391155","b":"20e9","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-837302e-1","b":"-3788814456.783109","op":"times","res":"317238192229341.07319","vof":"317238192229341.07319","num":317238192229341.06,"isfinite":true},{"prec":20,"a":"-4393.0","b":"-91998e-9","op":"plus","res":"-4393.000091998","vof":"-4393.000091998","num":-4393.000091998,"isfinite":true},{"prec":20,"a":"5176613729925993713902e3","b":"0","op":"pow","exp":4,"res":"7.1809687952526014307e+98","vof":"7.1809687952526014307e+98","num":7.180968795252602e+98,"isfinite":true},{"prec":20,"a":"35770966704000002768359042636296350412077892","b":"5399293350464599441288718e-19","op":"div","res":"6.625120063336061503e+37","vof":"6.625120063336061503e+37","num":6.625120063336061e+37,"isfinite":true},{"prec":20,"a":"-2238","b":".6015025661852464498317","op":"plus","res":"-2237.3984974338147536","vof":"-2237.3984974338147536","num":-2237.3984974338146,"isfinite":true},{"prec":20,"a":"612162295392242547099","b":"823374.959846","op":"div","res":"743479368751678.29963","vof":"743479368751678.29963","num":743479368751678.2,"isfinite":true},{"prec":20,"a":"-0.6077","b":"-0.4","op":"times","res":"0.24308","vof":"0.24308","num":0.24308,"isfinite":true},{"prec":60,"a":"0.007","b":"0.4","op":"times","res":"0.0028","vof":"0.0028","num":0.0028,"isfinite":true},{"prec":60,"a":"-863596e11","b":"0","op":"pow","exp":1,"res":"-86359600000000000","vof":"-86359600000000000","num":-86359600000000000,"isfinite":true},{"prec":60,"a":"-51494.661768","b":"-.8","op":"minus","res":"-51493.861768","vof":"-51493.861768","num":-51493.861768,"isfinite":true},{"prec":60,"a":"-776986e5","b":"-859602.178289","op":"div","res":"90389.0217619685611252500640299712357119438486104536460953207","vof":"90389.0217619685611252500640299712357119438486104536460953207","num":90389.02176196856,"isfinite":true},{"prec":20,"a":"-0.38967759","b":"0","op":"pow","exp":-7,"res":"-732.92913446870213963","vof":"-732.92913446870213963","num":-732.9291344687022,"isfinite":true},{"prec":20,"a":"-576396482032.89435","b":"-61909e5","op":"times","res":"3.5684129806174456314e+21","vof":"3.5684129806174456314e+21","num":3.5684129806174456e+21,"isfinite":true},{"prec":20,"a":"964580","b":"923274.525698","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-570329621488317.928116","b":"22526","op":"times","res":"-12847245053645849648.741016","vof":"-12847245053645849648.741016","num":-12847245053645850000,"isfinite":true},{"prec":20,"a":"26124180736475169558033980779890836531187","b":"743700283831e-9","op":"minus","res":"2.6124180736475169558e+40","vof":"2.6124180736475169558e+40","num":2.612418073647517e+40,"isfinite":true},{"prec":20,"a":"44900356e-15","b":"86095987927182806257003328696610608186732909884381","op":"div","res":"5.21515079633853143e-58","vof":"5.21515079633853143e-58","num":5.215150796338531e-58,"isfinite":true},{"prec":60,"a":"-424190","b":"2.28001","op":"minus","res":"-424192.28001","vof":"-424192.28001","num":-424192.28001,"isfinite":true},{"prec":60,"a":"-07.630312374053695775517483","b":"-211756.272135","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"57895157.2190291929668529","b":"0","op":"pow","exp":-2,"res":"2.98342774855120776596282718471355191445440775119103204544954e-16","vof":"2.98342774855120776596282718471355191445440775119103204544954e-16","num":2.983427748551208e-16,"isfinite":true},{"prec":60,"a":"8821548130659814668231520777954047308139187145604424348096388","b":"0","op":"pow","exp":-3,"res":"1.45668475805523759791023920780075120118351170742372619745503e-183","vof":"1.45668475805523759791023920780075120118351170742372619745503e-183","num":1.4566847580552375e-183,"isfinite":true},{"prec":20,"a":"719314918434202063987665567","b":"996878.236000","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"342756154119187680878433762864","b":"0","op":"pow","exp":4,"res":"1.38019689107706020475105801852441764431907571453479265692837e+118","vof":"1.38019689107706020475105801852441764431907571453479265692837e+118","num":1.3801968910770602e+118,"isfinite":true},{"prec":20,"a":"-0.249735119","b":"1531747715315710830096064273606050294","op":"times","res":"-3.8253119796234716672e+35","vof":"-3.8253119796234716672e+35","num":-3.8253119796234716e+35,"isfinite":true},{"prec":20,"a":"387114853513582721117726202038e19","b":"215189e7","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"1624629383e-14","b":"257775e2","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"4555725205404316054567548e11","b":"-0.981570885284","op":"plus","res":"4.55572520540431605456754799999999999018429114716e+35","vof":"4.55572520540431605456754799999999999018429114716e+35","num":4.555725205404316e+35,"isfinite":true},{"prec":60,"a":"-.3","b":"161875.259421","op":"minus","res":"-161875.559421","vof":"-161875.559421","num":-161875.559421,"isfinite":true},{"prec":60,"a":"-292678","b":"0","op":"pow","exp":1,"res":"-292678","vof":"-292678","num":-292678,"isfinite":true},{"prec":60,"a":"7618611621447575402793116295043","b":"-645755e-11","op":"times","res":"-4.919756547607879054230668813105492465e+25","vof":"-4.919756547607879054230668813105492465e+25","num":-4.919756547607879e+25,"isfinite":true},{"prec":20,"a":"9406225976762740218621642545234261682960","b":"0","op":"pow","exp":-2,"res":"1.1302361238189690617e-80","vof":"1.1302361238189690617e-80","num":1.130236123818969e-80,"isfinite":true},{"prec":20,"a":"93554463847334533278871184979723820863739241592376748715155606994","b":"18232225163179095960","op":"plus","res":"9.3554463847334533279e+64","vof":"9.3554463847334533279e+64","num":9.355446384733453e+64,"isfinite":true},{"prec":20,"a":"0.130196119","b":"997826942721088114029573327431784915694120","op":"times","res":"1.299131953759209719e+41","vof":"1.299131953759209719e+41","num":1.2991319537592097e+41,"isfinite":true},{"prec":20,"a":"-730819e7","b":"280058654089324910735320000902700216763290628310642773338","op":"minus","res":"-2.8005865408932491074e+56","vof":"-2.8005865408932491074e+56","num":-2.800586540893249e+56,"isfinite":true},{"prec":60,"a":".4520","b":"970491e2","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"710963.87795","b":"-0.9999","op":"times","res":"-710892.781562205","vof":"-710892.781562205","num":-710892.781562205,"isfinite":true},{"prec":60,"a":"-32666473.704360829","b":"0","op":"pow","exp":-2,"res":"9.3712060882034930501820751984097460339612930915850740402491e-16","vof":"9.3712060882034930501820751984097460339612930915850740402491e-16","num":9.371206088203493e-16,"isfinite":true},{"prec":20,"a":"-9190.897909225559910104","b":"6611692559000793216692965294627124015407904133930006563596301280","op":"div","res":"-1.3900975925920177471e-60","vof":"-1.3900975925920177471e-60","num":-1.3900975925920179e-60,"isfinite":true},{"prec":60,"a":"171134e-10","b":"46769758169615874450586e-3","op":"minus","res":"-46769758169615874450.5859828866","vof":"-46769758169615874450.5859828866","num":-46769758169615880000,"isfinite":true},{"prec":20,"a":"-353906e12","b":"-0.23920390639","op":"div","res":"1479515971712388220.9","vof":"1479515971712388220.9","num":1479515971712388000,"isfinite":true},{"prec":20,"a":"6427831043725165628103471678853283375","b":"0.548","op":"times","res":"3.5224514119613907642e+36","vof":"3.5224514119613907642e+36","num":3.522451411961391e+36,"isfinite":true},{"prec":20,"a":"2.9","b":"0","op":"pow","exp":12,"res":"353814.783205469041","vof":"353814.783205469041","num":353814.783205469,"isfinite":true},{"prec":60,"a":"-0.8614198142","b":"237119.644154","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"847.169935","b":"84893725408342174873829740","op":"plus","res":"8.4893725408342174874e+25","vof":"8.4893725408342174874e+25","num":8.489372540834218e+25,"isfinite":true},{"prec":20,"a":"68443e9","b":"34998416190.13","op":"minus","res":"68408001583809.87","vof":"68408001583809.87","num":68408001583809.87,"isfinite":true},{"prec":20,"a":"-218125.56566","b":"367703.630695","op":"plus","res":"149578.065035","vof":"149578.065035","num":149578.065035,"isfinite":true},{"prec":20,"a":"652680.2","b":"-245985","op":"div","res":"-2.6533333333333333333","vof":"-2.6533333333333333333","num":-2.6533333333333333,"isfinite":true},{"prec":60,"a":"-310321","b":"322410.556055","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"398293356849607895792381","b":"-66259e9","op":"plus","res":"3.9829335678334889579e+23","vof":"3.9829335678334889579e+23","num":3.982933567833489e+23,"isfinite":true},{"prec":60,"a":"1e18","b":"-248220e-9","op":"times","res":"-248220000000000","vof":"-248220000000000","num":-248220000000000,"isfinite":true},{"prec":60,"a":"5e2","b":"-84073372554860.08271702","op":"div","res":"-5.94718618756178567496910650990261993752730340967398102295205e-12","vof":"-5.94718618756178567496910650990261993752730340967398102295205e-12","num":-5.947186187561786e-12,"isfinite":true},{"prec":60,"a":"85e-6","b":"707505050246382637907762100e-6","op":"times","res":"60137929270942524.2221597785","vof":"60137929270942524.2221597785","num":60137929270942530,"isfinite":true},{"prec":20,"a":"0.259163","b":"0","op":"pow","exp":11,"res":"3.5424439251472646513e-7","vof":"3.5424439251472646513e-7","num":3.542443925147265e-7,"isfinite":true},{"prec":60,"a":"-366470.173855","b":"316957e-10","op":"times","res":"-11.6155286894559235","vof":"-11.6155286894559235","num":-11.615528689455923,"isfinite":true},{"prec":20,"a":"-806102e9","b":"156973.852042","op":"minus","res":"-806102000156973.85204","vof":"-806102000156973.85204","num":-806102000156973.9,"isfinite":true},{"prec":60,"a":"-776628e3","b":"311427.29831","op":"minus","res":"-776939427.29831","vof":"-776939427.29831","num":-776939427.29831,"isfinite":true},{"prec":20,"a":"-0.6655791","b":"6203902772853884265721561600626948","op":"plus","res":"6.2039027728538842657e+33","vof":"6.2039027728538842657e+33","num":6.203902772853884e+33,"isfinite":true},{"prec":60,"a":"806745.459","b":"-0.346","op":"times","res":"-279133.928814","vof":"-279133.928814","num":-279133.928814,"isfinite":true},{"prec":60,"a":"85632741856340389503190e3","b":"0","op":"pow","exp":1,"res":"8.563274185634038950319e+25","vof":"8.563274185634038950319e+25","num":8.563274185634039e+25,"isfinite":true},{"prec":20,"a":"-1","b":"-601710e7","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"0.5961151","b":"0","op":"pow","exp":11,"res":"0.00337777994151852171375149133937406624715958966513470444273237","vof":"0.00337777994151852171375149133937406624715958966513470444273237","num":0.0033777799415185216,"isfinite":true},{"prec":60,"a":"-492150e-12","b":"0","op":"pow","exp":-6,"res":"7.03744580429201420654591644626566147526215203645808423933674e+37","vof":"7.03744580429201420654591644626566147526215203645808423933674e+37","num":7.037445804292015e+37,"isfinite":true},{"prec":20,"a":"54916804496511001601415e15","b":"552358.524248","op":"plus","res":"5.4916804496511001601e+37","vof":"5.4916804496511001601e+37","num":5.4916804496511e+37,"isfinite":true},{"prec":60,"a":"352032792383392264693712370043961782","b":"41888750911747281822513879","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"57782.83494119055087","b":"-897222.47444","op":"plus","res":"-839439.63949880944913","vof":"-839439.63949880944913","num":-839439.6394988095,"isfinite":true},{"prec":60,"a":"-0.9801817252","b":"607694e-6","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-915849e9","b":"400481011816382352841e-14","op":"plus","res":"-915848995995189.88183617647159","vof":"-915848995995189.88183617647159","num":-915848995995189.9,"isfinite":true},{"prec":20,"a":"37185116298869839806310675018530296152281024738543","b":"-0.4204066","op":"minus","res":"3.7185116298869839806e+49","vof":"3.7185116298869839806e+49","num":3.718511629886984e+49,"isfinite":true},{"prec":20,"a":"-561520.943273","b":"3917173003584160538906903245","op":"div","res":"-1.4334851760675770508e-22","vof":"-1.4334851760675770508e-22","num":-1.4334851760675771e-22,"isfinite":true},{"prec":20,"a":"41809e-13","b":"-0594.4357599457318","op":"times","res":"-0.0000024852764687571100826","vof":"-0.0000024852764687571100826","num":-0.00000248527646875711,"isfinite":true},{"prec":20,"a":"0.987179","b":"151335.770277","op":"div","res":"0.0000065231042085628542031","vof":"0.0000065231042085628542031","num":0.0000065231042085628545,"isfinite":true},{"prec":20,"a":"-391608","b":"-019226553002790247683503.76","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-43393.780906","b":"93487061277334488323342334538506221997663","op":"plus","res":"9.3487061277334488323e+40","vof":"9.3487061277334488323e+40","num":9.348706127733448e+40,"isfinite":true},{"prec":60,"a":"8105375717488606398520522544","b":"178132e2","op":"times","res":"1.443826787307680434981257721807808e+35","vof":"1.443826787307680434981257721807808e+35","num":1.4438267873076804e+35,"isfinite":true},{"prec":60,"a":"323656.131758","b":"647708e5","op":"div","res":"0.0000049969451011566940658444854780240478734244443483792079146776","vof":"0.0000049969451011566940658444854780240478734244443483792079146776","num":0.000004996945101156694,"isfinite":true},{"prec":20,"a":"62455549e-4","b":"-0.3197","op":"times","res":"-1996.70390153","vof":"-1996.70390153","num":-1996.70390153,"isfinite":true},{"prec":20,"a":"269070e2","b":"-319159","op":"times","res":"-8587611213000","vof":"-8587611213000","num":-8587611213000,"isfinite":true},{"prec":60,"a":"-380901","b":"0","op":"pow","exp":4,"res":"2.1049823144823126383601e+22","vof":"2.1049823144823126383601e+22","num":2.1049823144823128e+22,"isfinite":true},{"prec":60,"a":"-814521e-4","b":"0","op":"pow","exp":3,"res":"-540389.444548342761","vof":"-540389.444548342761","num":-540389.4445483427,"isfinite":true},{"prec":60,"a":"-0.332","b":"671304409610133147446198562e17","op":"times","res":"-2.22873063990564204952137922584e+43","vof":"-2.22873063990564204952137922584e+43","num":-2.228730639905642e+43,"isfinite":true},{"prec":20,"a":"5138624800831533582876505491052383890926160909646066","b":"0","op":"pow","exp":1,"res":"5.1386248008315335829e+51","vof":"5.1386248008315335829e+51","num":5.138624800831534e+51,"isfinite":true},{"prec":60,"a":"330621e7","b":"-75364.56621310","op":"div","res":"-43869555.2317172207973845460488335225999122231256357961635049","vof":"-43869555.2317172207973845460488335225999122231256357961635049","num":-43869555.23171722,"isfinite":true},{"prec":20,"a":"9785265605434415953578056597093793579715578956983","b":"7638734631897428710556e-14","op":"minus","res":"9.7852656054344159536e+48","vof":"9.7852656054344159536e+48","num":9.785265605434416e+48,"isfinite":true},{"prec":20,"a":"6398823443996937314e-16","b":"0","op":"pow","exp":11,"res":"7.3637900934063439543e+30","vof":"7.3637900934063439543e+30","num":7.363790093406344e+30,"isfinite":true},{"prec":20,"a":"-0.5634089","b":"568698","op":"plus","res":"568697.4365911","vof":"568697.4365911","num":568697.4365911,"isfinite":true},{"prec":60,"a":"-71438502137.27831550982242","b":"403220","op":"div","res":"-177170.036548976527726358861167600813451713704677347353801895","vof":"-177170.036548976527726358861167600813451713704677347353801895","num":-177170.03654897652,"isfinite":true},{"prec":20,"a":"882660e-5","b":"0","op":"pow","exp":10,"res":"2870347372.2498352985","vof":"2870347372.2498352985","num":2870347372.2498355,"isfinite":true},{"prec":60,"a":"237842.912052","b":"339604.748080","op":"minus","res":"-101761.836028","vof":"-101761.836028","num":-101761.836028,"isfinite":true},{"prec":60,"a":"405469e-3","b":"90080.14501692","op":"div","res":"0.00450120278918111920009737398995475009603909527871006988148416","vof":"0.00450120278918111920009737398995475009603909527871006988148416","num":0.004501202789181119,"isfinite":true},{"prec":60,"a":"-17308.847474","b":"299897.997979","op":"div","res":"-0.0577157820013591135144174633129853928853926302322073028139266","vof":"-0.0577157820013591135144174633129853928853926302322073028139266","num":-0.057715782001359114,"isfinite":true},{"prec":20,"a":"-561106","b":"0","op":"pow","exp":-2,"res":"3.1762170635712914387e-12","vof":"3.1762170635712914387e-12","num":3.1762170635712913e-12,"isfinite":true},{"prec":60,"a":"180915.576935","b":"223438e-19","op":"minus","res":"180915.5769349999999776562","vof":"180915.5769349999999776562","num":180915.576935,"isfinite":true},{"prec":20,"a":"145645968174481141984649e-7","b":"83602407724600782080819790321319888243436188068794023906","op":"div","res":"1.7421264786327854542e-40","vof":"1.7421264786327854542e-40","num":1.7421264786327854e-40,"isfinite":true},{"prec":20,"a":"880797","b":"893648e7","op":"times","res":"7871224774560000000","vof":"7871224774560000000","num":7871224774560000000,"isfinite":true},{"prec":20,"a":"-44818.476182","b":".77","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"152272075905355163907799015","b":"80359200423677e18","op":"plus","res":"8.0359352695752905355e+31","vof":"8.0359352695752905355e+31","num":8.035935269575291e+31,"isfinite":true},{"prec":20,"a":"-399351e10","b":"-.53744890434","op":"div","res":"7430492401699329.8835","vof":"7430492401699329.8835","num":7430492401699330,"isfinite":true},{"prec":20,"a":"-356138.801485","b":"616718","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"66103734372668906077617","b":"-0.0399789","op":"minus","res":"6.6103734372668906078e+22","vof":"6.6103734372668906078e+22","num":6.610373437266891e+22,"isfinite":true},{"prec":20,"a":"68768581178688e5","b":"769602","op":"minus","res":"6876858117868030398","vof":"6876858117868030398","num":6876858117868030000,"isfinite":true},{"prec":20,"a":"0.8688","b":"-0.4282","op":"minus","res":"1.297","vof":"1.297","num":1.297,"isfinite":true},{"prec":60,"a":"-168996","b":"036970006.19627","op":"minus","res":"-37139002.19627","vof":"-37139002.19627","num":-37139002.19627,"isfinite":true},{"prec":60,"a":"-67.40","b":"747525e-4","op":"minus","res":"-142.1525","vof":"-142.1525","num":-142.1525,"isfinite":true},{"prec":20,"a":"-882963e6","b":"-9280588887723.8708","op":"minus","res":"8397625887723.8708","vof":"8397625887723.8708","num":8397625887723.871,"isfinite":true},{"prec":60,"a":"518724","b":"661226.506359","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-0.69","b":"988454e-14","op":"times","res":"-6.8203326e-9","vof":"-6.8203326e-9","num":-6.8203326e-9,"isfinite":true},{"prec":20,"a":"8921169764684917511522456101883345597504","b":"204296669021272798550","op":"div","res":"43667720122034798806","vof":"43667720122034798806","num":43667720122034800000,"isfinite":true},{"prec":20,"a":"416285845.3520763315940","b":"34430792954517656e-10","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-334748.259650","b":"257730833582102789554119056588538345596685311039256312","op":"plus","res":"2.5773083358210278955411905658853834559668531103892156374035e+53","vof":"2.5773083358210278955411905658853834559668531103892156374035e+53","num":2.577308335821028e+53,"isfinite":true},{"prec":20,"a":"0.185","b":"666027","op":"times","res":"123214.995","vof":"123214.995","num":123214.995,"isfinite":true},{"prec":60,"a":"4.0386175962342","b":"950482.888647","op":"minus","res":"-950478.8500294037658","vof":"-950478.8500294037658","num":-950478.8500294038,"isfinite":true},{"prec":60,"a":"59819e-8","b":"379001","op":"minus","res":"-379000.99940181","vof":"-379000.99940181","num":-379000.99940181,"isfinite":true},{"prec":20,"a":"-993841e-1","b":"-259868","op":"div","res":"0.38244070066341373313","vof":"0.38244070066341373313","num":0.38244070066341374,"isfinite":true},{"prec":20,"a":"-710812.614689","b":"840322714288800516016e-3","op":"div","res":"-8.4588052018871082102e-13","vof":"-8.4588052018871082102e-13","num":-8.458805201887109e-13,"isfinite":true},{"prec":60,"a":"236073e-4","b":"0","op":"pow","exp":-4,"res":"0.00000321969493061576522087486893239602565823162185672657850467262","vof":"0.00000321969493061576522087486893239602565823162185672657850467262","num":0.0000032196949306157653,"isfinite":true},{"prec":60,"a":"403622","b":"0","op":"pow","exp":-2,"res":"6.13833151587800957309536587631819635915369557519311351589088e-12","vof":"6.13833151587800957309536587631819635915369557519311351589088e-12","num":6.1383315158780096e-12,"isfinite":true},{"prec":20,"a":"845491.584242","b":"-585878","op":"times","res":"-495354918392.534476","vof":"-495354918392.534476","num":-495354918392.5345,"isfinite":true},{"prec":20,"a":"73791344e-5","b":"9865648466270055e-4","op":"div","res":"7.4796242996380132788e-10","vof":"7.4796242996380132788e-10","num":7.479624299638014e-10,"isfinite":true},{"prec":60,"a":"-98020.691575","b":"507467.166015","op":"plus","res":"409446.47444","vof":"409446.47444","num":409446.47444,"isfinite":true},{"prec":60,"a":"56466","b":"-65.29","op":"times","res":"-3686665.14","vof":"-3686665.14","num":-3686665.14,"isfinite":true},{"prec":20,"a":"35876e3","b":"0.604759","op":"minus","res":"35875999.395241","vof":"35875999.395241","num":35875999.395241,"isfinite":true},{"prec":60,"a":"7508465648524707823706","b":"0","op":"pow","exp":1,"res":"7.508465648524707823706e+21","vof":"7.508465648524707823706e+21","num":7.508465648524707e+21,"isfinite":true},{"prec":60,"a":"6576861219493264e13","b":"0864.0825102424","op":"minus","res":"6.57686121949326399999999991359174897576e+28","vof":"6.57686121949326399999999991359174897576e+28","num":6.576861219493264e+28,"isfinite":true},{"prec":60,"a":".26552","b":"-642135","op":"plus","res":"-642134.73448","vof":"-642134.73448","num":-642134.73448,"isfinite":true},{"prec":20,"a":"-.656083","b":"167101206208617152317867237527118534300125637389716738641982285","op":"div","res":"-3.9262613052649934031e-63","vof":"-3.9262613052649934031e-63","num":-3.9262613052649935e-63,"isfinite":true},{"prec":60,"a":"132938120574e-16","b":"1774299925658829391161980103244494635503612602812057690929657280","op":"div","res":"7.49242665524193668012535358485378901008182137038306719395194e-69","vof":"7.49242665524193668012535358485378901008182137038306719395194e-69","num":7.492426655241937e-69,"isfinite":true},{"prec":20,"a":"125918","b":"694430966024011800964844279857751216956467185867","op":"minus","res":"-6.9443096602401180096e+47","vof":"-6.9443096602401180096e+47","num":-6.944309660240118e+47,"isfinite":true},{"prec":20,"a":"901795e-7","b":"617561740458152476479821797465477787564780779906989451621848800","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"0.1","b":"-412909","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"870581272227137e-11","b":"2e-8","op":"times","res":"0.0001741162544454274","vof":"0.0001741162544454274","num":0.0001741162544454274,"isfinite":true},{"prec":20,"a":"-0.4595920595","b":"-848693.627417","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"103215","b":"622410.2470","op":"plus","res":"725625.247","vof":"725625.247","num":725625.247,"isfinite":true},{"prec":60,"a":"3725460012332759076363991768752375712806810688748","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"435462.416117","b":"708853.982112","op":"minus","res":"-273391.565995","vof":"-273391.565995","num":-273391.565995,"isfinite":true},{"prec":60,"a":"-994559","b":"2295908.828688","op":"times","res":"-2283416788751.108592","vof":"-2283416788751.108592","num":-2283416788751.1084,"isfinite":true},{"prec":20,"a":"574e10","b":"288344","op":"div","res":"19906778.015148572538","vof":"19906778.015148572538","num":19906778.015148573,"isfinite":true},{"prec":60,"a":"-0.215271647088","b":"10229033012534141450702941387200254177063455400733689374338","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"968932024105671490582790178540863462425906","b":"4977004629789496938363616094","op":"div","res":"194681760653024.065449787102668625919043782000236422824079308","vof":"194681760653024.065449787102668625919043782000236422824079308","num":194681760653024.06,"isfinite":true},{"prec":60,"a":"3931943.28025","b":"-812426.459709625","op":"plus","res":"3119516.820540375","vof":"3119516.820540375","num":3119516.820540375,"isfinite":true},{"prec":20,"a":"45e-11","b":"37887649909700839134.29","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-611053e4","b":"-.10949088227235445963","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-951666","b":"0","op":"pow","exp":2,"res":"905668175556","vof":"905668175556","num":905668175556,"isfinite":true},{"prec":20,"a":"6919231882524591602744046541909790964405","b":"276239.102558","op":"div","res":"2.5047981326509735115e+34","vof":"2.5047981326509735115e+34","num":2.5047981326509733e+34,"isfinite":true},{"prec":20,"a":"-295868.10653","b":"1231356445e-8","op":"times","res":"-3643190.9984566208585","vof":"-3643190.9984566208585","num":-3643190.998456621,"isfinite":true},{"prec":60,"a":"899902040259586550401731108530183897","b":"-427917","op":"times","res":"-3.85083381361761497888257570768910702652549e+41","vof":"-3.85083381361761497888257570768910702652549e+41","num":-3.850833813617615e+41,"isfinite":true},{"prec":60,"a":"97292719476692154980862468732206307004511047683131263790865530494","b":"40296715070358e-19","op":"minus","res":"9.72927194766921549808624687322063070045110476831312637908655e+64","vof":"9.72927194766921549808624687322063070045110476831312637908655e+64","num":9.729271947669216e+64,"isfinite":true},{"prec":60,"a":"0.714078","b":"612674491212838395349734551215","op":"times","res":"4.3749737533628121567454774886250477e+29","vof":"4.3749737533628121567454774886250477e+29","num":4.3749737533628124e+29,"isfinite":true},{"prec":60,"a":"-549783","b":"648917429533206269441800","op":"minus","res":"-6.48917429533206269991583e+23","vof":"-6.48917429533206269991583e+23","num":-6.489174295332063e+23,"isfinite":true},{"prec":60,"a":"7746104779544946178712224e8","b":"0","op":"pow","exp":3,"res":"4.64782857671414461216895567690921607715768100764884309287527e+98","vof":"4.64782857671414461216895567690921607715768100764884309287527e+98","num":4.6478285767141445e+98,"isfinite":true},{"prec":60,"a":"753214","b":"0.447473068722","op":"times","res":"337042.979984372508","vof":"337042.979984372508","num":337042.9799843725,"isfinite":true},{"prec":20,"a":"62.22","b":"986106e17","op":"minus","res":"-9.86106e+22","vof":"-9.86106e+22","num":-9.86106e+22,"isfinite":true},{"prec":20,"a":"96390078236174435839714165182","b":"9859756303205016e-6","op":"div","res":"9776111627103992586.2","vof":"9776111627103992586.2","num":9776111627103992000,"isfinite":true},{"prec":60,"a":"-832548.202991757","b":"-920573","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"23164784825687438629258600775562238","b":"-089.8111210018","op":"div","res":"-2.57927799667740129753604439944645051341688953059443049202036e+32","vof":"-2.57927799667740129753604439944645051341688953059443049202036e+32","num":-2.5792779966774012e+32,"isfinite":true},{"prec":20,"a":"300363","b":"5930021258010204884375509952044201","op":"minus","res":"-5.9300212580102048844e+33","vof":"-5.9300212580102048844e+33","num":-5.930021258010205e+33,"isfinite":true},{"prec":20,"a":"-17145e7","b":"0","op":"pow","exp":3,"res":"-5.039790323625e+33","vof":"-5.039790323625e+33","num":-5.039790323625e+33,"isfinite":true},{"prec":60,"a":"401356187619642782152526738710319978826973639227196567854243053","b":"3765e8","op":"plus","res":"4.01356187619642782152526738710319978826973639227196944354243e+62","vof":"4.01356187619642782152526738710319978826973639227196944354243e+62","num":4.013561876196428e+62,"isfinite":true},{"prec":20,"a":"-949397.533461","b":"33822287009013.599516382872","op":"times","res":"-32110795862367534455","vof":"-32110795862367534455","num":-32110795862367535000,"isfinite":true},{"prec":60,"a":"46488e-5","b":"0","op":"pow","exp":-5,"res":"46.0570044325746122386062581137426740582591683444546804034156","vof":"46.0570044325746122386062581137426740582591683444546804034156","num":46.057004432574615,"isfinite":true},{"prec":60,"a":"77118248557077919814382405260186051630444746711506280359192841","b":"644803.28488","op":"div","res":"1.19599652119374481891337360489946224280228804394403382865088e+56","vof":"1.19599652119374481891337360489946224280228804394403382865088e+56","num":1.1959965211937447e+56,"isfinite":true},{"prec":20,"a":"73979023789523126858333392386913503952498356760716475763285023036","b":"64602271698605460040438120492554190547538256928441164444640811","op":"minus","res":"7.3914421517824521398e+64","vof":"7.3914421517824521398e+64","num":7.391442151782452e+64,"isfinite":true},{"prec":20,"a":"972656139406e17","b":"0","op":"pow","exp":4,"res":"8.9502945836762041929e+115","vof":"8.9502945836762041929e+115","num":8.950294583676204e+115,"isfinite":true},{"prec":20,"a":"865139838534e14","b":"0.7","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"65185973559132498.26623","b":"190557.733887","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"-271169","b":"0","op":"pow","exp":1,"res":"-271169","vof":"-271169","num":-271169,"isfinite":true},{"prec":20,"a":"-36437933.629702791","b":"-666000e0","op":"minus","res":"-35771933.629702791","vof":"-35771933.629702791","num":-35771933.62970279,"isfinite":true},{"prec":60,"a":"834993","b":"-763537.814647","op":"div","res":"-1.09358434380363371179288965571782459584977082285697807968884","vof":"-1.09358434380363371179288965571782459584977082285697807968884","num":-1.0935843438036337,"isfinite":true},{"prec":20,"a":"103442","b":"404046","op":"times","res":"41795326332","vof":"41795326332","num":41795326332,"isfinite":true},{"prec":60,"a":"-659805","b":"720737","op":"times","res":"-475545876285","vof":"-475545876285","num":-475545876285,"isfinite":true},{"prec":60,"a":"41897662851145212544799760761102448427040585","b":"0","op":"pow","exp":0,"res":"1","vof":"1","num":1,"isfinite":true},{"prec":20,"a":"81.619494656310873","b":"228801.411844","op":"times","res":"18674655.611357741287","vof":"18674655.611357741287","num":18674655.61135774,"isfinite":true},{"prec":20,"a":"881062661911330473e-13","b":"-1","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"864.83268360457532950","b":"0","op":"pow","exp":6,"res":"418400855845362096.6","vof":"418400855845362096.6","num":418400855845362100,"isfinite":true},{"prec":60,"a":"7441196287252308034955216e4","b":"436436","op":"minus","res":"7.4411962872523080349551723564e+28","vof":"7.4411962872523080349551723564e+28","num":7.441196287252308e+28,"isfinite":true},{"prec":20,"a":"5055896338e20","b":"-5.3","op":"div","res":"-9.5394270528301886792e+28","vof":"-9.5394270528301886792e+28","num":-9.53942705283019e+28,"isfinite":true},{"prec":20,"a":"0.43616","b":"467511895744537338136e-19","op":"times","res":"20.39099884479374054","vof":"20.39099884479374054","num":20.390998844793742,"isfinite":true},{"prec":60,"a":"213716","b":"376823e10","op":"div","res":"5.67152217354036245133656915846431879158119329234149720160394e-11","vof":"5.67152217354036245133656915846431879158119329234149720160394e-11","num":5.6715221735403624e-11,"isfinite":true},{"prec":60,"a":"49577773931435818398879619239952241512282068684512345384556228","b":"-298229","op":"plus","res":"4.9577773931435818398879619239952241512282068684512345384258e+61","vof":"4.9577773931435818398879619239952241512282068684512345384258e+61","num":4.957777393143582e+61,"isfinite":true},{"prec":20,"a":"6392859159553855233594124e-4","b":"-25653","op":"div","res":"-24920512842762465.34","vof":"-24920512842762465.34","num":-24920512842762464,"isfinite":true},{"prec":20,"a":"57288452987087782e6","b":"-947905e-3","op":"plus","res":"5.7288452987087781999e+22","vof":"5.7288452987087781999e+22","num":5.728845298708778e+22,"isfinite":true},{"prec":20,"a":"-965235813274.86585735248","b":"0483.206","op":"plus","res":"-965235812791.65985735","vof":"-965235812791.65985735","num":-965235812791.6599,"isfinite":true},{"prec":20,"a":"5590043161302223862868987314e9","b":"924271e-1","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"68.2135","b":"37444817e-11","op":"plus","res":"68.21387444817","vof":"68.21387444817","num":68.21387444817,"isfinite":true},{"prec":20,"a":"-66527.3","b":"3188854e-9","op":"minus","res":"-66527.303188854","vof":"-66527.303188854","num":-66527.303188854,"isfinite":true},{"prec":60,"a":"9179876595556375895230165703038554650391462094249827778174","b":"-139527e-4","op":"times","res":"-1.28084064174819445953377933004786041470516953162439572040528e+59","vof":"-1.28084064174819445953377933004786041470516953162439572040528e+59","num":-1.2808406417481945e+59,"isfinite":true},{"prec":60,"a":"6704493966172065323845215316620","b":"-223465e-3","op":"times","res":"-1.4982197441506405775930710407284883e+33","vof":"-1.4982197441506405775930710407284883e+33","num":-1.4982197441506407e+33,"isfinite":true},{"prec":60,"a":"75462379022549718306e6","b":"0","op":"pow","exp":1,"res":"7.5462379022549718306e+25","vof":"7.5462379022549718306e+25","num":7.546237902254972e+25,"isfinite":true},{"prec":20,"a":"719266538690361205e2","b":"-686002e-12","op":"div","res":"-1.0484904398097399206e+26","vof":"-1.0484904398097399206e+26","num":-1.04849043980974e+26,"isfinite":true},{"prec":20,"a":"-2386250.88034035","b":"5906923767778267925486004e4","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-536459.366048","b":"-747332e5","op":"div","res":"0.0000071783272501110617503","vof":"0.0000071783272501110617503","num":0.000007178327250111062,"isfinite":true},{"prec":20,"a":"-852069","b":"986177e11","op":"minus","res":"-98617700000852069","vof":"-98617700000852069","num":-98617700000852060,"isfinite":true},{"prec":60,"a":"41478233390950107672712490819172064666227","b":"-318195e3","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"0.0041309","b":"470.85527277644238635","op":"minus","res":"-470.85114187644238635","vof":"-470.85114187644238635","num":-470.8511418764424,"isfinite":true},{"prec":60,"a":"-361423e-10","b":"-835510.730631","op":"plus","res":"-835510.7306671423","vof":"-835510.7306671423","num":-835510.7306671423,"isfinite":true},{"prec":20,"a":"9936098156395021056405964235675177969194915072116681506","b":"63915","op":"minus","res":"9.9360981563950210564e+54","vof":"9.9360981563950210564e+54","num":9.936098156395021e+54,"isfinite":true},{"prec":20,"a":"0.1","b":"-970015","op":"plus","res":"-970014.9","vof":"-970014.9","num":-970014.9,"isfinite":true},{"prec":60,"a":"34879.85665231401","b":"6857495855540615282593","op":"minus","res":"-6.85749585554061524771314334768599e+21","vof":"-6.85749585554061524771314334768599e+21","num":-6.857495855540616e+21,"isfinite":true},{"prec":60,"a":"229401.86780","b":"0","op":"pow","exp":-3,"res":"8.28340986971475544359497051920384008671746161016187302592343e-17","vof":"8.28340986971475544359497051920384008671746161016187302592343e-17","num":8.283409869714756e-17,"isfinite":true},{"prec":20,"a":"-0.1246369674","b":"764459.826028","op":"times","res":"-95279.954415261507487","vof":"-95279.954415261507487","num":-95279.95441526151,"isfinite":true},{"prec":60,"a":"476750e-3","b":"-582158.8712415","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"91603","b":"463881519046372639387810561243e12","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-0.03074","b":"73028252190355086658144391459","op":"minus","res":"-7.302825219035508665814439145903074e+28","vof":"-7.302825219035508665814439145903074e+28","num":-7.302825219035509e+28,"isfinite":true},{"prec":60,"a":"-664628","b":"-430.28049185922212","op":"minus","res":"-664197.71950814077788","vof":"-664197.71950814077788","num":-664197.7195081408,"isfinite":true},{"prec":20,"a":"894086e-4","b":"-0.187005593209","op":"div","res":"-478.1065553481907353","vof":"-478.1065553481907353","num":-478.10655534819074,"isfinite":true},{"prec":60,"a":"-417211e5","b":"0","op":"pow","exp":-2,"res":"5.74497971216057651494535010885112247705374775220485382709851e-22","vof":"5.74497971216057651494535010885112247705374775220485382709851e-22","num":5.744979712160577e-22,"isfinite":true},{"prec":60,"a":"-127257","b":"0","op":"pow","exp":2,"res":"16194344049","vof":"16194344049","num":16194344049,"isfinite":true},{"prec":60,"a":"2711666129588018e-18","b":"4356908711659511536181e-2","op":"times","res":"118144817831140655.60159378367831079258","vof":"118144817831140655.60159378367831079258","num":118144817831140660,"isfinite":true},{"prec":20,"a":"122366e9","b":"318860e5","op":"minus","res":"122334114000000","vof":"122334114000000","num":122334114000000,"isfinite":true},{"prec":20,"a":"4933091895626238e-16","b":"-0.0911689","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"320.198130","b":"462293.287830","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-1.137085","b":"-94947e-10","op":"minus","res":"-1.1370755053","vof":"-1.1370755053","num":-1.1370755053,"isfinite":true},{"prec":20,"a":"-966575","b":"0.726160666","op":"div","res":"-1331075.9522741761945","vof":"-1331075.9522741761945","num":-1331075.9522741763,"isfinite":true},{"prec":60,"a":"563721e-12","b":"-109443e2","op":"div","res":"-5.15081823414928318850908692195937611359337737452372467859982e-14","vof":"-5.15081823414928318850908692195937611359337737452372467859982e-14","num":-5.150818234149283e-14,"isfinite":true},{"prec":20,"a":"890845","b":"271797564972617196480","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-88688.109","b":"11793613021.245883707","op":"times","res":"-1045953237132074.25","vof":"-1045953237132074.25","num":-1045953237132074.2,"isfinite":true},{"prec":60,"a":"151503e13","b":"592504e9","op":"times","res":"8.9766133512e+32","vof":"8.9766133512e+32","num":8.9766133512e+32,"isfinite":true},{"prec":20,"a":"27067e-8","b":"673780","op":"minus","res":"-673779.99972933","vof":"-673779.99972933","num":-673779.99972933,"isfinite":true},{"prec":60,"a":"49731144763097580883636782478275291272614410652935","b":"167881e9","op":"minus","res":"4.9731144763097580883636782478275291104733410652935e+49","vof":"4.9731144763097580883636782478275291104733410652935e+49","num":4.973114476309758e+49,"isfinite":true},{"prec":60,"a":"0.553497","b":"476801","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"7500198579194555231.90","b":"-0.4281","op":"plus","res":"7500198579194555231.5","vof":"7500198579194555231.5","num":7500198579194555000,"isfinite":true},{"prec":20,"a":"549.0","b":"0","op":"pow","exp":-1,"res":"0.0018214936247723132969","vof":"0.0018214936247723132969","num":0.0018214936247723133,"isfinite":true},{"prec":20,"a":"-700252e-6","b":"0","op":"pow","exp":8,"res":"0.057814245612585517143","vof":"0.057814245612585517143","num":0.05781424561258552,"isfinite":true},{"prec":20,"a":"8361910815233199389810219e19","b":"-276381e-4","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-236918e11","b":"45812410903713260328633617045278531271652138683384","op":"times","res":"-1.0853784766485938210539219283133299071817281392589970512e+66","vof":"-1.0853784766485938210539219283133299071817281392589970512e+66","num":-1.0853784766485939e+66,"isfinite":true},{"prec":60,"a":"307013080186708433635626313138406","b":"381173","op":"minus","res":"3.07013080186708433635626312757233e+32","vof":"3.07013080186708433635626312757233e+32","num":3.0701308018670844e+32,"isfinite":true},{"prec":20,"a":"-0.78","b":"0","op":"pow","exp":-4,"res":"2.7016033691803681183","vof":"2.7016033691803681183","num":2.701603369180368,"isfinite":true},{"prec":60,"a":"783360828960e-17","b":"-.6","op":"plus","res":"-0.5999921663917104","vof":"-0.5999921663917104","num":-0.5999921663917104,"isfinite":true},{"prec":20,"a":"964153981686e-13","b":"-829243e-9","op":"div","res":"-116.26917341310086428","vof":"-116.26917341310086428","num":-116.26917341310086,"isfinite":true},{"prec":20,"a":"447106e7","b":"280715","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"0.1461385","b":"5819977485237646148269836656085216396444819","op":"plus","res":"5.8199774852376461483e+42","vof":"5.8199774852376461483e+42","num":5.819977485237646e+42,"isfinite":true},{"prec":60,"a":"42242284857627461094881896151860967646909626842","b":"-0.02","op":"plus","res":"4.224228485762746109488189615186096764690962684198e+46","vof":"4.224228485762746109488189615186096764690962684198e+46","num":4.2242284857627463e+46,"isfinite":true},{"prec":60,"a":"7571971194003036008197213975e-9","b":"0","op":"pow","exp":4,"res":"3.28727330102524843587721195288904727551503595972719240389346e+75","vof":"3.28727330102524843587721195288904727551503595972719240389346e+75","num":3.2872733010252486e+75,"isfinite":true},{"prec":20,"a":"313823","b":"883418739093892098975903661804287212022486144302632601712126214","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-792754.940062","b":"-145.1589497360868","op":"minus","res":"-792609.7811122639132","vof":"-792609.7811122639132","num":-792609.7811122639,"isfinite":true},{"prec":20,"a":"0.042578694876","b":"67700729327794940808433e16","op":"plus","res":"6.7700729327794940808e+38","vof":"6.7700729327794940808e+38","num":6.770072932779494e+38,"isfinite":true},{"prec":20,"a":"-37932","b":"-0.09513012","op":"minus","res":"-37931.90486988","vof":"-37931.90486988","num":-37931.90486988,"isfinite":true},{"prec":20,"a":"623588.885828","b":"167277e2","op":"times","res":"10431207805465.0356","vof":"10431207805465.0356","num":10431207805465.035,"isfinite":true},{"prec":20,"a":"603996","b":"571578e-3","op":"plus","res":"604567.578","vof":"604567.578","num":604567.578,"isfinite":true},{"prec":20,"a":"479126e4","b":"-567696","op":"div","res":"-8439.8339956596488261","vof":"-8439.8339956596488261","num":-8439.833995659648,"isfinite":true},{"prec":20,"a":"0.218192626256","b":"889106709796880690457416974821832941194120047957590238796220","op":"div","res":"2.4540656802134224435e-61","vof":"2.4540656802134224435e-61","num":2.4540656802134224e-61,"isfinite":true},{"prec":20,"a":"189173e-11","b":"51792.320966","op":"div","res":"3.6525298822616197486e-11","vof":"3.6525298822616197486e-11","num":3.65252988226162e-11,"isfinite":true},{"prec":60,"a":"16493.234606","b":"-230331.832360","op":"minus","res":"246825.066966","vof":"246825.066966","num":246825.066966,"isfinite":true},{"prec":20,"a":"5658383072e2","b":"454094","op":"times","res":"256943780269676800","vof":"256943780269676800","num":256943780269676800,"isfinite":true},{"prec":20,"a":"156053e-7","b":"2772697031207311e20","op":"div","res":"5.6282023691585983953e-38","vof":"5.6282023691585983953e-38","num":5.628202369158599e-38,"isfinite":true},{"prec":20,"a":"722179","b":"398064712159805740018531","op":"div","res":"1.8142251195330180692e-18","vof":"1.8142251195330180692e-18","num":1.814225119533018e-18,"isfinite":true},{"prec":60,"a":"92059536735088148890558642327611213945684492811","b":"-214174.919066","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"51574e-5","b":"-707514","op":"plus","res":"-707513.48426","vof":"-707513.48426","num":-707513.48426,"isfinite":true},{"prec":20,"a":"65952e-7","b":"-601238.735606","op":"plus","res":"-601238.7290108","vof":"-601238.7290108","num":-601238.7290108,"isfinite":true},{"prec":60,"a":"-154012.432745","b":"-536259.191172","op":"cmp","ga":true,"ge":true},{"prec":20,"a":"253847","b":"0","op":"pow","exp":1,"res":"253847","vof":"253847","num":253847,"isfinite":true},{"prec":60,"a":"152469.638844","b":"790536","op":"minus","res":"-638066.361156","vof":"-638066.361156","num":-638066.361156,"isfinite":true},{"prec":20,"a":"212794.540384","b":"563407e0","op":"times","res":"119889933614.128288","vof":"119889933614.128288","num":119889933614.12828,"isfinite":true},{"prec":60,"a":"11236735773963580724271017360e-7","b":"0","op":"pow","exp":-1,"res":"8.89938163640975091541151792957941044789613722656463126967204e-22","vof":"8.89938163640975091541151792957941044789613722656463126967204e-22","num":8.89938163640975e-22,"isfinite":true},{"prec":60,"a":"-791124.884007","b":"-894663","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"0.3619","b":"0","op":"pow","exp":-2,"res":"7.63524247735826107657987864698311336327010105472476057979283","vof":"7.63524247735826107657987864698311336327010105472476057979283","num":7.635242477358261,"isfinite":true},{"prec":60,"a":"5208104529034350945038525131348759849340299231054012","b":"0","op":"minus","res":"5.208104529034350945038525131348759849340299231054012e+51","vof":"5.208104529034350945038525131348759849340299231054012e+51","num":5.208104529034351e+51,"isfinite":true},{"prec":20,"a":"-0","b":"866554e-8","op":"minus","res":"-0.00866554","vof":"-0.00866554","num":-0.00866554,"isfinite":true},{"prec":60,"a":"-280239","b":"0","op":"minus","res":"-280239","vof":"-280239","num":-280239,"isfinite":true},{"prec":20,"a":"0","b":"-0.136","op":"plus","res":"-0.136","vof":"-0.136","num":-0.136,"isfinite":true},{"prec":20,"a":"0","b":"8276310370190284550253746545839","op":"minus","res":"-8.2763103701902845503e+30","vof":"-8.2763103701902845503e+30","num":-8.276310370190284e+30,"isfinite":true},{"prec":20,"a":"-0","b":"-950420565.72591571685901","op":"plus","res":"-950420565.72591571686","vof":"-950420565.72591571686","num":-950420565.7259157,"isfinite":true},{"prec":60,"a":"0","b":"528418271534336286256426588e-12","op":"minus","res":"-528418271534336.286256426588","vof":"-528418271534336.286256426588","num":-528418271534336.3,"isfinite":true},{"prec":60,"a":"178584909216097e-16","b":"0","op":"plus","res":"0.0178584909216097","vof":"0.0178584909216097","num":0.0178584909216097,"isfinite":true},{"prec":60,"a":"1587266773444103367006e-2","b":"-0","op":"minus","res":"15872667734441033670.06","vof":"15872667734441033670.06","num":15872667734441034000,"isfinite":true},{"prec":20,"a":"189284.946283","b":"0","op":"minus","res":"189284.946283","vof":"189284.946283","num":189284.946283,"isfinite":true},{"prec":20,"a":"-0","b":"0.7","op":"minus","res":"-0.7","vof":"-0.7","num":-0.7,"isfinite":true},{"prec":20,"a":"0","b":"704341","op":"minus","res":"-704341","vof":"-704341","num":-704341,"isfinite":true},{"prec":60,"a":"-0","b":"698286","op":"plus","res":"698286","vof":"698286","num":698286,"isfinite":true},{"prec":20,"a":"0","b":"-953844","op":"plus","res":"-953844","vof":"-953844","num":-953844,"isfinite":true},{"prec":60,"a":"-0","b":"4179809991827750e16","op":"plus","res":"4.17980999182775e+31","vof":"4.17980999182775e+31","num":4.17980999182775e+31,"isfinite":true},{"prec":20,"a":"-0","b":"-925107e3","op":"plus","res":"-925107000","vof":"-925107000","num":-925107000,"isfinite":true},{"prec":20,"a":"-0","b":"88144.369050","op":"minus","res":"-88144.36905","vof":"-88144.36905","num":-88144.36905,"isfinite":true},{"prec":60,"a":"75831348100487687441317061712584502285343","b":"-0","op":"plus","res":"7.5831348100487687441317061712584502285343e+40","vof":"7.5831348100487687441317061712584502285343e+40","num":7.583134810048769e+40,"isfinite":true},{"prec":60,"a":"-795125e2","b":"-0","op":"plus","res":"-79512500","vof":"-79512500","num":-79512500,"isfinite":true},{"prec":60,"a":"0","b":"6252426436753637879635761205277180706526427860484481327","op":"minus","res":"-6.252426436753637879635761205277180706526427860484481327e+54","vof":"-6.252426436753637879635761205277180706526427860484481327e+54","num":-6.252426436753638e+54,"isfinite":true},{"prec":20,"a":"-0","b":"391796.132340","op":"minus","res":"-391796.13234","vof":"-391796.13234","num":-391796.13234,"isfinite":true},{"prec":60,"a":"0.5","b":"-0","op":"minus","res":"0.5","vof":"0.5","num":0.5,"isfinite":true},{"prec":20,"a":"0","b":"86724775.90764661936379","op":"plus","res":"86724775.907646619364","vof":"86724775.907646619364","num":86724775.90764663,"isfinite":true},{"prec":60,"a":"-0","b":"-187526","op":"plus","res":"-187526","vof":"-187526","num":-187526,"isfinite":true},{"prec":60,"a":"6039062e7","b":"0","op":"plus","res":"60390620000000","vof":"60390620000000","num":60390620000000,"isfinite":true},{"prec":60,"a":"4803225822790209462030845947865971312770974496591935614439986646","b":"-0","op":"plus","res":"4.80322582279020946203084594786597131277097449659193561443999e+63","vof":"4.80322582279020946203084594786597131277097449659193561443999e+63","num":4.80322582279021e+63,"isfinite":true},{"prec":20,"a":"147772","b":"-0","op":"plus","res":"147772","vof":"147772","num":147772,"isfinite":true},{"prec":60,"a":"0.4044","b":"-0","op":"plus","res":"0.4044","vof":"0.4044","num":0.4044,"isfinite":true},{"prec":20,"a":"-0.65945208864","b":"-0","op":"plus","res":"-0.65945208864","vof":"-0.65945208864","num":-0.65945208864,"isfinite":true},{"prec":20,"a":"0","b":"867454e9","op":"minus","res":"-867454000000000","vof":"-867454000000000","num":-867454000000000,"isfinite":true},{"prec":20,"a":"0","b":"93870.675950","op":"minus","res":"-93870.67595","vof":"-93870.67595","num":-93870.67595,"isfinite":true},{"prec":60,"a":"46890967842861634580411663553521934748353","b":"-0","op":"plus","res":"4.6890967842861634580411663553521934748353e+40","vof":"4.6890967842861634580411663553521934748353e+40","num":4.689096784286163e+40,"isfinite":true},{"prec":60,"a":"-0.133486149367","b":"0","op":"plus","res":"-0.133486149367","vof":"-0.133486149367","num":-0.133486149367,"isfinite":true},{"prec":60,"a":"707031","b":"0","op":"minus","res":"707031","vof":"707031","num":707031,"isfinite":true},{"prec":20,"a":"527064","b":"0","op":"plus","res":"527064","vof":"527064","num":527064,"isfinite":true},{"prec":20,"a":"-0","b":"583618635185649015531996317011662774090696273048753230906","op":"minus","res":"-5.8361863518564901553e+56","vof":"-5.8361863518564901553e+56","num":-5.83618635185649e+56,"isfinite":true},{"prec":60,"a":"-0","b":"813294015356807013e-9","op":"minus","res":"-813294015.356807013","vof":"-813294015.356807013","num":-813294015.356807,"isfinite":true},{"prec":20,"a":"0","b":"378473","op":"plus","res":"378473","vof":"378473","num":378473,"isfinite":true},{"prec":60,"a":"-228459.345951","b":"0","op":"minus","res":"-228459.345951","vof":"-228459.345951","num":-228459.345951,"isfinite":true},{"prec":60,"a":"670872905330644637417286396e0","b":"-0","op":"minus","res":"6.70872905330644637417286396e+26","vof":"6.70872905330644637417286396e+26","num":6.708729053306447e+26,"isfinite":true},{"prec":20,"a":"-0","b":"-57465","op":"plus","res":"-57465","vof":"-57465","num":-57465,"isfinite":true},{"prec":60,"a":"0.81649882835","b":"-0","op":"plus","res":"0.81649882835","vof":"0.81649882835","num":0.81649882835,"isfinite":true},{"prec":20,"a":"0","b":"-492422e8","op":"plus","res":"-49242200000000","vof":"-49242200000000","num":-49242200000000,"isfinite":true},{"prec":60,"a":"5190145660778988336356352513e1","b":"0","op":"minus","res":"5.190145660778988336356352513e+28","vof":"5.190145660778988336356352513e+28","num":5.190145660778988e+28,"isfinite":true},{"prec":20,"a":"0","b":"925657e-7","op":"plus","res":"0.0925657","vof":"0.0925657","num":0.0925657,"isfinite":true},{"prec":60,"a":"0","b":"112058021812195812459e-2","op":"minus","res":"-1120580218121958124.59","vof":"-1120580218121958124.59","num":-1120580218121958100,"isfinite":true},{"prec":60,"a":"693061.757201","b":"0","op":"minus","res":"693061.757201","vof":"693061.757201","num":693061.757201,"isfinite":true},{"prec":20,"a":"0","b":"1e8","op":"minus","res":"-100000000","vof":"-100000000","num":-100000000,"isfinite":true},{"prec":60,"a":"-0","b":"138655185025896892618263225607648741413","op":"plus","res":"1.38655185025896892618263225607648741413e+38","vof":"1.38655185025896892618263225607648741413e+38","num":1.386551850258969e+38,"isfinite":true},{"prec":20,"a":"333973129e-17","b":"-0","op":"minus","res":"3.33973129e-9","vof":"3.33973129e-9","num":3.33973129e-9,"isfinite":true},{"prec":60,"a":"-0","b":"-452088.786682","op":"plus","res":"-452088.786682","vof":"-452088.786682","num":-452088.786682,"isfinite":true},{"prec":20,"a":"-360.7","b":"0","op":"minus","res":"-360.7","vof":"-360.7","num":-360.7,"isfinite":true},{"prec":20,"a":"578788756088772880505361228494736","b":"-0","op":"plus","res":"5.7878875608877288051e+32","vof":"5.7878875608877288051e+32","num":5.787887560887729e+32,"isfinite":true},{"prec":20,"a":"931059e4","b":"0","op":"plus","res":"9310590000","vof":"9310590000","num":9310590000,"isfinite":true},{"prec":20,"a":"-622290","b":"0","op":"minus","res":"-622290","vof":"-622290","num":-622290,"isfinite":true},{"prec":20,"a":"794686436922456.6405013","b":"0","op":"plus","res":"794686436922456.6405","vof":"794686436922456.6405","num":794686436922456.6,"isfinite":true},{"prec":20,"a":"570871.85241","b":"-0","op":"minus","res":"570871.85241","vof":"570871.85241","num":570871.85241,"isfinite":true},{"prec":20,"a":"0","b":"-532460e2","op":"minus","res":"53246000","vof":"53246000","num":53246000,"isfinite":true},{"prec":60,"a":"0","b":"-0.7","op":"plus","res":"-0.7","vof":"-0.7","num":-0.7,"isfinite":true},{"prec":60,"a":"-0","b":"1","op":"plus","res":"1","vof":"1","num":1,"isfinite":true},{"prec":60,"a":"0.57","b":"0","op":"minus","res":"0.57","vof":"0.57","num":0.57,"isfinite":true},{"prec":20,"a":"0","b":"5514124009.07576","op":"plus","res":"5514124009.07576","vof":"5514124009.07576","num":5514124009.07576,"isfinite":true},{"prec":20,"a":"-0","b":"0.356352458","op":"minus","res":"-0.356352458","vof":"-0.356352458","num":-0.356352458,"isfinite":true},{"prec":20,"a":"9677","b":"-0","op":"plus","res":"9677","vof":"9677","num":9677,"isfinite":true},{"prec":20,"a":"5625380260548099355823719290411886113","b":"-0","op":"minus","res":"5.6253802605480993558e+36","vof":"5.6253802605480993558e+36","num":5.6253802605481e+36,"isfinite":true},{"prec":60,"a":"0","b":"3677826563580474e8","op":"minus","res":"-3.677826563580474e+23","vof":"-3.677826563580474e+23","num":-3.677826563580474e+23,"isfinite":true},{"prec":60,"a":"0","b":"70396382972568998e-2","op":"plus","res":"703963829725689.98","vof":"703963829725689.98","num":703963829725690,"isfinite":true},{"prec":60,"a":"0","b":"-8971.2922706922824","op":"minus","res":"8971.2922706922824","vof":"8971.2922706922824","num":8971.292270692282,"isfinite":true},{"prec":20,"a":"693448e-10","b":"-0","op":"minus","res":"0.0000693448","vof":"0.0000693448","num":0.0000693448,"isfinite":true},{"prec":20,"a":"663754.984913","b":"0","op":"minus","res":"663754.984913","vof":"663754.984913","num":663754.984913,"isfinite":true},{"prec":20,"a":"-0","b":"0.071","op":"plus","res":"0.071","vof":"0.071","num":0.071,"isfinite":true},{"prec":60,"a":"-0","b":"-516651.831142","op":"minus","res":"516651.831142","vof":"516651.831142","num":516651.831142,"isfinite":true},{"prec":20,"a":"0","b":"8385403459074450838385265080371892866112171533","op":"minus","res":"-8.3854034590744508384e+45","vof":"-8.3854034590744508384e+45","num":-8.385403459074451e+45,"isfinite":true},{"prec":60,"a":"0","b":"49942319082e-14","op":"plus","res":"0.00049942319082","vof":"0.00049942319082","num":0.00049942319082,"isfinite":true},{"prec":20,"a":"-0","b":"1588919601571424480251152929017853428991078","op":"plus","res":"1.5889196015714244803e+42","vof":"1.5889196015714244803e+42","num":1.5889196015714243e+42,"isfinite":true},{"prec":60,"a":"-0","b":"-6.477159304","op":"plus","res":"-6.477159304","vof":"-6.477159304","num":-6.477159304,"isfinite":true},{"prec":60,"a":"0","b":"84329258850448463346431160184275852189968925269665725529381632256","op":"plus","res":"8.43292588504484633464311601842758521899689252696657255293816e+64","vof":"8.43292588504484633464311601842758521899689252696657255293816e+64","num":8.432925885044847e+64,"isfinite":true},{"prec":20,"a":"816577","b":"0","op":"minus","res":"816577","vof":"816577","num":816577,"isfinite":true},{"prec":60,"a":"-0","b":"-638135.224303","op":"minus","res":"638135.224303","vof":"638135.224303","num":638135.224303,"isfinite":true},{"prec":60,"a":"-0","b":"-531837e-10","op":"minus","res":"0.0000531837","vof":"0.0000531837","num":0.0000531837,"isfinite":true},{"prec":20,"a":"-340540127071.638931303","b":"-0","op":"plus","res":"-340540127071.6389313","vof":"-340540127071.6389313","num":-340540127071.6389,"isfinite":true},{"prec":20,"a":"0","b":"672835.433689","op":"plus","res":"672835.433689","vof":"672835.433689","num":672835.433689,"isfinite":true},{"prec":20,"a":"0","b":"0.9201053","op":"plus","res":"0.9201053","vof":"0.9201053","num":0.9201053,"isfinite":true},{"prec":60,"a":"-960858e0","b":"0","op":"plus","res":"-960858","vof":"-960858","num":-960858,"isfinite":true},{"prec":60,"a":"-0","b":"201739563542489607278971686578159957592369152364570626","op":"minus","res":"-2.01739563542489607278971686578159957592369152364570626e+53","vof":"-2.01739563542489607278971686578159957592369152364570626e+53","num":-2.017395635424896e+53,"isfinite":true},{"prec":20,"a":"776973444609682199507425e9","b":"0","op":"minus","res":"7.7697344460968219951e+32","vof":"7.7697344460968219951e+32","num":7.769734446096821e+32,"isfinite":true},{"prec":60,"a":"482333","b":"0","op":"minus","res":"482333","vof":"482333","num":482333,"isfinite":true},{"prec":20,"a":"-0","b":"982922180631936090885455966085","op":"minus","res":"-9.8292218063193609089e+29","vof":"-9.8292218063193609089e+29","num":-9.82922180631936e+29,"isfinite":true},{"prec":20,"a":"-886353e-8","b":"-0","op":"minus","res":"-0.00886353","vof":"-0.00886353","num":-0.00886353,"isfinite":true},{"prec":60,"a":"-0","b":"-701002e1","op":"plus","res":"-7010020","vof":"-7010020","num":-7010020,"isfinite":true},{"prec":20,"a":"0","b":"0.5","op":"minus","res":"-0.5","vof":"-0.5","num":-0.5,"isfinite":true},{"prec":60,"a":"0","b":"-0.20579274","op":"minus","res":"0.20579274","vof":"0.20579274","num":0.20579274,"isfinite":true},{"prec":20,"a":"-0","b":"742170949605059236437","op":"plus","res":"742170949605059236440","vof":"742170949605059236440","num":742170949605059200000,"isfinite":true},{"prec":60,"a":"-0","b":"474496439668023122496397452866e20","op":"plus","res":"4.74496439668023122496397452866e+49","vof":"4.74496439668023122496397452866e+49","num":4.744964396680231e+49,"isfinite":true},{"prec":60,"a":"30228896787670334511702278800003933","b":"0","op":"minus","res":"3.0228896787670334511702278800003933e+34","vof":"3.0228896787670334511702278800003933e+34","num":3.0228896787670336e+34,"isfinite":true},{"prec":20,"a":"-0","b":"790498775665577939e11","op":"plus","res":"7.90498775665577939e+28","vof":"7.90498775665577939e+28","num":7.904987756655779e+28,"isfinite":true},{"prec":20,"a":"-0","b":"519920767831e4","op":"minus","res":"-5199207678310000","vof":"-5199207678310000","num":-5199207678310000,"isfinite":true},{"prec":20,"a":"0","b":"529440e3","op":"plus","res":"529440000","vof":"529440000","num":529440000,"isfinite":true},{"prec":60,"a":"-0","b":"-250095","op":"plus","res":"-250095","vof":"-250095","num":-250095,"isfinite":true},{"prec":20,"a":"-0","b":"0.76775069442","op":"minus","res":"-0.76775069442","vof":"-0.76775069442","num":-0.76775069442,"isfinite":true},{"prec":60,"a":"0","b":"114704273278582136912530118540010275957821290563220255217","op":"minus","res":"-1.14704273278582136912530118540010275957821290563220255217e+56","vof":"-1.14704273278582136912530118540010275957821290563220255217e+56","num":-1.1470427327858214e+56,"isfinite":true},{"prec":60,"a":"0","b":"-215384","op":"plus","res":"-215384","vof":"-215384","num":-215384,"isfinite":true},{"prec":20,"a":"5.1","b":"-0","op":"plus","res":"5.1","vof":"5.1","num":5.1,"isfinite":true},{"prec":60,"a":"34743607856818095494244261975973836508543579608","b":"-0","op":"plus","res":"3.4743607856818095494244261975973836508543579608e+46","vof":"3.4743607856818095494244261975973836508543579608e+46","num":3.4743607856818095e+46,"isfinite":true},{"prec":20,"a":"0","b":"-23058.50934","op":"minus","res":"23058.50934","vof":"23058.50934","num":23058.50934,"isfinite":true},{"prec":60,"a":"0","b":"3918656791642344412106269403e-13","op":"minus","res":"-391865679164234.4412106269403","vof":"-391865679164234.4412106269403","num":-391865679164234.44,"isfinite":true},{"prec":20,"a":"-0","b":"-0.60621","op":"minus","res":"0.60621","vof":"0.60621","num":0.60621,"isfinite":true},{"prec":60,"a":"-0","b":"0.5","op":"plus","res":"0.5","vof":"0.5","num":0.5,"isfinite":true},{"prec":60,"a":"-1","b":"-0","op":"plus","res":"-1","vof":"-1","num":-1,"isfinite":true},{"prec":20,"a":"0","b":"80.71518","op":"plus","res":"80.71518","vof":"80.71518","num":80.71518,"isfinite":true},{"prec":20,"a":"967981","b":"-0","op":"minus","res":"967981","vof":"967981","num":967981,"isfinite":true},{"prec":20,"a":"-622174","b":"-0","op":"minus","res":"-622174","vof":"-622174","num":-622174,"isfinite":true},{"prec":60,"a":"0","b":"-0.6","op":"minus","res":"0.6","vof":"0.6","num":0.6,"isfinite":true},{"prec":20,"a":"-0","b":"6.585156","op":"plus","res":"6.585156","vof":"6.585156","num":6.585156,"isfinite":true},{"prec":20,"a":"-0","b":"0.2204","op":"minus","res":"-0.2204","vof":"-0.2204","num":-0.2204,"isfinite":true},{"prec":60,"a":"0","b":"-592330","op":"minus","res":"592330","vof":"592330","num":592330,"isfinite":true},{"prec":20,"a":"361396749937055800828023279909121890207391","b":"-0","op":"minus","res":"3.6139674993705580083e+41","vof":"3.6139674993705580083e+41","num":3.613967499370558e+41,"isfinite":true},{"prec":20,"a":"-0.061995","b":"0","op":"minus","res":"-0.061995","vof":"-0.061995","num":-0.061995,"isfinite":true},{"prec":60,"a":"0","b":"-565974","op":"plus","res":"-565974","vof":"-565974","num":-565974,"isfinite":true},{"prec":60,"a":"-565830.8772","b":"-0","op":"minus","res":"-565830.8772","vof":"-565830.8772","num":-565830.8772,"isfinite":true},{"prec":20,"a":"98824891007816819047213207478079734512","b":"-0","op":"minus","res":"9.8824891007816819047e+37","vof":"9.8824891007816819047e+37","num":9.882489100781681e+37,"isfinite":true},{"prec":20,"a":"0","b":"-120928","op":"minus","res":"120928","vof":"120928","num":120928,"isfinite":true},{"prec":20,"a":"-921539","b":"-0","op":"plus","res":"-921539","vof":"-921539","num":-921539,"isfinite":true},{"prec":20,"a":"-.1050145","b":"-0","op":"minus","res":"-0.1050145","vof":"-0.1050145","num":-0.1050145,"isfinite":true},{"prec":20,"a":"-204249e12","b":"-0","op":"plus","res":"-204249000000000000","vof":"-204249000000000000","num":-204249000000000000,"isfinite":true},{"prec":20,"a":"973646336991500038293489162e13","b":"-0","op":"plus","res":"9.7364633699150003829e+39","vof":"9.7364633699150003829e+39","num":9.736463369915e+39,"isfinite":true},{"prec":60,"a":"0","b":"0.89956331","op":"minus","res":"-0.89956331","vof":"-0.89956331","num":-0.89956331,"isfinite":true},{"prec":20,"a":"-0","b":"2835.21","op":"minus","res":"-2835.21","vof":"-2835.21","num":-2835.21,"isfinite":true},{"prec":60,"a":"-0","b":"95143028698498103e-6","op":"minus","res":"-95143028698.498103","vof":"-95143028698.498103","num":-95143028698.49811,"isfinite":true},{"prec":60,"a":"-0","b":"-0.13","op":"plus","res":"-0.13","vof":"-0.13","num":-0.13,"isfinite":true},{"prec":20,"a":"-0","b":"-232961","op":"minus","res":"232961","vof":"232961","num":232961,"isfinite":true},{"prec":20,"a":"0.7437","b":"0","op":"plus","res":"0.7437","vof":"0.7437","num":0.7437,"isfinite":true},{"prec":60,"a":"0","b":"2878098889450371991816944444772477970734460712533","op":"plus","res":"2.878098889450371991816944444772477970734460712533e+48","vof":"2.878098889450371991816944444772477970734460712533e+48","num":2.878098889450372e+48,"isfinite":true},{"prec":20,"a":"-0","b":"-0.64","op":"minus","res":"0.64","vof":"0.64","num":0.64,"isfinite":true},{"prec":20,"a":"-0","b":"41266010477692728943848670971074002874982838959938243","op":"minus","res":"-4.1266010477692728944e+52","vof":"-4.1266010477692728944e+52","num":-4.126601047769273e+52,"isfinite":true},{"prec":20,"a":"0","b":"164097892015685770547e5","op":"minus","res":"-1.6409789201568577055e+25","vof":"-1.6409789201568577055e+25","num":-1.6409789201568576e+25,"isfinite":true},{"prec":60,"a":"-0","b":"590614.3123","op":"plus","res":"590614.3123","vof":"590614.3123","num":590614.3123,"isfinite":true},{"prec":60,"a":"10458","b":"0","op":"minus","res":"10458","vof":"10458","num":10458,"isfinite":true},{"prec":20,"a":"479151.577151","b":"-0","op":"minus","res":"479151.577151","vof":"479151.577151","num":479151.577151,"isfinite":true},{"prec":60,"a":"7859328737805e10","b":"0","op":"plus","res":"7.859328737805e+22","vof":"7.859328737805e+22","num":7.859328737805e+22,"isfinite":true},{"prec":20,"a":"0","b":"71923","op":"minus","res":"-71923","vof":"-71923","num":-71923,"isfinite":true},{"prec":20,"a":"0","b":"144455.133643","op":"plus","res":"144455.133643","vof":"144455.133643","num":144455.133643,"isfinite":true},{"prec":20,"a":"-584246","b":"-0","op":"minus","res":"-584246","vof":"-584246","num":-584246,"isfinite":true},{"prec":20,"a":"0","b":"3.536441423448837036597","op":"minus","res":"-3.5364414234488370366","vof":"-3.5364414234488370366","num":-3.536441423448837,"isfinite":true},{"prec":20,"a":"-0","b":"3681779452390604385977194506540382928002382350078613786","op":"minus","res":"-3.681779452390604386e+54","vof":"-3.681779452390604386e+54","num":-3.681779452390604e+54,"isfinite":true},{"prec":20,"a":"-.4","b":"-0","op":"plus","res":"-0.4","vof":"-0.4","num":-0.4,"isfinite":true},{"prec":60,"a":"0","b":"-713299e-6","op":"minus","res":"0.713299","vof":"0.713299","num":0.713299,"isfinite":true},{"prec":20,"a":"0","b":"-14.25892686991574126818438","op":"plus","res":"-14.258926869915741268","vof":"-14.258926869915741268","num":-14.258926869915742,"isfinite":true},{"prec":60,"a":"-0","b":"669950e6","op":"minus","res":"-669950000000","vof":"-669950000000","num":-669950000000,"isfinite":true},{"prec":20,"a":"611440698193893054629846875787006886396487942312955","b":"-0","op":"plus","res":"6.1144069819389305463e+50","vof":"6.1144069819389305463e+50","num":6.114406981938931e+50,"isfinite":true},{"prec":20,"a":"-159788.8474","op":"toFixed","dp":4,"res":"-159788.8474"},{"prec":60,"a":"0.9017","op":"toFixed","dp":2,"res":"0.90"},{"prec":60,"a":"8853289732195441990064149","op":"toFixed","dp":9,"res":"8853289732195441990064149.000000000"},{"prec":20,"a":"159717","op":"toFixed","dp":2,"res":"159717.00"},{"prec":20,"a":"3219145650842026570731373306042066522530","op":"toFixed","dp":12,"res":"3219145650842026570731373306042066522530.000000000000"},{"prec":20,"a":"-783205","op":"toFixed","dp":10,"res":"-783205.0000000000"},{"prec":60,"a":"0.15795783","op":"toFixed","dp":6,"res":"0.157958"},{"prec":20,"a":"9601240045197326048351278310","op":"toFixed","dp":3,"res":"9601240045197326048351278310.000"},{"prec":20,"a":"910354534700742e-2","op":"toFixed","dp":12,"res":"9103545347007.420000000000"},{"prec":60,"a":"-0.277858301","op":"toFixed","dp":7,"res":"-0.2778583"},{"prec":60,"a":"-023.58","op":"toFixed","dp":4,"res":"-23.5800"},{"prec":60,"a":"974599","op":"toFixed","dp":4,"res":"974599.0000"},{"prec":20,"a":"0.0545","op":"toFixed","dp":4,"res":"0.0545"},{"prec":20,"a":"871522e-2","op":"toFixed","dp":4,"res":"8715.2200"},{"prec":20,"a":"871814861e-14","op":"toFixed","dp":9,"res":"0.000008718"},{"prec":20,"a":"-.6","op":"toFixed","dp":3,"res":"-0.600"},{"prec":60,"a":"-677841.56020","op":"toFixed","dp":2,"res":"-677841.56"},{"prec":60,"a":"-859331e5","op":"toFixed","dp":9,"res":"-85933100000.000000000"},{"prec":60,"a":"0.437731","op":"toFixed","dp":1,"res":"0.4"},{"prec":60,"a":"-0.28468669","op":"toFixed","dp":8,"res":"-0.28468669"},{"prec":20,"a":"441398","op":"toFixed","dp":8,"res":"441398.00000000"},{"prec":20,"a":"703645562386455844.08","op":"toFixed","dp":5,"res":"703645562386455844.08000"},{"prec":60,"a":"302218614950353135977624940498812481964810","op":"toFixed","dp":5,"res":"302218614950353135977624940498812481964810.00000"},{"prec":60,"a":"13e-8","op":"toFixed","dp":0,"res":"0"},{"prec":60,"a":"637638883023374371202201052793258827","op":"toFixed","dp":4,"res":"637638883023374371202201052793258827.0000"},{"prec":20,"a":".2623","op":"toFixed","dp":8,"res":"0.26230000"},{"prec":60,"a":"990.999496","op":"toFixed","dp":12,"res":"990.999496000000"},{"prec":60,"a":"-639527e-4","op":"toFixed","dp":3,"res":"-63.953"},{"prec":60,"a":"-945968e-10","op":"toFixed","dp":2,"res":"-0.00"},{"prec":60,"a":"-620273e11","op":"toFixed","dp":5,"res":"-62027300000000000.00000"},{"prec":60,"a":"75694119494010529093313","op":"toFixed","dp":9,"res":"75694119494010529093313.000000000"},{"prec":60,"a":"877691583273870351491817980444107312241953145059625748","op":"toFixed","dp":9,"res":"877691583273870351491817980444107312241953145059625748.000000000"},{"prec":20,"a":"230074.896279","op":"toFixed","dp":3,"res":"230074.896"},{"prec":20,"a":"-757047.933403","op":"toFixed","dp":12,"res":"-757047.933403000000"},{"prec":60,"a":"-860178.828890","op":"toFixed","dp":10,"res":"-860178.8288900000"},{"prec":60,"a":"21323188.422","op":"toFixed","dp":0,"res":"21323188"},{"prec":20,"a":"86052587776209481206689833880981190","op":"toFixed","dp":5,"res":"86052587776209481206689833880981190.00000"},{"prec":20,"a":"4330.8002500488","op":"toFixed","dp":4,"res":"4330.8003"},{"prec":20,"a":"900671.976021","op":"toFixed","dp":7,"res":"900671.9760210"},{"prec":20,"a":"88.964160036700045","op":"toFixed","dp":5,"res":"88.96416"},{"prec":60,"a":"95e4","op":"toFixed","dp":11,"res":"950000.00000000000"},{"prec":60,"a":"715813338125024695460814e-7","op":"toFixed","dp":4,"res":"71581333812502469.5461"},{"prec":20,"a":"793510","op":"toFixed","dp":6,"res":"793510.000000"},{"prec":60,"a":"-568.47945162","op":"toFixed","dp":12,"res":"-568.479451620000"},{"prec":60,"a":"-442492e-11","op":"toFixed","dp":11,"res":"-0.00000442492"},{"prec":60,"a":"1e0","op":"toFixed","dp":7,"res":"1.0000000"},{"prec":20,"a":"-533195.435601","op":"toFixed","dp":10,"res":"-533195.4356010000"},{"prec":60,"a":"243231","op":"toFixed","dp":2,"res":"243231.00"},{"prec":60,"a":"143852e7","op":"toFixed","dp":5,"res":"1438520000000.00000"},{"prec":60,"a":"905642","op":"toFixed","dp":4,"res":"905642.0000"},{"prec":60,"a":"159008541659857e15","op":"toFixed","dp":7,"res":"159008541659857000000000000000.0000000"},{"prec":60,"a":"97374951628626318520734083450477452407","op":"toFixed","dp":10,"res":"97374951628626318520734083450477452407.0000000000"},{"prec":60,"a":"-0.01906394","op":"toFixed","dp":9,"res":"-0.019063940"},{"prec":60,"a":"99330490810309468","op":"toFixed","dp":11,"res":"99330490810309468.00000000000"},{"prec":60,"a":"59843257469945745736849358e9","op":"toFixed","dp":9,"res":"59843257469945745736849358000000000.000000000"},{"prec":60,"a":"581817e-2","op":"toFixed","dp":12,"res":"5818.170000000000"},{"prec":60,"a":"-0.9","op":"toFixed","dp":2,"res":"-0.90"},{"prec":20,"a":"-534530e10","op":"toFixed","dp":6,"res":"-5345300000000000.000000"},{"prec":20,"a":"918490.203925","op":"toFixed","dp":4,"res":"918490.2039"},{"prec":60,"a":"629975800116426756e2","op":"toFixed","dp":6,"res":"62997580011642675600.000000"},{"prec":60,"a":"93879113e-18","op":"toFixed","dp":4,"res":"0.0000"},{"prec":60,"a":"4336.7","op":"toFixed","dp":1,"res":"4336.7"},{"prec":60,"a":"850054e10","op":"toFixed","dp":8,"res":"8500540000000000.00000000"},{"prec":60,"a":"27789925644683135439278368612630983","op":"toFixed","dp":12,"res":"27789925644683135439278368612630983.000000000000"},{"prec":20,"a":"2874","op":"toFixed","dp":3,"res":"2874.000"},{"prec":20,"a":"755675210760498862987e-16","op":"toFixed","dp":9,"res":"75567.521076050"},{"prec":60,"a":"-163722","op":"toFixed","dp":11,"res":"-163722.00000000000"},{"prec":60,"a":"3625229633511355382812077400934229906150262681182291","op":"toFixed","dp":11,"res":"3625229633511355382812077400934229906150262681182291.00000000000"},{"prec":60,"a":"72255450587000947e3","op":"toFixed","dp":1,"res":"72255450587000947000.0"},{"prec":20,"a":"4339769127187e0","op":"toFixed","dp":11,"res":"4339769127187.00000000000"},{"prec":60,"a":"9604521102836225350793932096351455423331092654438185688","op":"toFixed","dp":10,"res":"9604521102836225350793932096351455423331092654438185688.0000000000"},{"prec":60,"a":"-275753e-11","op":"toFixed","dp":4,"res":"-0.0000"},{"prec":20,"a":"19909517854674260701219e2","op":"toFixed","dp":5,"res":"1990951785467426070121900.00000"},{"prec":20,"a":"75770670550453755722061916905960884074831003624016896273850405","op":"toFixed","dp":6,"res":"75770670550453755722061916905960884074831003624016896273850405.000000"},{"prec":60,"a":"378788.980672","op":"toFixed","dp":0,"res":"378789"},{"prec":60,"a":"948834.822345","op":"toFixed","dp":5,"res":"948834.82235"},{"prec":20,"a":"5346507635350032534308828025e2","op":"toFixed","dp":0,"res":"534650763535003253430882802500"},{"prec":60,"a":"70756336e-7","op":"toFixed","dp":7,"res":"7.0756336"},{"prec":20,"a":"80582","op":"toFixed","dp":9,"res":"80582.000000000"},{"prec":20,"a":"533940331996854001602026","op":"toFixed","dp":1,"res":"533940331996854001602026.0"},{"prec":60,"a":"399014e-1","op":"toFixed","dp":8,"res":"39901.40000000"},{"prec":20,"a":"-047992446.725","op":"toFixed","dp":0,"res":"-47992447"},{"prec":60,"a":"41978.621163","op":"toFixed","dp":0,"res":"41979"},{"prec":60,"a":"231331.190932","op":"toFixed","dp":12,"res":"231331.190932000000"},{"prec":20,"a":"-921178","op":"toFixed","dp":2,"res":"-921178.00"},{"prec":20,"a":"631130464213490800956489782717517943659875075113935872934","op":"toFixed","dp":10,"res":"631130464213490800956489782717517943659875075113935872934.0000000000"},{"prec":60,"a":"-887303","op":"toFixed","dp":4,"res":"-887303.0000"},{"prec":60,"a":"534521569325614641068258932748","op":"toFixed","dp":2,"res":"534521569325614641068258932748.00"},{"prec":60,"a":"424136336580e-16","op":"toFixed","dp":0,"res":"0"},{"prec":60,"a":"854925","op":"toFixed","dp":4,"res":"854925.0000"},{"prec":60,"a":"0.9682517","op":"toFixed","dp":11,"res":"0.96825170000"},{"prec":20,"a":"7896723053735809991937578842434839479601510","op":"toFixed","dp":11,"res":"7896723053735809991937578842434839479601510.00000000000"},{"prec":20,"a":"572820.363320","op":"toFixed","dp":7,"res":"572820.3633200"},{"prec":60,"a":"9264300491252947774213906e-13","op":"toFixed","dp":0,"res":"926430049125"},{"prec":60,"a":"37153.570174","op":"toFixed","dp":12,"res":"37153.570174000000"},{"prec":60,"a":"-70.861320146","op":"toFixed","dp":11,"res":"-70.86132014600"},{"prec":60,"a":"-266194","op":"toFixed","dp":1,"res":"-266194.0"},{"prec":20,"a":"76021e1","op":"toFixed","dp":3,"res":"760210.000"},{"prec":60,"a":"0.7","op":"toFixed","dp":1,"res":"0.7"},{"prec":20,"a":"64645206730602100928","op":"toFixed","dp":3,"res":"64645206730602100928.000"},{"op":"number","num":0.1,"s20":"0.1","s60":"0.1"},{"op":"number","num":25.1,"s20":"25.1","s60":"25.1"},{"op":"number","num":1e-7,"s20":"1e-7","s60":"1e-7"},{"op":"number","num":1e+21,"s20":"1e+21","s60":"1e+21"},{"op":"number","num":0,"s20":"0","s60":"0"},{"op":"number","num":33.33333333333333,"s20":"33.33333333333333","s60":"33.33333333333333"},{"op":"number","num":-0.000001,"s20":"-0.000001","s60":"-0.000001"},{"op":"number","num":123456789.12345678,"s20":"123456789.12345678","s60":"123456789.12345678"},{"op":"number","num":0,"s20":"0","s60":"0"},{"op":"number","num":0,"s20":"0","s60":"0"},{"op":"number","num":5e-324,"s20":"5e-324","s60":"5e-324"},{"op":"number","num":1.7976931348623157e+308,"s20":"1.7976931348623157e+308","s60":"1.7976931348623157e+308"},{"op":"number","num":0.30000000000000004,"s20":"0.30000000000000004","s60":"0.30000000000000004"},{"prec":20,"op":"powlit","base":"2","exp":192,"res":"6.2771017353866807638e+57"},{"prec":60,"op":"powlit","base":"2","exp":192,"res":"6.277101735386680763835789423207666416102355444464034512896e+57"},{"prec":60,"op":"powlit","base":"123456789012345678901234567890123456789012345678","exp":2,"res":"1.52415787532388367504953515625666819450083828731534827034278e+94"},{"prec":20,"op":"powlit","base":"10","exp":-12,"res":"1e-12"},{"prec":20,"op":"powlit","base":"10","exp":-36,"res":"1e-36"},{"prec":20,"op":"str","a":"0","res":"0","vof":"0"},{"prec":20,"op":"str","a":"-0","res":"0","vof":"-0"},{"prec":20,"op":"str","a":"1","res":"1","vof":"1"},{"prec":20,"op":"str","a":"-1","res":"-1","vof":"-1"},{"prec":20,"op":"str","a":"0.1","res":"0.1","vof":"0.1"},{"prec":20,"op":"str","a":"0.25","res":"0.25","vof":"0.25"},{"prec":20,"op":"str","a":"0.33333333333333333333","res":"0.33333333333333333333","vof":"0.33333333333333333333"},{"prec":20,"op":"str","a":"24.999999999999999999","res":"24.999999999999999999","vof":"24.999999999999999999"},{"prec":20,"op":"str","a":"1e-400","res":"1e-400","vof":"1e-400"},{"prec":20,"op":"str","a":"1.005","res":"1.005","vof":"1.005"},{"prec":20,"op":"str","a":"99999999999999999999","res":"99999999999999999999","vof":"99999999999999999999"},{"prec":20,"op":"str","a":"1000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51"},{"prec":20,"op":"str","a":"1000000000000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000000000000001e+60","vof":"1.000000000000000000000000000000000000000000000000000000000001e+60"},{"prec":20,"op":"str","a":"8.007158e-9","res":"8.007158e-9","vof":"8.007158e-9"},{"prec":20,"op":"str","a":"2","res":"2","vof":"2"},{"prec":20,"op":"str","a":"10","res":"10","vof":"10"},{"prec":20,"op":"str","a":"1e-7","res":"1e-7","vof":"1e-7"},{"prec":20,"op":"str","a":"1e-6","res":"0.000001","vof":"0.000001"},{"prec":20,"op":"str","a":"1e20","res":"100000000000000000000","vof":"100000000000000000000"},{"prec":20,"op":"str","a":"1e21","res":"1e+21","vof":"1e+21"},{"prec":20,"op":"str","a":"0.0000000","res":"0","vof":"0"},{"prec":20,"op":"str","a":"123.4500","res":"123.45","vof":"123.45"},{"prec":20,"op":"str","a":"+12.5","res":"12.5","vof":"12.5"},{"prec":20,"op":"str","a":"1.2300e+5","res":"123000","vof":"123000"},{"prec":20,"op":"str","a":"-0.0000001","res":"-1e-7","vof":"-1e-7"},{"prec":20,"op":"str","a":"-0.00000001","res":"-1e-8","vof":"-1e-8"},{"prec":60,"op":"str","a":"0","res":"0","vof":"0"},{"prec":60,"op":"str","a":"-0","res":"0","vof":"-0"},{"prec":60,"op":"str","a":"1","res":"1","vof":"1"},{"prec":60,"op":"str","a":"-1","res":"-1","vof":"-1"},{"prec":60,"op":"str","a":"0.1","res":"0.1","vof":"0.1"},{"prec":60,"op":"str","a":"0.25","res":"0.25","vof":"0.25"},{"prec":60,"op":"str","a":"0.33333333333333333333","res":"0.33333333333333333333","vof":"0.33333333333333333333"},{"prec":60,"op":"str","a":"24.999999999999999999","res":"24.999999999999999999","vof":"24.999999999999999999"},{"prec":60,"op":"str","a":"1e-400","res":"1e-400","vof":"1e-400"},{"prec":60,"op":"str","a":"1.005","res":"1.005","vof":"1.005"},{"prec":60,"op":"str","a":"99999999999999999999","res":"99999999999999999999","vof":"99999999999999999999"},{"prec":60,"op":"str","a":"1000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51"},{"prec":60,"op":"str","a":"1000000000000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000000000000001e+60","vof":"1.000000000000000000000000000000000000000000000000000000000001e+60"},{"prec":60,"op":"str","a":"8.007158e-9","res":"8.007158e-9","vof":"8.007158e-9"},{"prec":60,"op":"str","a":"2","res":"2","vof":"2"},{"prec":60,"op":"str","a":"10","res":"10","vof":"10"},{"prec":60,"op":"str","a":"1e-7","res":"1e-7","vof":"1e-7"},{"prec":60,"op":"str","a":"1e-6","res":"0.000001","vof":"0.000001"},{"prec":60,"op":"str","a":"1e20","res":"100000000000000000000","vof":"100000000000000000000"},{"prec":60,"op":"str","a":"1e21","res":"1e+21","vof":"1e+21"},{"prec":60,"op":"str","a":"0.0000000","res":"0","vof":"0"},{"prec":60,"op":"str","a":"123.4500","res":"123.45","vof":"123.45"},{"prec":60,"op":"str","a":"+12.5","res":"12.5","vof":"12.5"},{"prec":60,"op":"str","a":"1.2300e+5","res":"123000","vof":"123000"},{"prec":60,"op":"str","a":"-0.0000001","res":"-1e-7","vof":"-1e-7"},{"prec":60,"op":"str","a":"-0.00000001","res":"-1e-8","vof":"-1e-8"},{"op":"cross","srcPrec":60,"dstPrec":20,"a":"0.123456789012345678901234567890","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789"},{"op":"cross","srcPrec":20,"dstPrec":60,"a":"0.123456789012345678901234567890","res":"0.12345678901234567890123456789","vof":"0.12345678901234567890123456789"},{"op":"cross","srcPrec":60,"dstPrec":20,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","res":"0.12345678901234567890123456789012345678901234567890123456789012345","vof":"0.12345678901234567890123456789012345678901234567890123456789012345"},{"op":"cross","srcPrec":20,"dstPrec":60,"a":"0.12345678901234567890123456789012345678901234567890123456789012345","res":"0.12345678901234567890123456789012345678901234567890123456789012345","vof":"0.12345678901234567890123456789012345678901234567890123456789012345"},{"op":"cross","srcPrec":60,"dstPrec":20,"a":"1000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51"},{"op":"cross","srcPrec":20,"dstPrec":60,"a":"1000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000001e+51","vof":"1.000000000000000000000000000000000000000000000000001e+51"}]"#;

    #[test]
    fn decimal_fuzz_oracle_vectors() {
        let vectors: Vec<serde_json::Value> =
            serde_json::from_str(DECIMAL_FUZZ_VECTORS_JSON).expect("fuzz vectors json");
        assert_eq!(vectors.len(), 1614);
        let mut checked = 0usize;
        for v in &vectors {
            let op = v.get("op").and_then(|x| x.as_str()).unwrap_or("");
            let prec = v.get("prec").and_then(|x| x.as_u64()).unwrap_or(20);
            let spec = if prec == 60 { DECIMAL60 } else { DECIMAL20 };
            match op {
                "plus" | "minus" | "times" | "div" | "cmp" => {
                    let a = Decimal::from_str_with(spec, v["a"].as_str().unwrap()).unwrap();
                    let b = Decimal::from_str_with(spec, v["b"].as_str().unwrap()).unwrap();
                    if op == "cmp" {
                        assert_eq!(a.gt(&b), v["ga"].as_bool().unwrap(), "gt {:?}", v);
                        assert_eq!(a.gte(&b), v["ge"].as_bool().unwrap(), "gte {:?}", v);
                    } else {
                        let r = match op {
                            "plus" => a.plus(&b),
                            "minus" => a.minus(&b),
                            "times" => a.times(&b),
                            _ => a.div(&b),
                        };
                        assert_eq!(r.to_string(), v["res"].as_str().unwrap(), "res {:?}", v);
                        assert_eq!(r.value_of(), v["vof"].as_str().unwrap(), "vof {:?}", v);
                        assert_eq!(r.is_finite(), v["isfinite"].as_bool().unwrap());
                        if let Some(num) = v["num"].as_f64() {
                            assert_eq!(r.to_number(), num, "num {:?}", v);
                        }
                    }
                }
                "pow" => {
                    let a = Decimal::from_str_with(spec, v["a"].as_str().unwrap()).unwrap();
                    let exp = v["exp"].as_i64().unwrap();
                    let r = a.pow_int(exp);
                    assert_eq!(r.to_string(), v["res"].as_str().unwrap(), "pow {:?}", v);
                    assert_eq!(r.value_of(), v["vof"].as_str().unwrap(), "pow vof {:?}", v);
                    if let Some(num) = v["num"].as_f64() {
                        assert_eq!(r.to_number(), num, "pow num {:?}", v);
                    }
                }
                "powlit" => {
                    let a = Decimal::from_str_with(spec, v["base"].as_str().unwrap()).unwrap();
                    let exp = v["exp"].as_i64().unwrap();
                    assert_eq!(a.pow_int(exp).to_string(), v["res"].as_str().unwrap());
                }
                "toFixed" => {
                    let a = Decimal::from_str_with(spec, v["a"].as_str().unwrap()).unwrap();
                    let dp = v["dp"].as_u64().unwrap() as i32;
                    assert_eq!(a.to_fixed(dp), v["res"].as_str().unwrap(), "toFixed {:?}", v);
                }
                "number" => {
                    let n = v["num"].as_f64().unwrap();
                    assert_eq!(Decimal::from_f64_with(DECIMAL20, n).to_string(), v["s20"].as_str().unwrap(), "num20 {:?}", v);
                    assert_eq!(Decimal::from_f64_with(DECIMAL60, n).to_string(), v["s60"].as_str().unwrap(), "num60 {:?}", v);
                }
                "str" => {
                    let s = v["a"].as_str().unwrap();
                    let r = Decimal::from_str_with(DECIMAL20, s).unwrap();
                    assert_eq!(r.to_string(), v["res"].as_str().unwrap(), "str {:?}", v);
                    assert_eq!(r.value_of(), v["vof"].as_str().unwrap(), "str vof {:?}", v);
                }
                "cross" => {
                    let src_prec = v["srcPrec"].as_u64().unwrap();
                    let dst_prec = v["dstPrec"].as_u64().unwrap();
                    let src_spec = if src_prec == 60 { DECIMAL60 } else { DECIMAL20 };
                    let dst_spec = if dst_prec == 60 { DECIMAL60 } else { DECIMAL20 };
                    let d = Decimal::from_str_with(src_spec, v["a"].as_str().unwrap()).unwrap();
                    let c = Decimal::from_decimal_with(dst_spec, &d);
                    assert_eq!(c.to_string(), v["res"].as_str().unwrap(), "cross {:?}", v);
                    assert_eq!(c.value_of(), v["vof"].as_str().unwrap(), "cross vof {:?}", v);
                }
                other => panic!("unknown fuzz op {other}"),
            }
            checked += 1;
        }
        assert_eq!(checked, vectors.len());
    }

    #[test]
    fn decimal_parse_edges_match_decimal_js() {
        for (s, expect) in [
            ("1_0", "10"),
            ("1_2_3", "123"),
            ("1_0.2_3e4_5", "1.023e+46"),
            ("-1_0", "-10"),
            ("+1_0", "10"),
            ("1e1_0", "10000000000"),
            ("-0x10", "-16"),
            ("+0x10", "16"),
            ("0x10", "16"),
            ("0x1_0", "16"),
            ("-0b101", "-5"),
            ("+0b101", "5"),
            ("-0o17", "-15"),
            ("0b1_0", "2"),
            ("0o7_7", "63"),
            ("-0x0", "0"),
            ("0e999999999999999999999", "0"),
            ("-0e999999999999999999999", "0"),
            ("1e9000000000000000", "1e+9000000000000000"),
            ("1e9000000000000001", "Infinity"),
            ("1e-9000000000000001", "0"),
            ("-1e+999999999999999999999", "-Infinity"),
            ("-NaN", "NaN"),
            ("+NaN", "NaN"),
        ] {
            let d = Decimal::from_str_with(DECIMAL20, s).unwrap_or_else(|e| panic!("{s}: {e}"));
            assert_eq!(d.to_string(), expect, "parse {s}");
        }
        for (s, msg) in [
            ("1__0", "[DecimalError] Invalid argument: 1__0"),
            ("_1", "[DecimalError] Invalid argument: _1"),
            ("1_", "[DecimalError] Invalid argument: 1_"),
            ("1_.0", "[DecimalError] Invalid argument: 1_.0"),
            ("1._0", "[DecimalError] Invalid argument: 1._0"),
            ("1_e2", "[DecimalError] Invalid argument: 1_e2"),
            ("1e_2", "[DecimalError] Invalid argument: 1e_2"),
            ("0x1_f", "[DecimalError] Invalid argument: 0x1_f"),
            ("0x_f", "[DecimalError] Invalid argument: 0x_f"),
            ("-1__0", "[DecimalError] Invalid argument: 1__0"),
            ("+-1", "[DecimalError] Invalid argument: -1"),
            ("--1", "[DecimalError] Invalid argument: -1"),
            ("+.", "[DecimalError] Invalid argument: ."),
            ("-.", "[DecimalError] Invalid argument: ."),
            ("+abc", "[DecimalError] Invalid argument: abc"),
            ("-abc", "[DecimalError] Invalid argument: abc"),
            ("++1", "[DecimalError] Invalid argument: +1"),
            ("-0x", "[DecimalError] Invalid argument: 0x"),
            ("-0xg", "[DecimalError] Invalid argument: 0xg"),
            ("-1e", "[DecimalError] Invalid argument: 1e"),
            ("+1e", "[DecimalError] Invalid argument: 1e"),
            ("-1e_2", "[DecimalError] Invalid argument: 1e_2"),
            ("nan", "[DecimalError] Invalid argument: nan"),
            ("Infinity_", "[DecimalError] Invalid argument: Infinity_"),
        ] {
            let err = Decimal::from_str_with(DECIMAL20, s).unwrap_err().to_string();
            assert_eq!(err, msg, "err {s}");
        }
        let negz = Decimal::from_str_with(DECIMAL20, "-0x0").unwrap();
        assert_eq!(negz.value_of(), "-0");
        let negsmall = Decimal::from_str_with(DECIMAL20, "-1e-999999999999999999999").unwrap();
        assert_eq!(negsmall.to_string(), "0");
        assert_eq!(negsmall.value_of(), "-0");
    }

    #[test]
    fn decimal_zero_operand_and_pow_edges() {
        let a = Decimal::from_str_with(DECIMAL20, "0.123456789012345678901234567890").unwrap();
        let zero = Decimal::from_str_with(DECIMAL20, "0").unwrap();
        assert_eq!(a.plus(&zero).to_string(), "0.1234567890123456789");
        assert_eq!(a.minus(&zero).to_string(), "0.1234567890123456789");
        assert_eq!(zero.plus(&a).to_string(), "0.1234567890123456789");
        assert_eq!(zero.minus(&a).to_string(), "-0.1234567890123456789");
        let b = Decimal::from_str_with(
            DECIMAL60,
            "0.12345678901234567890123456789012345678901234567890123456789012345",
        )
        .unwrap();
        let z60 = Decimal::from_str_with(DECIMAL60, "0").unwrap();
        assert_eq!(
            b.plus(&z60).to_string(),
            "0.12345678901234567890123456789012345678901234567890123456789"
        );
        let neg_zero = Decimal::from_str_with(DECIMAL20, "-0").unwrap();
        let even = neg_zero.pow_int(2);
        assert_eq!(even.to_string(), "0");
        assert_eq!(even.value_of(), "0");
        assert_eq!(even.to_number().to_bits(), 0.0f64.to_bits());
        let odd = neg_zero.pow_int(3);
        assert_eq!(odd.to_string(), "0");
        assert_eq!(odd.value_of(), "-0");
        let nan = Decimal::from_str_with(DECIMAL20, "NaN").unwrap();
        assert_eq!(nan.pow_int(0).to_string(), "1");
    }
}
