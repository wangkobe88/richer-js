//! W7 experiment hourly stats: pure functions + orchestration + route
//! (spec §9.3 / backtest spec HR1-HR2; JS baseline
//! `src/web/services/ExperimentHourlyStatsService.js`).

use std::sync::{Arc, Mutex};

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::w2::{error_json, json_response, qv};
use crate::time_fmt::iso_from_ms;

pub const PLATFORMS: [&str; 3] = ["fourmeme", "flap", "gang"];
pub const HOUR_MS: f64 = 3_600_000.0;
pub const GRAD_CHUNK_MS: f64 = 6.0 * HOUR_MS;
pub const GRAD_PAGE_LIMIT: i64 = 1000;
pub const GRAD_ATTEMPTS: usize = 3;
pub const TOKEN_PAGE_SIZE: i64 = 1000;
pub const TOKEN_PAGE_CAP: usize = 30;
pub const CACHE_TTL_MS: f64 = 60_000.0;
pub const CACHE_MAX_ENTRIES: usize = 32;
pub const MAX_WINDOW_MS: f64 = 45.0 * 24.0 * HOUR_MS;
pub const GRAD_WEIGHT: f64 = 5.0;

fn heat_threshold(scope: &str) -> (f64, f64, f64) {
    match scope {
        "fourmeme" => (150.0, 60.0, 15.0),
        "flap" => (30.0, 12.0, 4.0),
        "gang" => (15.0, 6.0, 2.0),
        _ => (180.0, 70.0, 18.0),
    }
}

pub fn heat_thresholds_value() -> Value {
    let mut out = Map::new();
    for scope in ["fourmeme", "flap", "gang", "total"] {
        let (hot, active, calm) = heat_threshold(scope);
        let mut m = Map::new();
        m.insert("hot".to_string(), js::js_num_value(hot));
        m.insert("active".to_string(), js::js_num_value(active));
        m.insert("calm".to_string(), js::js_num_value(calm));
        out.insert(scope.to_string(), Value::Object(m));
    }
    Value::Object(out)
}

/// `expandPlatforms(raw)` — JS strict string comparison; anything else
/// defaults to `['fourmeme']`.
pub fn expand_platforms(raw: Option<&Value>) -> Vec<String> {
    let s = match raw {
        Some(Value::String(s)) => s.as_str(),
        _ => "",
    };
    let items: &[&str] = match s {
        "both" => &["fourmeme", "flap"],
        "gang" => &["gang"],
        "flap" => &["flap"],
        "fourmeme" => &["fourmeme"],
        _ => &["fourmeme"],
    };
    items.iter().map(|s| s.to_string()).collect()
}

fn js_or_zero(v: Option<f64>) -> f64 {
    match v {
        Some(x) if x != 0.0 && !x.is_nan() => x,
        _ => 0.0,
    }
}

/// `computeHeatLabel(scope, newTokens, gradTotal)`.
pub fn compute_heat_label(
    scope: Option<&str>,
    new_tokens: Option<f64>,
    grad_total: Option<f64>,
) -> Option<&'static str> {
    let grad = grad_total?;
    let scope_key = scope.unwrap_or("");
    let (hot, active, calm) = heat_threshold(scope_key);
    let score = js_or_zero(new_tokens) + GRAD_WEIGHT * js_or_zero(Some(grad));
    if score >= hot {
        Some("hot")
    } else if score >= active {
        Some("active")
    } else if score >= calm {
        Some("calm")
    } else {
        Some("cold")
    }
}

#[derive(Debug, Clone, Default)]
pub struct TokenBuckets {
    pub by_hour: Vec<(f64, Vec<(String, f64)>)>,
    pub skipped_null: usize,
}

impl TokenBuckets {
    fn add(&mut self, hour: f64, platform: String) {
        let hour_entry = match self.by_hour.iter_mut().find(|(h, _)| *h == hour) {
            Some((_, list)) => list,
            None => {
                self.by_hour.push((hour, Vec::new()));
                match self.by_hour.last_mut() {
                    Some((_, list)) => list,
                    None => return,
                }
            }
        };
        match hour_entry.iter_mut().find(|(p, _)| *p == platform) {
            Some((_, count)) => *count += 1.0,
            None => hour_entry.push((platform, 1.0)),
        }
    }

    pub fn get(&self, hour: f64, platform: &str) -> Option<f64> {
        self.by_hour
            .iter()
            .find(|(h, _)| *h == hour)
            .and_then(|(_, list)| list.iter().find(|(p, _)| p == platform))
            .map(|(_, count)| *count)
    }

    fn platforms_for(&self, hour: f64) -> Vec<String> {
        self.by_hour
            .iter()
            .find(|(h, _)| *h == hour)
            .map(|(_, list)| list.iter().map(|(p, _)| p.clone()).collect())
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct GradCell {
    pub total: f64,
    pub discovered: f64,
}

#[derive(Debug, Clone, Default)]
pub struct GradBuckets {
    pub by_hour: Vec<(f64, Vec<(String, GradCell)>)>,
    pub unplaced: usize,
}

impl GradBuckets {
    fn add(&mut self, hour: f64, platform: String, discovered: bool) {
        let hour_entry = match self.by_hour.iter_mut().find(|(h, _)| *h == hour) {
            Some((_, list)) => list,
            None => {
                self.by_hour.push((hour, Vec::new()));
                match self.by_hour.last_mut() {
                    Some((_, list)) => list,
                    None => return,
                }
            }
        };
        match hour_entry.iter_mut().find(|(p, _)| *p == platform) {
            Some((_, cell)) => {
                cell.total += 1.0;
                if discovered {
                    cell.discovered += 1.0;
                }
            }
            None => {
                hour_entry.push((
                    platform,
                    GradCell {
                        total: 1.0,
                        discovered: if discovered { 1.0 } else { 0.0 },
                    },
                ));
            }
        }
    }

    pub fn get(&self, hour: f64, platform: &str) -> Option<GradCell> {
        self.by_hour
            .iter()
            .find(|(h, _)| *h == hour)
            .and_then(|(_, list)| list.iter().find(|(p, _)| p == platform))
            .map(|(_, cell)| *cell)
    }

    fn platforms_for(&self, hour: f64) -> Vec<String> {
        self.by_hour
            .iter()
            .find(|(h, _)| *h == hour)
            .map(|(_, list)| list.iter().map(|(p, _)| p.clone()).collect())
            .unwrap_or_default()
    }
}

fn floor_hour_ms(ms: f64) -> f64 {
    (ms / HOUR_MS).floor() * HOUR_MS
}

fn platform_key(row: &Map<String, Value>) -> String {
    match row.get("platform") {
        Some(v) if js::truthy(v) => js::to_string_js(v),
        _ => "fourmeme".to_string(),
    }
}

fn row_date_ms(row: &Map<String, Value>, key: &str) -> f64 {
    match row.get(key) {
        Some(v) if js::truthy(v) => js::date_get_time(Some(v)),
        _ => f64::NAN,
    }
}

/// `bucketTokensByHour(rows)`.
pub fn bucket_tokens_by_hour(rows: &[Value]) -> TokenBuckets {
    let mut out = TokenBuckets::default();
    for row in rows {
        let map = match row.as_object() {
            Some(m) => m,
            None => {
                out.skipped_null += 1;
                continue;
            }
        };
        let ms = row_date_ms(map, "discovered_at");
        if !ms.is_finite() {
            out.skipped_null += 1;
            continue;
        }
        let h = floor_hour_ms(ms);
        out.add(h, platform_key(map));
    }
    out
}

fn strict_value_eq(a: &Option<Value>, b: &Value) -> bool {
    match a {
        None => false,
        Some(Value::Null) => b.is_null(),
        Some(Value::String(x)) => matches!(b, Value::String(y) if x == y),
        Some(Value::Bool(x)) => matches!(b, Value::Bool(y) if x == y),
        Some(Value::Number(x)) => match b {
            Value::Number(y) => match (x.as_f64(), y.as_f64()) {
                (Some(a), Some(b)) => a == b,
                _ => x == y,
            },
            _ => false,
        },
        Some(other) => other == b,
    }
}

fn in_discovered(discovered: &[Option<Value>], value: &Option<Value>) -> bool {
    discovered.iter().any(|cand| match (cand, value) {
        (None, None) => true,
        (Some(c), Some(v)) => strict_value_eq(&Some(c.clone()), v),
        _ => false,
    })
}

/// `bucketGraduationsByHour(rows, discoveredSet)`.
pub fn bucket_graduations_by_hour(
    rows: &[Value],
    discovered: &[Option<Value>],
) -> GradBuckets {
    let mut out = GradBuckets::default();
    for row in rows {
        let map = match row.as_object() {
            Some(m) => m,
            None => {
                out.unplaced += 1;
                continue;
            }
        };
        let ms = row_date_ms(map, "block_time");
        if !ms.is_finite() {
            out.unplaced += 1;
            continue;
        }
        let h = floor_hour_ms(ms);
        let token_val = map.get("token_address").cloned();
        let hit = in_discovered(discovered, &token_val);
        out.add(h, platform_key(map), hit);
    }
    out
}

fn sum_nullable(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x + y),
        _ => None,
    }
}

fn num_or_null(v: Option<f64>) -> Value {
    match v {
        Some(x) => js::js_num_value(x),
        None => Value::Null,
    }
}

fn dedup_keys(list: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in list {
        if !out.iter().any(|p| *p == item) {
            out.push(item);
        }
    }
    out
}

fn failed_contains(failed: &[String], platform: &str) -> bool {
    failed.iter().any(|p| p == platform)
}

/// `buildHourSeries(startMs, endMs, tokensByHour, gradsByHour,
/// failedGradPlatforms, platformList)`.
pub fn build_hour_series(
    start_ms: f64,
    end_ms: f64,
    tokens: &TokenBuckets,
    grads: &GradBuckets,
    failed: &[String],
    platform_list: Option<&[String]>,
) -> Vec<Value> {
    let mut hours: Vec<Value> = Vec::new();
    if !(end_ms > start_ms) {
        return hours;
    }
    let first = floor_hour_ms(start_ms);
    let last = floor_hour_ms(end_ms - 1.0);
    let mut h = first;
    while h <= last {
        let keys: Vec<String> = match platform_list {
            Some(list) if !list.is_empty() => dedup_keys(list.iter().cloned()),
            _ => {
                let mut union: Vec<String> = Vec::new();
                union.extend(tokens.platforms_for(h));
                union.extend(grads.platforms_for(h));
                union.extend(failed.iter().cloned());
                dedup_keys(union)
            }
        };
        let mut platforms_map = Map::new();
        let mut total_new = 0.0f64;
        let mut total_grad: Option<f64> = Some(0.0);
        let mut total_disc: Option<f64> = Some(0.0);
        for p in &keys {
            let new_tokens = tokens.get(h, p).unwrap_or(0.0);
            let (mut grad_total, mut grad_disc) = match grads.get(h, p) {
                Some(cell) => (Some(cell.total), Some(cell.discovered)),
                None => (Some(0.0), Some(0.0)),
            };
            if failed_contains(failed, p) {
                grad_total = None;
                grad_disc = None;
            }
            let mut cell = Map::new();
            cell.insert("newTokens".to_string(), js::js_num_value(new_tokens));
            cell.insert("gradTotal".to_string(), num_or_null(grad_total));
            cell.insert("gradDiscovered".to_string(), num_or_null(grad_disc));
            platforms_map.insert(p.clone(), Value::Object(cell));
            total_new += new_tokens;
            total_grad = sum_nullable(total_grad, grad_total);
            total_disc = sum_nullable(total_disc, grad_disc);
        }
        let mut total_map = Map::new();
        total_map.insert("newTokens".to_string(), js::js_num_value(total_new));
        total_map.insert("gradTotal".to_string(), num_or_null(total_grad));
        total_map.insert("gradDiscovered".to_string(), num_or_null(total_disc));

        let mut heat = Map::new();
        for (scope, cell) in platforms_map.iter() {
            let obj = match cell.as_object() {
                Some(m) => m,
                None => continue,
            };
            let new_tokens = obj.get("newTokens").and_then(Value::as_f64);
            let grad_total = obj.get("gradTotal").and_then(Value::as_f64);
            let label = compute_heat_label(Some(scope), new_tokens, grad_total);
            heat.insert(
                scope.clone(),
                match label {
                    Some(l) => Value::String(l.to_string()),
                    None => Value::Null,
                },
            );
        }
        let total_label = compute_heat_label(Some("total"), Some(total_new), total_grad);
        heat.insert(
            "total".to_string(),
            match total_label {
                Some(l) => Value::String(l.to_string()),
                None => Value::Null,
            },
        );

        let mut hour = Map::new();
        hour.insert(
            "hourStart".to_string(),
            match iso_from_ms(h) {
                Ok(s) => Value::String(s),
                Err(_) => Value::Null,
            },
        );
        hour.insert("platforms".to_string(), Value::Object(platforms_map));
        hour.insert("total".to_string(), Value::Object(total_map));
        hour.insert("heat".to_string(), Value::Object(heat));
        hours.push(Value::Object(hour));
        h += HOUR_MS;
    }
    hours
}

fn js_truthy_num(v: Option<&Value>) -> f64 {
    match v {
        Some(x) if js::truthy(x) => js::js_number(Some(x)),
        _ => 0.0,
    }
}

fn grad_from_value(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) => {
            let n = js::js_number(Some(x));
            if n.is_nan() {
                None
            } else {
                Some(n)
            }
        }
    }
}

struct MergePlatform {
    name: String,
    new_tokens: f64,
    grad_total: Option<f64>,
    grad_discovered: Option<f64>,
}

struct MergeBucket {
    ms: f64,
    platforms: Vec<MergePlatform>,
    total_new_tokens: f64,
    total_grad_total: Option<f64>,
    total_grad_discovered: Option<f64>,
}

/// `mergeHourBuckets(hours, granularityHours)`.
pub fn merge_hour_buckets(hours: &[Value], granularity_hours: &Value) -> Vec<Value> {
    let g_num = js::js_number(Some(granularity_hours));
    let g = if g_num.is_nan() || g_num == 0.0 { 1.0 } else { g_num };
    let gran_ms = g.floor().max(1.0) * HOUR_MS;

    let mut buckets: Vec<MergeBucket> = Vec::new();
    for hour in hours {
        let hour_map = match hour.as_object() {
            Some(m) => m,
            None => continue,
        };
        let ms = match hour_map.get("hourStart") {
            Some(v) => js::date_get_time(Some(v)),
            None => f64::NAN,
        };
        if !ms.is_finite() {
            continue;
        }
        let b = (ms / gran_ms).floor() * gran_ms;
        let bucket = match buckets.iter_mut().find(|x| x.ms == b) {
            Some(entry) => entry,
            None => {
                buckets.push(MergeBucket {
                    ms: b,
                    platforms: Vec::new(),
                    total_new_tokens: 0.0,
                    total_grad_total: Some(0.0),
                    total_grad_discovered: Some(0.0),
                });
                match buckets.last_mut() {
                    Some(entry) => entry,
                    None => continue,
                }
            }
        };
        if let Some(Value::Object(pmap)) = hour_map.get("platforms") {
            for (p, pc) in pmap.iter() {
                let pcm = match pc.as_object() {
                    Some(m) => m,
                    None => continue,
                };
                let new_tokens = js_truthy_num(pcm.get("newTokens"));
                let grad_total = grad_from_value(pcm.get("gradTotal"));
                let grad_disc = grad_from_value(pcm.get("gradDiscovered"));
                match bucket.platforms.iter_mut().find(|x| x.name == *p) {
                    Some(acc) => {
                        acc.new_tokens += new_tokens;
                        acc.grad_total = sum_nullable(acc.grad_total, grad_total);
                        acc.grad_discovered = sum_nullable(acc.grad_discovered, grad_disc);
                    }
                    None => bucket.platforms.push(MergePlatform {
                        name: p.clone(),
                        new_tokens,
                        grad_total,
                        grad_discovered: grad_disc,
                    }),
                }
            }
        }
        let h_total = hour_map.get("total");
        let h_total_map = h_total.and_then(Value::as_object);
        let total_new = match h_total_map {
            Some(m) => js_truthy_num(m.get("newTokens")),
            None => 0.0,
        };
        bucket.total_new_tokens += total_new;
        let total_grad = match h_total {
            None | Some(Value::Null) => None,
            _ => match h_total_map {
                Some(m) => grad_from_value(m.get("gradTotal")),
                None => None,
            },
        };
        let total_disc = match h_total {
            None | Some(Value::Null) => None,
            _ => match h_total_map {
                Some(m) => grad_from_value(m.get("gradDiscovered")),
                None => None,
            },
        };
        bucket.total_grad_total = sum_nullable(bucket.total_grad_total, total_grad);
        bucket.total_grad_discovered =
            sum_nullable(bucket.total_grad_discovered, total_disc);
    }

    buckets.sort_by(|a, b| a.ms.partial_cmp(&b.ms).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<Value> = Vec::new();
    for bucket in buckets {
        let mut platforms_map = Map::new();
        for p in &bucket.platforms {
            let mut cell = Map::new();
            cell.insert("newTokens".to_string(), js::js_num_value(p.new_tokens));
            cell.insert("gradTotal".to_string(), num_or_null(p.grad_total));
            cell.insert(
                "gradDiscovered".to_string(),
                num_or_null(p.grad_discovered),
            );
            platforms_map.insert(p.name.clone(), Value::Object(cell));
        }
        let mut total_map = Map::new();
        total_map.insert(
            "newTokens".to_string(),
            js::js_num_value(bucket.total_new_tokens),
        );
        total_map.insert("gradTotal".to_string(), num_or_null(bucket.total_grad_total));
        total_map.insert(
            "gradDiscovered".to_string(),
            num_or_null(bucket.total_grad_discovered),
        );
        let mut heat = Map::new();
        for p in &bucket.platforms {
            let label = compute_heat_label(Some(&p.name), Some(p.new_tokens), p.grad_total);
            heat.insert(
                p.name.clone(),
                match label {
                    Some(l) => Value::String(l.to_string()),
                    None => Value::Null,
                },
            );
        }
        let total_label = compute_heat_label(
            Some("total"),
            Some(bucket.total_new_tokens),
            bucket.total_grad_total,
        );
        heat.insert(
            "total".to_string(),
            match total_label {
                Some(l) => Value::String(l.to_string()),
                None => Value::Null,
            },
        );
        let mut obj = Map::new();
        obj.insert(
            "hourStart".to_string(),
            match iso_from_ms(bucket.ms) {
                Ok(s) => Value::String(s),
                Err(_) => Value::Null,
            },
        );
        obj.insert("platforms".to_string(), Value::Object(platforms_map));
        obj.insert("total".to_string(), Value::Object(total_map));
        obj.insert("heat".to_string(), Value::Object(heat));
        merged.push(Value::Object(obj));
    }
    merged
}

struct SummaryAcc {
    name: String,
    new_tokens: f64,
    grad_total: Option<f64>,
    grad_discovered: Option<f64>,
}

/// `buildSummary(hours, platforms)`.
pub fn build_summary(hours: &[Value], platforms: &[String]) -> Value {
    let mut agg: Vec<SummaryAcc> = vec![SummaryAcc {
        name: "total".to_string(),
        new_tokens: 0.0,
        grad_total: Some(0.0),
        grad_discovered: Some(0.0),
    }];
    for p in platforms {
        match agg.iter_mut().find(|x| x.name == *p) {
            Some(existing) => {
                existing.new_tokens = 0.0;
                existing.grad_total = Some(0.0);
                existing.grad_discovered = Some(0.0);
            }
            None => agg.push(SummaryAcc {
                name: p.clone(),
                new_tokens: 0.0,
                grad_total: Some(0.0),
                grad_discovered: Some(0.0),
            }),
        }
    }
    // heatCounts uses key insertion order: total first, then platforms in
    // order (first occurrence).
    let mut heat_names: Vec<String> = vec!["total".to_string()];
    for p in platforms {
        if !heat_names.iter().any(|x| x == p) {
            heat_names.push(p.clone());
        }
    }
    let mut heat_counts: Vec<(String, [f64; 4])> = heat_names
        .iter()
        .map(|p| (p.clone(), [0.0, 0.0, 0.0, 0.0]))
        .collect();

    let mut peak_score = f64::NEG_INFINITY;
    let mut peak: Option<(Value, f64)> = None;

    for hour in hours {
        let hour_map = match hour.as_object() {
            Some(m) => m,
            None => continue,
        };
        let h_total = hour_map.get("total");
        let h_platforms = hour_map.get("platforms").and_then(Value::as_object);
        let h_heat = hour_map.get("heat").and_then(Value::as_object);
        for idx in 0..agg.len() {
            let p_name = agg[idx].name.clone();
            let src = if p_name == "total" {
                h_total.and_then(Value::as_object)
            } else {
                h_platforms.and_then(|m| m.get(&p_name)).and_then(Value::as_object)
            };
            let src_map = match src {
                Some(m) => m,
                None => continue,
            };
            let new_tokens = js_truthy_num(src_map.get("newTokens"));
            let grad_total = grad_from_value(src_map.get("gradTotal"));
            let grad_disc = grad_from_value(src_map.get("gradDiscovered"));
            agg[idx].new_tokens += new_tokens;
            agg[idx].grad_total = sum_nullable(agg[idx].grad_total, grad_total);
            agg[idx].grad_discovered =
                sum_nullable(agg[idx].grad_discovered, grad_disc);
            let label = h_heat
                .and_then(|m| m.get(&p_name))
                .and_then(Value::as_str)
                .unwrap_or("");
            if let Some((_, counts)) = heat_counts.iter_mut().find(|(n, _)| *n == p_name) {
                match label {
                    "hot" => counts[0] += 1.0,
                    "active" => counts[1] += 1.0,
                    "calm" => counts[2] += 1.0,
                    "cold" => counts[3] += 1.0,
                    _ => {}
                }
            }
        }
        let score = match h_total.and_then(Value::as_object) {
            Some(tm) => match grad_from_value(tm.get("gradTotal")) {
                Some(g) => js_truthy_num(tm.get("newTokens")) + GRAD_WEIGHT * g,
                None => f64::NEG_INFINITY,
            },
            None => f64::NEG_INFINITY,
        };
        if score > peak_score {
            peak_score = score;
            let hour_start = hour_map
                .get("hourStart")
                .cloned()
                .unwrap_or(Value::Null);
            peak = Some((hour_start, score));
        }
    }

    let mut platforms_out = Map::new();
    for a in &agg {
        let mut cell = Map::new();
        cell.insert("newTokens".to_string(), js::js_num_value(a.new_tokens));
        cell.insert("gradTotal".to_string(), num_or_null(a.grad_total));
        cell.insert(
            "gradDiscovered".to_string(),
            num_or_null(a.grad_discovered),
        );
        platforms_out.insert(a.name.clone(), Value::Object(cell));
    }
    let total_value = platforms_out
        .get("total")
        .cloned()
        .unwrap_or(Value::Null);

    let mut heat_counts_map = Map::new();
    for (name, counts) in &heat_counts {
        let mut m = Map::new();
        m.insert("hot".to_string(), js::js_num_value(counts[0]));
        m.insert("active".to_string(), js::js_num_value(counts[1]));
        m.insert("calm".to_string(), js::js_num_value(counts[2]));
        m.insert("cold".to_string(), js::js_num_value(counts[3]));
        heat_counts_map.insert(name.clone(), Value::Object(m));
    }

    let peak_hour = if peak_score.is_finite() {
        match peak {
            Some((hour_start, score)) => {
                let mut m = Map::new();
                m.insert("hourStart".to_string(), hour_start);
                m.insert("score".to_string(), js::js_num_value(score));
                Value::Object(m)
            }
            None => Value::Null,
        }
    } else {
        Value::Null
    };

    let mut out = Map::new();
    out.insert("platforms".to_string(), Value::Object(platforms_out));
    out.insert("total".to_string(), total_value);
    out.insert("heatCounts".to_string(), Value::Object(heat_counts_map));
    out.insert("peakHour".to_string(), peak_hour);
    Value::Object(out)
}

// ─────────────────────────── orchestration ───────────────────────────

#[derive(Debug, Clone)]
pub struct HourlyError {
    pub status: u16,
    pub message: String,
}

impl HourlyError {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

#[derive(Clone)]
pub struct HourlyCacheEntry {
    pub at: f64,
    pub data: Value,
}

#[derive(Clone, Default)]
pub struct HourlyStatsCache {
    inner: Arc<Mutex<Vec<(String, HourlyCacheEntry)>>>,
}

impl HourlyStatsCache {
    pub fn new() -> Self {
        Self::default()
    }

    fn get(&self, key: &str) -> Option<HourlyCacheEntry> {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, entry)| entry.clone())
    }

    fn set(&self, key: &str, entry: HourlyCacheEntry) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        match guard.iter_mut().find(|(k, _)| k == key) {
            Some((_, slot)) => *slot = entry,
            None => guard.push((key.to_string(), entry)),
        }
        while guard.len() > CACHE_MAX_ENTRIES {
            let mut oldest_idx: Option<usize> = None;
            let mut oldest_at = f64::INFINITY;
            for (idx, (_, v)) in guard.iter().enumerate() {
                if v.at < oldest_at {
                    oldest_at = v.at;
                    oldest_idx = Some(idx);
                }
            }
            match oldest_idx {
                Some(idx) => {
                    guard.remove(idx);
                }
                None => break,
            }
        }
    }
}

fn iso_err(ms: f64) -> Result<String, HourlyError> {
    iso_from_ms(ms).map_err(|err| HourlyError::new(500, err.message()))
}

fn append_cache_fields(data: Value, cached_at: String, fresh: bool) -> Value {
    let mut out = match data {
        Value::Object(map) => map,
        other => {
            let mut m = Map::new();
            m.insert("value".to_string(), other);
            m
        }
    };
    out.insert("cachedAt".to_string(), Value::String(cached_at));
    out.insert("fresh".to_string(), Value::Bool(fresh));
    Value::Object(out)
}

fn meta_prop<'a>(meta: &'a Value, key: &str) -> Option<&'a Value> {
    meta.as_object().and_then(|m| m.get(key))
}

fn truthy_prop<'a>(obj: Option<&'a Map<String, Value>>, key: &str) -> Option<&'a Value> {
    obj.and_then(|m| m.get(key)).filter(|v| js::truthy(v))
}

fn iso_or_err(ms: f64) -> Result<String, HourlyError> {
    iso_err(ms)
}

fn load_experiment_meta(
    state: &WebAppState,
    experiment_id: &str,
) -> Result<(Value, Map<String, Value>), HourlyError> {
    let q = Query::select(
        "experiments",
        "id, experiment_name, trading_mode, status, started_at, stopped_at, created_at, config",
    )
    .eq("id", Value::String(experiment_id.to_string()))
    .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => {
            if let Some(row) = resp.rows.into_iter().next() {
                let config = row
                    .as_object()
                    .and_then(|m| m.get("config"))
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                Ok((row, config))
            } else {
                Err(HourlyError::new(
                    404,
                    format!("实验不存在或查询失败: {experiment_id}"),
                ))
            }
        }
        Err(err) => Err(HourlyError::new(
            404,
            format!(
                "实验不存在或查询失败: {experiment_id}（{}）",
                err.message
            ),
        )),
    }
}

fn load_discovered_tokens(
    state: &WebAppState,
    experiment_id: &Value,
) -> Result<(Vec<Value>, bool), HourlyError> {
    let mut rows: Vec<Value> = Vec::new();
    for page in 0..TOKEN_PAGE_CAP {
        let offset = (page as i64) * TOKEN_PAGE_SIZE;
        let q = Query::select(
            "experiment_tokens",
            "token_address, platform, discovered_at",
        )
        .eq("experiment_id", experiment_id.clone())
        .order("discovered_at", true)
        .range(offset, offset + TOKEN_PAGE_SIZE - 1);
        let resp = repo::exec(state.db.as_ref(), q).map_err(|err| {
            HourlyError::new(
                500,
                format!("experiment_tokens 拉取失败（offset={offset}）: {}", err.message),
            )
        })?;
        let data = resp.rows;
        let len = data.len();
        rows.extend(data);
        if len < TOKEN_PAGE_SIZE as usize {
            return Ok((rows, false));
        }
    }
    state.logger.warn(
        "ExperimentHourlyStatsService",
        &format!(
            "experiment_tokens 超过 {} 行保护上限，截断统计",
            (TOKEN_PAGE_CAP as i64) * TOKEN_PAGE_SIZE
        ),
    );
    Ok((rows, true))
}

fn fetch_grad_window_once(
    state: &WebAppState,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
) -> Result<crate::db::DbResponse, String> {
    let iso_s = iso_from_ms(start_ms).map_err(|e| e.message().to_string())?;
    let iso_e = iso_from_ms(end_ms).map_err(|e| e.message().to_string())?;
    let mut last_err: Option<String> = None;
    for attempt in 1..=GRAD_ATTEMPTS {
        let q = Query::select_count("wss_events", "token_address, block_time")
            .eq("kind", Value::String("graduation".to_string()))
            .eq("platform", Value::String(platform.to_string()))
            .gte("block_time", Value::String(iso_s.clone()))
            .lt("block_time", Value::String(iso_e.clone()))
            .limit(GRAD_PAGE_LIMIT);
        match repo::exec(state.db.as_ref(), q) {
            Ok(resp) => return Ok(resp),
            Err(err) => {
                last_err = Some(err.message);
                if attempt < GRAD_ATTEMPTS {
                    continue;
                }
            }
        }
    }
    let msg = last_err.unwrap_or_default();
    Err(format!(
        "wss_events graduation 查询失败（{platform} {iso_s}~{iso_e}，连续 {GRAD_ATTEMPTS} 次）: {msg}"
    ))
}

fn load_grad_window(
    state: &WebAppState,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
    rows: &mut Vec<Value>,
) -> Result<(), String> {
    let resp = fetch_grad_window_once(state, platform, start_ms, end_ms)?;
    let iso_s = iso_from_ms(start_ms).map_err(|e| e.message().to_string())?;
    let iso_e = iso_from_ms(end_ms).map_err(|e| e.message().to_string())?;
    let count = match resp.count {
        Some(c) => c,
        None => {
            return Err(format!(
                "wss_events graduation count 形状异常（null）: platform={platform}"
            ))
        }
    };
    if count == 0 {
        return Ok(());
    }
    if count <= GRAD_PAGE_LIMIT {
        if resp.rows.len() as i64 != count {
            return Err(format!(
                "毕业窗口对账失配（无序页 {} ≠ count {count}）: platform={platform} {iso_s}~{iso_e}",
                resp.rows.len()
            ));
        }
        for row in resp.rows {
            let map = match row.as_object() {
                Some(m) => m,
                None => continue,
            };
            let mut item = Map::new();
            item.insert("platform".to_string(), Value::String(platform.to_string()));
            if let Some(v) = map.get("token_address") {
                item.insert("token_address".to_string(), v.clone());
            }
            if let Some(v) = map.get("block_time") {
                item.insert("block_time".to_string(), v.clone());
            }
            rows.push(Value::Object(item));
        }
        return Ok(());
    }
    if end_ms - start_ms < 1000.0 {
        return Err(format!(
            "毕业窗口二分到 ≤1s 仍 {count} 行 > 页上限（数据形状异常，宁拒不漏）: platform={platform}"
        ));
    }
    let mid = ((start_ms + end_ms) / 2.0).floor();
    load_grad_window(state, platform, start_ms, mid, rows)?;
    load_grad_window(state, platform, mid, end_ms, rows)?;
    Ok(())
}

fn load_graduations_for_platform(
    state: &WebAppState,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
) -> Result<Vec<Value>, String> {
    let mut rows: Vec<Value> = Vec::new();
    let mut s = start_ms;
    while s < end_ms {
        let e = (s + GRAD_CHUNK_MS).min(end_ms);
        load_grad_window(state, platform, s, e, &mut rows)?;
        s += GRAD_CHUNK_MS;
    }
    Ok(rows)
}

fn build_hourly_data(
    state: &WebAppState,
    experiment_id: &str,
) -> Result<Value, HourlyError> {
    let (meta, config) = load_experiment_meta(state, experiment_id)?;
    let backtest_map = config.get("backtest").and_then(Value::as_object);

    let start_opt = truthy_prop(backtest_map, "startTime");
    let (window_start_ms, window_source) = match start_opt {
        Some(v) => (js::date_get_time(Some(v)), "backtest-config"),
        None => match meta_prop(&meta, "started_at").filter(|v| js::truthy(v)) {
            Some(v) => (js::date_get_time(Some(v)), "started_at"),
            None => (js::date_get_time(meta_prop(&meta, "created_at")), "created_at"),
        },
    };

    let end_opt = truthy_prop(backtest_map, "endTime");
    let mut window_end_ms;
    let mut window_end_source;
    match end_opt {
        Some(v) => {
            window_end_ms = js::date_get_time(Some(v));
            window_end_source = "backtest-config";
        }
        None => match meta_prop(&meta, "stopped_at").filter(|v| js::truthy(v)) {
            Some(v) => {
                window_end_ms = js::date_get_time(Some(v));
                window_end_source = "stopped_at";
            }
            None => {
                window_end_ms = state.clock.now_ms();
                window_end_source = "now";
            }
        },
    }

    let mut warnings = Map::new();
    warnings.insert("windowClamped".to_string(), Value::Bool(false));
    warnings.insert("tokenRowsTruncated".to_string(), Value::Bool(false));
    warnings.insert("unplacedGraduations".to_string(), Value::from(0));
    warnings.insert("skippedTokenRows".to_string(), Value::from(0));
    warnings.insert("platformErrors".to_string(), Value::Object(Map::new()));

    if window_start_ms.is_finite()
        && window_end_ms.is_finite()
        && window_end_ms - window_start_ms > MAX_WINDOW_MS
    {
        window_end_ms = window_start_ms + MAX_WINDOW_MS;
        warnings.insert("windowClamped".to_string(), Value::Bool(true));
        window_end_source = "clamped";
    }

    let (token_universe_id, token_universe_source) = match backtest_map
        .and_then(|m| m.get("sourceExperimentId"))
        .filter(|v| js::truthy(v))
    {
        Some(v) => (
            v.clone(),
            format!("source-experiment:{}", js::to_string_js(v)),
        ),
        None => (
            Value::String(experiment_id.to_string()),
            "self".to_string(),
        ),
    };

    let mut experiment = Map::new();
    for key in [
        "id",
        "experiment_name",
        "trading_mode",
        "status",
    ] {
        if let Some(v) = meta_prop(&meta, key) {
            let out_key = match key {
                "experiment_name" => "name",
                "trading_mode" => "tradingMode",
                other => other,
            };
            experiment.insert(out_key.to_string(), v.clone());
        }
    }
    let platforms_initial = expand_platforms(config.get("platform"));
    experiment.insert(
        "platforms".to_string(),
        Value::Array(
            platforms_initial
                .iter()
                .map(|p| Value::String(p.clone()))
                .collect(),
        ),
    );
    let window_start_val = if window_start_ms.is_finite() {
        Value::String(iso_or_err(window_start_ms)?)
    } else {
        Value::Null
    };
    let window_end_val = if window_end_ms.is_finite() {
        Value::String(iso_or_err(window_end_ms)?)
    } else {
        Value::Null
    };
    experiment.insert("windowStart".to_string(), window_start_val);
    experiment.insert("windowEnd".to_string(), window_end_val);
    experiment.insert(
        "windowSource".to_string(),
        Value::String(if window_start_ms.is_finite() {
            window_source.to_string()
        } else {
            "missing".to_string()
        }),
    );
    experiment.insert(
        "windowEndSource".to_string(),
        Value::String(window_end_source.to_string()),
    );
    experiment.insert(
        "tokenUniverseSource".to_string(),
        Value::String(token_universe_source),
    );

    if !window_start_ms.is_finite()
        || !window_end_ms.is_finite()
        || window_end_ms <= window_start_ms
    {
        state.logger.warn(
            experiment_id,
            &format!(
                "时间窗不可用（start={} end={}），返回空序列",
                experiment
                    .get("windowStart")
                    .map(js::to_string_js)
                    .unwrap_or_else(|| "null".to_string()),
                experiment
                    .get("windowEnd")
                    .map(js::to_string_js)
                    .unwrap_or_else(|| "null".to_string())
            ),
        );
        let summary = build_summary(&[], &platforms_initial);
        let mut out = Map::new();
        out.insert("experiment".to_string(), Value::Object(experiment));
        out.insert("heatThresholds".to_string(), heat_thresholds_value());
        out.insert("gradWeight".to_string(), js::js_num_value(GRAD_WEIGHT));
        out.insert("hours".to_string(), Value::Array(Vec::new()));
        out.insert("summary".to_string(), summary);
        out.insert("warnings".to_string(), Value::Object(warnings));
        return Ok(Value::Object(out));
    }

    let (token_rows, truncated) =
        load_discovered_tokens(state, &token_universe_id)?;
    warnings.insert("tokenRowsTruncated".to_string(), Value::Bool(truncated));
    let tokens_by_hour = bucket_tokens_by_hour(&token_rows);
    warnings.insert(
        "skippedTokenRows".to_string(),
        Value::from(tokens_by_hour.skipped_null as i64),
    );
    let discovered: Vec<Option<Value>> = token_rows
        .iter()
        .map(|r| {
            r.as_object()
                .and_then(|m| m.get("token_address"))
                .cloned()
        })
        .collect();

    let mut seen: Vec<String> = platforms_initial.clone();
    for (_, pmap) in &tokens_by_hour.by_hour {
        for (p, _) in pmap {
            if !seen.iter().any(|x| x == p) {
                seen.push(p.clone());
            }
        }
    }
    let platforms: Vec<String> = PLATFORMS
        .iter()
        .filter(|p| seen.iter().any(|s| s == *p))
        .map(|p| p.to_string())
        .collect();
    experiment.insert(
        "platforms".to_string(),
        Value::Array(
            platforms.iter().map(|p| Value::String(p.clone())).collect(),
        ),
    );

    let mut failed: Vec<String> = Vec::new();
    let mut grad_rows: Vec<Value> = Vec::new();
    let mut platform_errors = Map::new();
    for platform in &platforms {
        match load_graduations_for_platform(
            state,
            platform,
            window_start_ms,
            window_end_ms,
        ) {
            Ok(rows) => grad_rows.extend(rows),
            Err(msg) => {
                if !failed.iter().any(|p| p == platform) {
                    failed.push(platform.clone());
                }
                platform_errors
                    .insert(platform.clone(), Value::String(msg.clone()));
                state.logger.error(
                    experiment_id,
                    &format!("毕业事件拉取失败（platform={platform}）: {msg}"),
                );
            }
        }
    }
    warnings.insert(
        "platformErrors".to_string(),
        Value::Object(platform_errors),
    );
    let grads_by_hour = bucket_graduations_by_hour(&grad_rows, &discovered);
    warnings.insert(
        "unplacedGraduations".to_string(),
        Value::from(grads_by_hour.unplaced as i64),
    );

    let hours = build_hour_series(
        window_start_ms,
        window_end_ms,
        &tokens_by_hour,
        &grads_by_hour,
        &failed,
        Some(&platforms),
    );
    let summary = build_summary(&hours, &platforms);
    let mut out = Map::new();
    out.insert("experiment".to_string(), Value::Object(experiment));
    out.insert("heatThresholds".to_string(), heat_thresholds_value());
    out.insert("gradWeight".to_string(), js::js_num_value(GRAD_WEIGHT));
    out.insert("hours".to_string(), Value::Array(hours));
    out.insert("summary".to_string(), summary);
    out.insert("warnings".to_string(), Value::Object(warnings));
    Ok(Value::Object(out))
}

/// `ExperimentHourlyStatsService.getHourlyStats(experimentId, { refresh })`.
pub fn get_hourly_stats(
    state: &WebAppState,
    experiment_id: &str,
    refresh: bool,
) -> Result<Value, HourlyError> {
    let now = state.clock.now_ms();
    if !refresh {
        if let Some(hit) = state.hourly_stats_cache.get(experiment_id) {
            if now - hit.at < CACHE_TTL_MS {
                let cached_at = iso_err(hit.at)?;
                return Ok(append_cache_fields(hit.data, cached_at, false));
            }
        }
    }
    let data = build_hourly_data(state, experiment_id)?;
    let at = state.clock.now_ms();
    state.hourly_stats_cache.set(
        experiment_id,
        HourlyCacheEntry {
            at,
            data: data.clone(),
        },
    );
    let cached_at = iso_err(at)?;
    Ok(append_cache_fields(data, cached_at, true))
}

/// `GET /api/experiment/:id/hourly-stats`.
pub fn route(state: &WebAppState, req: &Request, experiment_id: &str) -> Response {
    let refresh = matches!(qv(req, "refresh"), Some(Value::String(s)) if s == "1" || s == "true");
    match get_hourly_stats(state, experiment_id, refresh) {
        Ok(data) => {
            let mut out = Map::new();
            out.insert("success".to_string(), Value::Bool(true));
            if let Value::Object(map) = data {
                for (k, v) in map {
                    out.insert(k, v);
                }
            }
            json_response(200, &Value::Object(out))
        }
        Err(err) => error_json(err.status, &err.message),
    }
}
