//! `HolderTrendDetector` (src/trading-engine/HolderTrendDetector.js, baseline 093732b3).
//!
//! Same quirks as TrendDetector: `||`/`??` constructor normalization, raw JS config
//! value storage, `updateConfig` `!== undefined` assignment (null written, dead
//! `minSlopeThreshold`), step-2 `direction.passed` undefined never blocks, passing
//! `detect()` result has `direction: undefined`.

use richer_core::jsnum::{self, to_number_value, JsValue};

use crate::trend_detector::{
    calculate_cv, calculate_linear_regression_slope, confirm_direction_impl,
    four_step_impl, four_step_result_to_js, median, strength_impl, ConfirmDirection,
    FourStepResult, StrengthResult,
};
use crate::util::js_or_zero;

fn config_get(entries: &[(String, JsValue)], key: &str) -> Option<JsValue> {
    entries
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.clone())
}

fn entries_of(config: Option<&JsValue>) -> Vec<(String, JsValue)> {
    match config {
        Some(JsValue::Object(entries)) => entries.clone(),
        _ => Vec::new(),
    }
}

fn falsy_or(v: Option<JsValue>, fallback: f64) -> JsValue {
    match v {
        Some(x) if jsnum::truthy(&x) => x,
        _ => JsValue::Number(fallback),
    }
}

fn nullish_or(v: Option<JsValue>, fallback: f64) -> JsValue {
    match v {
        Some(x) if !x.is_nullish() => x,
        _ => JsValue::Number(fallback),
    }
}

#[derive(Debug, Clone)]
pub struct HolderTrendDetector {
    pub min_data_points: JsValue,
    pub max_data_points: JsValue,
    pub cv_threshold: JsValue,
    pub score_threshold: JsValue,
    pub growth_ratio_threshold: JsValue,
    pub rise_ratio_threshold: JsValue,
    /// Dead field in JS (constructor default 0.01; never read, never updated).
    pub min_slope_threshold: JsValue,
}

impl Default for HolderTrendDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl HolderTrendDetector {
    pub fn new() -> Self {
        Self::from_config(None)
    }

    pub fn from_config(config: Option<&JsValue>) -> Self {
        let entries = entries_of(config);
        Self::from_config_entries(&entries)
    }

    pub fn from_config_entries(entries: &[(String, JsValue)]) -> Self {
        Self {
            min_data_points: falsy_or(config_get(entries, "minDataPoints"), 6.0),
            max_data_points: falsy_or(config_get(entries, "maxDataPoints"), f64::INFINITY),
            cv_threshold: nullish_or(config_get(entries, "cvThreshold"), 0.02),
            score_threshold: nullish_or(config_get(entries, "scoreThreshold"), 30.0),
            growth_ratio_threshold: nullish_or(config_get(entries, "growthRatioThreshold"), 3.0),
            rise_ratio_threshold: nullish_or(config_get(entries, "riseRatioThreshold"), 0.5),
            min_slope_threshold: nullish_or(config_get(entries, "minSlopeThreshold"), 0.01),
        }
    }

    pub fn update_config(&mut self, config: &JsValue) -> JsValue {
        let entries = entries_of(Some(config));
        if let Some(v) = config_get(&entries, "minDataPoints") {
            if !matches!(v, JsValue::Undefined) {
                self.min_data_points = v;
            }
        }
        if let Some(v) = config_get(&entries, "maxDataPoints") {
            if !matches!(v, JsValue::Undefined) {
                self.max_data_points = v;
            }
        }
        if let Some(v) = config_get(&entries, "cvThreshold") {
            if !matches!(v, JsValue::Undefined) {
                self.cv_threshold = v;
            }
        }
        if let Some(v) = config_get(&entries, "scoreThreshold") {
            if !matches!(v, JsValue::Undefined) {
                self.score_threshold = v;
            }
        }
        if let Some(v) = config_get(&entries, "growthRatioThreshold") {
            if !matches!(v, JsValue::Undefined) {
                self.growth_ratio_threshold = v;
            }
        }
        if let Some(v) = config_get(&entries, "riseRatioThreshold") {
            if !matches!(v, JsValue::Undefined) {
                self.rise_ratio_threshold = v;
            }
        }
        JsValue::Undefined
    }

    pub fn calculate_cv(&self, holder_counts: &[f64]) -> f64 {
        calculate_cv(holder_counts)
    }

    pub fn calculate_linear_regression_slope(&self, holder_counts: &[f64]) -> f64 {
        calculate_linear_regression_slope(holder_counts)
    }

    pub fn median(&self, arr: &[f64]) -> f64 {
        median(arr)
    }

    pub fn confirm_direction(&self, holder_counts: &[f64]) -> ConfirmDirection {
        confirm_direction_impl(holder_counts)
    }

    pub fn confirm_direction_js(&self, holder_counts: &[f64]) -> JsValue {
        let d = confirm_direction_impl(holder_counts);
        JsValue::Object(vec![
            ("holderCountUp".to_string(), JsValue::Number(d.up)),
            ("holderMedianUp".to_string(), JsValue::Number(d.median_up)),
            (
                "relativeSlope".to_string(),
                JsValue::Number(d.relative_slope),
            ),
        ])
    }

    pub fn calculate_trend_strength(&self, holder_counts: &[f64]) -> StrengthResult {
        // Holder: slope *500, growthRatio *20, cv *20.
        strength_impl(holder_counts, 500.0, 20.0, 20.0)
    }

    pub fn calculate_trend_strength_js(&self, holder_counts: &[f64]) -> JsValue {
        let s = self.calculate_trend_strength(holder_counts);
        let details = match s.details {
            Some(d) => JsValue::Object(vec![
                ("normalizedSlope".to_string(), JsValue::Number(d.normalized_slope)),
                ("growthRatio".to_string(), JsValue::Number(d.metric)),
                ("riseRatio".to_string(), JsValue::Number(d.rise_ratio)),
                ("cv".to_string(), JsValue::Number(d.cv)),
            ]),
            None => JsValue::Object(Vec::new()),
        };
        JsValue::Object(vec![
            ("score".to_string(), JsValue::Number(s.score)),
            ("details".to_string(), details),
        ])
    }

    pub(crate) fn four_step(&self, holder_counts: &[f64]) -> FourStepResult {
        four_step_impl(
            holder_counts,
            &self.cv_threshold,
            &self.score_threshold,
            &self.growth_ratio_threshold,
            &self.rise_ratio_threshold,
            500.0,
            20.0,
            20.0,
        )
    }

    pub fn four_step_method_js(&self, holder_counts: &[f64]) -> JsValue {
        four_step_result_to_js(&self.four_step(holder_counts), "growthRatio")
    }

    pub fn detect_js(&self, holder_counts: Option<&[f64]>) -> JsValue {
        let len = holder_counts.map(|p| p.len()).unwrap_or(0);
        let too_few = match holder_counts {
            None => true,
            Some(_) => jsnum::lt(&JsValue::Number(len as f64), &self.min_data_points),
        };
        if too_few {
            return JsValue::Object(vec![
                ("passed".to_string(), JsValue::Bool(false)),
                (
                    "reason".to_string(),
                    JsValue::Str("insufficient_data".to_string()),
                ),
                (
                    "dataPoints".to_string(),
                    JsValue::Number(if len > 0 { len as f64 } else { 0.0 }),
                ),
            ]);
        }
        let slice = match holder_counts {
            Some(p) => p,
            None => &[],
        };
        let max_check = jsnum::min(&[
            self.max_data_points.clone(),
            JsValue::Number(len as f64),
        ])
        .unwrap_or(f64::NAN);
        let min_dp = to_number_value(&self.min_data_points);
        let mut dp = min_dp;
        while dp <= max_check {
            let check = crate::trend_detector::slice_prefix_pub(slice, dp);
            let result = self.four_step(&check);
            if result.passed {
                return JsValue::Object(vec![
                    ("passed".to_string(), JsValue::Bool(true)),
                    ("firstPassPoint".to_string(), JsValue::Number(dp)),
                    ("score".to_string(), JsValue::Number(result.score.unwrap_or(f64::NAN))),
                    (
                        "growthRatio".to_string(),
                        match result.metric {
                            Some(x) => JsValue::Number(x),
                            None => JsValue::Undefined,
                        },
                    ),
                    (
                        "riseRatio".to_string(),
                        match result.rise_ratio {
                            Some(x) => JsValue::Number(x),
                            None => JsValue::Undefined,
                        },
                    ),
                    ("cv".to_string(), JsValue::Number(result.cv)),
                    ("direction".to_string(), JsValue::Undefined),
                ]);
            }
            dp += 1.0;
        }
        let last_slice = crate::trend_detector::slice_prefix_pub(slice, max_check);
        let last = self.four_step(&last_slice);
        let score = js_or_zero(last.score.unwrap_or(0.0));
        let growth_ratio = js_or_zero(last.metric.unwrap_or(0.0));
        let rise_ratio = js_or_zero(last.rise_ratio.unwrap_or(0.0));
        let cv = js_or_zero(last.cv);
        let direction = 0.0f64;
        JsValue::Object(vec![
            ("passed".to_string(), JsValue::Bool(false)),
            ("reason".to_string(), JsValue::Str("not_passed".to_string())),
            ("dataPoints".to_string(), JsValue::Number(max_check)),
            (
                "lastStep".to_string(),
                match last.step {
                    Some(s) => JsValue::Number(s),
                    None => JsValue::Undefined,
                },
            ),
            ("score".to_string(), JsValue::Number(score)),
            ("growthRatio".to_string(), JsValue::Number(growth_ratio)),
            ("riseRatio".to_string(), JsValue::Number(rise_ratio)),
            ("cv".to_string(), JsValue::Number(cv)),
            ("direction".to_string(), JsValue::Number(direction)),
        ])
    }

    pub fn calculate_decrease_stats(&self, holder_counts: Option<&[f64]>) -> JsValue {
        let counts = match holder_counts {
            Some(c) if c.len() >= 2 => c,
            _ => {
                return JsValue::Object(vec![
                    ("decreaseCount".to_string(), JsValue::Number(0.0)),
                    ("decreaseRatio".to_string(), JsValue::Number(0.0)),
                    ("consecutiveDecreases".to_string(), JsValue::Number(0.0)),
                    ("recentDecreaseCount".to_string(), JsValue::Number(0.0)),
                    ("recentDecreaseRatio".to_string(), JsValue::Number(0.0)),
                ]);
            }
        };
        let n = counts.len();
        let check_size = if n < 5 { n } else { 5 };
        let mut decrease_count = 0usize;
        let mut max_consecutive = 0usize;
        let mut current = 0usize;
        for i in 1..n {
            if counts[i] < counts[i - 1] {
                decrease_count += 1;
                current += 1;
                if current > max_consecutive {
                    max_consecutive = current;
                }
            } else {
                current = 0;
            }
        }
        let decrease_ratio = decrease_count as f64 / (n - 1) as f64;
        let recent = &counts[n - check_size..];
        let mut recent_decrease_count = 0usize;
        for i in 1..recent.len() {
            if recent[i] < recent[i - 1] {
                recent_decrease_count += 1;
            }
        }
        let denom = if recent.len() >= 1 {
            (recent.len() - 1) as f64
        } else {
            1.0
        };
        let denom = if denom < 1.0 { 1.0 } else { denom };
        let recent_decrease_ratio = recent_decrease_count as f64 / denom;
        JsValue::Object(vec![
            (
                "decreaseCount".to_string(),
                JsValue::Number(decrease_count as f64),
            ),
            ("decreaseRatio".to_string(), JsValue::Number(decrease_ratio)),
            (
                "consecutiveDecreases".to_string(),
                JsValue::Number(max_consecutive as f64),
            ),
            (
                "recentDecreaseCount".to_string(),
                JsValue::Number(recent_decrease_count as f64),
            ),
            (
                "recentDecreaseRatio".to_string(),
                JsValue::Number(recent_decrease_ratio),
            ),
        ])
    }

    pub fn to_js_value(&self) -> JsValue {
        JsValue::Object(vec![
            ("minDataPoints".to_string(), self.min_data_points.clone()),
            ("maxDataPoints".to_string(), self.max_data_points.clone()),
            ("cvThreshold".to_string(), self.cv_threshold.clone()),
            ("scoreThreshold".to_string(), self.score_threshold.clone()),
            (
                "growthRatioThreshold".to_string(),
                self.growth_ratio_threshold.clone(),
            ),
            (
                "riseRatioThreshold".to_string(),
                self.rise_ratio_threshold.clone(),
            ),
            (
                "minSlopeThreshold".to_string(),
                self.min_slope_threshold.clone(),
            ),
        ])
    }
}
