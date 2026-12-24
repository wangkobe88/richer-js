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
                    return Decimal::from_decimal_with(spec, other).with_sign(nb);
                }
                if db.is_empty() {
                    return self.clone();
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
        match &self.kind {
            DecKind::NaN => Decimal::nan(spec),
            DecKind::Finite { digits, .. } if digits.is_empty() => {
                if exp == 0 {
                    Decimal::from_i64_with(spec, 1)
                } else if exp > 0 {
                    Decimal {
                        spec,
                        kind: DecKind::Finite {
                            neg: match &self.kind {
                                DecKind::Finite { neg, .. } => *neg,
                                _ => false,
                            },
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

fn parse_decimal_string(spec: DecimalSpec, input: &str) -> Result<Decimal, DecimalError> {
    if input == "NaN" {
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
    // Radix prefixes (decimal.js parseOther); no sign allowed before prefix in
    // decimal.js.
    if let Some(rest) = input.strip_prefix("0x").or_else(|| input.strip_prefix("0X")) {
        return radix_to_decimal(spec, rest, 16, input);
    }
    if let Some(rest) = input.strip_prefix("0b").or_else(|| input.strip_prefix("0B")) {
        return radix_to_decimal(spec, rest, 2, input);
    }
    if let Some(rest) = input.strip_prefix("0o").or_else(|| input.strip_prefix("0O")) {
        return radix_to_decimal(spec, rest, 8, input);
    }
    parse_decimal_grammar(spec, input)
}

fn radix_to_decimal(spec: DecimalSpec, rest: &str, radix: u32, original: &str) -> Result<Decimal, DecimalError> {
    let cleaned: String = rest.chars().filter(|&c| c != '_').collect();
    if cleaned.is_empty() {
        return Err(DecimalError::invalid_argument(original));
    }
    match jsnum::bigint::BigUint::from_radix_digits(&cleaned, radix) {
        Some(v) => parse_decimal_grammar(spec, &v.to_decimal_string()),
        None => Err(DecimalError::invalid_argument(original)),
    }
}

fn parse_decimal_grammar(spec: DecimalSpec, input: &str) -> Result<Decimal, DecimalError> {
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
        return Err(DecimalError::invalid_argument(input));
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
            return Err(DecimalError::invalid_argument(input));
        }
        let exp_str = &s[exp_start..i];
        let parsed: i64 = match exp_str.parse() {
            Ok(v) => v,
            Err(_) => {
                // Clamp extreme exponents rather than failing (matching
                // decimal.js large exponent support within practical limits).
                i64::MAX / 4
            }
        };
        exp = if exp_neg { -parsed } else { parsed };
    }
    if i != n {
        return Err(DecimalError::invalid_argument(input));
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
    const DECIMAL_FUZZ_VECTORS_JSON: &str = r#"[{"prec":20,"a":"0.216255637584","b":"683e16","op":"minus","res":"-6829999999999999999.8","num":-6830000000000000000,"isfinite":true},{"prec":20,"a":"-5215592.839","b":"941223","op":"times","res":"-4909035938702.097","num":-4909035938702.097,"isfinite":true},{"prec":20,"a":"-705004e-10","b":"3447785420e15","op":"times","res":"-243070251224168000000","num":-243070251224168000000,"isfinite":true},{"prec":60,"a":"274062.345533","b":"-0.22652321","op":"div","res":"-1209864.30279263656911801664827193646072735769548736308301476","num":-1209864.3027926367,"isfinite":true},{"prec":60,"a":"939369","b":"53300182851750e-19","op":"times","res":"5.006853946526554575","num":5.0068539465265545,"isfinite":true},{"prec":60,"a":"4454e9","b":"751350","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-481877.22312","b":"-0.094","op":"plus","res":"-481877.31712","num":-481877.31712,"isfinite":true},{"prec":60,"a":"913047","b":"575110e4","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-756147e2","b":".1419","op":"minus","res":"-75614700.1419","num":-75614700.1419,"isfinite":true},{"prec":20,"a":"8.2602","b":"-334063e11","op":"minus","res":"33406300000000008.26","num":33406300000000010,"isfinite":true},{"prec":60,"a":"-783621.398735","b":"280542.21003","op":"plus","res":"-503079.188705","num":-503079.188705,"isfinite":true},{"prec":60,"a":"405276872401615184113e7","b":"-2829","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"429097.464178","b":"-519436.214653","op":"pow","exp":-5,"res":"6.87416987057350788083934108143925355943416879205358400366343e-29","num":6.874169870573508e-29,"isfinite":true},{"prec":20,"a":"538199.429882","b":"-72650","op":"div","res":"-7.4081132812388162423","num":-7.408113281238816,"isfinite":true},{"prec":20,"a":"361039e2","b":"-1","op":"pow","exp":4,"res":"1.6990903387831104949e+30","num":1.6990903387831105e+30,"isfinite":true},{"prec":60,"a":"5301709e15","b":"0.5","op":"div","res":"1.0603418e+22","num":1.0603418e+22,"isfinite":true},{"prec":60,"a":"0.89835","b":"0.5899185271","op":"minus","res":"0.3084314729","num":0.3084314729,"isfinite":true},{"prec":20,"a":"-0.28187624","b":"-8.31483","op":"div","res":"0.033900421295444404756","num":0.033900421295444405,"isfinite":true},{"prec":20,"a":"-84.9438","b":"558594.284432","op":"minus","res":"-558679.228232","num":-558679.228232,"isfinite":true},{"prec":20,"a":"0.14839499","b":"773952801963569621861159226e-20","op":"div","res":"1.9173648525273383875e-8","num":1.9173648525273384e-8,"isfinite":true},{"prec":20,"a":"224105.955658608","b":"946709.985803","op":"times","res":"212163346099.92852719","num":212163346099.92853,"isfinite":true},{"prec":20,"a":"7032418725250985346193e2","b":"-0.3889461","op":"plus","res":"7.0324187252509853462e+23","num":7.032418725250985e+23,"isfinite":true},{"prec":60,"a":"436995","b":"0.4485614","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-658425e-6","b":"0.22","op":"div","res":"-2.99284090909090909090909090909090909090909090909090909090909","num":-2.992840909090909,"isfinite":true},{"prec":20,"a":"-4843107121617211.90","b":"-218543","op":"plus","res":"-4843107121835754.9","num":-4843107121835755,"isfinite":true},{"prec":20,"a":"-811.9569840477374367","b":".447","op":"div","res":"-1816.4585772880032141","num":-1816.4585772880032,"isfinite":true},{"prec":20,"a":"360285.555780","b":"-0.6","op":"pow","exp":-3,"res":"2.1382547552567098238e-17","num":2.1382547552567098e-17,"isfinite":true},{"prec":60,"a":"122345880e-20","b":"-723484.535777","op":"pow","exp":1,"res":"1.2234588e-12","num":1.2234588e-12,"isfinite":true},{"prec":20,"a":"0.968728421","b":".03681087379042856400","op":"minus","res":"0.931917547209571436","num":0.9319175472095714,"isfinite":true},{"prec":60,"a":"4262","b":"753342609819373051410e2","op":"minus","res":"-7.5334260981937305136738e+22","num":-7.53342609819373e+22,"isfinite":true},{"prec":60,"a":"432210.62403","b":"-475001.177439","op":"minus","res":"907211.801469","num":907211.801469,"isfinite":true},{"prec":60,"a":"-764550e-11","b":"36599.295311","op":"plus","res":"36599.2953033545","num":36599.2953033545,"isfinite":true},{"prec":60,"a":"97045943151287.486554233","b":"-0.86195251","op":"times","res":"-83648994284569.55876701238547483","num":-83648994284569.56,"isfinite":true},{"prec":20,"a":"-51961","b":"-487276","op":"times","res":"25319348236","num":25319348236,"isfinite":true},{"prec":60,"a":"337184.94620","b":"4721679641589552456525768e-6","op":"minus","res":"-4721679641589215271.579568","num":-4721679641589215000,"isfinite":true},{"prec":20,"a":"-181906146.777","b":"1.5","op":"div","res":"-121270764.518","num":-121270764.518,"isfinite":true},{"prec":60,"a":"-975927e-10","b":"14976e-6","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"121696.219608","b":"485936","op":"pow","exp":-3,"res":"5.54841245135649140068037480010962272164787220079758784386593e-16","num":5.548412451356491e-16,"isfinite":true},{"prec":20,"a":"6680077241493431242918e7","b":"5567320279e17","op":"times","res":"3.7190129491852760004e+55","num":3.719012949185276e+55,"isfinite":true},{"prec":60,"a":"903157980982368707e10","b":"-905512e12","op":"div","res":"-9974003447.57848274788186131161155235932820327063583917165096","num":-9974003447.578484,"isfinite":true},{"prec":60,"a":"62441725688e-6","b":"0.4","op":"times","res":"24976.6902752","num":24976.6902752,"isfinite":true},{"prec":20,"a":"-8994.3","b":"-0.4196","op":"minus","res":"-8993.8804","num":-8993.8804,"isfinite":true},{"prec":20,"a":"830912e12","b":"21353417560728097900497e-20","op":"plus","res":"830912000000000213.53","num":830912000000000300,"isfinite":true},{"prec":20,"a":"-739631e4","b":"-134667","op":"div","res":"54922.958111489823045","num":54922.958111489825,"isfinite":true},{"prec":60,"a":"0.18906824035","b":"1330067224664997033733880334e3","op":"plus","res":"1.33006722466499703373388033400018906824035e+30","num":1.330067224664997e+30,"isfinite":true},{"prec":60,"a":"-219297e-3","b":"-3284.91","op":"div","res":"0.0667589066367115080778468816497255632574408431281222316593149","num":0.06675890663671151,"isfinite":true},{"prec":20,"a":"0.56515719113","b":"0.68188","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"-6348538876199351.20","b":"0","op":"pow","exp":3,"res":"-2.5587116717304228194e+47","num":-2.558711671730423e+47,"isfinite":true},{"prec":20,"a":"143071.53953","b":"-7.288","op":"div","res":"-19631.111351536772777","num":-19631.111351536772,"isfinite":true},{"prec":20,"a":"9e-8","b":"-221274.609232","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"3147362769926167978e4","b":"-2","op":"pow","exp":4,"res":"9.81267043496857281420300075306233646258683472645141705403829e+89","num":9.812670434968573e+89,"isfinite":true},{"prec":60,"a":"-248977e11","b":"41471598.050985","op":"div","res":"-600355452.167309233448147783759048427433274115150193133118897","num":-600355452.1673093,"isfinite":true},{"prec":60,"a":"226488792520346962628745098553e-7","b":"-2","op":"pow","exp":-6,"res":"7.40831945652982918064153476107261376167974214611230397859337e-135","num":7.408319456529829e-135,"isfinite":true},{"prec":60,"a":"297194e-4","b":"-160707.609383","op":"div","res":"-0.000184928393335578935484462765602161132111499999986282541265696","num":-0.00018492839333557893,"isfinite":true},{"prec":60,"a":"692203","b":"7095.0610596784959627417","op":"minus","res":"685107.9389403215040372583","num":685107.9389403216,"isfinite":true},{"prec":20,"a":"-63883.830600449618","b":"513743","op":"minus","res":"-577626.830600449618","num":-577626.8306004496,"isfinite":true},{"prec":60,"a":"634318","b":"1575620233822e-7","op":"div","res":"4.02583050397447347690475030983198553868666136073892646025231","num":4.025830503974474,"isfinite":true},{"prec":20,"a":"0.71109988075","b":"88972822e-3","op":"plus","res":"88973.53309988075","num":88973.53309988075,"isfinite":true},{"prec":60,"a":"318948276582811.45","b":"-290923","op":"times","res":"-92789389468301255468.35","num":-92789389468301260000,"isfinite":true},{"prec":60,"a":"-0.5","b":"8128048459662537777531e-9","op":"div","res":"-6.15153812728079031753643920820898046172509079450276148196264e-14","num":-6.151538127280791e-14,"isfinite":true},{"prec":20,"a":"-43963522259.308174460962","b":"-9.95133277419994982385","op":"plus","res":"-43963522269.259507235","num":-43963522269.25951,"isfinite":true},{"prec":60,"a":"866424667e-13","b":"52699858286361014189251e5","op":"minus","res":"-5.2699858286361014189250999999999133575333e+27","num":-5.269985828636101e+27,"isfinite":true},{"prec":20,"a":"-964156","b":"177107","op":"pow","exp":7,"res":"-7.74517362130485242e+41","num":-7.745173621304852e+41,"isfinite":true},{"prec":60,"a":"0.5","b":"266691.113657","op":"pow","exp":4,"res":"0.0625","num":0.0625,"isfinite":true},{"prec":60,"a":"463623","b":"-67.39374184","op":"div","res":"-6879.31827706927038316233072955012524349842510540144835501539","num":-6879.31827706927,"isfinite":true},{"prec":60,"a":"830401e-2","b":"372727e-1","op":"pow","exp":-1,"res":"0.000120423747081229430118701687497967849268004253366746909023472","num":0.00012042374708122944,"isfinite":true},{"prec":20,"a":"-454027.755506","b":"713.3288","op":"cmp","ga":false,"ge":false},{"prec":60,"a":"-901.5","b":"-320746","op":"pow","exp":4,"res":"660484947155.0625","num":660484947155.0625,"isfinite":true},{"prec":60,"a":"0.8","b":"32218","op":"div","res":"0.000024830839903159724377677074927059407784468309640573592401763","num":0.000024830839903159725,"isfinite":true},{"prec":60,"a":"-0.4576629","b":"-853741e3","op":"minus","res":"853740999.5423371","num":853740999.5423371,"isfinite":true},{"prec":60,"a":"-512288e-3","b":"-276006e2","op":"minus","res":"27600087.712","num":27600087.712,"isfinite":true},{"prec":20,"a":"022506.485179421178","b":"47598218e-13","op":"div","res":"4728430207.0764871912","num":4728430207.076488,"isfinite":true},{"prec":20,"a":"462203","b":"-536795","op":"div","res":"-0.8610419247571232966","num":-0.8610419247571233,"isfinite":true},{"prec":60,"a":"59565.470485","b":"675835e8","op":"pow","exp":5,"res":"7.49847386791735851514898762838615674858457482532053125e+23","num":7.498473867917359e+23,"isfinite":true},{"prec":20,"a":"6812e-4","b":"481680","op":"div","res":"0.0000014142169074904500913","num":0.00000141421690749045,"isfinite":true},{"prec":20,"a":"401445","b":"5054803837302375474682e-14","op":"pow","exp":-2,"res":"6.2050872671365573555e-12","num":6.2050872671365576e-12,"isfinite":true},{"prec":60,"a":"554044","b":"-280074.351694","op":"pow","exp":6,"res":"2.8924478425242916662635187824889856e+34","num":2.8924478425242914e+34,"isfinite":true},{"prec":60,"a":"586499e-11","b":"955168","op":"pow","exp":2,"res":"3.43981077001e-11","num":3.43981077001e-11,"isfinite":true},{"prec":60,"a":"867741e-1","b":"-214235","op":"minus","res":"301009.1","num":301009.1,"isfinite":true},{"prec":60,"a":".39939","b":"120016.60","op":"pow","exp":-1,"res":"2.50381832294248729312201106687698740579383559928891559628433","num":2.5038183229424873,"isfinite":true},{"prec":60,"a":"-63.80","b":"23456","op":"pow","exp":6,"res":"67441011031.941184","num":67441011031.941185,"isfinite":true},{"prec":20,"a":"281532244e11","b":"0.1","op":"div","res":"281532244000000000000","num":281532244000000000000,"isfinite":true},{"prec":20,"a":"-213477","b":"-416990e7","op":"div","res":"5.1194752871771505312e-8","num":5.119475287177151e-8,"isfinite":true},{"prec":20,"a":"0.069659","b":"62844914375897711e8","op":"cmp","ga":false,"ge":false},{"prec":20,"a":"0.2129","b":"-854874","op":"pow","exp":4,"res":"0.0020544834434881","num":0.0020544834434881,"isfinite":true},{"prec":60,"a":"-505288","b":"0.5383516431","op":"div","res":"-938583.556818719775539215773222927495881548280910225014227323","num":-938583.5568187197,"isfinite":true},{"prec":60,"a":"-637005.83432","b":"9070393011.37796842579","op":"pow","exp":0,"res":"1","num":1,"isfinite":true},{"prec":60,"a":"-.78","b":"-954131.426689","op":"cmp","ga":true,"ge":true},{"prec":60,"a":"-1","b":"818666.676418","op":"div","res":"-0.00000122149835678594750430940216161756887786630295069184587966643","num":-0.0000012214983567859475,"isfinite":true},{"prec":20,"a":"454204","b":"-138663","op":"pow","exp":7,"res":"3.9880140708371628082e+39","num":3.988014070837163e+39,"isfinite":true},{"prec":60,"a":"0.972482571","op":"toFixed","dp":2,"res":"0.97"},{"prec":20,"a":"-509087.607065","op":"toFixed","dp":2,"res":"-509087.61"},{"prec":20,"a":"-22386e-4","op":"toFixed","dp":7,"res":"-2.2386000"},{"prec":60,"a":"-372907","op":"toFixed","dp":0,"res":"-372907"},{"prec":60,"a":"76198620435032452345979283e-15","op":"toFixed","dp":0,"res":"76198620435"},{"prec":60,"a":"-1","op":"toFixed","dp":5,"res":"-1.00000"},{"prec":60,"a":"-0.299","op":"toFixed","dp":6,"res":"-0.299000"},{"prec":20,"a":"49739.235587742379386647","op":"toFixed","dp":0,"res":"49739"},{"prec":60,"a":"-261123e-2","op":"toFixed","dp":7,"res":"-2611.2300000"},{"prec":60,"a":"332495e3","op":"toFixed","dp":6,"res":"332495000.000000"},{"prec":60,"a":".00","op":"toFixed","dp":6,"res":"0.000000"},{"prec":20,"a":"7705e10","op":"toFixed","dp":0,"res":"77050000000000"},{"prec":60,"a":"287048e8","op":"toFixed","dp":6,"res":"28704800000000.000000"},{"prec":60,"a":"-0.3537756","op":"toFixed","dp":7,"res":"-0.3537756"},{"prec":60,"a":".664886","op":"toFixed","dp":3,"res":"0.665"},{"prec":60,"a":"113938188338402e-4","op":"toFixed","dp":7,"res":"11393818833.8402000"},{"prec":60,"a":"2.37","op":"toFixed","dp":1,"res":"2.4"},{"prec":20,"a":"-81040561.60527","op":"toFixed","dp":0,"res":"-81040562"},{"prec":20,"a":"-135443e9","op":"toFixed","dp":6,"res":"-135443000000000.000000"},{"prec":20,"a":"0.35233117","op":"toFixed","dp":2,"res":"0.35"},{"op":"number","num":0.1,"s20":"0.1","s60":"0.1"},{"op":"number","num":25.1,"s20":"25.1","s60":"25.1"},{"op":"number","num":1e-7,"s20":"1e-7","s60":"1e-7"},{"op":"number","num":1e+21,"s20":"1e+21","s60":"1e+21"},{"op":"number","num":0,"s20":"0","s60":"0"},{"op":"number","num":33.33333333333333,"s20":"33.33333333333333","s60":"33.33333333333333"},{"op":"number","num":-0.000001,"s20":"-0.000001","s60":"-0.000001"},{"op":"number","num":123456789.12345678,"s20":"123456789.12345678","s60":"123456789.12345678"},{"prec":20,"op":"powlit","base":"2","exp":192,"res":"6.2771017353866807638e+57"},{"prec":60,"op":"powlit","base":"2","exp":192,"res":"6.277101735386680763835789423207666416102355444464034512896e+57"},{"prec":60,"op":"powlit","base":"123456789012345678901234567890123456789012345678","exp":2,"res":"1.52415787532388367504953515625666819450083828731534827034278e+94"},{"prec":20,"op":"powlit","base":"10","exp":-12,"res":"1e-12"},{"prec":20,"op":"powlit","base":"10","exp":-36,"res":"1e-36"},{"prec":20,"op":"str","a":"0","res":"0"},{"prec":20,"op":"str","a":"-0","res":"0"},{"prec":20,"op":"str","a":"1","res":"1"},{"prec":20,"op":"str","a":"-1","res":"-1"},{"prec":20,"op":"str","a":"0.1","res":"0.1"},{"prec":20,"op":"str","a":"0.25","res":"0.25"},{"prec":20,"op":"str","a":"0.33333333333333333333","res":"0.33333333333333333333"},{"prec":20,"op":"str","a":"24.999999999999999999","res":"24.999999999999999999"},{"prec":20,"op":"str","a":"1e-400","res":"1e-400"},{"prec":20,"op":"str","a":"1.005","res":"1.005"},{"prec":20,"op":"str","a":"99999999999999999999","res":"99999999999999999999"},{"prec":20,"op":"str","a":"1000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000001e+51"},{"prec":20,"op":"str","a":"1000000000000000000000000000000000000000000000000000000000001","res":"1.000000000000000000000000000000000000000000000000000000000001e+60"},{"prec":20,"op":"str","a":"8.007158e-9","res":"8.007158e-9"},{"prec":20,"op":"str","a":"2","res":"2"},{"prec":20,"op":"str","a":"10","res":"10"},{"prec":20,"op":"str","a":"1e-7","res":"1e-7"},{"prec":20,"op":"str","a":"1e-6","res":"0.000001"},{"prec":20,"op":"str","a":"1e20","res":"100000000000000000000"},{"prec":20,"op":"str","a":"1e21","res":"1e+21"}]"#;

    #[test]
    fn decimal_fuzz_oracle_vectors() {
        let vectors: Vec<serde_json::Value> =
            serde_json::from_str(DECIMAL_FUZZ_VECTORS_JSON).expect("fuzz vectors json");
        assert_eq!(vectors.len(), 143);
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
                    assert_eq!(Decimal::from_str_with(DECIMAL20, s).unwrap().to_string(), v["res"].as_str().unwrap(), "str {:?}", v);
                }
                other => panic!("unknown fuzz op {other}"),
            }
            checked += 1;
        }
        assert_eq!(checked, vectors.len());
    }
}
