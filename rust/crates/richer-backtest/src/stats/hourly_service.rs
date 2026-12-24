//! Orchestration layer of `ExperimentHourlyStatsService.getHourlyStats`
//! (spec §4.3 / HR2). DB access is injected through `HourlyBackend`; pure
//! bucketing/assembly reuses `hourly_pure`.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use richer_core::jsnum;

use crate::logging::{LogLevel, Logger};
use crate::runtime::Sleeper;
use crate::stats::hourly_pure::{self, GradHourRow, HourPoint, HourSummary, TokenHourRow};
use crate::time_iso::to_iso_string;

pub const TOKEN_PAGE_SIZE: f64 = 1000.0;
pub const TOKEN_PAGE_CAP: usize = 30;
pub const GRAD_PAGE_LIMIT: f64 = 1000.0;
pub const GRAD_ATTEMPTS: usize = 3;
pub const CACHE_TTL_MS: f64 = 60_000.0;
pub const CACHE_MAX_ENTRIES: usize = 32;

#[derive(Debug, Clone)]
pub enum HourlyQueryOp {
    Select { cols: String, count_exact: bool },
    Eq(String, String),
    Gte(String, String),
    Lt(String, String),
    Order { col: String, ascending: bool },
    Range(f64, f64),
    Limit(f64),
}

fn jnum(x: f64) -> Value {
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Serialize an op in the harness `fake.calls[].ops` shape.
pub fn op_to_json(op: &HourlyQueryOp) -> Value {
    match op {
        HourlyQueryOp::Select { cols, count_exact } => {
            let opts = if *count_exact {
                let mut m = Map::new();
                m.insert("count".to_string(), Value::String("exact".to_string()));
                Value::Object(m)
            } else {
                Value::Null
            };
            json!(["select", cols, opts])
        }
        HourlyQueryOp::Eq(c, v) => json!(["eq", c, v]),
        HourlyQueryOp::Gte(c, v) => json!(["gte", c, v]),
        HourlyQueryOp::Lt(c, v) => json!(["lt", c, v]),
        HourlyQueryOp::Order { col, ascending } => {
            let mut m = Map::new();
            m.insert("ascending".to_string(), Value::Bool(*ascending));
            json!(["order", col, Value::Object(m)])
        }
        HourlyQueryOp::Range(a, b) => json!(["range", jnum(*a), jnum(*b)]),
        HourlyQueryOp::Limit(n) => json!(["limit", jnum(*n)]),
    }
}

#[derive(Debug, Clone)]
pub struct HourlyCall {
    pub table: String,
    pub ops: Vec<HourlyQueryOp>,
}

pub fn call_to_json(call: &HourlyCall) -> Value {
    let ops: Vec<Value> = call.ops.iter().map(op_to_json).collect();
    json!({"table": call.table, "ops": ops})
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryMode {
    Many,
    Single,
}

#[derive(Debug, Clone, Default)]
pub struct HourlyQueryResult {
    /// `None` = JS null/undefined (not an array).
    pub data: Option<Vec<Value>>,
    /// `None` = count absent/undefined; `Some(None)` = count null.
    pub count: Option<Option<f64>>,
    pub error: Option<String>,
}

pub trait HourlyBackend {
    fn execute(&mut self, call: &HourlyCall, mode: QueryMode) -> HourlyQueryResult;
}

fn call(table: &str, ops: Vec<HourlyQueryOp>) -> HourlyCall {
    HourlyCall {
        table: table.to_string(),
        ops,
    }
}

fn js_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn value_date_ms(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => n
            .as_f64()
            .map(|x| if x.is_finite() { x.trunc() } else { f64::NAN })
            .unwrap_or(f64::NAN),
        Some(Value::String(s)) => crate::time_iso::js_date_parse_ms(s),
        Some(Value::Array(items)) => {
            let mut parts = Vec::new();
            for it in items {
                match it {
                    Value::Null => parts.push(String::new()),
                    Value::String(s) => parts.push(s.clone()),
                    other => parts.push(other.to_string()),
                }
            }
            crate::time_iso::js_date_parse_ms(&parts.join(","))
        }
        Some(Value::Object(_)) => f64::NAN,
    }
}

fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n
            .as_f64()
            .map(jsnum::number_to_string)
            .unwrap_or_else(|| "NaN".to_string()),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

fn iso_or_err(ms: f64) -> Result<String, String> {
    to_iso_string(ms)
}

pub struct HourlyCtx<'a> {
    pub now_ms: f64,
    pub sleeper: &'a dyn Sleeper,
}

#[derive(Clone)]
struct CacheEntry {
    at: f64,
    data: Value,
}

/// Error carrying optional HTTP-like status (`_loadExperimentMeta` sets 404;
/// token fetch failures stay status-less -> route maps to 500).
#[derive(Debug, Clone, PartialEq)]
pub struct HourlyServiceError {
    pub message: String,
    pub status: Option<u16>,
}

impl HourlyServiceError {
    pub fn new(message: impl Into<String>, status: Option<u16>) -> Self {
        Self {
            message: message.into(),
            status,
        }
    }
    pub fn status(&self) -> Option<u16> {
        self.status
    }
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for HourlyServiceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for HourlyServiceError {}

impl From<String> for HourlyServiceError {
    fn from(message: String) -> Self {
        Self {
            message,
            status: None,
        }
    }
}

pub struct HourlyStatsService<'a> {
    cache: Vec<(String, CacheEntry)>,
    logger: &'a dyn Logger,
}

fn cell_json(new_tokens: f64, grad_total: Option<f64>, grad_discovered: Option<f64>) -> Value {
    let mut m = Map::new();
    m.insert("newTokens".to_string(), jnum(new_tokens));
    m.insert(
        "gradTotal".to_string(),
        grad_total.map(jnum).unwrap_or(Value::Null),
    );
    m.insert(
        "gradDiscovered".to_string(),
        grad_discovered.map(jnum).unwrap_or(Value::Null),
    );
    Value::Object(m)
}

fn hour_json(h: &HourPoint) -> Value {
    let mut platforms = Map::new();
    for (p, c) in &h.platforms {
        platforms.insert(p.clone(), cell_json(c.new_tokens, c.grad_total, c.grad_discovered));
    }
    let mut heat = Map::new();
    for (p, label) in &h.heat {
        heat.insert(
            p.clone(),
            label.map(|s| Value::String(s.to_string())).unwrap_or(Value::Null),
        );
    }
    let mut m = Map::new();
    m.insert("hourStart".to_string(), Value::String(h.hour_start.clone()));
    m.insert("platforms".to_string(), Value::Object(platforms));
    m.insert(
        "total".to_string(),
        cell_json(h.total.new_tokens, h.total.grad_total, h.total.grad_discovered),
    );
    m.insert("heat".to_string(), Value::Object(heat));
    Value::Object(m)
}

fn summary_json(s: &HourSummary) -> Value {
    let mut platforms = Map::new();
    for (p, c) in &s.platforms {
        platforms.insert(p.clone(), cell_json(c.new_tokens, c.grad_total, c.grad_discovered));
    }
    let mut heat_counts = Map::new();
    for (p, hc) in &s.heat_counts {
        let mut m = Map::new();
        m.insert("hot".to_string(), jnum(hc.hot as f64));
        m.insert("active".to_string(), jnum(hc.active as f64));
        m.insert("calm".to_string(), jnum(hc.calm as f64));
        m.insert("cold".to_string(), jnum(hc.cold as f64));
        heat_counts.insert(p.clone(), Value::Object(m));
    }
    let peak = match &s.peak_hour {
        Some(p) => {
            let mut m = Map::new();
            m.insert("hourStart".to_string(), Value::String(p.hour_start.clone()));
            m.insert("score".to_string(), jnum(p.score));
            Value::Object(m)
        }
        None => Value::Null,
    };
    let mut m = Map::new();
    m.insert("platforms".to_string(), Value::Object(platforms));
    m.insert(
        "total".to_string(),
        cell_json(s.total.new_tokens, s.total.grad_total, s.total.grad_discovered),
    );
    m.insert("heatCounts".to_string(), Value::Object(heat_counts));
    m.insert("peakHour".to_string(), peak);
    Value::Object(m)
}

fn heat_thresholds_json() -> Value {
    json!({
        "fourmeme": {"hot": 150, "active": 60, "calm": 15},
        "flap": {"hot": 30, "active": 12, "calm": 4},
        "gang": {"hot": 15, "active": 6, "calm": 2},
        "total": {"hot": 180, "active": 70, "calm": 18},
    })
}


impl<'a> HourlyStatsService<'a> {
    pub fn new(logger: &'a dyn Logger) -> Self {
        Self {
            cache: Vec::new(),
            logger,
        }
    }

    pub fn get_hourly_stats(
        &mut self,
        backend: &mut dyn HourlyBackend,
        ctx: &HourlyCtx,
        experiment_id: &str,
        refresh: bool,
    ) -> Result<Value, HourlyServiceError> {
        let hit = self
            .cache
            .iter()
            .find(|(k, _)| k == experiment_id)
            .map(|(_, e)| e.clone());
        if !refresh {
            if let Some(h) = &hit {
                if ctx.now_ms - h.at < CACHE_TTL_MS {
                    return Ok(with_cache_fields(
                        &h.data,
                        to_iso_string(h.at)
                            .map_err(|e| HourlyServiceError::new(e, None))?,
                        false,
                    ));
                }
            }
        }
        let data = self.build(backend, ctx, experiment_id)?;
        let at = ctx.now_ms;
        if let Some(slot) = self.cache.iter_mut().find(|(k, _)| k == experiment_id) {
            slot.1 = CacheEntry {
                at,
                data: data.clone(),
            };
        } else {
            self.cache.push((
                experiment_id.to_string(),
                CacheEntry {
                    at,
                    data: data.clone(),
                },
            ));
        }
        while self.cache.len() > CACHE_MAX_ENTRIES {
            let mut oldest_idx = 0usize;
            let mut oldest_at = f64::INFINITY;
            for (i, (_, e)) in self.cache.iter().enumerate() {
                if e.at < oldest_at {
                    oldest_at = e.at;
                    oldest_idx = i;
                }
            }
            self.cache.remove(oldest_idx);
        }
        Ok(with_cache_fields(
            &data,
            to_iso_string(at).map_err(|e| HourlyServiceError::new(e, None))?,
            true,
        ))
    }

    fn build(
        &mut self,
        backend: &mut dyn HourlyBackend,
        ctx: &HourlyCtx,
        experiment_id: &str,
    ) -> Result<Value, HourlyServiceError> {
        // experiments single
        let meta_call = call(
            "experiments",
            vec![
                HourlyQueryOp::Select {
                    cols: "id, experiment_name, trading_mode, status, started_at, stopped_at, created_at, config".to_string(),
                    count_exact: false,
                },
                HourlyQueryOp::Eq("id".to_string(), experiment_id.to_string()),
            ],
        );
        let meta_res = backend.execute(&meta_call, QueryMode::Single);
        let meta = match (&meta_res.error, meta_res.data.as_ref().and_then(|d| d.first())) {
            (None, Some(row)) => row.clone(),
            (err, _) => {
                let suffix = match err {
                    Some(msg) => format!("（{}）", msg),
                    None => String::new(),
                };
                return Err(HourlyServiceError::new(
                    format!("实验不存在或查询失败: {}{}", experiment_id, suffix),
                    Some(404),
                ));
            }
        };
        let config = meta
            .get("config")
            .filter(|v| js_truthy(Some(v)))
            .cloned()
            .unwrap_or_else(|| json!({}));
        let config_obj = config.as_object().cloned().unwrap_or_default();
        let backtest = config_obj
            .get("backtest")
            .filter(|v| js_truthy(Some(v)))
            .cloned()
            .unwrap_or_else(|| json!({}));
        let backtest_obj = backtest.as_object().cloned().unwrap_or_default();

        let window_source: String;
        let window_start_ms: f64;
        if js_truthy(backtest_obj.get("startTime")) {
            window_start_ms = value_date_ms(backtest_obj.get("startTime"));
            window_source = "backtest-config".to_string();
        } else if js_truthy(meta.get("started_at")) {
            window_start_ms = value_date_ms(meta.get("started_at"));
            window_source = "started_at".to_string();
        } else {
            window_start_ms = value_date_ms(meta.get("created_at"));
            window_source = "created_at".to_string();
        }

        let mut window_end_source: String;
        let mut window_end_ms: f64;
        if js_truthy(backtest_obj.get("endTime")) {
            window_end_ms = value_date_ms(backtest_obj.get("endTime"));
            window_end_source = "backtest-config".to_string();
        } else if js_truthy(meta.get("stopped_at")) {
            window_end_ms = value_date_ms(meta.get("stopped_at"));
            window_end_source = "stopped_at".to_string();
        } else {
            window_end_ms = ctx.now_ms;
            window_end_source = "now".to_string();
        }

        let mut window_clamped = false;
        if window_start_ms.is_finite()
            && window_end_ms.is_finite()
            && window_end_ms - window_start_ms > hourly_pure::MAX_WINDOW_MS
        {
            window_end_ms = window_start_ms + hourly_pure::MAX_WINDOW_MS;
            window_clamped = true;
            window_end_source = "clamped".to_string();
        }

        let source_experiment = backtest_obj.get("sourceExperimentId");
        let token_universe_id = if js_truthy(source_experiment) {
            js_string(source_experiment.unwrap_or(&Value::Null))
        } else {
            experiment_id.to_string()
        };
        let token_universe_source = if js_truthy(source_experiment) {
            format!(
                "source-experiment:{}",
                js_string(source_experiment.unwrap_or(&Value::Null))
            )
        } else {
            "self".to_string()
        };

        let initial_platforms: Vec<String> = hourly_pure::expand_platforms(
            config_obj.get("platform").and_then(|v| v.as_str()),
        )
        .into_iter()
        .map(|s| s.to_string())
        .collect();

        let mut experiment_info = Map::new();
        experiment_info.insert(
            "id".to_string(),
            meta.get("id").cloned().unwrap_or(Value::Null),
        );
        experiment_info.insert(
            "name".to_string(),
            meta.get("experiment_name").cloned().unwrap_or(Value::Null),
        );
        experiment_info.insert(
            "tradingMode".to_string(),
            meta.get("trading_mode").cloned().unwrap_or(Value::Null),
        );
        experiment_info.insert(
            "status".to_string(),
            meta.get("status").cloned().unwrap_or(Value::Null),
        );
        experiment_info.insert(
            "platforms".to_string(),
            Value::Array(initial_platforms.iter().cloned().map(Value::String).collect()),
        );
        experiment_info.insert(
            "windowStart".to_string(),
            if window_start_ms.is_finite() {
                Value::String(iso_or_err(window_start_ms)?)
            } else {
                Value::Null
            },
        );
        experiment_info.insert(
            "windowEnd".to_string(),
            if window_end_ms.is_finite() {
                Value::String(iso_or_err(window_end_ms)?)
            } else {
                Value::Null
            },
        );
        experiment_info.insert(
            "windowSource".to_string(),
            Value::String(if window_start_ms.is_finite() {
                window_source.clone()
            } else {
                "missing".to_string()
            }),
        );
        experiment_info.insert(
            "windowEndSource".to_string(),
            Value::String(window_end_source.clone()),
        );
        experiment_info.insert(
            "tokenUniverseSource".to_string(),
            Value::String(token_universe_source),
        );

        let mut warnings = Map::new();
        warnings.insert("windowClamped".to_string(), Value::Bool(window_clamped));
        warnings.insert("tokenRowsTruncated".to_string(), Value::Bool(false));
        warnings.insert("unplacedGraduations".to_string(), jnum(0.0));
        warnings.insert("skippedTokenRows".to_string(), jnum(0.0));
        warnings.insert("platformErrors".to_string(), Value::Object(Map::new()));

        if !window_start_ms.is_finite()
            || !window_end_ms.is_finite()
            || window_end_ms <= window_start_ms
        {
            let ws_disp = experiment_info
                .get("windowStart")
                .and_then(|v| v.as_str())
                .unwrap_or("null");
            let we_disp = experiment_info
                .get("windowEnd")
                .and_then(|v| v.as_str())
                .unwrap_or("null");
            self.logger.log(
                LogLevel::Warn,
                Some(experiment_id),
                "ExperimentHourlyStatsService",
                &format!(
                    "时间窗不可用（start={} end={}），返回空序列",
                    ws_disp, we_disp
                ),
            );
            let summary = hourly_pure::build_summary(&[], &initial_platforms);
            let mut out = Map::new();
            out.insert("experiment".to_string(), Value::Object(experiment_info));
            out.insert("heatThresholds".to_string(), heat_thresholds_json());
            out.insert("gradWeight".to_string(), jnum(hourly_pure::GRAD_WEIGHT));
            out.insert("hours".to_string(), Value::Array(Vec::new()));
            out.insert("summary".to_string(), summary_json(&summary));
            out.insert("warnings".to_string(), Value::Object(warnings));
            return Ok(Value::Object(out));
        }

        // ① tokens: paginated experiment_tokens
        let mut token_rows_raw: Vec<Value> = Vec::new();
        let mut truncated = false;
        let mut page = 0usize;
        loop {
            if page >= TOKEN_PAGE_CAP {
                truncated = true;
                break;
            }
            let offset = (page as f64) * TOKEN_PAGE_SIZE;
            let q = call(
                "experiment_tokens",
                vec![
                    HourlyQueryOp::Select {
                        cols: "token_address, platform, discovered_at".to_string(),
                        count_exact: false,
                    },
                    HourlyQueryOp::Eq("experiment_id".to_string(), token_universe_id.clone()),
                    HourlyQueryOp::Order {
                        col: "discovered_at".to_string(),
                        ascending: true,
                    },
                    HourlyQueryOp::Range(offset, offset + TOKEN_PAGE_SIZE - 1.0),
                ],
            );
            let res = backend.execute(&q, QueryMode::Many);
            if let Some(msg) = &res.error {
                return Err(HourlyServiceError::new(
                    format!(
                        "experiment_tokens 拉取失败（offset={}）: {}",
                        jsnum::number_to_string(offset),
                        msg
                    ),
                    None,
                ));
            }
            let data = res.data.unwrap_or_default();
            let n = data.len();
            token_rows_raw.extend(data);
            if (n as f64) < TOKEN_PAGE_SIZE {
                break;
            }
            page += 1;
        }
        warnings.insert("tokenRowsTruncated".to_string(), Value::Bool(truncated));
        if truncated {
            self.logger.log(
                LogLevel::Warn,
                Some(token_universe_id.as_str()),
                "ExperimentHourlyStatsService",
                &format!(
                    "experiment_tokens 超过 {} 行保护上限，截断统计",
                    jsnum::number_to_string(
                        TOKEN_PAGE_CAP as f64 * TOKEN_PAGE_SIZE
                    )
                ),
            );
        }

        let token_rows: Vec<TokenHourRow> = token_rows_raw
            .iter()
            .map(|r| TokenHourRow {
                platform: r.get("platform").and_then(|v| v.as_str()).map(|s| s.to_string()),
                discovered_at: r
                    .get("discovered_at")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
            })
            .collect();
        let (tokens_by_hour, skipped) = hourly_pure::bucket_tokens_by_hour(&token_rows);
        warnings.insert("skippedTokenRows".to_string(), jnum(skipped as f64));

        let discovered_set: HashSet<String> = token_rows_raw
            .iter()
            .filter_map(|r| r.get("token_address").and_then(|v| v.as_str()))
            .map(|s| s.to_string())
            .collect();

        // platforms = config expand ∪ tokensActuallySeen, filtered by PLATFORMS order
        let mut seen: HashSet<String> = initial_platforms.iter().cloned().collect();
        for (_, pmap) in &tokens_by_hour.buckets {
            for (p, _) in &pmap.entries {
                seen.insert(p.clone());
            }
        }
        let platforms: Vec<String> = hourly_pure::PLATFORMS
            .iter()
            .filter(|p| seen.contains(**p))
            .map(|p| p.to_string())
            .collect();
        experiment_info.insert(
            "platforms".to_string(),
            Value::Array(platforms.iter().cloned().map(Value::String).collect()),
        );

        // ② graduations per platform (errors swallowed per platform)
        let mut failed: Vec<String> = Vec::new();
        let mut platform_errors: Vec<(String, String)> = Vec::new();
        let mut grad_rows: Vec<GradHourRow> = Vec::new();
        for platform in &platforms {
            match load_graduations_for_platform(
                backend,
                ctx,
                platform,
                window_start_ms,
                window_end_ms,
            ) {
                Ok(rows) => grad_rows.extend(rows),
                Err(msg) => {
                    self.logger.log(
                        LogLevel::Error,
                        Some(experiment_id),
                        "ExperimentHourlyStatsService",
                        &format!("毕业事件拉取失败（platform={}）: {}", platform, msg),
                    );
                    failed.push(platform.clone());
                    platform_errors.push((platform.clone(), msg));
                }
            }
        }
        let (grads_by_hour, unplaced) =
            hourly_pure::bucket_graduations_by_hour(&grad_rows, &discovered_set);
        warnings.insert("unplacedGraduations".to_string(), jnum(unplaced as f64));
        let mut pe_map = Map::new();
        for (p, msg) in platform_errors {
            pe_map.insert(p, Value::String(msg));
        }
        warnings.insert("platformErrors".to_string(), Value::Object(pe_map));

        // ③ assemble
        let hours = hourly_pure::build_hour_series(
            window_start_ms,
            window_end_ms,
            &tokens_by_hour,
            &grads_by_hour,
            &failed,
            Some(&platforms),
        );
        let summary = hourly_pure::build_summary(&hours, &platforms);
        let hours_json: Vec<Value> = hours.iter().map(hour_json).collect();

        let mut out = Map::new();
        out.insert("experiment".to_string(), Value::Object(experiment_info));
        out.insert("heatThresholds".to_string(), heat_thresholds_json());
        out.insert("gradWeight".to_string(), jnum(hourly_pure::GRAD_WEIGHT));
        out.insert("hours".to_string(), Value::Array(hours_json));
        out.insert("summary".to_string(), summary_json(&summary));
        out.insert("warnings".to_string(), Value::Object(warnings));
        Ok(Value::Object(out))
    }
}

fn with_cache_fields(data: &Value, cached_at: String, fresh: bool) -> Value {
    let mut m = data.as_object().cloned().unwrap_or_default();
    m.insert("cachedAt".to_string(), Value::String(cached_at));
    m.insert("fresh".to_string(), Value::Bool(fresh));
    Value::Object(m)
}

struct GradRowsResult {
    data: Option<Vec<Value>>,
    count: Option<Option<f64>>,
}

fn fetch_grad_window_once(
    backend: &mut dyn HourlyBackend,
    ctx: &HourlyCtx,
    platform: &str,
    s: f64,
    e: f64,
) -> Result<GradRowsResult, String> {
    let iso_s = iso_or_err(s)?;
    let iso_e = iso_or_err(e)?;
    let mut last_err: Option<String> = None;
    for attempt in 1..=GRAD_ATTEMPTS {
        let q = call(
            "wss_events",
            vec![
                HourlyQueryOp::Select {
                    cols: "token_address, block_time".to_string(),
                    count_exact: true,
                },
                HourlyQueryOp::Eq("kind".to_string(), "graduation".to_string()),
                HourlyQueryOp::Eq("platform".to_string(), platform.to_string()),
                HourlyQueryOp::Gte("block_time".to_string(), iso_s.clone()),
                HourlyQueryOp::Lt("block_time".to_string(), iso_e.clone()),
                HourlyQueryOp::Limit(GRAD_PAGE_LIMIT),
            ],
        );
        let res = backend.execute(&q, QueryMode::Many);
        match res.error {
            None => {
                return Ok(GradRowsResult {
                    data: res.data,
                    count: res.count,
                })
            }
            Some(msg) => {
                last_err = Some(msg);
                if attempt < GRAD_ATTEMPTS {
                    ctx.sleeper.sleep_ms(1000);
                }
            }
        }
    }
    Err(format!(
        "wss_events graduation 查询失败（{} {}~{}，连续 {} 次）: {}",
        platform,
        iso_s,
        iso_e,
        GRAD_ATTEMPTS,
        last_err.unwrap_or_else(|| "null".to_string())
    ))
}

fn load_grad_window(
    backend: &mut dyn HourlyBackend,
    ctx: &HourlyCtx,
    platform: &str,
    s: f64,
    e: f64,
    rows: &mut Vec<GradHourRow>,
) -> Result<(), String> {
    let res = fetch_grad_window_once(backend, ctx, platform, s, e)?;
    let count = match res.count {
        Some(Some(c)) => c,
        _ => {
            return Err(format!(
                "wss_events graduation count 形状异常（null）: platform={}",
                platform
            ))
        }
    };
    let data = res.data.unwrap_or_default();
    if count == 0.0 {
        return Ok(());
    }
    if count <= GRAD_PAGE_LIMIT {
        if data.len() as f64 != count {
            return Err(format!(
                "毕业窗口对账失配（无序页 {} ≠ count {}）: platform={} {}~{}",
                data.len(),
                jsnum::number_to_string(count),
                platform,
                iso_or_err(s)?,
                iso_or_err(e)?
            ));
        }
        for row in data {
            rows.push(GradHourRow {
                platform: Some(platform.to_string()),
                token_address: row
                    .get("token_address")
                    .and_then(|v| v.as_str())
                    .map(|x| x.to_string()),
                block_time: row
                    .get("block_time")
                    .and_then(|v| v.as_str())
                    .map(|x| x.to_string()),
            });
        }
        return Ok(());
    }
    if e - s < 1000.0 {
        return Err(format!(
            "毕业窗口二分到 ≤1s 仍 {} 行 > 页上限（数据形状异常，宁拒不漏）: platform={}",
            jsnum::number_to_string(count),
            platform
        ));
    }
    let mid = jsnum::floor((s + e) / 2.0);
    load_grad_window(backend, ctx, platform, s, mid, rows)?;
    load_grad_window(backend, ctx, platform, mid, e, rows)?;
    Ok(())
}

fn load_graduations_for_platform(
    backend: &mut dyn HourlyBackend,
    ctx: &HourlyCtx,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
) -> Result<Vec<GradHourRow>, String> {
    let mut rows = Vec::new();
    let mut s = start_ms;
    while s < end_ms {
        let e = if s + hourly_pure::GRAD_CHUNK_MS < end_ms {
            s + hourly_pure::GRAD_CHUNK_MS
        } else {
            end_ms
        };
        load_grad_window(backend, ctx, platform, s, e, &mut rows)?;
        s += hourly_pure::GRAD_CHUNK_MS;
    }
    Ok(rows)
}
