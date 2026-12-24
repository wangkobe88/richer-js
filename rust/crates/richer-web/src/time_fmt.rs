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
