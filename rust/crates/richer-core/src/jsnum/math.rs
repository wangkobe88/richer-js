//! Math.round / floor / ceil / trunc / abs / max / min.

use super::value::{to_number_implicit, JsValue};
use super::JsTypeError;

pub fn round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    if x >= 4503599627370496.0 || x <= -4503599627370496.0 {
        // >= 2^52 is already an integer in double precision.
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

pub fn floor(x: f64) -> f64 {
    x.floor()
}

pub fn ceil(x: f64) -> f64 {
    x.ceil()
}

pub fn trunc(x: f64) -> f64 {
    x.trunc()
}

pub fn abs(x: f64) -> f64 {
    x.abs()
}

/// `Math.max(...args)`: every argument is coerced with implicit ToNumber first
/// (a BigInt argument throws even if an earlier argument is NaN), then NaN
/// propagates and `+0` wins over `-0`.
pub fn max(args: &[JsValue]) -> Result<f64, JsTypeError> {
    let mut vals: Vec<f64> = Vec::with_capacity(args.len());
    for v in args {
        vals.push(to_number_implicit(v)?);
    }
    let mut acc = f64::NEG_INFINITY;
    for x in vals {
        if x.is_nan() {
            return Ok(f64::NAN);
        }
        if x > acc || (x == 0.0 && acc == 0.0 && x.is_sign_positive()) {
            acc = x;
        }
    }
    Ok(acc)
}

pub fn min(args: &[JsValue]) -> Result<f64, JsTypeError> {
    let mut vals: Vec<f64> = Vec::with_capacity(args.len());
    for v in args {
        vals.push(to_number_implicit(v)?);
    }
    let mut acc = f64::INFINITY;
    for x in vals {
        if x.is_nan() {
            return Ok(f64::NAN);
        }
        if x < acc || (x == 0.0 && acc == 0.0 && x.is_sign_negative()) {
            acc = x;
        }
    }
    Ok(acc)
}
