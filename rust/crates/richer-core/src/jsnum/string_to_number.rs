//! ECMAScript StringToNumber / Number(str) with exact JS whitespace set and
//! correctly-rounded radix parsing via a big integer.

use super::bigint::BigUint;

/// ECMA-262 `WhiteSpace ∪ LineTerminator` used by Number/parseFloat/parseInt.
/// Explicit codepoint table: U+0085 (NEL) is deliberately NOT included even
/// though Rust's `char::is_whitespace()` accepts it.
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{FEFF}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{2028}'
            | '\u{2029}'
    )
}

pub fn trim_js_whitespace(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

pub fn string_to_number(s: &str) -> f64 {
    let t = trim_js_whitespace(s);
    if t.is_empty() {
        return 0.0;
    }
    if t == "Infinity" || t == "+Infinity" {
        return f64::INFINITY;
    }
    if t == "-Infinity" {
        return f64::NEG_INFINITY;
    }
    // Unsigned radix prefixes (sign before prefix is rejected).
    if let Some(rest) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return radix_to_f64(rest, 16);
    }
    if let Some(rest) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        return radix_to_f64(rest, 2);
    }
    if let Some(rest) = t.strip_prefix("0o").or_else(|| t.strip_prefix("0O")) {
        return radix_to_f64(rest, 8);
    }
    parse_decimal_str(t)
}

fn radix_to_f64(digits: &str, radix: u32) -> f64 {
    match BigUint::from_radix_digits(digits, radix) {
        Some(v) => v.to_f64(),
        None => f64::NAN,
    }
}

/// Validate and parse a decimal number string (already stripped of whitespace,
/// no radix prefix). Returns NaN on invalid grammar.
pub(crate) fn parse_decimal_str(t: &str) -> f64 {
    let bytes = t.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < n && bytes[i].is_ascii_digit() {
        i += 1;
    }
    let int_len = i - int_start;
    let mut frac_start = 0usize;
    let mut frac_len = 0usize;
    let mut saw_dot = false;
    if i < n && bytes[i] == b'.' {
        saw_dot = true;
        i += 1;
        frac_start = i;
        while i < n && bytes[i].is_ascii_digit() {
            i += 1;
        }
        frac_len = i - frac_start;
    }
    if int_len == 0 && frac_len == 0 {
        return f64::NAN;
    }
    let exp_pos = i;
    if i < n && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < n && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return f64::NAN;
        }
    }
    if i != n {
        return f64::NAN;
    }
    let mut norm = String::with_capacity(n + 4);
    if bytes[0] == b'-' {
        norm.push('-');
    }
    if int_len == 0 {
        norm.push('0');
    } else {
        norm.push_str(&t[int_start..int_start + int_len]);
    }
    if saw_dot {
        norm.push('.');
        if frac_len == 0 {
            norm.push('0');
        } else {
            norm.push_str(&t[frac_start..frac_start + frac_len]);
        }
    }
    if exp_pos < n {
        norm.push_str(&t[exp_pos..]);
    }
    norm.parse::<f64>().unwrap_or(f64::NAN)
}
