//! Three *independent* JS numeric helpers required by the spec (OPEN-3):
//!
//! 1. [`js_parse_float`] / [`js_parse_float_str`] — JS `parseFloat` (ToPrimitive
//!    string, lenient prefix parse, case-sensitive `Infinity`, no hex).
//! 2. [`js_numeric_literal_regex`] / [`js_numeric_literal_regex_str`] — the
//!    `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i` test used by
//!    `collectFactorKeys` (ASCII `[0-9]` only, no `\d` Unicode semantics).
//! 3. [`js_number_parse`] / [`js_number_parse_str`] — JS `Number(v)` (strict
//!    whole-string parse, `0x`/`0b`/`0o` unsigned prefixes, empty -> 0).
//!
//! Do NOT merge these; they disagree on many inputs (see spec §2.1.1–§2.1.3).

use crate::js_value::{js_to_string, JsValue};

/// ECMAScript `StrWhiteSpace` (same set as JS `\s` / `String.prototype.trim`).
///
/// Note: excludes U+0085 (NEL, Unicode White_Space but not JS `\s`) and
/// includes U+FEFF (BOM) which JS treats as whitespace.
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
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// JS `String.prototype.trim`.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn starts_with_literal(chars: &[char], pos: usize, lit: &str) -> bool {
    let mut i = pos;
    for expected in lit.chars() {
        if i >= chars.len() || chars[i] != expected {
            return false;
        }
        i += 1;
    }
    true
}

/// JS `parseFloat(string)` (string input, already ToString'ed by caller).
///
/// See spec §2.1.1 for the exact rules:
/// - trim leading `StrWhiteSpace`, then optional single `+`/`-` (no whitespace
///   allowed after the sign),
/// - case-sensitive `Infinity` prefix,
/// - decimal prefix only (no `0x`/`0b`/`0o`),
/// - exponent mark without digits backtracks (`"1e"` -> `1`),
/// - stops at first invalid char (`"12abc"` -> `12`),
/// - NaN when no digits precede/after the dot.
pub fn js_parse_float_str(input: &str) -> f64 {
    let s = js_trim(input);
    let chars: Vec<char> = s.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut neg = false;
    if i < len && (chars[i] == '+' || chars[i] == '-') {
        neg = chars[i] == '-';
        i += 1;
    }

    // `Infinity` is case-sensitive and prefix-matched ("Infinityabc" -> inf).
    if starts_with_literal(&chars, i, "Infinity") {
        return if neg {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }

    let int_start = i;
    while i < len && chars[i].is_ascii_digit() {
        i += 1;
    }
    let int_end = i;

    let mut saw_dot = false;
    let mut frac_start = i;
    let mut frac_end = i;
    if i < len && chars[i] == '.' {
        saw_dot = true;
        i += 1;
        frac_start = i;
        while i < len && chars[i].is_ascii_digit() {
            i += 1;
        }
        frac_end = i;
    }

    let has_int = int_end > int_start;
    let has_frac = frac_end > frac_start;
    if !has_int && !has_frac {
        return f64::NAN;
    }

    let mantissa_end = i;

    // Exponent: valid only when 'e'/'E' is followed by optional sign and >=1 digit.
    let mut exponent: Option<String> = None;
    if i < len && (chars[i] == 'e' || chars[i] == 'E') {
        let e_start = i;
        let mut j = i + 1;
        if j < len && (chars[j] == '+' || chars[j] == '-') {
            j += 1;
        }
        let digits_start = j;
        while j < len && chars[j].is_ascii_digit() {
            j += 1;
        }
        if j > digits_start {
            exponent = Some(chars[e_start..j].iter().collect());
        }
    }
    let _ = saw_dot;

    let mut normalized: String = chars[int_start..mantissa_end].iter().collect();
    if let Some(exp) = exponent {
        normalized.push_str(&exp);
    }
    let magnitude = match normalized.parse::<f64>() {
        Ok(v) => v,
        Err(_) => return f64::NAN,
    };
    if neg {
        -magnitude
    } else {
        magnitude
    }
}

/// JS `parseFloat(arg)` for an arbitrary JS value (calls `ToString(arg)` first).
pub fn js_parse_float(value: &JsValue) -> f64 {
    match value {
        JsValue::Number(n) => js_parse_float_str(&js_number_to_string(*n)),
        other => js_parse_float_str(&js_to_string(other)),
    }
}

/// JS Number::toString for radix 10 (shortest round-trip representation).
pub fn js_number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".to_string();
    }
    if n == 0.0 {
        // Both +0 and -0 stringify to "0" in JS.
        return "0".to_string();
    }
    if n.is_infinite() {
        return if n < 0.0 { "-Infinity" } else { "Infinity" }.to_string();
    }
    let neg = n < 0.0;
    let abs = n.abs();
    // Rust `{:e}` gives shortest round-trip mantissa/exponent (e.g. "1.5e0").
    let sci = format!("{:e}", abs);
    let (mantissa, exp_str) = match sci.split_once('e') {
        Some(pair) => pair,
        None => return sci,
    };
    let exp: i32 = exp_str.parse().unwrap_or(0);
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n_pos = exp + 1;
    let mut out = String::new();
    if neg {
        out.push('-');
    }
    if k <= n_pos && n_pos <= 21 {
        out.push_str(&digits);
        for _ in 0..(n_pos - k) {
            out.push('0');
        }
    } else if 0 < n_pos && n_pos <= 21 {
        let idx = n_pos as usize;
        out.push_str(&digits[..idx]);
        out.push('.');
        out.push_str(&digits[idx..]);
    } else if -6 < n_pos && n_pos <= 0 {
        out.push_str("0.");
        for _ in 0..(-n_pos) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        let e = n_pos - 1;
        if k == 1 {
            out.push_str(&digits);
        } else {
            out.push_str(&digits[..1]);
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        if e >= 0 {
            out.push('+');
        } else {
            out.push('-');
        }
        out.push_str(&e.abs().to_string());
    }
    out
}

fn parse_radix_prefix(rest: &str, radix: u32) -> f64 {
    if rest.is_empty() {
        return f64::NAN;
    }
    let base_u = radix as u128;
    let base_f = radix as f64;
    let mut acc_u: Option<u128> = Some(0);
    let mut acc_f = 0.0f64;
    for c in rest.chars() {
        let d = match c.to_digit(radix) {
            Some(d) => d,
            None => return f64::NAN,
        };
        if let Some(u) = acc_u {
            match u
                .checked_mul(base_u)
                .and_then(|v| v.checked_add(d as u128))
            {
                Some(nu) => acc_u = Some(nu),
                None => {
                    acc_f = (u as f64) * base_f + d as f64;
                    acc_u = None;
                }
            }
        } else {
            acc_f = acc_f * base_f + d as f64;
        }
    }
    match acc_u {
        Some(u) => u as f64,
        None => acc_f,
    }
}

/// JS `Number(string)` (spec §2.1.3). Whole-string match after trim; empty -> 0;
/// unsigned `0x`/`0b`/`0o` prefixes; signed `Infinity` exact; otherwise decimal.
pub fn js_number_parse_str(input: &str) -> f64 {
    let s = js_trim(input);
    if s.is_empty() {
        return 0.0;
    }
    if s == "Infinity" || s == "+Infinity" {
        return f64::INFINITY;
    }
    if s == "-Infinity" {
        return f64::NEG_INFINITY;
    }
    if let Some(rest) = s
        .strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
    {
        return parse_radix_prefix(rest, 16);
    }
    if let Some(rest) = s
        .strip_prefix("0b")
        .or_else(|| s.strip_prefix("0B"))
    {
        return parse_radix_prefix(rest, 2);
    }
    if let Some(rest) = s
        .strip_prefix("0o")
        .or_else(|| s.strip_prefix("0O"))
    {
        return parse_radix_prefix(rest, 8);
    }

    let chars: Vec<char> = s.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut neg = false;
    if i < len && (chars[i] == '+' || chars[i] == '-') {
        neg = chars[i] == '-';
        i += 1;
    }
    let int_start = i;
    while i < len && chars[i].is_ascii_digit() {
        i += 1;
    }
    let int_end = i;
    let mut has_dot = false;
    let mut frac_start = i;
    let mut frac_end = i;
    if i < len && chars[i] == '.' {
        has_dot = true;
        i += 1;
        frac_start = i;
        while i < len && chars[i].is_ascii_digit() {
            i += 1;
        }
        frac_end = i;
    }
    if int_end == int_start && frac_end == frac_start {
        return f64::NAN;
    }

    let mut exp_neg = false;
    let mut exp_digits = String::new();
    let mut has_exp = false;
    if i < len && (chars[i] == 'e' || chars[i] == 'E') {
        let mut j = i + 1;
        if j < len && (chars[j] == '+' || chars[j] == '-') {
            exp_neg = chars[j] == '-';
            j += 1;
        }
        let digits_start = j;
        while j < len && chars[j].is_ascii_digit() {
            j += 1;
        }
        if j == digits_start {
            return f64::NAN;
        }
        exp_digits = chars[digits_start..j].iter().collect();
        i = j;
        has_exp = true;
    }
    if i != len {
        return f64::NAN;
    }

    let mut norm = String::new();
    if neg {
        norm.push('-');
    }
    if int_end == int_start {
        norm.push('0');
    } else {
        norm.extend(&chars[int_start..int_end]);
    }
    if frac_end > frac_start {
        norm.push('.');
        norm.extend(&chars[frac_start..frac_end]);
    } else if has_dot {
        norm.push_str(".0");
    }
    if has_exp {
        let trimmed = exp_digits.trim_start_matches('0');
        if trimmed.len() > 6 {
            if exp_neg {
                return if neg { -0.0 } else { 0.0 };
            }
            return if neg {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            };
        }
        norm.push('e');
        if exp_neg {
            norm.push('-');
        }
        if trimmed.is_empty() {
            norm.push('0');
        } else {
            norm.push_str(trimmed);
        }
    }
    match norm.parse::<f64>() {
        Ok(v) => v,
        Err(_) => {
            if neg {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            }
        }
    }
}

/// JS `Number(value)` for arbitrary JS values (spec §2.1.3).
pub fn js_number_parse(value: &JsValue) -> f64 {
    match value {
        JsValue::Undefined => f64::NAN,
        JsValue::Null => 0.0,
        JsValue::Bool(true) => 1.0,
        JsValue::Bool(false) => 0.0,
        JsValue::Number(n) => *n,
        _ => js_number_parse_str(&js_to_string(value)),
    }
}

/// `isNumericLiteral` regex test used by `collectFactorKeys` (spec §2.1.2).
///
/// Equivalent to `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i` where `\d` is
/// ASCII `[0-9]` (JS regex without `u`). Input is NOT trimmed here; callers
/// pass a trimmed string.
pub fn js_numeric_literal_regex_str(s: &str) -> bool {
    let b = s.as_bytes();
    let len = b.len();
    if len == 0 {
        return false;
    }
    let mut i = 0usize;
    if b[i] == b'+' || b[i] == b'-' {
        i += 1;
    }
    let mut digits_before = 0usize;
    while i < len && b[i].is_ascii_digit() {
        i += 1;
        digits_before += 1;
    }
    if i < len && b[i] == b'.' {
        i += 1;
        let start = i;
        while i < len && b[i].is_ascii_digit() {
            i += 1;
        }
        let digits_after = i - start;
        if digits_before == 0 && digits_after == 0 {
            return false;
        }
    } else if digits_before == 0 {
        return false;
    }
    if i < len && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < len && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let start = i;
        while i < len && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    i == len
}

/// JS-side `isNumericLiteral(v)` used by `collectFactorKeys`.
pub fn js_numeric_literal_regex(value: &JsValue) -> bool {
    if matches!(value, JsValue::Null | JsValue::Undefined) {
        return false;
    }
    let s = js_to_string(value);
    let trimmed = js_trim(&s);
    js_numeric_literal_regex_str(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitespace_matches_js() {
        for c in [
            '\u{9}', '\u{A}', '\u{B}', '\u{C}', '\u{D}', '\u{20}', '\u{A0}', '\u{1680}',
            '\u{2000}', '\u{200A}', '\u{2028}', '\u{2029}', '\u{202F}', '\u{205F}', '\u{3000}',
            '\u{FEFF}',
        ] {
            assert!(is_js_whitespace(c), "U+{:04X} should be JS whitespace", c as u32);
        }
        for c in ['\u{85}', '\u{180E}', '\u{200B}'] {
            assert!(!is_js_whitespace(c), "U+{:04X} should NOT be JS whitespace", c as u32);
        }
        assert_eq!(js_trim("\u{a0}\t hi \r\n"), "hi");
    }

    #[test]
    fn parse_float_table() {
        let cases: &[(&str, f64)] = &[
            (" 1.2", 1.2),
            ("+1", 1.0),
            ("12abc", 12.0),
            ("1e", 1.0),
            ("1e+", 1.0),
            ("1e-", 1.0),
            ("1e+3", 1000.0),
            ("1e-3", 0.001),
            ("1E-3", 0.001),
            ("1E+3", 1000.0),
            (".5", 0.5),
            ("1.", 1.0),
            ("-.5", -0.5),
            ("+.5", 0.5),
            (".5e2", 50.0),
            ("1..2", 1.0),
            (".e1", f64::NAN),
            ("-", f64::NAN),
            (".", f64::NAN),
            ("0x10", 0.0),
            ("0X10", 0.0),
            ("-0x10", -0.0),
            ("+0x10", 0.0),
            ("0b10", 0.0),
            ("0o10", 0.0),
            ("Infinity", f64::INFINITY),
            ("+Infinity", f64::INFINITY),
            ("-Infinity", f64::NEG_INFINITY),
            ("  Infinity", f64::INFINITY),
            ("Infinityabc", f64::INFINITY),
            ("infinity", f64::NAN),
            ("INFINITY", f64::NAN),
            ("NaN", f64::NAN),
            ("-NaN", f64::NAN),
            ("+NaN", f64::NAN),
            ("1_0", 1.0),
            ("1 2", 1.0),
            (" 1 ", 1.0),
            ("  ", f64::NAN),
            ("", f64::NAN),
            ("+", f64::NAN),
            ("01", 1.0),
            ("00.5", 0.5),
            ("000", 0.0),
            ("-0", -0.0),
            ("+0", 0.0),
            ("1e400", f64::INFINITY),
            ("-1e400", f64::NEG_INFINITY),
            (" + 1", f64::NAN),
            ("- 1", f64::NAN),
            ("\u{a0}1", 1.0),
            ("\u{feff}1", 1.0),
            ("1.e3", 1000.0),
            ("１２", f64::NAN),
            ("١", f64::NAN),
            (" 1e-3 ", 0.001),
        ];
        for (input, expected) in cases {
            let got = js_parse_float_str(input);
            if expected.is_nan() {
                assert!(got.is_nan(), "parseFloat({input:?}) = {got}, expected NaN");
            } else {
                assert_eq!(
                    got,
                    *expected,
                    "parseFloat({input:?}) = {got}, expected {expected}"
                );
                assert_eq!(
                    got.is_sign_negative(),
                    expected.is_sign_negative(),
                    "sign mismatch for parseFloat({input:?})"
                );
            }
        }
    }

    #[test]
    fn number_parse_table() {
        let cases: &[(&str, f64)] = &[
            ("", 0.0),
            ("  ", 0.0),
            (" 1 ", 1.0),
            (" 1.2", 1.2),
            ("+1", 1.0),
            ("1.", 1.0),
            (".5", 0.5),
            ("+.5", 0.5),
            ("01.5", 1.5),
            ("000", 0.0),
            ("-00.0", -0.0),
            ("0x10", 16.0),
            ("0X10", 16.0),
            ("0b10", 2.0),
            ("0o10", 8.0),
            ("-0x10", f64::NAN),
            ("+0x10", f64::NAN),
            ("+0X10", f64::NAN),
            ("-0X10", f64::NAN),
            ("0x", f64::NAN),
            ("0b", f64::NAN),
            ("0o", f64::NAN),
            ("1e+3", 1000.0),
            ("1E-3", 0.001),
            ("1e400", f64::INFINITY),
            ("-1e400", f64::NEG_INFINITY),
            ("Infinity", f64::INFINITY),
            ("+Infinity", f64::INFINITY),
            ("-Infinity", f64::NEG_INFINITY),
            ("infinity", f64::NAN),
            ("12abc", f64::NAN),
            ("1_0", f64::NAN),
            ("1 2", f64::NAN),
            ("1e", f64::NAN),
            ("1e+", f64::NAN),
            ("1e-", f64::NAN),
            ("1..2", f64::NAN),
            ("+", f64::NAN),
            ("-", f64::NAN),
            (" 5 ", 5.0),
            ("\u{feff}5", 5.0),
            ("１２", f64::NAN),
            ("١", f64::NAN),
        ];
        for (input, expected) in cases {
            let got = js_number_parse_str(input);
            if expected.is_nan() {
                assert!(got.is_nan(), "Number({input:?}) = {got}, expected NaN");
            } else {
                assert_eq!(got, *expected, "Number({input:?}) = {got}, expected {expected}");
                assert_eq!(
                    got.is_sign_negative(),
                    expected.is_sign_negative(),
                    "sign mismatch Number({input:?})"
                );
            }
        }
    }

    #[test]
    fn numeric_literal_regex_table() {
        let truthy = [
            "1", "+1", "-1", "1.2", ".5", "1.", "+.5", "-0.5", "1e3", "1E-3", "1e+3", " 1 ",
            "1.e3", "01", "00.5", "-0", "+0", "1e400",
        ];
        for s in truthy {
            let t = js_trim(s);
            assert!(js_numeric_literal_regex_str(t), "{s:?} should match");
        }
        let falsy = [
            "", " ", "12abc", "1e", "1e+", "1e-", "1..2", ".e1", "-", ".", "+", "0x10", "0X10",
            "0b10", "0o10", "Infinity", "NaN", "1_0", "1 2", "+ 1", "- 1", "１２", "١", "1,2",
        ];
        for s in falsy {
            let t = js_trim(s);
            assert!(!js_numeric_literal_regex_str(t), "{s:?} should NOT match");
        }
    }

    #[test]
    fn number_to_string_matches_js_samples() {
        let cases: &[(f64, &str)] = &[
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (f64::NEG_INFINITY, "-Infinity"),
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (1.5, "1.5"),
            (0.1, "0.1"),
            (123.456, "123.456"),
            (100000.0, "100000"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1.5e21, "1.5e+21"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (-2.5, "-2.5"),
            (1e300, "1e+300"),
            (1e-300, "1e-300"),
        ];
        for (n, expected) in cases {
            assert_eq!(js_number_to_string(*n), *expected, "String({n:?})");
        }
    }

    #[test]
    fn parse_float_of_values() {
        let cases: &[(JsValue, f64)] = &[
            (JsValue::Null, f64::NAN),
            (JsValue::Undefined, f64::NAN),
            (JsValue::Bool(true), f64::NAN),
            (JsValue::Bool(false), f64::NAN),
            (JsValue::Array(vec![]), f64::NAN),
            (JsValue::Array(vec![JsValue::Number(3.0)]), 3.0),
            (
                JsValue::Array(vec![JsValue::Number(1.0), JsValue::Number(2.0)]),
                1.0,
            ),
            (
                JsValue::Array(vec![JsValue::String(" 3 ".into())]),
                3.0,
            ),
            (JsValue::Object(Default::default()), f64::NAN),
            (JsValue::Map(vec![]), f64::NAN),
            (JsValue::Number(5.0), 5.0),
            (JsValue::Number(f64::NAN), f64::NAN),
            (JsValue::Number(f64::INFINITY), f64::INFINITY),
            (JsValue::String(" 7 ".into()), 7.0),
        ];
        for (v, expected) in cases {
            let got = js_parse_float(v);
            if expected.is_nan() {
                assert!(got.is_nan(), "parseFloat({v:?}) = {got}");
            } else {
                assert_eq!(got, *expected, "parseFloat({v:?})");
            }
        }
    }

    #[test]
    fn number_parse_of_values() {
        let cases: &[(JsValue, f64)] = &[
            (JsValue::Null, 0.0),
            (JsValue::Undefined, f64::NAN),
            (JsValue::Bool(true), 1.0),
            (JsValue::Bool(false), 0.0),
            (JsValue::Array(vec![]), 0.0),
            (JsValue::Array(vec![JsValue::Null]), 0.0),
            (JsValue::Array(vec![JsValue::Number(3.0)]), 3.0),
            (
                JsValue::Array(vec![JsValue::Number(1.0), JsValue::Number(2.0)]),
                f64::NAN,
            ),
            (
                JsValue::Array(vec![JsValue::String(" 3 ".into())]),
                3.0,
            ),
            (JsValue::Object(Default::default()), f64::NAN),
            (JsValue::Map(vec![]), f64::NAN),
            (JsValue::Set(vec![]), f64::NAN),
        ];
        for (v, expected) in cases {
            let got = js_number_parse(v);
            if expected.is_nan() {
                assert!(got.is_nan(), "Number({v:?}) = {got}");
            } else {
                assert_eq!(got, *expected, "Number({v:?})");
            }
        }
    }
}
