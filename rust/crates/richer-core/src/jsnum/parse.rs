//! parseFloat / parseInt.

use super::bigint::BigUint;
use super::bitwise::to_int32;
use super::string_to_number::{is_js_whitespace, string_to_number};
use super::value::{to_number_implicit, to_string_value, JsValue};
use super::JsTypeError;

fn skip_leading_ws(s: &str) -> &str {
    let mut rest = s;
    while let Some(ch) = rest.chars().next() {
        if is_js_whitespace(ch) {
            rest = &rest[ch.len_utf8()..];
        } else {
            break;
        }
    }
    rest
}

pub fn parse_float(s: &str) -> f64 {
    let t = skip_leading_ws(s);
    if t.is_empty() {
        return f64::NAN;
    }
    let bytes = t.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    let mut neg_possible = false;
    if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
        neg_possible = bytes[i] == b'-';
        i += 1;
    }
    // Case-sensitive Infinity prefix.
    let body = &t[i..];
    if body.starts_with("Infinity") {
        return if neg_possible {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let mut j = i;
    let mut saw_digit = false;
    while j < n && bytes[j].is_ascii_digit() {
        saw_digit = true;
        j += 1;
    }
    if j < n && bytes[j] == b'.' {
        j += 1;
        while j < n && bytes[j].is_ascii_digit() {
            saw_digit = true;
            j += 1;
        }
    }
    if !saw_digit {
        return f64::NAN;
    }
    // Exponent only consumed when followed by digits.
    if j < n && (bytes[j] == b'e' || bytes[j] == b'E') {
        let mut k = j + 1;
        if k < n && (bytes[k] == b'+' || bytes[k] == b'-') {
            k += 1;
        }
        let ds = k;
        while k < n && bytes[k].is_ascii_digit() {
            k += 1;
        }
        if k > ds {
            j = k;
        }
    }
    let prefix = &t[..j];
    string_to_number(prefix)
}

pub fn parse_float_value(v: &JsValue) -> f64 {
    let s = to_string_value(v);
    parse_float(&s)
}

fn radix_digit(byte: u8, radix: u32) -> Option<u32> {
    let d = match byte {
        b'0'..=b'9' => (byte - b'0') as u32,
        b'a'..=b'z' => (byte - b'a' + 10) as u32,
        b'A'..=b'Z' => (byte - b'A' + 10) as u32,
        _ => return None,
    };
    if d < radix {
        Some(d)
    } else {
        None
    }
}

fn signed_zero(negative: bool) -> f64 {
    if negative {
        -0.0
    } else {
        0.0
    }
}

/// V8 `InternalStringToIntDouble` for radix 2/4/8/16/32.
fn parse_power_of_two(digits: &str, log2_radix: u32) -> f64 {
    let radix = 1u32 << log2_radix;
    let bytes = digits.as_bytes();
    let len = bytes.len();
    let mut idx = 0usize;
    let mut number: i64 = 0;
    let mut exponent: i32 = 0;
    loop {
        let digit = radix_digit(bytes[idx], radix).unwrap() as i64;
        number = number * radix as i64 + digit;
        let overflow = (number >> 53) as i32;
        if overflow != 0 {
            let mut overflow_bits_count = 1i32;
            let mut ov = overflow;
            while ov > 1 {
                overflow_bits_count += 1;
                ov >>= 1;
            }
            let dropped_bits_mask = (1i64 << overflow_bits_count) - 1;
            let dropped_bits = (number & dropped_bits_mask) as i32;
            number >>= overflow_bits_count;
            exponent = overflow_bits_count;
            let mut zero_tail = true;
            idx += 1;
            while idx < len {
                let ch = bytes[idx];
                if radix_digit(ch, radix).is_none() {
                    break;
                }
                zero_tail = zero_tail && ch == b'0';
                exponent += log2_radix as i32;
                idx += 1;
            }
            let middle_value = 1i32 << (overflow_bits_count - 1);
            if dropped_bits > middle_value {
                number += 1;
            } else if dropped_bits == middle_value {
                if (number & 1) != 0 || !zero_tail {
                    number += 1;
                }
            }
            if (number & (1i64 << 53)) != 0 {
                exponent += 1;
                number >>= 1;
            }
            break;
        }
        idx += 1;
        if idx == len {
            break;
        }
    }
    if exponent == 0 {
        return number as f64;
    }
    // std::ldexp(number, exponent): scaling an exact <=53-bit integer by a
    // positive power of two is exact while in normal range; overflow -> inf.
    let num = number as u64;
    let hb = 63 - num.leading_zeros() as i32;
    let top_exp = exponent + hb;
    if top_exp > 1023 {
        return f64::INFINITY;
    }
    let mant = num << (52 - hb) as u32;
    let biased = (top_exp + 1023) as u64;
    f64::from_bits((biased << 52) | (mant & ((1u64 << 52) - 1)))
}

/// V8 `HandleGenericCase`: chunked 32-bit multiply-add accumulated in double
/// for non-power-of-two radices other than 10.
fn parse_generic(digits: &str, radix: u32) -> f64 {
    const K_MAX_MULTIPLIER: u32 = 0xFFFF_FFFF / 36;
    let bytes = digits.as_bytes();
    let len = bytes.len();
    let mut result = 0.0f64;
    let mut i = 0usize;
    loop {
        let mut part: u32 = 0;
        let mut multiplier: u32 = 1;
        let mut done = false;
        loop {
            if i >= len {
                done = true;
                break;
            }
            let d = radix_digit(bytes[i], radix).unwrap();
            let m = multiplier.wrapping_mul(radix);
            if m > K_MAX_MULTIPLIER {
                break;
            }
            part = part * radix + d;
            multiplier = m;
            i += 1;
            if i == len {
                done = true;
                break;
            }
        }
        // V8 arm64 compiles this multiply-add with FP contraction (FMA).
        result = result.mul_add(multiplier as f64, part as f64);
        if done {
            break;
        }
    }
    result
}

fn parse_digits_by_radix(digits: &str, radix: u32) -> f64 {
    match radix {
        10 => {
            // V8 StringParseInt's base-10 case uses Strtod over up to 310
            // digits; any 310-digit positive integer is already > MAX_VALUE.
            if digits.len() >= 310 {
                f64::INFINITY
            } else {
                BigUint::from_radix_digits(digits, 10)
                    .map(|v| v.to_f64())
                    .unwrap_or(f64::NAN)
            }
        }
        2 => parse_power_of_two(digits, 1),
        4 => parse_power_of_two(digits, 2),
        8 => parse_power_of_two(digits, 3),
        16 => parse_power_of_two(digits, 4),
        32 => parse_power_of_two(digits, 5),
        _ => parse_generic(digits, radix),
    }
}

/// Parse with an explicit radix (already numeric; ToInt32 applied here).
pub fn parse_int(s: &str, radix: Option<f64>) -> f64 {
    let r0 = match radix {
        None => 0,
        Some(x) => to_int32(x),
    };
    parse_int_after_toint32(s, r0)
}

fn parse_int_after_toint32(s: &str, r0: i32) -> f64 {
    let mut t = skip_leading_ws(s);
    if t.is_empty() {
        return f64::NAN;
    }
    let mut negative = false;
    if let Some(rest) = t.strip_prefix('+') {
        if rest.is_empty() {
            return f64::NAN;
        }
        t = rest;
    } else if let Some(rest) = t.strip_prefix('-') {
        if rest.is_empty() {
            return f64::NAN;
        }
        negative = true;
        t = rest;
    }
    let mut radix: i32;
    let mut leading_zero = false;
    let mut rest = t;
    if r0 == 0 {
        radix = 10;
        if let Some(after0) = rest.strip_prefix('0') {
            rest = after0;
            if rest.is_empty() {
                return signed_zero(negative);
            }
            if let Some(afterx) = rest
                .strip_prefix('x')
                .or_else(|| rest.strip_prefix('X'))
            {
                radix = 16;
                rest = afterx;
                if rest.is_empty() {
                    return f64::NAN;
                }
            } else {
                leading_zero = true;
            }
        }
    } else {
        if !(2..=36).contains(&r0) {
            return f64::NAN;
        }
        radix = r0;
        if radix == 16 {
            if let Some(after0) = rest.strip_prefix('0') {
                rest = after0;
                if rest.is_empty() {
                    return signed_zero(negative);
                }
                if let Some(afterx) = rest
                    .strip_prefix('x')
                    .or_else(|| rest.strip_prefix('X'))
                {
                    rest = afterx;
                    if rest.is_empty() {
                        return f64::NAN;
                    }
                } else {
                    leading_zero = true;
                }
            }
        }
    }
    while let Some(after0) = rest.strip_prefix('0') {
        leading_zero = true;
        rest = after0;
        if rest.is_empty() {
            return signed_zero(negative);
        }
    }
    let radix_u = radix as u32;
    let first_digit = rest
        .as_bytes()
        .first()
        .and_then(|b| radix_digit(*b, radix_u));
    if first_digit.is_none() {
        if leading_zero {
            return signed_zero(negative);
        }
        return f64::NAN;
    }
    let bytes = rest.as_bytes();
    let mut end = 0usize;
    while end < bytes.len() && radix_digit(bytes[end], radix_u).is_some() {
        end += 1;
    }
    let digits = &rest[..end];
    let mag = parse_digits_by_radix(digits, radix_u);
    if negative {
        -mag
    } else {
        mag
    }
}

pub fn parse_int_value(v: &JsValue, radix: Option<JsValue>) -> Result<f64, JsTypeError> {
    let s = to_string_value(v);
    let r0 = match radix {
        None => 0,
        Some(rv) => to_int32(to_number_implicit(&rv)?),
    };
    Ok(parse_int_after_toint32(&s, r0))
}
