//! `TrendDetector` (src/trading-engine/TrendDetector.js, baseline 093732b3).
//!
//! Complete class port including JS quirks:
//! - constructor `||` vs `??` normalization; config fields keep raw JS values
//!   (null/undefined/NaN/Infinity) for observation + ToNumber coercion semantics
//! - `updateConfig` assigns any value `!== undefined` (null is written);
//!   `minSlopeThreshold` is a dead field (never read, never updated)
//! - `_fourStepMethod` step 2 compares `direction.passed < 2`, but
//!   `_confirmDirection` has no `passed` property (undefined < 2 === false), so
//!   step 2 never blocks and `details.direction` is always `undefined`
//! - passing `detect()` result contains `direction: undefined` (key present)

use richer_core::jsnum::{self, to_number_value, JsValue};

use crate::util::{js_max2, js_min2, js_or_zero};

/// JS `ToIntegerOrInfinity(x)` for an f64 operand.
fn to_integer_or_infinity_f64(x: f64) -> f64 {
    if x.is_nan() || x == 0.0 {
        0.0
    } else if x.is_infinite() {
        x
    } else {
        x.trunc()
    }
}

pub(crate) fn slice_prefix_pub(prices: &[f64], end: f64) -> Vec<f64> {
    slice_prefix(prices, end)
}

/// JS `prices.slice(0, end)` prefix (array is truthy; only start=0/end matter).
fn slice_prefix(prices: &[f64], end: f64) -> Vec<f64> {
    let len = prices.len() as f64;
    let rel = to_integer_or_infinity_f64(end);
    let stop = if rel < 0.0 {
        js_max2(len + rel, 0.0)
    } else {
        js_min2(rel, len)
    };
    let k = if stop.is_nan() || stop <= 0.0 {
        0usize
    } else if stop >= len {
        prices.len()
    } else {
        stop as usize
    };
    prices[..k].to_vec()
}

/// `_calculateCV(prices)` — population variance (÷n), `Math.pow(x, 2)`.
pub fn calculate_cv(prices: &[f64]) -> f64 {
    let n = prices.len() as f64;
    if prices.len() < 2 {
        return 0.0;
    }
    let mean = prices.iter().fold(0.0, |a, b| a + b) / n;
    if mean == 0.0 {
        return 0.0;
    }
    let variance = prices
        .iter()
        .fold(0.0, |a, p| a + (p - mean) * (p - mean))
        / n;
    let std_dev = variance.sqrt();
    std_dev / mean
}

/// `_calculateLinearRegressionSlope(prices)` — x = index 0..n-1.
pub fn calculate_linear_regression_slope(prices: &[f64]) -> f64 {
    let n = prices.len() as f64;
    if prices.len() < 2 {
        return 0.0;
    }
    let sum_x = (n - 1.0) * n / 2.0;
    let sum_y = prices.iter().fold(0.0, |a, b| a + b);
    let sum_xy = prices
        .iter()
        .enumerate()
        .fold(0.0, |a, (i, p)| a + (i as f64) * p);
    let sum_x2 = (n - 1.0) * n * (2.0 * n - 1.0) / 6.0;
    let denominator = n * sum_x2 - sum_x * sum_x;
    if denominator == 0.0 {
        return 0.0;
    }
    (n * sum_xy - sum_x * sum_y) / denominator
}

/// `_median(arr)` — copy + numeric ascending sort; empty -> NaN.
pub fn median(arr: &[f64]) -> f64 {
    if arr.is_empty() {
        return f64::NAN;
    }
    let mut sorted: Vec<f64> = arr.to_vec();
    sorted.sort_by(|a, b| match a.partial_cmp(b) {
        Some(o) => o,
        None => std::cmp::Ordering::Equal,
    });
    let mid = sorted.len() / 2;
    if sorted.len() % 2 != 0 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConfirmDirection {
    pub up: f64,
    pub median_up: f64,
    pub relative_slope: f64,
}

pub(crate) fn confirm_direction_impl(prices: &[f64]) -> ConfirmDirection {
    if prices.len() < 4 {
        return ConfirmDirection {
            up: 0.0,
            median_up: 0.0,
            relative_slope: 0.0,
        };
    }
    let start = if prices.len() > 8 { prices.len() - 8 } else { 0 };
    let recent = &prices[start..];
    let n = recent.len();
    let slope = calculate_linear_regression_slope(recent);
    let avg = recent.iter().fold(0.0, |a, b| a + b) / n as f64;
    let relative_slope = if avg > 0.0 { slope / avg } else { 0.0 };
    let up = if recent[n - 1] > recent[0] { 1.0 } else { 0.0 };
    let mid = n / 2;
    let first_half_median = median(&recent[..mid]);
    let second_half_median = median(&recent[mid..]);
    let median_up = if second_half_median > first_half_median {
        1.0
    } else {
        0.0
    };
    ConfirmDirection {
        up,
        median_up,
        relative_slope,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StrengthDetails {
    pub normalized_slope: f64,
    pub metric: f64,
    pub rise_ratio: f64,
    pub cv: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StrengthResult {
    pub score: f64,
    pub details: Option<StrengthDetails>,
}

pub(crate) fn strength_impl(
    prices: &[f64],
    slope_coef: f64,
    return_coef: f64,
    cv_coef: f64,
) -> StrengthResult {
    if prices.len() < 4 {
        return StrengthResult {
            score: 0.0,
            details: None,
        };
    }
    let start = if prices.len() > 8 { prices.len() - 8 } else { 0 };
    let recent = &prices[start..];
    let n = recent.len();
    let avg = recent.iter().fold(0.0, |a, b| a + b) / n as f64;
    let slope = calculate_linear_regression_slope(recent);
    let normalized_slope = (slope / avg) * 100.0;
    let metric = ((recent[n - 1] - recent[0]) / recent[0]) * 100.0;
    let mut rise_count = 0usize;
    for i in 1..n {
        if recent[i] > recent[i - 1] {
            rise_count += 1;
        }
    }
    let rise_ratio = rise_count as f64 / (n - 1) as f64;
    let cv = calculate_cv(recent);
    let slope_score = js_min2(normalized_slope.abs() * slope_coef, 100.0);
    let return_score = js_min2(metric.abs() * return_coef, 100.0);
    let consistency_score = rise_ratio * 100.0;
    let stability_score = js_max2((1.0 - cv * cv_coef) * 100.0, 0.0);
    let direction_multiplier = if metric < 0.0 {
        0.3
    } else if metric == 0.0 {
        0.1
    } else {
        1.0
    };
    let score = (slope_score * 0.3
        + return_score * 0.3
        + consistency_score * 0.2
        + stability_score * 0.2)
        * direction_multiplier;
    StrengthResult {
        score,
        details: Some(StrengthDetails {
            normalized_slope,
            metric,
            rise_ratio,
            cv,
        }),
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct FourStepResult {
    pub passed: bool,
    pub step: Option<f64>,
    pub cv: f64,
    pub score: Option<f64>,
    pub metric: Option<f64>,
    pub rise_ratio: Option<f64>,
}

pub(crate) fn four_step_impl(
    prices: &[f64],
    cv_threshold: &JsValue,
    score_threshold: &JsValue,
    metric_threshold: &JsValue,
    rise_ratio_threshold: &JsValue,
    slope_coef: f64,
    return_coef: f64,
    cv_coef: f64,
) -> FourStepResult {
    let cv = calculate_cv(prices);
    if cv <= to_number_value(cv_threshold) {
        return FourStepResult {
            passed: false,
            step: Some(1.0),
            cv,
            score: None,
            metric: None,
            rise_ratio: None,
        };
    }
    // Step 2 (`direction.passed < 2`): `_confirmDirection` has no `passed`
    // property so the JS comparison is `undefined < 2 === false` — never blocks.
    // (Kept as comment; no direction struct field exists to read.)
    let strength = strength_impl(prices, slope_coef, return_coef, cv_coef);
    if strength.score < to_number_value(score_threshold) {
        return FourStepResult {
            passed: false,
            step: Some(3.0),
            cv,
            score: Some(strength.score),
            metric: None,
            rise_ratio: None,
        };
    }
    let (metric, rise_ratio) = match strength.details {
        Some(d) => (Some(d.metric), Some(d.rise_ratio)),
        None => (None, None),
    };
    // JS `undefined <= x` is false (ToNumber(undefined)=NaN).
    let metric_too_low = matches!(metric, Some(m) if m <= to_number_value(metric_threshold));
    let rise_too_low = matches!(rise_ratio, Some(r) if r <= to_number_value(rise_ratio_threshold));
    if metric_too_low || rise_too_low {
        return FourStepResult {
            passed: false,
            step: Some(4.0),
            cv,
            score: Some(strength.score),
            metric,
            rise_ratio,
        };
    }
    FourStepResult {
        passed: true,
        step: None,
        cv,
        score: Some(strength.score),
        metric,
        rise_ratio,
    }
}

pub(crate) fn four_step_result_to_js(r: &FourStepResult, metric_key: &str) -> JsValue {
    let mut details: Vec<(String, JsValue)> = Vec::new();
    details.push(("cv".to_string(), JsValue::Number(r.cv)));
    if !(r.step == Some(1.0)) {
        // Always `direction: undefined` (result of `direction.passed`).
        details.push(("direction".to_string(), JsValue::Undefined));
        if let Some(score) = r.score {
            details.push(("score".to_string(), JsValue::Number(score)));
        }
        if r.passed || r.step == Some(4.0) {
            details.push((
                metric_key.to_string(),
                match r.metric {
                    Some(x) => JsValue::Number(x),
                    None => JsValue::Undefined,
                },
            ));
            details.push((
                "riseRatio".to_string(),
                match r.rise_ratio {
                    Some(x) => JsValue::Number(x),
                    None => JsValue::Undefined,
                },
            ));
        }
    }
    let mut obj: Vec<(String, JsValue)> = Vec::new();
    obj.push(("passed".to_string(), JsValue::Bool(r.passed)));
    if !r.passed {
        obj.push((
            "step".to_string(),
            match r.step {
                Some(s) => JsValue::Number(s),
                None => JsValue::Undefined,
            },
        ));
    }
    obj.push(("details".to_string(), JsValue::Object(details)));
    JsValue::Object(obj)
}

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
pub struct TrendDetector {
    pub min_data_points: JsValue,
    pub max_data_points: JsValue,
    pub cv_threshold: JsValue,
    pub score_threshold: JsValue,
    pub total_return_threshold: JsValue,
    pub rise_ratio_threshold: JsValue,
    /// Dead field in JS (constructor default 0.02; never read, never updated).
    pub min_slope_threshold: JsValue,
}

impl Default for TrendDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl TrendDetector {
    /// JS `new TrendDetector()` (config defaults `{}`).
    pub fn new() -> Self {
        Self::from_config(None)
    }

    /// JS `new TrendDetector(config)`.
    pub fn from_config(config: Option<&JsValue>) -> Self {
        let entries = entries_of(config);
        Self {
            min_data_points: falsy_or(config_get(&entries, "minDataPoints"), 6.0),
            max_data_points: falsy_or(config_get(&entries, "maxDataPoints"), f64::INFINITY),
            cv_threshold: nullish_or(config_get(&entries, "cvThreshold"), 0.005),
            score_threshold: nullish_or(config_get(&entries, "scoreThreshold"), 30.0),
            total_return_threshold: nullish_or(config_get(&entries, "totalReturnThreshold"), 5.0),
            rise_ratio_threshold: nullish_or(config_get(&entries, "riseRatioThreshold"), 0.5),
            min_slope_threshold: nullish_or(config_get(&entries, "minSlopeThreshold"), 0.02),
        }
    }

    /// JS `new TrendDetector(config)` from decoded object entries.
    pub fn from_config_entries(entries: &[(String, JsValue)]) -> Self {
        Self {
            min_data_points: falsy_or(config_get(entries, "minDataPoints"), 6.0),
            max_data_points: falsy_or(config_get(entries, "maxDataPoints"), f64::INFINITY),
            cv_threshold: nullish_or(config_get(entries, "cvThreshold"), 0.005),
            score_threshold: nullish_or(config_get(entries, "scoreThreshold"), 30.0),
            total_return_threshold: nullish_or(config_get(entries, "totalReturnThreshold"), 5.0),
            rise_ratio_threshold: nullish_or(config_get(entries, "riseRatioThreshold"), 0.5),
            min_slope_threshold: nullish_or(config_get(entries, "minSlopeThreshold"), 0.02),
        }
    }

    /// JS `updateConfig(config)`: assigns each field when `config.x !== undefined`;
    /// `null` IS written; `minSlopeThreshold` is untouched. Returns `undefined`.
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
        if let Some(v) = config_get(&entries, "totalReturnThreshold") {
            if !matches!(v, JsValue::Undefined) {
                self.total_return_threshold = v;
            }
        }
        if let Some(v) = config_get(&entries, "riseRatioThreshold") {
            if !matches!(v, JsValue::Undefined) {
                self.rise_ratio_threshold = v;
            }
        }
        JsValue::Undefined
    }

    pub fn calculate_cv(&self, prices: &[f64]) -> f64 {
        calculate_cv(prices)
    }

    pub fn calculate_linear_regression_slope(&self, prices: &[f64]) -> f64 {
        calculate_linear_regression_slope(prices)
    }

    pub fn median(&self, arr: &[f64]) -> f64 {
        median(arr)
    }

    pub fn confirm_direction(&self, prices: &[f64]) -> ConfirmDirection {
        confirm_direction_impl(prices)
    }

    pub fn confirm_direction_js(&self, prices: &[f64]) -> JsValue {
        let d = confirm_direction_impl(prices);
        JsValue::Object(vec![
            ("trendPriceUp".to_string(), JsValue::Number(d.up)),
            ("trendMedianUp".to_string(), JsValue::Number(d.median_up)),
            (
                "relativeSlope".to_string(),
                JsValue::Number(d.relative_slope),
            ),
        ])
    }

    pub fn calculate_trend_strength(&self, prices: &[f64]) -> StrengthResult {
        // Trend: slope *1000, totalReturn *10, cv *10.
        strength_impl(prices, 1000.0, 10.0, 10.0)
    }

    pub fn calculate_trend_strength_js(&self, prices: &[f64]) -> JsValue {
        let s = self.calculate_trend_strength(prices);
        let details = match s.details {
            Some(d) => JsValue::Object(vec![
                ("normalizedSlope".to_string(), JsValue::Number(d.normalized_slope)),
                ("totalReturn".to_string(), JsValue::Number(d.metric)),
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

    pub(crate) fn four_step(&self, prices: &[f64]) -> FourStepResult {
        four_step_impl(
            prices,
            &self.cv_threshold,
            &self.score_threshold,
            &self.total_return_threshold,
            &self.rise_ratio_threshold,
            1000.0,
            10.0,
            10.0,
        )
    }

    pub fn four_step_method_js(&self, prices: &[f64]) -> JsValue {
        four_step_result_to_js(&self.four_step(prices), "totalReturn")
    }

    pub fn detect_js(&self, prices: Option<&[f64]>) -> JsValue {
        let len = prices.map(|p| p.len()).unwrap_or(0);
        let too_few = match prices {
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
        let slice = match prices {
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
            let check = slice_prefix(slice, dp);
            let result = self.four_step(&check);
            if result.passed {
                return JsValue::Object(vec![
                    ("passed".to_string(), JsValue::Bool(true)),
                    ("firstPassPoint".to_string(), JsValue::Number(dp)),
                    ("score".to_string(), JsValue::Number(result.score.unwrap_or(f64::NAN))),
                    (
                        "totalReturn".to_string(),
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
        let last_slice = slice_prefix(slice, max_check);
        let last = self.four_step(&last_slice);
        // JS `details?.x || 0` maps undefined/NaN/0 to 0.
        let score = js_or_zero(last.score.unwrap_or(0.0));
        let total_return = js_or_zero(last.metric.unwrap_or(0.0));
        let rise_ratio = js_or_zero(last.rise_ratio.unwrap_or(0.0));
        let cv = js_or_zero(last.cv);
        let direction = 0.0f64; // `details?.direction || 0` (direction is undefined)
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
            ("totalReturn".to_string(), JsValue::Number(total_return)),
            ("riseRatio".to_string(), JsValue::Number(rise_ratio)),
            ("cv".to_string(), JsValue::Number(cv)),
            ("direction".to_string(), JsValue::Number(direction)),
        ])
    }

    /// `getDetectors` shape (all raw JS values encoded via codec).
    pub fn to_js_value(&self) -> JsValue {
        JsValue::Object(vec![
            ("minDataPoints".to_string(), self.min_data_points.clone()),
            ("maxDataPoints".to_string(), self.max_data_points.clone()),
            ("cvThreshold".to_string(), self.cv_threshold.clone()),
            ("scoreThreshold".to_string(), self.score_threshold.clone()),
            (
                "totalReturnThreshold".to_string(),
                self.total_return_threshold.clone(),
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
