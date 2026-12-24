//! Pure hourly-stats functions from `ExperimentHourlyStatsService.js` (spec
//! §4.3; orchestration HR2 belongs to richer-web M6).

use richer_core::jsnum;

use crate::time_iso;

pub const PLATFORMS: [&str; 3] = ["fourmeme", "flap", "gang"];
pub const HOUR_MS: f64 = 3_600_000.0;
pub const GRAD_CHUNK_MS: f64 = 21_600_000.0;
pub const GRAD_WEIGHT: f64 = 5.0;
pub const MAX_WINDOW_MS: f64 = 45.0 * 24.0 * HOUR_MS;

fn heat_thresholds(scope: &str) -> (f64, f64, f64) {
    match scope {
        "fourmeme" => (150.0, 60.0, 15.0),
        "flap" => (30.0, 12.0, 4.0),
        "gang" => (15.0, 6.0, 2.0),
        _ => (180.0, 70.0, 18.0), // total + fallback
    }
}

pub fn expand_platforms(raw: Option<&str>) -> Vec<&'static str> {
    match raw {
        Some("both") => vec!["fourmeme", "flap"],
        Some("gang") => vec!["gang"],
        Some("flap") => vec!["flap"],
        Some("fourmeme") => vec!["fourmeme"],
        _ => vec!["fourmeme"],
    }
}

pub fn compute_heat_label(scope: &str, new_tokens: Option<f64>, grad_total: Option<f64>) -> Option<&'static str> {
    let grad = grad_total?;
    let (hot, active, calm) = heat_thresholds(scope);
    let score = new_tokens.unwrap_or(0.0) + GRAD_WEIGHT * grad;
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

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TokenHourRow {
    pub platform: Option<String>,
    pub discovered_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct GradHourRow {
    pub platform: Option<String>,
    pub token_address: Option<String>,
    pub block_time: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct HourPlatformCounts {
    pub entries: Vec<(String, f64)>,
}

impl HourPlatformCounts {
    pub fn get(&self, p: &str) -> f64 {
        self.entries
            .iter()
            .find(|(k, _)| k == p)
            .map(|(_, v)| *v)
            .unwrap_or(0.0)
    }
    fn add(&mut self, p: &str, n: f64) {
        if let Some(slot) = self.entries.iter_mut().find(|(k, _)| k == p) {
            slot.1 += n;
        } else {
            self.entries.push((p.to_string(), n));
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TokensByHour {
    pub buckets: Vec<(f64, HourPlatformCounts)>,
}

impl TokensByHour {
    pub fn get(&self, hour: f64) -> Option<&HourPlatformCounts> {
        self.buckets.iter().find(|(h, _)| *h == hour).map(|(_, v)| v)
    }
    fn bucket_mut(&mut self, hour: f64) -> &mut HourPlatformCounts {
        if let Some(pos) = self.buckets.iter().position(|(h, _)| *h == hour) {
            return &mut self.buckets[pos].1;
        }
        self.buckets.push((hour, HourPlatformCounts::default()));
        let idx = self.buckets.len() - 1;
        &mut self.buckets[idx].1
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct GradCounts {
    pub total: f64,
    pub discovered: f64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct HourPlatformGrad {
    pub entries: Vec<(String, GradCounts)>,
}

impl HourPlatformGrad {
    pub fn get(&self, p: &str) -> Option<GradCounts> {
        self.entries.iter().find(|(k, _)| k == p).map(|(_, v)| *v)
    }
    fn add(&mut self, p: &str, total: f64, discovered: f64) {
        if let Some(slot) = self.entries.iter_mut().find(|(k, _)| k == p) {
            slot.1.total += total;
            slot.1.discovered += discovered;
        } else {
            self.entries
                .push((p.to_string(), GradCounts { total, discovered }));
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct GradsByHour {
    pub buckets: Vec<(f64, HourPlatformGrad)>,
}

impl GradsByHour {
    pub fn get(&self, hour: f64) -> Option<&HourPlatformGrad> {
        self.buckets.iter().find(|(h, _)| *h == hour).map(|(_, v)| v)
    }
    fn bucket_mut(&mut self, hour: f64) -> &mut HourPlatformGrad {
        if let Some(pos) = self.buckets.iter().position(|(h, _)| *h == hour) {
            return &mut self.buckets[pos].1;
        }
        self.buckets.push((hour, HourPlatformGrad::default()));
        let idx = self.buckets.len() - 1;
        &mut self.buckets[idx].1
    }
}

fn truthy_str(s: &Option<String>) -> Option<&str> {
    match s {
        Some(v) if !v.is_empty() => Some(v.as_str()),
        _ => None,
    }
}

fn floor_hour(ms: f64) -> f64 {
    jsnum::floor(ms / HOUR_MS) * HOUR_MS
}

pub fn bucket_tokens_by_hour(rows: &[TokenHourRow]) -> (TokensByHour, usize) {
    let mut by_hour = TokensByHour::default();
    let mut skipped = 0usize;
    for row in rows {
        let ms = match truthy_str(&row.discovered_at) {
            Some(s) => time_iso::js_date_parse_ms(s),
            None => f64::NAN,
        };
        if !ms.is_finite() {
            skipped += 1;
            continue;
        }
        let h = floor_hour(ms);
        let p = truthy_str(&row.platform).unwrap_or("fourmeme");
        by_hour.bucket_mut(h).add(p, 1.0);
    }
    (by_hour, skipped)
}

pub fn bucket_graduations_by_hour(
    rows: &[GradHourRow],
    discovered_set: &std::collections::HashSet<String>,
) -> (GradsByHour, usize) {
    let mut by_hour = GradsByHour::default();
    let mut unplaced = 0usize;
    for row in rows {
        let ms = match truthy_str(&row.block_time) {
            Some(s) => time_iso::js_date_parse_ms(s),
            None => f64::NAN,
        };
        if !ms.is_finite() {
            unplaced += 1;
            continue;
        }
        let h = floor_hour(ms);
        let p = truthy_str(&row.platform).unwrap_or("fourmeme");
        let is_disc = row
            .token_address
            .as_ref()
            .map(|a| discovered_set.contains(a))
            .unwrap_or(false);
        by_hour.bucket_mut(h).add(p, 1.0, if is_disc { 1.0 } else { 0.0 });
    }
    (by_hour, unplaced)
}

#[derive(Debug, Clone, PartialEq)]
pub struct HourCell {
    pub new_tokens: f64,
    pub grad_total: Option<f64>,
    pub grad_discovered: Option<f64>,
}

impl HourCell {
    fn zero() -> Self {
        Self {
            new_tokens: 0.0,
            grad_total: Some(0.0),
            grad_discovered: Some(0.0),
        }
    }
}

pub fn sum_nullable(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x + y),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct HourPoint {
    pub hour_start: String,
    pub hour_ms: f64,
    pub platforms: Vec<(String, HourCell)>,
    pub total: HourCell,
    pub heat: Vec<(String, Option<&'static str>)>,
}

impl HourPoint {
    pub fn platform_cell(&self, p: &str) -> Option<&HourCell> {
        self.platforms
            .iter()
            .find(|(k, _)| k == p)
            .map(|(_, c)| c)
    }
    pub fn heat_of(&self, p: &str) -> Option<&'static str> {
        self.heat
            .iter()
            .find(|(k, _)| k == p)
            .and_then(|(_, h)| *h)
    }
}

pub fn build_hour_series(
    start_ms: f64,
    end_ms: f64,
    tokens_by_hour: &TokensByHour,
    grads_by_hour: &GradsByHour,
    failed_grad_platforms: &[String],
    platform_list: Option<&[String]>,
) -> Vec<HourPoint> {
    if end_ms <= start_ms {
        return Vec::new();
    }
    let first = floor_hour(start_ms);
    let last = floor_hour(end_ms - 1.0);
    let mut out = Vec::new();
    let mut h = first;
    while h <= last {
        let tmap = tokens_by_hour.get(h);
        let gmap = grads_by_hour.get(h);
        let keys: Vec<String> = match platform_list {
            Some(list) if !list.is_empty() => list.to_vec(),
            _ => {
                let mut set: Vec<String> = Vec::new();
                let mut add = |k: &str| {
                    if !set.iter().any(|x| x == k) {
                        set.push(k.to_string());
                    }
                };
                if let Some(m) = tmap {
                    for (k, _) in &m.entries {
                        add(k);
                    }
                }
                if let Some(m) = gmap {
                    for (k, _) in &m.entries {
                        add(k);
                    }
                }
                for f in failed_grad_platforms {
                    add(f);
                }
                set
            }
        };
        let mut platforms: Vec<(String, HourCell)> = Vec::new();
        let mut total = HourCell::zero();
        for p in &keys {
            let new_tokens = tmap.map(|m| m.get(p)).unwrap_or(0.0);
            let g = gmap.and_then(|m| m.get(p));
            let (grad_total, grad_disc) = if failed_grad_platforms.iter().any(|f| f == p) {
                (None, None)
            } else {
                (
                    Some(g.map(|x| x.total).unwrap_or(0.0)),
                    Some(g.map(|x| x.discovered).unwrap_or(0.0)),
                )
            };
            let cell = HourCell {
                new_tokens,
                grad_total,
                grad_discovered: grad_disc,
            };
            total.new_tokens += new_tokens;
            total.grad_total = sum_nullable(total.grad_total, grad_total);
            total.grad_discovered = sum_nullable(total.grad_discovered, grad_disc);
            platforms.push((p.clone(), cell));
        }
        let mut heat: Vec<(String, Option<&'static str>)> = Vec::new();
        for (p, cell) in &platforms {
            heat.push((
                p.clone(),
                compute_heat_label(p, Some(cell.new_tokens), cell.grad_total),
            ));
        }
        heat.push((
            "total".to_string(),
            compute_heat_label("total", Some(total.new_tokens), total.grad_total),
        ));
        let iso = time_iso::to_iso_string(h).unwrap_or_else(|_| "Invalid Date".to_string());
        out.push(HourPoint {
            hour_start: iso,
            hour_ms: h,
            platforms,
            total,
            heat,
        });
        h += HOUR_MS;
    }
    out
}

pub fn merge_hour_buckets(hours: &[HourPoint], granularity_hours: Option<f64>) -> Vec<HourPoint> {
    let g = match granularity_hours {
        Some(x) if x.is_finite() && x != 0.0 => x,
        _ => 1.0,
    };
    let gran_hours = {
        let f = jsnum::floor(g);
        if f.is_nan() || f < 1.0 { 1.0 } else { f }
    };
    let gran_ms = gran_hours * HOUR_MS;
    let mut buckets: Vec<(f64, Vec<(String, HourCell)>, HourCell)> = Vec::new();
    for row in hours {
        let ms = time_iso::js_date_parse_ms(&row.hour_start);
        if !ms.is_finite() {
            continue;
        }
        let bucket = jsnum::floor(ms / gran_ms) * gran_ms;
        let idx = match buckets.iter().position(|(b, _, _)| *b == bucket) {
            Some(i) => i,
            None => {
                buckets.push((bucket, Vec::new(), HourCell::zero()));
                buckets.len() - 1
            }
        };
        let (_, plats, total) = &mut buckets[idx];
        for (p, cell) in &row.platforms {
            if let Some(slot) = plats.iter_mut().find(|(k, _)| k == p) {
                slot.1.new_tokens += cell.new_tokens;
                slot.1.grad_total = sum_nullable(slot.1.grad_total, cell.grad_total);
                slot.1.grad_discovered =
                    sum_nullable(slot.1.grad_discovered, cell.grad_discovered);
            } else {
                plats.push((p.clone(), cell.clone()));
            }
        }
        total.new_tokens += row.total.new_tokens;
        total.grad_total = sum_nullable(total.grad_total, row.total.grad_total);
        total.grad_discovered =
            sum_nullable(total.grad_discovered, row.total.grad_discovered);
    }
    buckets.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    buckets
        .into_iter()
        .map(|(ms, plats, total)| {
            let mut heat: Vec<(String, Option<&'static str>)> = Vec::new();
            for (p, cell) in &plats {
                heat.push((
                    p.clone(),
                    compute_heat_label(p, Some(cell.new_tokens), cell.grad_total),
                ));
            }
            heat.push((
                "total".to_string(),
                compute_heat_label("total", Some(total.new_tokens), total.grad_total),
            ));
            let iso = time_iso::to_iso_string(ms).unwrap_or_else(|_| "Invalid Date".to_string());
            HourPoint {
                hour_start: iso,
                hour_ms: ms,
                platforms: plats,
                total,
                heat,
            }
        })
        .collect()
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct HeatCounts {
    pub hot: usize,
    pub active: usize,
    pub calm: usize,
    pub cold: usize,
}

impl HeatCounts {
    fn inc(&mut self, label: &str) {
        match label {
            "hot" => self.hot += 1,
            "active" => self.active += 1,
            "calm" => self.calm += 1,
            "cold" => self.cold += 1,
            _ => {}
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PeakHour {
    pub hour_start: String,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HourSummary {
    /// Includes `total` key first (same object as `total` in JS).
    pub platforms: Vec<(String, HourCell)>,
    pub total: HourCell,
    pub heat_counts: Vec<(String, HeatCounts)>,
    pub peak_hour: Option<PeakHour>,
}

pub fn build_summary(hours: &[HourPoint], platforms: &[String]) -> HourSummary {
    let mut agg: Vec<(String, HourCell)> = Vec::new();
    agg.push(("total".to_string(), HourCell::zero()));
    for p in platforms {
        if !agg.iter().any(|(k, _)| k == p) {
            agg.push((p.clone(), HourCell::zero()));
        }
    }
    let mut heat_counts: Vec<(String, HeatCounts)> = agg
        .iter()
        .map(|(k, _)| (k.clone(), HeatCounts::default()))
        .collect();
    let mut peak: Option<PeakHour> = None;
    for h in hours {
        for (p, cell) in agg.iter_mut() {
            let src = if p == "total" {
                Some(&h.total)
            } else {
                h.platform_cell(p)
            };
            let src = match src {
                Some(c) => c,
                None => continue,
            };
            cell.new_tokens += src.new_tokens;
            cell.grad_total = sum_nullable(cell.grad_total, src.grad_total);
            cell.grad_discovered = sum_nullable(cell.grad_discovered, src.grad_discovered);
            if let Some(label) = h.heat_of(p) {
                if let Some(hc) = heat_counts.iter_mut().find(|(k, _)| k == p) {
                    hc.1.inc(label);
                }
            }
        }
        let score = match h.total.grad_total {
            Some(g) => h.total.new_tokens + GRAD_WEIGHT * g,
            None => f64::NEG_INFINITY,
        };
        let replace = match &peak {
            None => true,
            Some(prev) => score > prev.score,
        };
        if replace {
            peak = Some(PeakHour {
                hour_start: h.hour_start.clone(),
                score,
            });
        }
    }
    let peak_hour = peak.filter(|p| p.score.is_finite());
    let total = agg
        .iter()
        .find(|(k, _)| k == "total")
        .map(|(_, v)| v.clone())
        .unwrap_or_else(HourCell::zero);
    HourSummary {
        platforms: agg,
        total,
        heat_counts,
        peak_hour,
    }
}
