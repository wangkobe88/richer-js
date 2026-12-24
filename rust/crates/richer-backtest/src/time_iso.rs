//! JS Date parsing/formatting with fixed `TZ=UTC` semantics (spec §4.0).
//!
//! Callers inject `richer_core::Clock`; no direct wall-clock calls here.
//! Supported parsing: ISO-8601 date/time with `Z` or numeric offset (`+00:00`,
//! `+0000`, `-08:00`), fractional seconds truncated to ms, and offset-less
//! strings parsed as UTC (TZ=UTC). Fixtures always carry explicit offsets.

use crate::js_json::JsonValue;

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Days since 1970-01-01 for a civil date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Civil date from days since 1970-01-01.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    (y, m, d)
}

fn digits(s: &[u8], start: usize, n: usize) -> Option<i64> {
    if start + n > s.len() {
        return None;
    }
    let mut v: i64 = 0;
    for &b in &s[start..start + n] {
        if !b.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (b - b'0') as i64;
    }
    Some(v)
}

/// JS `new Date(s).getTime()` (TZ=UTC). Returns NaN on invalid input.
pub fn js_date_parse_ms(text: &str) -> f64 {
    let s = text.trim();
    if s.is_empty() {
        return f64::NAN;
    }
    let b = s.as_bytes();
    // Year: 4 digits, or +/- 6 digits (ES expanded year).
    let year: i64;
    let mut i: usize;
    if b[0] == b'+' || b[0] == b'-' {
        let sign = if b[0] == b'-' { -1 } else { 1 };
        match digits(b, 1, 6) {
            Some(v) => {
                year = sign * v;
                i = 7;
            }
            None => return f64::NAN,
        }
    } else {
        match digits(b, 0, 4) {
            Some(v) => {
                year = v;
                i = 4;
            }
            None => return f64::NAN,
        }
    }
    let mut month: i64 = 1;
    let mut day: i64 = 1;
    let mut has_date = false;
    if i < b.len() && b[i] == b'-' {
        match digits(b, i + 1, 2) {
            Some(v) => {
                month = v;
                i += 3;
                has_date = true;
            }
            None => return f64::NAN,
        }
        if i < b.len() && b[i] == b'-' {
            match digits(b, i + 1, 2) {
                Some(v) => {
                    day = v;
                    i += 3;
                }
                None => return f64::NAN,
            }
        }
    }
    let mut hour: i64 = 0;
    let mut minute: i64 = 0;
    let mut second: i64 = 0;
    let mut ms: i64 = 0;
    let mut tz_offset_min: i64 = 0;
    if i < b.len() && (b[i] == b'T' || b[i] == b't' || b[i] == b' ') {
        i += 1;
        if i + 2 > b.len() {
            return f64::NAN;
        }
        match digits(b, i, 2) {
            Some(v) => {
                hour = v;
                i += 2;
            }
            None => return f64::NAN,
        }
        if i < b.len() && b[i] == b':' {
            match digits(b, i + 1, 2) {
                Some(v) => {
                    minute = v;
                    i += 3;
                }
                None => return f64::NAN,
            }
        }
        if i < b.len() && b[i] == b':' {
            match digits(b, i + 1, 2) {
                Some(v) => {
                    second = v;
                    i += 3;
                }
                None => return f64::NAN,
            }
        }
        if i < b.len() && b[i] == b'.' {
            i += 1;
            let ds = i;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            if i == ds {
                return f64::NAN;
            }
            // JS truncates fractional seconds to ms.
            let frac = &s[ds..i];
            let mut v: i64 = 0;
            let mut mult = 100;
            for ch in frac.bytes().take(3) {
                v += (ch - b'0') as i64 * mult;
                mult /= 10;
            }
            ms = v;
        }
        // Timezone
        if i < b.len() {
            match b[i] {
                b'Z' | b'z' => {
                    i += 1;
                }
                b'+' | b'-' => {
                    let sign = if b[i] == b'-' { -1 } else { 1 };
                    i += 1;
                    let hh = digits(b, i, 2);
                    let k = i + 2;
                    let mm = if k < b.len() && b[k] == b':' {
                        digits(b, k + 1, 2).map(|v| (v, k + 3))
                    } else {
                        digits(b, k, 2).map(|v| (v, k + 2))
                    };
                    let (h_v, m_v, new_i) = match (hh, mm) {
                        (Some(h), Some((m, ni))) if (k == i + 2) => (h, m, ni),
                        _ => return f64::NAN,
                    };
                    if h_v > 23 || m_v > 59 {
                        return f64::NAN;
                    }
                    tz_offset_min = sign * (h_v * 60 + m_v);
                    i = new_i;
                }
                _ => return f64::NAN,
            }
        }
    }
    if i != b.len() {
        return f64::NAN;
    }
    // Date-only forms (`YYYY`, `YYYY-MM`) are allowed by JS; validate ranges.
    if month < 1 || month > 12 || day < 1 || day > days_in_month(year, month) {
        return f64::NAN;
    }
    if minute > 59 || second > 59 || hour > 24 {
        return f64::NAN;
    }
    if hour == 24 && (minute != 0 || second != 0 || ms != 0) {
        return f64::NAN;
    }
    let _ = has_date;
    // JS Date.UTC allows year 0..99 as 1900+year for 2-digit, but 4-digit ISO
    // `0000` is year 0.
    let days = days_from_civil(year, month, day);
    let total_ms = days * 86_400_000
        + (hour * 60 + minute) * 60_000
        + second * 1_000
        + ms
        - tz_offset_min * 60_000;
    total_ms as f64
}

/// JS `new Date(v).getTime()` for our JSON value model.
/// - missing (`None`) is `undefined` → NaN
/// - `null` → 0
/// - bool → 0/1
/// - number → TimeClip (truncate to integer; non-finite → NaN)
/// - string → `js_date_parse_ms`
/// - array → ToPrimitive string then parse (common single-element case)
pub fn js_date_value_ms(v: Option<&JsonValue>) -> f64 {
    match v {
        None => f64::NAN,
        Some(JsonValue::Null) => 0.0,
        Some(JsonValue::Bool(true)) => 1.0,
        Some(JsonValue::Bool(false)) => 0.0,
        Some(JsonValue::Number(x)) => {
            if !x.is_finite() {
                f64::NAN
            } else {
                x.trunc()
            }
        }
        Some(JsonValue::String(s)) => js_date_parse_ms(s),
        Some(JsonValue::Array(_)) | Some(JsonValue::Object(_)) => {
            // JS ToPrimitive default: arrays to string; objects -> "[object Object]"
            match v {
                Some(JsonValue::Array(_)) => {
                    let s = js_to_primitive_string(v.unwrap_or(&JsonValue::Null));
                    js_date_parse_ms(&s)
                }
                _ => f64::NAN,
            }
        }
        Some(JsonValue::Raw(raw)) => match crate::js_json::parse_json(raw) {
            Ok(parsed) => js_date_value_ms(Some(&parsed)),
            Err(_) => f64::NAN,
        },
    }
}

fn js_to_primitive_string(v: &JsonValue) -> String {
    match v {
        JsonValue::Array(items) => {
            let mut out = String::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if !item.is_null() {
                    out.push_str(&item.js_to_string());
                }
            }
            out
        }
        other => other.js_to_string(),
    }
}

/// JS `Date.prototype.toISOString()` from epoch ms.
pub fn to_iso_string(ms: f64) -> Result<String, String> {
    if !ms.is_finite() {
        return Err("RangeError: Invalid time value".to_string());
    }
    let t = ms.trunc() as i64;
    let days = t.div_euclid(86_400_000);
    let rem = t.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let hour = rem / 3_600_000;
    let rem = rem % 3_600_000;
    let minute = rem / 60_000;
    let rem = rem % 60_000;
    let second = rem / 1_000;
    let milli = rem % 1_000;
    let year_str = if (0..=9999).contains(&y) {
        format!("{:04}", y)
    } else if y < 0 {
        format!("-{:06}", -y)
    } else {
        format!("+{:06}", y)
    };
    Ok(format!(
        "{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year_str, m, d, hour, minute, second, milli
    ))
}

/// Format a clock timestamp (`Clock::now_ms`) as JS `new Date().toISOString()`.
pub fn format_now_iso(now_ms: f64) -> Result<String, String> {
    to_iso_string(now_ms)
}

/// Component's ISO string with millisecond precision (0-padded).
pub fn now_iso_or_placeholder(now_ms: f64) -> String {
    to_iso_string(now_ms).unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string())
}

/// Derived `win-...` scope key from ms bounds (same as `windowScopeKey`).
pub fn window_scope_key(start_ms: f64, end_ms: f64) -> Result<String, String> {
    let a = to_iso_string(start_ms)?.to_lowercase();
    let b = to_iso_string(end_ms)?.to_lowercase();
    let compact = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            .collect()
    };
    Ok(format!("win-{}_{}", compact(&a), compact(&b)))
}

