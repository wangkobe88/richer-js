//! parseFloat / parseInt.

use super::bigint::BigUint;
use super::string_to_number::{is_js_whitespace, string_to_number};
use super::value::{to_number_value, to_string_value, JsValue};
use super::bitwise::to_int32;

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
    let num_start = if bytes.len() > 0 && (bytes[0] == b'+' || bytes[0] == b'-') {
        0usize
    } else {
        0usize
    };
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
    let _ = num_start;
    let prefix = &t[..j];
    string_to_number(prefix)
}

pub fn parse_float_value(v: &JsValue) -> f64 {
    let s = to_string_value(v);
    parse_float(&s)
}

/// Parse with an explicit radix (already numeric; ToInt32 is applied here).
pub fn parse_int(s: &str, radix: Option<f64>) -> f64 {
    let r0 = match radix {
        None => 0,
        Some(x) => to_int32(x),
    };
    parse_int_after_toint32(s, r0)
}

fn parse_int_after_toint32(s: &str, r0: i32) -> f64 {
    let mut t = skip_leading_ws(s);
    let mut neg = false;
    if let Some(rest) = t.strip_prefix('+') {
        t = rest;
    } else if let Some(rest) = t.strip_prefix('-') {
        neg = true;
        t = rest;
    }
    let mut radix = r0;
    if radix != 0 {
        if !(2..=36).contains(&radix) {
            return f64::NAN;
        }
        if radix == 16 {
            if let Some(rest) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                t = rest;
            }
        }
    } else {
        if let Some(rest) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
            radix = 16;
            t = rest;
        } else {
            radix = 10;
        }
    }
    let radix_u = radix as u32;
    let mut end = 0usize;
    for (idx, ch) in t.char_indices() {
        match ch.to_digit(36) {
            Some(d) if d < radix_u => end = idx + ch.len_utf8(),
            _ => break,
        }
    }
    if end == 0 {
        return f64::NAN;
    }
    let digits = &t[..end];
    let mag = match BigUint::from_radix_digits(digits, radix_u) {
        Some(m) => m,
        None => return f64::NAN,
    };
    if neg {
        if mag.is_zero() {
            -0.0
        } else {
            -mag.to_f64()
        }
    } else {
        mag.to_f64()
    }
}

pub fn parse_int_value(v: &JsValue, radix: Option<JsValue>) -> f64 {
    let s = to_string_value(v);
    let r0 = match radix {
        None => 0,
        Some(rv) => {
            let rn = to_number_value(&rv);
            to_int32(rn)
        }
    };
    parse_int_after_toint32(&s, r0)
}
