//! Number.prototype.toFixed / toPrecision / toExponential with exact decimal
//! arithmetic (BigUint semi-even/half-up semantics matching V8).

use std::cmp::Ordering;

use super::bigint::BigUint;
use super::number_to_string::{number_to_string, shortest_digits};
use super::parse::parse_float;
use super::value::JsValue;
use super::{to_integer_or_infinity, JsNumberError, JsRangeError};

const TO_FIXED_MSG: &str = "toFixed() digits argument must be between 0 and 100";
const TO_PREC_MSG: &str = "toPrecision() argument must be between 1 and 100";
const TO_EXP_MSG: &str = "toExponential() argument must be between 0 and 100";

fn decompose(x: f64) -> (u64, i32) {
    let bits = x.to_bits();
    let exp_raw = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    if exp_raw == 0 {
        (frac, -1074)
    } else {
        ((1u64 << 52) | frac, exp_raw - 1075)
    }
}

fn nonfinite_string(x: f64) -> Option<String> {
    if x.is_nan() {
        Some("NaN".to_string())
    } else if x == f64::INFINITY {
        Some("Infinity".to_string())
    } else if x == f64::NEG_INFINITY {
        Some("-Infinity".to_string())
    } else {
        None
    }
}

fn exponent_suffix(e: i32) -> String {
    if e >= 0 {
        format!("e+{}", e)
    } else {
        format!("e-{}", -e)
    }
}

pub fn to_fixed(x: f64, digits: Option<&JsValue>) -> Result<String, JsNumberError> {
    let f = match digits {
        None => 0.0,
        Some(JsValue::Undefined) => 0.0,
        Some(v) => to_integer_or_infinity(v).map_err(JsNumberError::Type)?,
    };
    if !f.is_finite() || f < 0.0 || f > 100.0 {
        return Err(JsNumberError::Range(JsRangeError {
            message: TO_FIXED_MSG,
        }));
    }
    let f = f as usize;
    if let Some(s) = nonfinite_string(x) {
        return Ok(s);
    }
    if x.abs() >= 1e21 {
        return Ok(number_to_string(x));
    }
    let neg = x < 0.0;
    let ax = x.abs();
    let (m, e) = decompose(ax);
    let shift2 = e + f as i32;
    let n_big = if shift2 >= 0 {
        let mut n = BigUint::from_u64(m);
        n.shl_bits_in_place(shift2 as usize);
        n.mul_pow5(f as u32);
        n
    } else {
        let q = (-shift2) as usize;
        let mut a = BigUint::from_u64(m);
        a.mul_pow5(f as u32);
        a.shr_round_half_up(q)
    };
    let ds = n_big.to_decimal_string();
    let mut out = String::new();
    if neg {
        out.push('-');
    }
    if f == 0 {
        out.push_str(&ds);
    } else if ds.len() <= f {
        out.push_str("0.");
        for _ in 0..(f - ds.len()) {
            out.push('0');
        }
        out.push_str(&ds);
    } else {
        let split = ds.len() - f;
        out.push_str(&ds[..split]);
        out.push('.');
        out.push_str(&ds[split..]);
    }
    Ok(out)
}

pub fn to_fixed_to_f64(x: f64, digits: Option<&JsValue>) -> Result<f64, JsNumberError> {
    let s = to_fixed(x, digits)?;
    Ok(parse_float(&s))
}

fn cmp_value_pow10(m: u64, e: i32, k: i32) -> Ordering {
    // Compare m * 2^e with 10^k = 2^k * 5^k.
    let l2 = e;
    let l5: i32 = 0;
    let r2 = k;
    let r5 = k;
    let d2 = l2.min(r2);
    let d5 = l5.min(r5);
    let mut left = BigUint::from_u64(m);
    left.shl_bits_in_place((l2 - d2) as usize);
    if l5 - d5 > 0 {
        left.mul_pow5((l5 - d5) as u32);
    }
    let mut right = BigUint::from_u64(1);
    right.shl_bits_in_place((r2 - d2) as usize);
    if r5 - d5 > 0 {
        right.mul_pow5((r5 - d5) as u32);
    }
    left.cmp(&right)
}

/// Round positive value `m * 2^e` to `p` significant digits (half-up on the
/// magnitude). Returns `(digits, e10)` with exactly `p` digits and first digit
/// at `10^e10`.
fn round_significant(m: u64, e: i32, p: usize) -> (String, i32) {
    let bidx = 63 - m.leading_zeros() as i32;
    let mut e10 = ((e + bidx) as f64 * std::f64::consts::LOG10_2).floor() as i32;
    while cmp_value_pow10(m, e, e10) == Ordering::Less {
        e10 -= 1;
    }
    while cmp_value_pow10(m, e, e10 + 1) != Ordering::Less {
        e10 += 1;
    }
    let s = e10 as i64 - (p as i64 - 1);
    let mut num = BigUint::from_u64(m);
    let mut den = BigUint::from_u64(1);
    let e2 = e as i64 - s;
    if e2 >= 0 {
        num.shl_bits_in_place(e2 as usize);
    } else {
        den.shl_bits_in_place((-e2) as usize);
    }
    let e5 = -s;
    if e5 >= 0 {
        num.mul_pow5(e5 as u32);
    } else {
        den.mul_pow5((-e5) as u32);
    }
    let (mut q, r) = num.div_rem(&den);
    let two_r = r.shl_bits(1);
    if two_r.cmp(&den) != Ordering::Less {
        q.add_small(1);
    }
    let mut ds = q.to_decimal_string();
    if ds.len() > p {
        // Carry to 10^p: keep p digits and bump exponent.
        e10 += 1;
        ds.truncate(p);
    } else if ds.len() < p {
        let mut padded = String::new();
        for _ in 0..(p - ds.len()) {
            padded.push('0');
        }
        padded.push_str(&ds);
        ds = padded;
    }
    (ds, e10)
}

pub fn to_precision(x: f64, precision: Option<&JsValue>) -> Result<String, JsNumberError> {
    let p_val = match precision {
        None | Some(JsValue::Undefined) => return Ok(number_to_string(x)),
        Some(v) => to_integer_or_infinity(v).map_err(JsNumberError::Type)?,
    };
    if let Some(s) = nonfinite_string(x) {
        return Ok(s);
    }
    if !p_val.is_finite() || p_val < 1.0 || p_val > 100.0 {
        return Err(JsNumberError::Range(JsRangeError {
            message: TO_PREC_MSG,
        }));
    }
    let p = p_val as usize;
    if x == 0.0 {
        if p == 1 {
            return Ok("0".to_string());
        }
        let mut s = String::from("0.");
        for _ in 0..(p - 1) {
            s.push('0');
        }
        return Ok(s);
    }
    let neg = x < 0.0;
    let (m, e) = decompose(x.abs());
    let (digits, e10) = round_significant(m, e, p);
    let mut out = String::new();
    if neg {
        out.push('-');
    }
    if e10 < -6 || e10 >= p as i32 {
        out.push_str(&digits[..1]);
        if p > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push_str(&exponent_suffix(e10));
    } else if e10 >= 0 {
        let point = (e10 + 1) as usize;
        if point >= p {
            out.push_str(&digits);
            for _ in 0..(point - p) {
                out.push('0');
            }
        } else {
            out.push_str(&digits[..point]);
            out.push('.');
            out.push_str(&digits[point..]);
        }
    } else {
        out.push_str("0.");
        for _ in 0..(-e10 - 1) {
            out.push('0');
        }
        out.push_str(&digits);
    }
    Ok(out)
}

pub fn to_exponential(x: f64, fraction_digits: Option<&JsValue>) -> Result<String, JsNumberError> {
    let f_opt = match fraction_digits {
        None | Some(JsValue::Undefined) => None,
        Some(v) => Some(to_integer_or_infinity(v).map_err(JsNumberError::Type)?),
    };
    if let Some(s) = nonfinite_string(x) {
        return Ok(s);
    }
    match f_opt {
        None => {
            if x == 0.0 {
                return Ok("0e+0".to_string());
            }
            let neg = x < 0.0;
            let (digits, e10) = shortest_digits(x.abs());
            let mut out = String::new();
            if neg {
                out.push('-');
            }
            out.push_str(&digits[..1]);
            if digits.len() > 1 {
                out.push('.');
                out.push_str(&digits[1..]);
            }
            out.push_str(&exponent_suffix(e10));
            Ok(out)
        }
        Some(f_val) => {
            if !f_val.is_finite() || f_val < 0.0 || f_val > 100.0 {
                return Err(JsNumberError::Range(JsRangeError {
                    message: TO_EXP_MSG,
                }));
            }
            let f = f_val as usize;
            let p = f + 1;
            if x == 0.0 {
                let mut out = String::from("0");
                if f > 0 {
                    out.push('.');
                    for _ in 0..f {
                        out.push('0');
                    }
                }
                out.push_str("e+0");
                return Ok(out);
            }
            let neg = x < 0.0;
            let (m, e) = decompose(x.abs());
            let (digits, e10) = round_significant(m, e, p);
            let mut out = String::new();
            if neg {
                out.push('-');
            }
            out.push_str(&digits[..1]);
            if p > 1 {
                out.push('.');
                out.push_str(&digits[1..]);
            }
            out.push_str(&exponent_suffix(e10));
            Ok(out)
        }
    }
}
