//! JS numeric formatting helpers (exact `Number.prototype.toFixed`).
//!
//! QA B4 noted that `format!("{:.1}")` (Rust IEEE round-half-even) diverges
//! from JavaScript `toFixed` (round-half-up on the exact binary double value).
//! This module implements ECMAScript `Number.prototype.toFixed` exactly:
//! decompose the IEEE-754 double into `mantissa * 2^exp2`, multiply by
//! `10^digits = 2^digits * 5^digits`, then do exact decimal big-integer
//! shifting/rounding (ties round up on magnitude; sign applied separately).
//!
//! NOTE (owner coordination): a shared copy should eventually live in
//! `richer-core::js` / `jsnum` for M1/M2/M5 reuse; until then this crate keeps
//! the single engine implementation (no duplicate).

use richer_core::js::js_number_to_string;

fn dec_from_u64(mut v: u64) -> Vec<u8> {
    if v == 0 {
        return vec![0];
    }
    let mut out = Vec::new();
    while v > 0 {
        out.push((v % 10) as u8);
        v /= 10;
    }
    out
}

fn dec_mul_small(digits: &mut Vec<u8>, m: u32) {
    let mut carry = 0u32;
    for d in digits.iter_mut() {
        let cur = (*d as u32) * m + carry;
        *d = (cur % 10) as u8;
        carry = cur / 10;
    }
    while carry > 0 {
        digits.push((carry % 10) as u8);
        carry /= 10;
    }
}

fn dec_div2(digits: &mut Vec<u8>) -> u8 {
    let mut carry = 0u32;
    for i in (0..digits.len()).rev() {
        let cur = carry * 10 + digits[i] as u32;
        digits[i] = (cur / 2) as u8;
        carry = cur % 2;
    }
    while digits.len() > 1 && digits[digits.len() - 1] == 0 {
        digits.pop();
    }
    carry as u8
}

fn dec_is_zero(digits: &[u8]) -> bool {
    digits.iter().all(|&d| d == 0)
}

fn dec_add_one(digits: &mut Vec<u8>) {
    let mut i = 0usize;
    loop {
        if i == digits.len() {
            digits.push(1);
            return;
        }
        if digits[i] < 9 {
            digits[i] += 1;
            return;
        }
        digits[i] = 0;
        i += 1;
    }
}

fn decompose_f64(x: f64) -> (u64, i32) {
    let bits = x.to_bits();
    let exp_bits = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    if exp_bits == 0 {
        (frac, -1074)
    } else {
        (frac | (1u64 << 52), exp_bits - 1075)
    }
}

fn format_with_f(digits: &[u8], f: usize) -> String {
    // digits little-endian; ensure at least f+1 digits
    let mut d = digits.to_vec();
    while d.len() <= f {
        d.push(0);
    }
    let mut out = String::new();
    for i in (f..d.len()).rev() {
        out.push((b'0' + d[i]) as char);
    }
    if f > 0 {
        out.push('.');
        for i in (0..f).rev() {
            out.push((b'0' + d[i]) as char);
        }
    }
    out
}

/// Exact JS `Number.prototype.toFixed(digits)`.
///
/// `digits` is expected in `0..=100` (JS throws RangeError outside; engine
/// call sites use literal 0..=3; values > 100 fall back to JS `ToString`).
pub fn js_to_fixed(x: f64, digits: usize) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x.is_infinite() {
        return if x < 0.0 {
            "-Infinity".to_string()
        } else {
            "Infinity".to_string()
        };
    }
    if digits > 100 {
        return js_number_to_string(x);
    }
    let sign = x < 0.0;
    let abs = x.abs();
    if abs >= 1e21 {
        // ECMAScript: if |x| >= 10^21, return Number::toString(x).
        return js_number_to_string(x);
    }
    if abs == 0.0 {
        return format_with_f(&[0], digits);
    }
    let (mantissa, exp2) = decompose_f64(abs);
    let mut a = dec_from_u64(mantissa);
    for _ in 0..digits {
        dec_mul_small(&mut a, 5);
    }
    let shift = exp2 + digits as i32;
    if shift >= 0 {
        for _ in 0..shift {
            dec_mul_small(&mut a, 2);
        }
    } else {
        let k = (-shift) as usize;
        let mut last_bit = 0u8;
        for _ in 0..k {
            if dec_is_zero(&a) {
                last_bit = 0;
                break;
            }
            last_bit = dec_div2(&mut a);
        }
        if last_bit == 1 {
            dec_add_one(&mut a);
        }
    }
    let body = format_with_f(&a, digits);
    if sign {
        format!("-{}", body)
    } else {
        body
    }
}

/// JS `Number(x || 0)` for numeric values: `NaN` / `0` / `-0` → `0.0`.
pub fn js_or_zero_number(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        0.0
    } else {
        x
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_fixed_matches_js_samples() {
        assert_eq!(js_to_fixed(2.25, 1), "2.3");
        assert_eq!(js_to_fixed(-1.25, 1), "-1.3");
        assert_eq!(js_to_fixed(-2.25, 1), "-2.3");
        assert_eq!(js_to_fixed(0.125, 2), "0.13");
        assert_eq!(js_to_fixed(-0.125, 2), "-0.13");
        assert_eq!(js_to_fixed(1.005, 2), "1.00");
        assert_eq!(js_to_fixed(3.15, 1), "3.1");
        assert_eq!(js_to_fixed(1.25, 1), "1.3");
        assert_eq!(js_to_fixed(2.5, 0), "3");
        assert_eq!(js_to_fixed(-2.5, 0), "-3");
        assert_eq!(js_to_fixed(0.125, 0), "0");
        assert_eq!(js_to_fixed(0.5, 0), "1");
        assert_eq!(js_to_fixed(-0.4, 0), "-0");
        assert_eq!(js_to_fixed(-0.0, 2), "0.00");
        assert_eq!(js_to_fixed(-0.004, 2), "-0.00");
        assert_eq!(js_to_fixed(0.0005, 3), "0.001");
        assert_eq!(js_to_fixed(f64::NAN, 3), "NaN");
        assert_eq!(js_to_fixed(f64::INFINITY, 2), "Infinity");
        assert_eq!(js_to_fixed(f64::NEG_INFINITY, 2), "-Infinity");
        assert_eq!(js_to_fixed(1e21, 2), "1e+21");
        assert_eq!(js_to_fixed(123.456, 2), "123.46");
        assert_eq!(js_or_zero_number(f64::NAN), 0.0);
        assert_eq!(js_or_zero_number(0.5), 0.5);
    }
}
