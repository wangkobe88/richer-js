//! Shared trade sort comparator + JS string helpers (spec §4.0/§4.1.2).
//!
//! Comparator: `created_at||executed_at` → `executed_at||0` → `String(id).localeCompare`.
//! Fixed `TZ=UTC`; id tie uses fixed UTF-8/codepoint ordering (no runtime locale);
//! fixtures use lowercase UUIDs where Node localeCompare matches codepoint order.

use std::cmp::Ordering;

use crate::js_json::JsonValue;
use crate::time_iso;

/// JS `a || b` returning the chosen value (b may be missing/undefined).
fn js_or<'a>(a: Option<&'a JsonValue>, b: Option<&'a JsonValue>) -> Option<&'a JsonValue> {
    match a {
        Some(v) if v.truthy() => Some(v),
        _ => b,
    }
}

fn date_ms(v: Option<&JsonValue>) -> f64 {
    time_iso::js_date_value_ms(v)
}

/// JS `String(x)` including missing -> `"undefined"`.
pub fn js_string_of(v: Option<&JsonValue>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => x.js_to_string(),
    }
}

/// Three-level comparator shared by ExperimentStatsService.calculateTokenPnL
/// and attributeRounds.
pub fn compare_trades(a: &JsonValue, b: &JsonValue) -> Ordering {
    let a_created = date_ms(js_or(a.get("created_at"), a.get("executed_at")));
    let b_created = date_ms(js_or(b.get("created_at"), b.get("executed_at")));
    let d1 = a_created - b_created;
    if !(d1.is_nan() || d1 == 0.0) {
        return if d1 < 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    // `new Date(a.executed_at || 0)`: if falsy/missing -> Date(0) = 0; if truthy invalid -> NaN.
    let a_exec = exec_date_ms(a.get("executed_at"));
    let b_exec = exec_date_ms(b.get("executed_at"));
    let d2 = a_exec - b_exec;
    if !(d2.is_nan() || d2 == 0.0) {
        return if d2 < 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    let a_id = js_string_of(a.get("id"));
    let b_id = js_string_of(b.get("id"));
    a_id.cmp(&b_id)
}

fn exec_date_ms(v: Option<&JsonValue>) -> f64 {
    match js_or(v, None) {
        Some(x) => date_ms(Some(x)),
        None => 0.0, // new Date(0)
    }
}

/// Sort a slice of trade JSON values using the shared comparator (stable).
pub fn sort_trades(trades: &[JsonValue]) -> Vec<JsonValue> {
    let mut out = trades.to_vec();
    out.sort_by(compare_trades);
    out
}

