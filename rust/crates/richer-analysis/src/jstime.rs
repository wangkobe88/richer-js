//! JS `Date.parse` / `new Date(v).getTime()` / `toISOString()` with TZ=UTC
//! (matching the migration harness environment for ISO-8601 inputs).

use richer_strategy::JsVal;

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

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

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

/// JS `Date.parse(s)` (ISO-8601 subset; no leading/trailing whitespace; TZ-less parsed as UTC).
/// Returns NaN on invalid input.
pub fn date_parse_ms(text: &str) -> f64 {
    let s = text;
    if s.is_empty() {
        return f64::NAN;
    }
    let b = s.as_bytes();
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
    if i < b.len() && b[i] == b'-' {
        match digits(b, i + 1, 2) {
            Some(v) => {
                month = v;
                i += 3;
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
            let frac = &b[ds..i];
            let mut v: i64 = 0;
            let mut mult = 100i64;
            for ch in frac.iter().take(3) {
                v += (ch - b'0') as i64 * mult;
                mult /= 10;
            }
            ms = v;
        }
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
                        (Some(h), Some((m, ni))) => (h, m, ni),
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
    if month < 1 || month > 12 || day < 1 || day > days_in_month(year, month) {
        return f64::NAN;
    }
    if minute > 59 || second > 59 || hour > 24 {
        return f64::NAN;
    }
    if hour == 24 && (minute != 0 || second != 0 || ms != 0) {
        return f64::NAN;
    }
    let days = days_from_civil(year, month, day);
    let total_ms = days * 86_400_000
        + (hour * 60 + minute) * 60_000
        + second * 1_000
        + ms
        - tz_offset_min * 60_000;
    total_ms as f64
}

/// JS `Date.parse(v)` — `ToPrimitive`/`ToString` then parse (non-string primitives
/// stringify; numeric string legacy forms are not ISO and yield NaN here).
pub fn date_parse_value(v: &JsVal) -> f64 {
    let text = match v {
        JsVal::String(s) => s.clone(),
        JsVal::Null => "null".to_string(),
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        JsVal::Number(n) => super::jsutil::num_str(*n),
        JsVal::Array(_) | JsVal::Object(_) => v.js_to_string(),
    };
    date_parse_ms(&text)
}

/// JS `new Date(v).getTime()` for JSON-like values.
/// - Number → TimeClip (truncate toward zero; non-finite → NaN)
/// - Null → 0; Bool → 0/1; Undefined → NaN
/// - String/Object/Array → Date.parse(ToPrimitive string)
pub fn date_ms_of(v: &JsVal) -> f64 {
    match v {
        JsVal::Number(n) => {
            if !n.is_finite() {
                f64::NAN
            } else if *n == 0.0 {
                0.0
            } else {
                let t = n.trunc();
                if t.abs() > 8_640_000_000_000_000.0 {
                    f64::NAN
                } else {
                    t
                }
            }
        }
        JsVal::Null => 0.0,
        JsVal::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        JsVal::Undefined => f64::NAN,
        other => date_parse_value(other),
    }
}

/// JS `new Date(ms).toISOString()` (UTC). Returns Err("Invalid time value") for non-finite.
pub fn to_iso_string(ms: f64) -> Result<String, String> {
    if !ms.is_finite() {
        return Err("Invalid time value".to_string());
    }
    let t = ms.trunc() as i64;
    let days = t.div_euclid(86_400_000);
    let rem = t.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let hour = rem / 3_600_000;
    let minute = (rem / 60_000) % 60;
    let second = (rem / 1_000) % 60;
    let milli = rem % 1_000;
    let year_str = if (0..=9999).contains(&y) {
        format!("{:04}", y)
    } else if y > 9999 {
        format!("+{:06}", y)
    } else {
        format!("-{:06}", -y)
    };
    Ok(format!(
        "{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year_str, m, d, hour, minute, second, milli
    ))
}
