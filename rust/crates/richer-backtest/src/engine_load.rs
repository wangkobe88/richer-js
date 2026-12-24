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

#[derive(Debug, Clone)]
pub struct EngineLoadOutcome {
    pub ticks: Vec<Value>,
    pub processed_data_points: usize,
}

fn row_json(row: &TickRow) -> JsonValue {
    if let Some(b) = &row.body {
        return b.clone();
    }
    js_json::parse_json(&row.raw).unwrap_or(JsonValue::Null)
}

fn js_truthy_f64(x: f64) -> bool {
    x.is_finite() && x != 0.0
}

pub fn filter_tick_rows_by_token_set(rows: Vec<TickRow>, filter: Option<&[String]>) -> Vec<TickRow> {
    let want: Vec<String> = match filter {
        Some(f) if !f.is_empty() => f.iter().map(|s| s.to_lowercase()).collect(),
        _ => return rows,
    };
    rows.into_iter()
        .filter(|r| {
            let j = row_json(r);
            let a = j
                .get("token_address")
                .map(|v| v.js_to_string())
                .unwrap_or_default()
                .to_lowercase();
            want.iter().any(|w| *w == a)
        })
        .collect()
}

fn num_value(v: Option<&JsonValue>) -> Value {
    match v {
        None => {
            // JS Number(undefined) = NaN -> JSON null
            Value::Null
        }
        Some(x) => {
            let n = x.js_to_number();
            if n.is_finite() {
                serde_json::Number::from_f64(n)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            }
        }
    }
}

fn number_or_0_value(v: Option<&JsonValue>) -> Value {
    match v {
        Some(x) if x.truthy() => num_value(Some(x)),
        _ => Value::Number(serde_json::Number::from(0)),
    }
}

fn string_or_null(v: Option<&JsonValue>) -> Value {
    match v {
        Some(x) if x.truthy() => {
            if let Some(s) = x.as_str() {
                Value::String(s.to_string())
            } else {
                Value::String(x.js_to_string())
            }
        }
        _ => Value::Null,
    }
}

fn build_tick(row: &TickRow, strip_sender: bool) -> Value {
    let j = row_json(row);
    let sentinel = JsonValue::Null;
    let get = |k: &str| j.get(k).unwrap_or(&sentinel);
    let ts_val = get("block_time");
    let ts_ms = if ts_val.truthy() {
        crate::time_iso::js_date_value_ms(Some(ts_val))
    } else {
        crate::time_iso::js_date_value_ms(Some(ts_val))
    };
    let mut m = Map::new();
    let raw_clone = |v: &JsonValue| -> Value {
        match v {
            JsonValue::Null => Value::Null,
            JsonValue::Bool(b) => Value::Bool(*b),
            JsonValue::Number(x) => serde_json::Number::from_f64(*x)
                .map(Value::Number)
                .unwrap_or(Value::Null),
            JsonValue::String(s) => Value::String(s.clone()),
            _ => Value::Null,
        }
    };
    m.insert("token_address".into(), raw_clone(get("token_address")));
    m.insert("trade_type".into(), raw_clone(get("trade_type")));
    m.insert("trader_address".into(), raw_clone(get("trader_address")));
    m.insert(
        "sender_address".into(),
        if strip_sender {
            Value::Null
        } else {
            string_or_null(Some(get("sender_address")))
        },
    );
    m.insert("price_bnb".into(), num_value(Some(get("price_bnb"))));
    m.insert(
        "price_usd".into(),
        match get("price_usd") {
            JsonValue::Null => Value::Null,
            v => {
                let n = v.js_to_number();
                if n.is_finite() {
                    serde_json::Number::from_f64(n)
                        .map(Value::Number)
                        .unwrap_or(Value::Null)
                } else {
                    Value::Null
                }
            }
        },
    );
    m.insert("bnb_amount".into(), number_or_0_value(Some(get("bnb_amount"))));
    m.insert("token_amount".into(), number_or_0_value(Some(get("token_amount"))));
    m.insert("block_number".into(), raw_clone(get("block_number")));
    m.insert(
        "timestamp".into(),
        if ts_ms.is_finite() {
            serde_json::Number::from_f64(ts_ms)
                .map(Value::Number)
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        },
    );
    m.insert("tx_hash".into(), raw_clone(get("tx_hash")));
    m.insert("log_index".into(), raw_clone(get("log_index")));
    m.insert(
        "price_outlier".into(),
        if get("price_outlier").truthy() {
            raw_clone(get("price_outlier"))
        } else {
            Value::Bool(false)
        },
    );
    m.insert("platform".into(), raw_clone(get("platform")));
    m.insert("quote_token".into(), string_or_null(Some(get("quote_token"))));
    Value::Object(m)
}

fn field_num(j: &JsonValue, k: &str) -> f64 {
    j.get(k).map(|v| v.js_to_number()).unwrap_or(f64::NAN)
}

fn compare_chain_order(a: &TickRow, b: &TickRow) -> std::cmp::Ordering {
    let ja = row_json(a);
    let jb = row_json(b);
    let d_bn = field_num(&ja, "block_number") - field_num(&jb, "block_number");
    if d_bn != 0.0 && !d_bn.is_nan() {
        return d_bn.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);
    }
    let d_li = field_num(&ja, "log_index") - field_num(&jb, "log_index");
    if d_li != 0.0 && !d_li.is_nan() {
        return d_li.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);
    }
    let d_id = a.id_number - b.id_number;
    if d_id != 0.0 && !d_id.is_nan() {
        return d_id.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal);
    }
    std::cmp::Ordering::Equal
}

fn fetch_head_prefetch<C: TickQueryClient>(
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
pub fn load_wss_ticks<C: TickQueryClient>(
    client: &mut C,
    config: &EngineLoadConfig,
    cache_dir: &Path,
    logger: &dyn Logger,
    sleeper: &dyn Sleeper,
    now_ms: f64,
) -> Result<EngineLoadOutcome, TickCacheError> {
    let frozen = config.frozen_tick_cache || config.config_frozen_tick_cache || config.env_frozen;
    if !config.cache_enabled && frozen {
        return Err(TickCacheError(
            "backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）".to_string(),
        ));
    }
    let max_rows = resolve_max_tick_rows(config.max_tick_rows.as_ref());
    let case_ref = config.case_collection_id.as_deref();
    let exp_id = config.experiment_id.as_deref();
    let mut pdp: usize = 0;
    let mut raw: Vec<TickRow> = Vec::new();

    if !config.cache_enabled {
        // Prefetch head anchors for all platforms first (matches JS Promise.all query order).
        let mut heads: Vec<f64> = Vec::new();
        for _p in &config.platforms {
            heads.push(fetch_head_prefetch(client, case_ref, sleeper)?);
        }
        let mut order: Vec<usize> = (0..config.platforms.len()).collect();
        order.reverse();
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

    // Chain order sort + window filter + tick object assembly
    raw.sort_by(compare_chain_order);
    let start = config.start_time_filter.filter(|x| js_truthy_f64(*x));
    let end = config.end_time_filter.filter(|x| js_truthy_f64(*x));
    let mut ticks: Vec<Value> = Vec::new();
    let mut ts_regressions = 0usize;
    let mut prev_ts: Option<f64> = None;
    for row in &raw {
        let j = row_json(row);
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
        ticks.push(build_tick(row, config.strip_sender_address));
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
