//! Engine tick-load orchestration seam (`_loadRawTickRows` + `_loadWssTicks`,
//! spec §2.6 / S4). DB access goes through `TickQueryClient`; cache through
//! `TickCache`; no real DB/network or wall clock.

use std::path::Path;

use serde_json::{Map, Value};

use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::runtime::Sleeper;
use crate::tick_cache::codec::{self, TickCacheError, TickRow};
use crate::tick_cache::state::{CacheSource, GetOrFetchArgs, TickCache};
use crate::tick_source::{
    resolve_max_tick_rows, DbTickSource, TickQueryClient, PAGE_ATTEMPTS, RETRY_SLEEP_MS,
};

#[derive(Debug, Clone)]
pub struct EngineLoadConfig {
    pub platforms: Vec<String>,
    pub addresses: Vec<String>,
    pub source_experiment_id: Option<String>,
    pub tick_cache_scope_key: Option<String>,
    pub case_collection_id: Option<String>,
    pub token_address_filter: Option<Vec<String>>,
    pub cache_enabled: bool,
    pub force_refresh_cache: bool,
    pub frozen_tick_cache: bool,
    pub config_frozen_tick_cache: bool,
    pub env_frozen: bool,
    pub strip_sender_address: bool,
    pub start_time_filter: Option<f64>,
    pub end_time_filter: Option<f64>,
    pub max_tick_rows: Option<JsonValue>,
    pub experiment_id: Option<String>,
}

/// Decoded replay tick (typed fields, compact memory vs ad-hoc JSON maps).
#[derive(Debug, Clone)]
pub struct ReplayTick {
    pub token_address: String,
    pub trade_type: String,
    pub trader_address: String,
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub block_number: f64,
    /// Raw JS `block_number` value preserved for tick-object shape (null stays
    /// null; numeric/string passthrough); `block_number` holds numeric sort key
    /// (NaN when null/absent, matching JS unary coercion for ordering).
    pub block_number_raw: Value,
    pub timestamp: f64,
    pub tx_hash: String,
    pub log_index: f64,
    /// Raw JS `log_index` value preserved (see `block_number_raw`).
    pub log_index_raw: Value,
    /// Raw JS `row.price_outlier || false` value (truthy raw retained, e.g.
    /// `"yes"`; null/absent -> false). Internal boolean via `price_outlier_truthy`.
    pub price_outlier: Value,
    pub platform: String,
    pub quote_token: Option<String>,
    /// Block-clock annotation (`tick.vt`); absent until annotated.
    pub vt: Option<f64>,
    /// Added in place by `ensureTicksBlockTime` / TPA preload (never part of
    /// the initial 15-key tick object).
    pub block_time: Option<String>,
}

fn serde_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

pub fn tick_price_outlier_truthy(v: &Value) -> bool {
    serde_truthy(v)
}

fn serde_value_to_json(v: &JsonValue) -> Value {
    serde_json::from_str(&v.stringify()).unwrap_or(Value::Null)
}

fn serde_to_js_json(v: &Value) -> JsonValue {
    crate::js_json::parse_json(&v.to_string()).unwrap_or(JsonValue::Null)
}

fn num_json(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    // Preserve integer formatting (serde_json::from_str on JS NumberToString).
    serde_json::from_str(&js_json::json_number_display(x)).unwrap_or(Value::Null)
}

impl ReplayTick {
    /// Ordered `JsonValue` form matching JS `_ticks` objects (used by
    /// block-clock annotation / memPull / TPA index; `vt`/`block_time` only
    /// present when set).
    pub fn to_js_json(&self) -> JsonValue {
        let mut entries: Vec<(String, JsonValue)> = vec![
            ("token_address".into(), JsonValue::String(self.token_address.clone())),
            ("trade_type".into(), JsonValue::String(self.trade_type.clone())),
            ("trader_address".into(), JsonValue::String(self.trader_address.clone())),
            (
                "sender_address".into(),
                self.sender_address
                    .as_ref()
                    .map(|s| JsonValue::String(s.clone()))
                    .unwrap_or(JsonValue::Null),
            ),
            ("price_bnb".into(), JsonValue::Number(self.price_bnb)),
            (
                "price_usd".into(),
                self.price_usd.map(JsonValue::Number).unwrap_or(JsonValue::Null),
            ),
            ("bnb_amount".into(), JsonValue::Number(self.bnb_amount)),
            ("token_amount".into(), JsonValue::Number(self.token_amount)),
            ("block_number".into(), serde_to_js_json(&self.block_number_raw)),
            ("timestamp".into(), JsonValue::Number(self.timestamp)),
            ("tx_hash".into(), JsonValue::String(self.tx_hash.clone())),
            ("log_index".into(), serde_to_js_json(&self.log_index_raw)),
            ("price_outlier".into(), serde_to_js_json(&self.price_outlier)),
            ("platform".into(), JsonValue::String(self.platform.clone())),
            (
                "quote_token".into(),
                self.quote_token
                    .as_ref()
                    .map(|s| JsonValue::String(s.clone()))
                    .unwrap_or(JsonValue::Null),
            ),
        ];
        if let Some(vt) = self.vt {
            entries.push(("vt".into(), JsonValue::Number(vt)));
        }
        if let Some(bt) = &self.block_time {
            entries.push(("block_time".into(), JsonValue::String(bt.clone())));
        }
        JsonValue::Object(entries)
    }

    /// Fixture/JSON-compatible object (`_ticks` shape in JS engine).
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("token_address".into(), Value::String(self.token_address.clone()));
        m.insert("trade_type".into(), Value::String(self.trade_type.clone()));
        m.insert("trader_address".into(), Value::String(self.trader_address.clone()));
        m.insert(
            "sender_address".into(),
            self.sender_address
                .as_ref()
                .map(|s| Value::String(s.clone()))
                .unwrap_or(Value::Null),
        );
        m.insert("price_bnb".into(), num_json(self.price_bnb));
        m.insert(
            "price_usd".into(),
            self.price_usd.map(num_json).unwrap_or(Value::Null),
        );
        m.insert("bnb_amount".into(), num_json(self.bnb_amount));
        m.insert("token_amount".into(), num_json(self.token_amount));
        m.insert("block_number".into(), self.block_number_raw.clone());
        m.insert("timestamp".into(), num_json(self.timestamp));
        m.insert("tx_hash".into(), Value::String(self.tx_hash.clone()));
        m.insert("log_index".into(), self.log_index_raw.clone());
        m.insert("price_outlier".into(), self.price_outlier.clone());
        m.insert("platform".into(), Value::String(self.platform.clone()));
        m.insert(
            "quote_token".into(),
            self.quote_token
                .as_ref()
                .map(|s| Value::String(s.clone()))
                .unwrap_or(Value::Null),
        );
        if let Some(vt) = self.vt {
            m.insert("vt".into(), num_json(vt));
        }
        if let Some(bt) = &self.block_time {
            m.insert("block_time".into(), Value::String(bt.clone()));
        }
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct EngineLoadOutcome {
    pub ticks: Vec<ReplayTick>,
    pub processed_data_points: usize,
}

fn js_truthy_f64(x: f64) -> bool {
    x.is_finite() && x != 0.0
}

fn row_token_address_lower(row: &TickRow) -> String {
    if let Some(b) = &row.body {
        return b
            .get("token_address")
            .map(|v| v.js_to_string())
            .unwrap_or_default()
            .to_lowercase();
    }
    js_json::parse_json(&row.raw)
        .ok()
        .and_then(|j| j.get("token_address").map(|v| v.js_to_string()))
        .unwrap_or_default()
        .to_lowercase()
}

pub fn filter_tick_rows_by_token_set(rows: Vec<TickRow>, filter: Option<&[String]>) -> Vec<TickRow> {
    let want: Vec<String> = match filter {
        Some(f) if !f.is_empty() => f.iter().map(|s| s.to_lowercase()).collect(),
        _ => return rows,
    };
    rows.into_iter()
        .filter(|r| {
            let a = row_token_address_lower(r);
            want.iter().any(|w| *w == a)
        })
        .collect()
}

fn js_num_field(v: Option<&JsonValue>) -> f64 {
    match v {
        None => f64::NAN,
        Some(x) => x.js_to_number(),
    }
}

fn js_num_or_zero(v: Option<&JsonValue>) -> f64 {
    match v {
        Some(x) if x.truthy() => x.js_to_number(),
        _ => 0.0,
    }
}

fn js_str_field(v: Option<&JsonValue>) -> String {
    match v {
        Some(JsonValue::String(s)) => s.clone(),
        Some(x) => x.js_to_string(),
        None => String::new(),
    }
}

fn js_opt_str(v: Option<&JsonValue>) -> Option<String> {
    match v {
        Some(x) if x.truthy() => Some(match x {
            JsonValue::String(s) => s.clone(),
            other => other.js_to_string(),
        }),
        _ => None,
    }
}

fn build_tick(j: &JsonValue, strip_sender: bool) -> ReplayTick {
    let sentinel = JsonValue::Null;
    let get = |k: &str| j.get(k).unwrap_or(&sentinel);
    let ts_val = get("block_time");
    let ts_ms = crate::time_iso::js_date_value_ms(Some(ts_val));
    // JS: `row.price_usd === null ? null : Number(row.price_usd)` — missing key
    // (`undefined !== null`) => NaN; explicit null => null.
    let price_usd = if j.get("price_usd").is_none() {
        Some(f64::NAN)
    } else {
        match get("price_usd") {
            JsonValue::Null => None,
            v => Some(v.js_to_number()),
        }
    };
    let bn_raw = j.get("block_number").cloned();
    let li_raw = j.get("log_index").cloned();
    let raw_to_num = |v: Option<&JsonValue>| -> f64 {
        match v {
            None | Some(JsonValue::Null) => f64::NAN,
            Some(x) => x.js_to_number(),
        }
    };
    let block_number = raw_to_num(bn_raw.as_ref());
    let log_index = raw_to_num(li_raw.as_ref());
    let price_outlier_raw = match j.get("price_outlier") {
        Some(v) if v.truthy() => serde_value_to_json(v),
        _ => Value::Bool(false),
    };
    ReplayTick {
        token_address: js_str_field(Some(get("token_address"))),
        trade_type: js_str_field(Some(get("trade_type"))),
        trader_address: js_str_field(Some(get("trader_address"))),
        sender_address: if strip_sender {
            None
        } else {
            js_opt_str(Some(get("sender_address")))
        },
        price_bnb: js_num_field(Some(get("price_bnb"))),
        price_usd,
        bnb_amount: js_num_or_zero(Some(get("bnb_amount"))),
        token_amount: js_num_or_zero(Some(get("token_amount"))),
        block_number,
        block_number_raw: bn_raw.map(|v| serde_value_to_json(&v)).unwrap_or(Value::Null),
        timestamp: ts_ms,
        tx_hash: js_str_field(Some(get("tx_hash"))),
        log_index,
        log_index_raw: li_raw.map(|v| serde_value_to_json(&v)).unwrap_or(Value::Null),
        price_outlier: price_outlier_raw,
        platform: js_str_field(Some(get("platform"))),
        quote_token: js_opt_str(Some(get("quote_token"))),
        vt: None,
        block_time: None,
    }
}

fn field_num(j: &JsonValue, k: &str) -> f64 {
    j.get(k).map(|v| v.js_to_number()).unwrap_or(f64::NAN)
}

struct ChainSortKey {
    block_number: f64,
    log_index: f64,
    id: f64,
    idx: usize,
}

fn compare_chain_sort_key(a: &ChainSortKey, b: &ChainSortKey) -> std::cmp::Ordering {
    let d_bn = a.block_number - b.block_number;
    if d_bn != 0.0 && !d_bn.is_nan() {
        return d_bn.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);
    }
    let d_li = a.log_index - b.log_index;
    if d_li != 0.0 && !d_li.is_nan() {
        return d_li.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);
    }
    let d_id = a.id - b.id;
    if d_id != 0.0 && !d_id.is_nan() {
        return d_id.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);
    }
    std::cmp::Ordering::Equal
}

fn own_row_json(row: TickRow) -> JsonValue {
    if let Some(b) = row.body {
        return b;
    }
    js_json::parse_json(&row.raw).unwrap_or(JsonValue::Null)
}

fn fetch_head_prefetch<C: TickQueryClient + ?Sized>(
    client: &mut C,
    case_collection_id: Option<&str>,
    sleeper: &dyn Sleeper,
) -> Result<f64, TickCacheError> {
    let mut last = String::new();
    for attempt in 1..=PAGE_ATTEMPTS {
        match client.head_id(case_collection_id) {
            Ok(v) => return Ok(v.unwrap_or(0.0)),
            Err(e) => {
                last = e.0;
                if attempt < PAGE_ATTEMPTS {
                    sleeper.sleep_ms(RETRY_SLEEP_MS);
                }
            }
        }
    }
    Err(TickCacheError(format!(
        "wss_price_ticks 表头锚获取失败（连续 {} 次）: {}",
        PAGE_ATTEMPTS, last
    )))
}

#[allow(clippy::too_many_arguments)]
pub fn load_wss_ticks<C: TickQueryClient + ?Sized>(
    client: &mut C,
    config: &EngineLoadConfig,
    cache_dir: &Path,
    logger: &dyn Logger,
    sleeper: &dyn Sleeper,
    now_ms: f64,
) -> Result<EngineLoadOutcome, TickCacheError> {
    let frozen = config.frozen_tick_cache || config.config_frozen_tick_cache || config.env_frozen;
    if frozen && !config.cache_enabled {
        return Err(TickCacheError(
            "backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）".to_string(),
        ));
    }
    if frozen && config.force_refresh_cache {
        // JS BacktestEngine constructor fail-fast (before any cache probe).
        return Err(TickCacheError(
            "backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）".to_string(),
        ));
    }
    let max_rows = resolve_max_tick_rows(config.max_tick_rows.as_ref());
    let case_ref = config.case_collection_id.as_deref();
    let exp_id = config.experiment_id.as_deref();
    let mut pdp: usize = 0;
    let mut raw: Vec<TickRow> = Vec::new();

    // Platform-level concurrency (JS `Promise.all(this._platforms.map(...))`):
    // only production per-request stores return clones; fake/fixture clients
    // return None and keep the exact serial loop/log/query order below.
    let n_platforms = config.platforms.len();
    if !config.cache_enabled {
        let mut platform_workers = if n_platforms > 1 {
            client.parallel_clones(n_platforms)
        } else {
            None
        };
        let mut order: Vec<usize> = (0..n_platforms).collect();
        order.reverse();
        if let Some(workers) = platform_workers
            .as_mut()
            .filter(|w| w.len() >= n_platforms)
        {
            let mut slots: Vec<Option<(Vec<TickRow>, usize)>> =
                (0..n_platforms).map(|_| None).collect();
            let mut errors: Vec<Option<TickCacheError>> = (0..n_platforms).map(|_| None).collect();
            std::thread::scope(|scope| {
                let mut handles: Vec<
                    Option<std::thread::ScopedJoinHandle<'_, (Vec<TickRow>, usize, Result<(), TickCacheError>)>>,
                > = (0..n_platforms).map(|_| None).collect();
                for (idx, worker) in workers.iter_mut().enumerate().take(n_platforms) {
                    let platform = config.platforms[idx].clone();
                    let addresses = config.addresses.clone();
                    let case_id = config.case_collection_id.clone();
                    let exp_id_owned = exp_id.map(|s| s.to_string());
                    handles[idx] = Some(scope.spawn(move || {
                        let head_res = fetch_head_prefetch(
                            worker.as_mut(),
                            case_id.as_deref(),
                            sleeper,
                        );
                        let mut src = DbTickSource::new(
                            worker.as_mut(),
                            addresses,
                            platform,
                            case_id,
                            0,
                            max_rows,
                            sleeper,
                        );
                        src.logger = Some(logger);
                        src.experiment_id = exp_id_owned;
                        let res = match head_res {
                            Ok(head) => src.fetch_rows_with_head(0.0, head),
                            Err(e) => Err(e),
                        };
                        let processed = src.processed_data_points;
                        match res {
                            Ok(rows) => (rows, processed, Ok(())),
                            Err(e) => (Vec::new(), processed, Err(e)),
                        }
                    }));
                }
                for (idx, slot) in handles.into_iter().enumerate() {
                    let Some(handle) = slot else { continue };
                    let (rows, processed, r) = match handle.join() {
                        Ok(v) => v,
                        Err(p) => std::panic::resume_unwind(p),
                    };
                    match r {
                        Ok(()) => slots[idx] = Some((rows, processed)),
                        Err(e) => errors[idx] = Some(e),
                    }
                }
            });
            for idx in &order {
                if let Some(e) = errors[*idx].take() {
                    return Err(e);
                }
                if let Some((rows, processed)) = slots[*idx].take() {
                    pdp += processed;
                    raw.extend(rows);
                }
            }
        } else {
            // Serial fallback (`parallel_clones` is None).
            // Prefetch head anchors for all platforms first (matches JS Promise.all query order).
            let mut heads: Vec<f64> = Vec::new();
            for _p in &config.platforms {
                heads.push(fetch_head_prefetch(client, case_ref, sleeper)?);
            }
            for idx in order {
                let platform = &config.platforms[idx];
                let mut src = DbTickSource::new(
                    client,
                    config.addresses.clone(),
                    platform.clone(),
                    config.case_collection_id.clone(),
                    0,
                    max_rows,
                    sleeper,
                );
                src.logger = Some(logger);
                src.experiment_id = exp_id.map(|s| s.to_string());
                let rows = src.fetch_rows_with_head(0.0, heads[idx])?;
                pdp += src.processed_data_points;
                raw.extend(rows);
            }
        }
        raw = filter_tick_rows_by_token_set(raw, config.token_address_filter.as_deref());
    } else {
        let scope = config
            .source_experiment_id
            .clone()
            .or_else(|| config.tick_cache_scope_key.clone())
            .unwrap_or_default();
        let clock = richer_core::FixedClock::new(now_ms);
        let cache = TickCache::new(
            cache_dir,
            exp_id.map(|s| s.to_string()),
            None,
            logger,
            &clock,
        );
        // Prefetch head anchors for platforms that will MISS (base file absent or
        // forceRefresh) so the header queries precede payload queries like JS.
        let mut heads: Vec<Option<f64>> = vec![None; config.platforms.len()];
        if !frozen {
            for (i, platform) in config.platforms.iter().enumerate() {
                let need_prefetch = config.force_refresh_cache
                    || !crate::tick_cache::store::has_base(cache_dir, &scope, platform);
                if need_prefetch {
                    heads[i] = Some(fetch_head_prefetch(client, case_ref, sleeper)?);
                }
            }
        }
        let mut order: Vec<usize> = (0..config.platforms.len()).collect();
        order.reverse();
        let mut platform_workers = if n_platforms > 1 {
            client.parallel_clones(n_platforms)
        } else {
            None
        };
        if let Some(workers) = platform_workers
            .as_mut()
            .filter(|w| w.len() >= n_platforms)
        {
            let force_refresh = config.force_refresh_cache;
            let mut slots: Vec<Option<(Vec<TickRow>, usize)>> =
                (0..n_platforms).map(|_| None).collect();
            let mut errors: Vec<Option<TickCacheError>> = (0..n_platforms).map(|_| None).collect();
            std::thread::scope(|scope_ref| {
                let mut handles: Vec<
                    Option<std::thread::ScopedJoinHandle<'_, (Vec<TickRow>, usize, Result<(), TickCacheError>)>>,
                > = (0..n_platforms).map(|_| None).collect();
                for (idx, worker) in workers.iter_mut().enumerate().take(n_platforms) {
                    let platform = config.platforms[idx].clone();
                    let addresses = config.addresses.clone();
                    let case_id = config.case_collection_id.clone();
                    let exp_id_owned = exp_id.map(|s| s.to_string());
                    let scope_owned = scope.clone();
                    let filter = config.token_address_filter.clone();
                    let head = heads[idx];
                    let cache_ref = &cache;
                    handles[idx] = Some(scope_ref.spawn(move || {
                        let mut src = DbTickSource::new(
                            worker.as_mut(),
                            addresses.clone(),
                            platform.clone(),
                            case_id,
                            0,
                            max_rows,
                            sleeper,
                        );
                        src.logger = Some(logger);
                        src.experiment_id = exp_id_owned.clone();
                        src.prefetched_head = head;
                        let args = GetOrFetchArgs {
                            source_experiment_id: &scope_owned,
                            platform: &platform,
                            addresses: Some(addresses.as_slice()),
                            columns_tag: Some(codec::TICK_SELECT_COLUMNS),
                            force_refresh,
                            frozen,
                        };
                        match cache_ref.get_or_fetch(&args, &mut src) {
                            Ok(outcome) => {
                                let total_len = outcome.rows.len();
                                let kept = filter_tick_rows_by_token_set(
                                    outcome.rows.clone(),
                                    filter.as_deref(),
                                );
                                let processed = if matches!(
                                    outcome.source,
                                    CacheSource::Fresh | CacheSource::Frozen
                                ) {
                                    kept.len()
                                } else {
                                    src.processed_data_points
                                };
                                let extra = if kept.len() != total_len {
                                    format!(
                                        "（token 集限定过滤 {} → {}）",
                                        total_len,
                                        kept.len()
                                    )
                                } else {
                                    String::new()
                                };
                                logger.log(
                                    LogLevel::Info,
                                    exp_id_owned.as_deref(),
                                    "BacktestEngine",
                                    &format!(
                                        "{}: raw ticks 装载 source={}, {} 行{}",
                                        platform,
                                        outcome.source.as_str(),
                                        kept.len(),
                                        extra
                                    ),
                                );
                                (kept, processed, Ok(()))
                            }
                            Err(e) => (Vec::new(), 0, Err(e)),
                        }
                    }));
                }
                for (idx, slot) in handles.into_iter().enumerate() {
                    let Some(handle) = slot else { continue };
                    let (rows, processed, r) = match handle.join() {
                        Ok(v) => v,
                        Err(p) => std::panic::resume_unwind(p),
                    };
                    match r {
                        Ok(()) => slots[idx] = Some((rows, processed)),
                        Err(e) => errors[idx] = Some(e),
                    }
                }
            });
            for idx in &order {
                if let Some(e) = errors[*idx].take() {
                    return Err(e);
                }
                if let Some((rows, processed)) = slots[*idx].take() {
                    pdp += processed;
                    raw.extend(rows);
                }
            }
        } else {
            for idx in order {
                let platform = &config.platforms[idx];
                let mut src = DbTickSource::new(
                    client,
                    config.addresses.clone(),
                    platform.clone(),
                    config.case_collection_id.clone(),
                    0,
                    max_rows,
                    sleeper,
                );
                src.logger = Some(logger);
                src.experiment_id = exp_id.map(|s| s.to_string());
                src.prefetched_head = heads[idx];
                let args = GetOrFetchArgs {
                    source_experiment_id: &scope,
                    platform,
                    addresses: Some(config.addresses.as_slice()),
                    columns_tag: Some(codec::TICK_SELECT_COLUMNS),
                    force_refresh: config.force_refresh_cache,
                    frozen,
                };
                let outcome = cache.get_or_fetch(&args, &mut src)?;
                let kept = filter_tick_rows_by_token_set(outcome.rows.clone(), config.token_address_filter.as_deref());
                if matches!(outcome.source, CacheSource::Fresh | CacheSource::Frozen) {
                    pdp += kept.len();
                } else {
                    pdp += src.processed_data_points;
                }
                let extra = if kept.len() != outcome.rows.len() {
                    format!(
                        "（token 集限定过滤 {} → {}）",
                        outcome.rows.len(),
                        kept.len()
                    )
                } else {
                    String::new()
                };
                logger.log(
                    LogLevel::Info,
                    exp_id,
                    "BacktestEngine",
                    &format!(
                        "{}: raw ticks 装载 source={}, {} 行{}",
                        platform,
                        outcome.source.as_str(),
                        kept.len(),
                        extra
                    ),
                );
                raw.extend(kept);
            }
        }
    }

    // Pre-decode only the chain-order sort keys (block_number/log_index/id) and
    // sort by key values: avoids O(N log N) repeated full-row JSON parses while
    // keeping memory O(N) compact keys (no full DOM retained for all rows).
    let mut keys: Vec<ChainSortKey> = Vec::with_capacity(raw.len());
    for (idx, row) in raw.iter().enumerate() {
        let owned;
        let j: &JsonValue = match &row.body {
            Some(b) => b,
            None => {
                owned = js_json::parse_json(&row.raw).unwrap_or(JsonValue::Null);
                &owned
            }
        };
        keys.push(ChainSortKey {
            block_number: field_num(j, "block_number"),
            log_index: field_num(j, "log_index"),
            id: row.id_number,
            idx,
        });
    }
    keys.sort_by(compare_chain_sort_key);
    let mut slots: Vec<Option<TickRow>> = raw.into_iter().map(Some).collect();
    let start = config.start_time_filter.filter(|x| js_truthy_f64(*x));
    let end = config.end_time_filter.filter(|x| js_truthy_f64(*x));
    let mut ticks: Vec<ReplayTick> = Vec::new();
    let mut ts_regressions = 0usize;
    let mut prev_ts: Option<f64> = None;
    for key in keys {
        let Some(row) = slots[key.idx].take() else {
            continue;
        };
        let j = own_row_json(row);
        let ts = j
            .get("block_time")
            .map(|v| crate::time_iso::js_date_value_ms(Some(v)))
            .unwrap_or(f64::NAN);
        if let Some(s) = start {
            if ts < s {
                continue;
            }
        }
        if let Some(e) = end {
            if ts > e {
                continue;
            }
        }
        if let Some(prev) = prev_ts {
            if ts < prev {
                ts_regressions += 1;
            }
        }
        prev_ts = Some(ts);
        ticks.push(build_tick(&j, config.strip_sender_address));
    }
    if ts_regressions > 0 {
        logger.log(
            LogLevel::Warn,
            exp_id,
            "BacktestEngine",
            &format!(
                "⚠️ 链上真序下 block_time 倒退 {} 行（block_number/log_index 序与 block_time 不一致，需排查数据源）",
                ts_regressions
            ),
        );
    }
    Ok(EngineLoadOutcome {
        ticks,
        processed_data_points: pdp,
    })
}
