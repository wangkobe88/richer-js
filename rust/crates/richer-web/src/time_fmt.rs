//! Pure JS date formatting helpers (`new Date(ms).toISOString()`,
//! `new Date(ms).toUTCString()`) driven by an injected Clock (no system time).

use richer_core::time::Clock;

/// Thread-safe injected clock surface used by the web app state.
pub trait WebClock: Send + Sync {
    fn now_ms(&self) -> f64;
}

impl<T: Clock + Send + Sync + ?Sized> WebClock for T {
    fn now_ms(&self) -> f64 {
        Clock::now_ms(self)
    }
}

/// JS `Date` valid time value range: ±8.64e15 ms.
const MAX_TIME_VALUE: f64 = 8_640_000_000_000_000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimeError;

impl TimeError {
    /// V8 error message raised by `new Date(x).toISOString()` for invalid dates.
    pub fn message(self) -> &'static str {
        "Invalid time value"
    }
}

/// Cache method used by `/health` and request logs; clock errors map to the
/// Express error middleware ({success:false,error:'Invalid time value'}, 500).
pub fn clock_now_ms(clock: &dyn WebClock) -> Result<f64, TimeError> {
    let now = clock.now_ms();
    if !now.is_finite() || now.abs() > MAX_TIME_VALUE {
        return Err(TimeError);
    }
    Ok(now)
}

pub fn iso_now(clock: &dyn WebClock) -> Result<String, TimeError> {
    let now = clock_now_ms(clock)?;
    iso_from_ms(now)
}

/// JS `new Date(ms).toISOString()` — UTC `YYYY-MM-DDTHH:mm:ss.sssZ`.
pub fn iso_from_ms(ms: f64) -> Result<String, TimeError> {
    if !ms.is_finite() || ms.abs() > MAX_TIME_VALUE {
        return Err(TimeError);
    }
    let clipped = ms.trunc() as i64;
    let days = clipped.div_euclid(86_400_000);
    let ms_of_day = clipped.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let hour = ms_of_day / 3_600_000;
    let minute = (ms_of_day % 3_600_000) / 60_000;
    let second = (ms_of_day % 60_000) / 1_000;
    let milli = ms_of_day % 1_000;
    let year_str = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else if year < 0 {
        format!("-{:06}", -year)
    } else {
        format!("+{year:06}")
    };
    Ok(format!(
        "{year_str}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{milli:03}Z"
    ))
}

/// JS `new Date(ms).toUTCString()` — `Fri, 01 Jan 2027 00:00:00 GMT`.
pub fn http_date_from_ms(ms: f64) -> Result<String, TimeError> {
    if !ms.is_finite() || ms.abs() > MAX_TIME_VALUE {
        return Err(TimeError);
    }
    let clipped = ms.trunc() as i64;
    let days = clipped.div_euclid(86_400_000);
    let ms_of_day = clipped.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let weekday_idx = (days + 4).rem_euclid(7) as usize; // 1970-01-01 = Thursday
    const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let weekday = match WEEKDAYS.get(weekday_idx).copied() {
        Some(v) => v,
        None => "Thu",
    };
    let month_name = match MONTHS.get((month as usize).saturating_sub(1)).copied() {
        Some(v) => v,
        None => "Jan",
    };
    let hour = ms_of_day / 3_600_000;
    let minute = (ms_of_day % 3_600_000) / 60_000;
    let second = (ms_of_day % 60_000) / 1_000;
    Ok(format!(
        "{weekday}, {day:02} {month_name} {year:04} {hour:02}:{minute:02}:{second:02} GMT"
    ))
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 {
        z / 146_097
    } else {
        (z - 146_096) / 146_097
    };
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

/// JS `Date.parse(str)` subset used by `send` (HTTP-date formats + ISO-8601):
/// IMF-fixdate / RFC1123 (`Thu, 17 Dec 2026 14:02:43 GMT`), RFC850
/// (`Thursday, 17-Dec-26 14:02:43 GMT`), asctime (`Thu Dec 17 14:02:43 2026`)
/// and ISO `YYYY-MM-DD[THH:MM:SS[.sss]][Z|±HH:MM]`.
pub fn parse_http_date_ms(input: &str) -> Option<f64> {
    let text = input.trim();
    if text.is_empty() {
        return None;
    }
    if let Some(ms) = parse_rfc1123_like(text) {
        return Some(ms);
    }
    if let Some(ms) = parse_rfc850(text) {
        return Some(ms);
    }
    if let Some(ms) = parse_asctime(text) {
        return Some(ms);
    }
    parse_iso_like(text)
}

fn month_from_name(name: &str) -> Option<i64> {
    const MONTHS: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let lower = name.to_ascii_lowercase();
    MONTHS
        .iter()
        .position(|m| *m == lower)
        .map(|idx| idx as i64 + 1)
}

fn parse_time_hms(token: &str) -> Option<(i64, i64, i64, f64)> {
    let mut parts = token.split(':');
    let h: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let sec_part = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let (s, ms) = match sec_part.split_once('.') {
        Some((sec, frac)) => {
            let sec_v: i64 = sec.parse().ok()?;
            let mut frac_digits = String::new();
            for ch in frac.chars() {
                if ch.is_ascii_digit() {
                    frac_digits.push(ch);
                } else {
                    return None;
                }
            }
            while frac_digits.len() < 3 {
                frac_digits.push('0');
            }
            frac_digits.truncate(3);
            let ms_v: f64 = frac_digits.parse().ok()?;
            (sec_v, ms_v)
        }
        None => (sec_part.parse().ok()?, 0.0),
    };
    if !(0..=23).contains(&h) || !(0..=59).contains(&m) || !(0..=60).contains(&s) {
        return None;
    }
    Some((h, m, s, ms))
}

fn parse_tz_suffix(tz: &str) -> Option<i64> {
    let t = tz.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("GMT") || t.eq_ignore_ascii_case("UTC") || t == "Z" {
        return Some(0);
    }
    let bytes = t.as_bytes();
    if bytes.len() == 5 && (bytes[0] == b'+' || bytes[0] == b'-') {
        let hh: i64 = t.get(1..3)?.parse().ok()?;
        let mm: i64 = t.get(3..5)?.parse().ok()?;
        let sign = if bytes[0] == b'-' { -1 } else { 1 };
        return Some(sign * (hh * 60 + mm) * 60_000);
    }
    if bytes.len() == 6 && (bytes[0] == b'+' || bytes[0] == b'-') && bytes[3] == b':' {
        let hh: i64 = t.get(1..3)?.parse().ok()?;
        let mm: i64 = t.get(4..6)?.parse().ok()?;
        let sign = if bytes[0] == b'-' { -1 } else { 1 };
        return Some(sign * (hh * 60 + mm) * 60_000);
    }
    None
}

fn build_timestamp(
    year: i64,
    month: i64,
    day: i64,
    h: i64,
    m: i64,
    s: i64,
    ms: f64,
    tz_offset_ms: i64,
) -> Option<f64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let total = days
        .checked_mul(86_400_000)?
        .checked_add(h * 3_600_000 + m * 60_000 + s * 1_000)?
        .checked_sub(tz_offset_ms)?;
    Some(total as f64 + ms)
}

fn parse_rfc1123_like(text: &str) -> Option<f64> {
    // [Weekday,] DD Mon YYYY HH:MM:SS [TZ]
    let cleaned = match text.find(',') {
        Some(idx) => text[idx + 1..].trim(),
        None => text,
    };
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();
    if tokens.len() < 5 || tokens.len() > 6 {
        return None;
    }
    let day: i64 = tokens[0].parse().ok()?;
    let month = month_from_name(tokens[1])?;
    let year: i64 = tokens[2].parse().ok()?;
    let (h, m, s, ms) = parse_time_hms(tokens[3])?;
    let tz = match tokens.get(5) {
        Some(v) => parse_tz_suffix(v)?,
        None => 0,
    };
    build_timestamp(year, month, day, h, m, s, ms, tz)
}

fn parse_rfc850(text: &str) -> Option<f64> {
    // Weekday, DD-Mon-YY HH:MM:SS TZ
    let idx = text.find(',')?;
    let rest = text[idx + 1..].trim();
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    if tokens.len() < 3 || tokens.len() > 4 {
        return None;
    }
    let mut date_parts = tokens[0].split('-');
    let day: i64 = date_parts.next()?.parse().ok()?;
    let month = month_from_name(date_parts.next()?)?;
    let yy: i64 = date_parts.next()?.parse().ok()?;
    if date_parts.next().is_some() {
        return None;
    }
    let year = if (0..=49).contains(&yy) {
        2000 + yy
    } else if (50..=99).contains(&yy) {
        1900 + yy
    } else {
        yy
    };
    let (h, m, s, ms) = parse_time_hms(tokens[1])?;
    let tz = match tokens.get(2) {
        Some(v) => parse_tz_suffix(v)?,
        None => 0,
    };
    build_timestamp(year, month, day, h, m, s, ms, tz)
}

fn parse_asctime(text: &str) -> Option<f64> {
    // Weekday Mon DD HH:MM:SS YYYY
    let tokens: Vec<&str> = text.split_whitespace().collect();
    if tokens.len() != 5 {
        return None;
    }
    let month = month_from_name(tokens[1])?;
    let day: i64 = tokens[2].parse().ok()?;
    let (h, m, s, ms) = parse_time_hms(tokens[3])?;
    let year: i64 = tokens[4].parse().ok()?;
    build_timestamp(year, month, day, h, m, s, ms, 0)
}

fn parse_iso_like(text: &str) -> Option<f64> {
    // YYYY-MM-DD[THH:MM:SS[.sss]][Z|±HH:MM]
    let bytes = text.as_bytes();
    if bytes.len() < 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = text.get(0..4)?.parse().ok()?;
    let month: i64 = text.get(5..7)?.parse().ok()?;
    let day: i64 = text.get(8..10)?.parse().ok()?;
    if bytes.len() == 10 {
        return build_timestamp(year, month, day, 0, 0, 0, 0.0, 0);
    }
    let rest = text.get(10..)?;
    let rest = match rest.strip_prefix('T') {
        Some(v) => v,
        None => match rest.strip_prefix(' ') {
            Some(v) => v,
            None => return None,
        },
    };
    let (time_part, tz_part) = match rest.find(['Z', 'z', '+']) {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => match rest.rfind('-') {
            Some(idx) if idx > 0 => (&rest[..idx], &rest[idx..]),
            _ => (rest, ""),
        },
    };
    let (h, m, s, ms) = parse_time_hms(time_part)?;
    let tz = parse_tz_suffix(tz_part)?;
    build_timestamp(year, month, day, h, m, s, ms, tz)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}
