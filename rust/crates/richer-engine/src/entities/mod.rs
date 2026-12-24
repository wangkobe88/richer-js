//! Entity row shapes: `Trade`, `TradeSignal`, `Experiment`, `RoundSummary`
//! (abstract-engine-mechanisms.md §9.3–§9.5).
//!
//! Key order of `to_database_format` matches the JS object literals; truthy
//! checks (`input_amount ? toString : null` → 0 / "" → null) follow JS.
//! Clock / ID are injected (no wall clock / randomness here).

pub mod experiment;
pub mod round_summary;
pub mod trade;
pub mod trade_signal;

pub use experiment::Experiment;
pub use round_summary::RoundSummary;
pub use trade::Trade;
pub use trade_signal::TradeSignal;

use serde_json::{Map, Value};

use crate::traits::iso_from_ms;

/// JS truthiness for JSON values.
pub fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `a || b` over JSON values.
pub fn js_or(a: Option<&Value>, default: Value) -> Value {
    match a {
        Some(v) if js_truthy(v) => v.clone(),
        _ => default,
    }
}

/// `a ?? b` over JSON values.
pub fn js_nullish_or(a: Option<&Value>, default: Value) -> Value {
    match a {
        None | Some(Value::Null) => default,
        Some(v) => v.clone(),
    }
}

pub fn prop<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|m| m.get(key))
}

/// JS `String(value)` (for amount / price `toString()`).
pub fn js_to_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n
            .as_f64()
            .map(richer_core::js::js_number_to_string)
            .unwrap_or_else(|| n.to_string()),
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|x| {
                if matches!(x, Value::Null) {
                    String::new()
                } else {
                    js_to_string(x)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// `x ? x.toString() : null` (truthy on raw value, then stringify).
pub fn truthy_to_string_or_null(v: Option<&Value>) -> Value {
    match v {
        Some(x) if js_truthy(x) => Value::String(js_to_string(x)),
        _ => Value::Null,
    }
}

/// JS `new Date(x).getTime()`: NaN denotes Invalid Date; `Value::Null` → 0.
pub fn js_new_date_ms(v: &Value) -> f64 {
    let ms = match v {
        Value::Null => 0.0,
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN).trunc(),
        Value::String(s) => match parse_iso_ms(s) {
            Some(ms) => ms,
            None => f64::NAN,
        },
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => f64::NAN,
    };
    if ms.is_finite() && ms.abs() <= 8.64e15 {
        ms
    } else {
        f64::NAN
    }
}

/// JS `date.toISOString()` — throws RangeError for Invalid Date.
pub fn iso_checked(ms: f64) -> Result<String, String> {
    if !ms.is_finite() || ms.abs() > 8.64e15 {
        Err("RangeError: Invalid time value".to_string())
    } else {
        Ok(iso_from_ms(ms))
    }
}

/// `Date.prototype.toJSON()` — invalid Date serializes as `null`.
pub fn date_json_value(ms: f64) -> Value {
    if !ms.is_finite() || ms.abs() > 8.64e15 {
        Value::Null
    } else {
        Value::String(iso_from_ms(ms))
    }
}

/// Parse JS `new Date(x)` millisecond value for ISO strings / numbers / null.
/// (ISO-8601 `YYYY-MM-DDTHH:MM:SS[.sss][Z|±HH:MM]`; falls back to `None` for
/// unparseable strings.)
pub fn parse_date_ms(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().map(|f| f.trunc()),
        Value::String(s) => parse_iso_ms(s),
        _ => None,
    }
}

fn parse_iso_ms(s: &str) -> Option<f64> {
    let s = s.trim();
    // Require date part
    let bytes = s.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    if bytes[4] != b'-' {
        return None;
    }
    let month: i64 = s.get(5..7)?.parse().ok()?;
    if bytes[7] != b'-' {
        return None;
    }
    let day: i64 = s.get(8..10)?.parse().ok()?;
    let mut hour = 0i64;
    let mut minute = 0i64;
    let mut second = 0i64;
    let mut milli = 0i64;
    let mut rest = &s[10..];
    if let Some(after_t) = rest.strip_prefix('T').or_else(|| rest.strip_prefix(' ')) {
        if after_t.len() >= 5 {
            hour = after_t.get(0..2)?.parse().ok()?;
            minute = after_t.get(3..5)?.parse().ok()?;
            rest = &after_t[5..];
            if rest.starts_with(':') && rest.len() >= 3 {
                second = rest.get(1..3)?.parse().ok()?;
                rest = &rest[3..];
            }
            if rest.starts_with('.') {
                let frac = &rest[1..];
                let digits: String = frac.chars().take_while(|c| c.is_ascii_digit()).collect();
                if digits.is_empty() {
                    return None;
                }
                let padded = format!("{:0<3}", digits.chars().take(3).collect::<String>());
                milli = padded.parse().ok()?;
                rest = &frac[digits.len()..];
            }
        } else {
            return None;
        }
    }
    // Timezone offset
    let mut offset_min = 0i64;
    let rest = rest.trim();
    if rest.is_empty() || rest == "Z" || rest == "z" {
        // UTC
    } else if rest.starts_with('+') || rest.starts_with('-') {
        let sign = if rest.starts_with('-') { -1i64 } else { 1i64 };
        let body = &rest[1..];
        let (h, m) = if body.len() >= 5 && body.as_bytes()[2] == b':' {
            (
                body.get(0..2)?.parse::<i64>().ok()?,
                body.get(3..5)?.parse::<i64>().ok()?,
            )
        } else if body.len() >= 4 {
            (
                body.get(0..2)?.parse::<i64>().ok()?,
                body.get(2..4)?.parse::<i64>().ok()?,
            )
        } else {
            return None;
        };
        offset_min = sign * (h * 60 + m);
    } else {
        return None;
    }
    let days = days_from_civil(year, month, day)?;
    let ms = days * 86_400_000
        + hour * 3_600_000
        + minute * 60_000
        + second * 1000
        + milli
        - offset_min * 60_000;
    Some(ms as f64)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// Build a `serde_json::Map` preserving insertion order.
pub fn ordered_map(entries: Vec<(&str, Value)>) -> Map<String, Value> {
    let mut m = Map::new();
    for (k, v) in entries {
        m.insert(k.to_string(), v);
    }
    m
}
