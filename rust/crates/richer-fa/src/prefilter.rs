//! `preFilter` / `shouldSkipTickBuild` (spec §8).

use serde_json::Value;

use crate::util::{value_is_nullish, value_to_number, value_truthy};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AgeRange {
    pub min_age_minutes: f64,
    pub max_age_minutes: f64,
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
        let min = match r.get("minAgeMinutes") {
            None => f64::NEG_INFINITY,
            Some(x) if value_is_nullish(x) => f64::NEG_INFINITY,
            Some(x) => value_to_number(x),
        };
        let max = match r.get("maxAgeMinutes") {
            None => f64::INFINITY,
            Some(x) if value_is_nullish(x) => f64::INFINITY,
            Some(x) => value_to_number(x),
        };
        out.push(AgeRange {
            min_age_minutes: min,
            max_age_minutes: max,
        });
    }
    Some(out)
}
