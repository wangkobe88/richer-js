//! Math.round / floor / ceil / trunc / abs / max / min.

use super::value::{to_number_value, JsValue};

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

pub fn max(args: &[JsValue]) -> f64 {
    let mut acc = f64::NEG_INFINITY;
    for v in args {
        let x = to_number_value(v);
        if x.is_nan() {
            return f64::NAN;
        }
        if x > acc || (x == 0.0 && acc == 0.0 && x.is_sign_positive()) {
            acc = x;
        }
    }
    acc
}

pub fn min(args: &[JsValue]) -> f64 {
    let mut acc = f64::INFINITY;
    for v in args {
        let x = to_number_value(v);
        if x.is_nan() {
            return f64::NAN;
        }
        if x < acc || (x == 0.0 && acc == 0.0 && x.is_sign_negative()) {
            acc = x;
        }
    }
    acc
}
