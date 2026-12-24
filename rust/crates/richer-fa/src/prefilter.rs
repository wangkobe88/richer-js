//! `preFilter` / `shouldSkipTickBuild` (spec §8).

use serde_json::Value;

use crate::util::{value_is_nullish, value_to_number, value_truthy};

#[derive(Debug, Clone, PartialEq)]
pub struct AgeRange {
    pub min_age_minutes: f64,
    pub max_age_minutes: f64,
    /// JS raw normalized values (`??` only replaces null/undefined; string /
    /// boolean / NaN bounds are preserved for `getPreFilter` encoding).
    pub min_raw: Value,
    pub max_raw: Value,
}

impl AgeRange {
    pub fn from_number_bounds(min_age_minutes: f64, max_age_minutes: f64) -> Self {
        Self {
            min_age_minutes,
            max_age_minutes,
            min_raw: richer_core::jsnum::encode_number(min_age_minutes),
            max_raw: richer_core::jsnum::encode_number(max_age_minutes),
        }
    }
}

fn default_min_raw() -> Value {
    richer_core::jsnum::encode_number(f64::NEG_INFINITY)
}

fn default_max_raw() -> Value {
    richer_core::jsnum::encode_number(f64::INFINITY)
}

/// Single shared age predicate: `ranges.some(r => !(age < min || age > max))`.
pub fn in_any_range(age: f64, ranges: &[AgeRange]) -> bool {
    ranges
        .iter()
        .any(|r| !(age < r.min_age_minutes || age > r.max_age_minutes))
}

/// Parse `setPreFilter(ranges)` argument (JS `??` defaults -Infinity/Infinity).
pub fn parse_age_ranges(ranges: Option<&Value>) -> Option<Vec<AgeRange>> {
    let v = match ranges {
        None => return None,
        Some(v) => v,
    };
    if !value_truthy(v) {
        return None;
    }
    let items: Vec<&Value> = match v {
        Value::Array(a) => {
            if a.is_empty() {
                return None;
            }
            a.iter().collect()
        }
        other => vec![other],
    };
    let mut out = Vec::with_capacity(items.len());
    for r in items {
        let min_slot = r.get("minAgeMinutes");
        let min = match min_slot {
            None => f64::NEG_INFINITY,
            Some(x) if value_is_nullish(x) => f64::NEG_INFINITY,
            Some(x) => value_to_number(x),
        };
        let min_raw = match min_slot {
            None => default_min_raw(),
            Some(x) if value_is_nullish(x) => default_min_raw(),
            Some(x) => x.clone(),
        };
        let max_slot = r.get("maxAgeMinutes");
        let max = match max_slot {
            None => f64::INFINITY,
            Some(x) if value_is_nullish(x) => f64::INFINITY,
            Some(x) => value_to_number(x),
        };
        let max_raw = match max_slot {
            None => default_max_raw(),
            Some(x) if value_is_nullish(x) => default_max_raw(),
            Some(x) => x.clone(),
        };
        out.push(AgeRange {
            min_age_minutes: min,
            max_age_minutes: max,
            min_raw,
            max_raw,
        });
    }
    Some(out)
}
