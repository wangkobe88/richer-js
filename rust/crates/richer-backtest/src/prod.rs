//! Production DB adapters for the BacktestEngine (M2 production wiring).
//!
//! All I/O goes through the M5 production `PostgrestStore` (safe-curl transport
//! + PostgREST query builders); tests inject a fake transport or a loopback
//! HTTP server. Zero global state / zero wall-clock calls in this module.

use std::sync::Arc;

use richer_core::Clock as CoreClock;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, PostgrestStore, SelectSpec};
use serde_json::{json, Value};

use crate::data_sources::MetadataQueryClient;
use crate::determinism::{Clock, ClockSite};
use crate::engine_load::ReplayTick;
use crate::init::{TpaGatePort, TpaPreloadOutcome, TpaProfileSource, TpaWalletIndexOutcome};
use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::replay::{ReplaySink, StatsWriteSummary};
use crate::runtime::Sleeper;
use crate::stats::pnl_fifo::{
    calculate_experiment_stats_with_source, TradesPage, TradesPageError, TradesSource,
    TRADES_PAGE_SIZE,
};
use crate::stats::StatsError;
use crate::tick_cache::codec::{TickCacheError, TickRow, TICK_SELECT_COLUMNS};
use crate::tick_cache::sidecar::{GradRow, GraduationSource, TokenCreateSource, WindowEventRow, WindowPage};
use crate::tick_source::{
    CountFetchPage, CountFetchQuery, KeysetQuery, ProbeQuery, TickQueryClient,
};
use crate::time_iso;
use crate::write_buffer::{
    BacktestWriteBuffer, DbError, TokenStatusUpdate, WriteSink,
};

fn js_to_serde(v: &JsonValue) -> Value {
    serde_json::from_str(&v.stringify()).unwrap_or(Value::Null)
}

fn serde_to_js(v: &Value) -> JsonValue {
    js_json::parse_json(&v.to_string()).unwrap_or(JsonValue::Null)
}

fn js_obj_to_serde(entries: Vec<(&str, JsonValue)>) -> Value {
    let mut m = serde_json::Map::new();
    for (k, v) in entries {
        m.insert(k.to_string(), js_to_serde(&v));
    }
    Value::Object(m)
}

fn parse_rows_text(text: &str) -> Result<Vec<JsonValue>, TickCacheError> {
    let t = text.trim();
    if t.is_empty() {
        return Ok(Vec::new());
    }
    match js_json::parse_json(t) {
        Ok(JsonValue::Array(items)) => Ok(items),
        Ok(JsonValue::Null) => Ok(Vec::new()),
        Ok(other) => Ok(vec![other]),
        Err(e) => Err(TickCacheError(format!(
            "PostgREST 响应 JSON 解析失败: {}",
            e
        ))),
    }
}

fn num_str(x: f64) -> String {
    js_json::json_number_display(x)
}

fn js_value_num(v: Option<&JsonValue>) -> Option<f64> {
    match v {
        Some(x) => {
            let n = x.js_to_number();
            if n.is_finite() {
                Some(n)
            } else {
                None
            }
        }
        None => None,
    }
}

fn tick_table(case_collection_id: Option<&str>) -> &'static str {
    if case_collection_id.is_some() {
        "case_ticks"
    } else {
        "wss_price_ticks"
    }
}

fn tick_filters(case_collection_id: Option<&str>) -> Vec<PgFilter> {
    match case_collection_id {
        Some(id) => vec![PgFilter::eq("collection_id", id)],
        None => Vec::new(),
    }
}

fn db_error_from_store(e: richer_engine::r#abstract::live::adapters::StoreError) -> DbError {
    DbError {
        message: e.message,
        code: e.code,
        status: 0.0,
    }
}

// ───────────────────────────── client / adapters ─────────────────────────────

/// Production backtest DB client over `PostgrestStore` (cheap to clone).
#[derive(Clone)]
pub struct PostgrestBacktestClient {
    pub store: PostgrestStore,
}

impl PostgrestBacktestClient {
    pub fn new(store: PostgrestStore) -> Self {
        Self { store }
    }

    /// `experiments` config writeback (`ExperimentRepo::update_config`).
    pub fn update_experiment_config(&self, id: &str, config: &Value) -> Result<(), String> {
        use richer_engine::traits::ExperimentRepo;
        ExperimentRepo::update_config(&self.store, id, config).map_err(|e| e.to_string())
    }

    fn query_rows_text(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        let text = self
            .store
            .select_rows_raw(table, spec)
            .map_err(|e| TickCacheError(e.message))?;
        parse_rows_text(&text)
    }

    fn query_rows(&self, table: &str, spec: &SelectSpec) -> Result<Vec<JsonValue>, TickCacheError> {
        let text = self
            .store
            .select_rows_raw(table, spec)
            .map_err(|e| TickCacheError(e.message))?;
        parse_rows_text(&text)
    }
}

impl TickQueryClient for PostgrestBacktestClient {
    fn head_id(&mut self, case_collection_id: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        let mut spec = SelectSpec::new().columns("id").order("id", false).limit(1);
        for f in tick_filters(case_collection_id) {
            spec = spec.filter(f);
        }
        let rows = self.query_rows(tick_table(case_collection_id), &spec)?;
        Ok(rows.first().and_then(|r| js_value_num(r.get("id"))))
    }

    fn probe_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        platform: &str,
        query: &ProbeQuery,
    ) -> Result<Vec<f64>, TickCacheError> {
        let mut spec = SelectSpec::new()
            .columns("id")
            .filter(PgFilter::in_("token_address", query.tokens.clone()))
            .eq("platform", platform);
        if let Some(after) = query.gt_id {
            spec = spec.filter(PgFilter::gt("id", num_str(after)));
        }
        if let Some(limit) = query.limit {
            spec = spec.limit(limit);
        }
        for f in tick_filters(case_collection_id) {
            spec = spec.filter(f);
        }
        let rows = self.query_rows(tick_table(case_collection_id), &spec)?;
        let mut out = Vec::new();
        for r in rows {
            if let Some(n) = js_value_num(r.get("id")) {
                out.push(n);
            }
        }
        Ok(out)
    }

    fn anchor_exists(
        &mut self,
        case_collection_id: Option<&str>,
        id: f64,
    ) -> Result<bool, TickCacheError> {
        let mut spec = SelectSpec::new()
            .columns("id")
            .filter(PgFilter::eq("id", num_str(id)))
            .limit(1);
        for f in tick_filters(case_collection_id) {
            spec = spec.filter(f);
        }
        let rows = self.query_rows(tick_table(case_collection_id), &spec)?;
        Ok(!rows.is_empty())
    }

    fn count_fetch_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        query: &CountFetchQuery,
    ) -> Result<CountFetchPage, TickCacheError> {
        let mut spec = SelectSpec::new()
            .columns(TICK_SELECT_COLUMNS)
            .filter(PgFilter::in_("token_address", query.tokens.clone()))
            .eq("platform", &query.platform)
            .filter(PgFilter::gt("id", num_str(query.gt_id)))
            .filter(PgFilter::lte("id", num_str(query.lte_id)))
            .limit(query.limit);
        for f in tick_filters(case_collection_id) {
            spec = spec.filter(f);
        }
        let (text, count) = self
            .store
            .select_rows_with_count_raw(tick_table(case_collection_id), &spec)
            .map_err(|e| TickCacheError(e.message))?;
        let rows = parse_rows_text(&text)?;
        let data = rows
            .into_iter()
            .map(|r| TickRow::from_value(&r))
            .collect::<Vec<_>>();
        Ok(CountFetchPage {
            count: count.map(|n| n as f64),
            data,
        })
    }

    fn keyset_page(
        &mut self,
        case_collection_id: Option<&str>,
        query: &KeysetQuery,
    ) -> Result<Vec<TickRow>, TickCacheError> {
        let mut spec = SelectSpec::new()
            .columns(TICK_SELECT_COLUMNS)
            .eq("token_address", &query.token)
            .eq("platform", &query.platform)
            .filter(PgFilter::gt("id", num_str(query.gt_id)))
            .filter(PgFilter::lte("id", num_str(query.lte_id)))
            .order("id", query.order_id_asc)
            .limit(query.limit);
        for f in tick_filters(case_collection_id) {
            spec = spec.filter(f);
        }
        let rows = self.query_rows_text(tick_table(case_collection_id), &spec)?;
        Ok(rows.iter().map(TickRow::from_value).collect())
    }
}

impl MetadataQueryClient for PostgrestBacktestClient {
    fn source_experiment_tokens_page(
        &mut self,
        experiment_id: &str,
        from: usize,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        let spec = SelectSpec::new()
            .columns(
                "token_address, token_symbol, created_at, raw_api_data, creator_address, platform, launch_price_bnb",
            )
            .eq("experiment_id", experiment_id)
            .order("created_at", true)
            .offset(from)
            .limit(limit);
        self.query_rows("experiment_tokens", &spec)
    }

    fn case_collection(&mut self, id: &str) -> Result<Option<JsonValue>, TickCacheError> {
        let spec = SelectSpec::new()
            .columns("id, name")
            .eq("id", id)
            .limit(1);
        let rows = self.query_rows("case_collections", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn case_member_precheck(
        &mut self,
        collection_id: &str,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        let spec = SelectSpec::new()
            .columns("token_address, platform, sync_state")
            .eq("collection_id", collection_id)
            .limit(limit);
        self.query_rows("case_collection_tokens", &spec)
    }

    fn case_member_count(&mut self, collection_id: &str) -> Result<Option<f64>, TickCacheError> {
        let n = self
            .store
            .count_head(
                "case_collection_tokens",
                &[PgFilter::eq("collection_id", collection_id)],
            )
            .map_err(|e| TickCacheError(e.message))?;
        Ok(Some(n as f64))
    }

    fn case_member_page(
        &mut self,
        collection_id: &str,
        from: usize,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        let spec = SelectSpec::new()
            .columns("token_address, platform, token_meta")
            .eq("collection_id", collection_id)
            .order("id", true)
            .offset(from)
            .limit(limit);
        self.query_rows("case_collection_tokens", &spec)
    }
}

impl TokenCreateSource for PostgrestBacktestClient {
    fn fetch_window(
        &mut self,
        platform: &str,
        start_ms: f64,
        end_ms: f64,
    ) -> Result<WindowPage, TickCacheError> {
        let start_iso = time_iso::to_iso_string(start_ms).map_err(TickCacheError::new)?;
        let end_iso = time_iso::to_iso_string(end_ms).map_err(TickCacheError::new)?;
        let spec = SelectSpec::new()
            .columns("id, token_address, platform, payload, block_time")
            .eq("kind", "token_create")
            .eq("platform", platform)
            .filter(PgFilter::gte("block_time", start_iso))
            .filter(PgFilter::lte("block_time", end_iso))
            .limit(1000);
        let (text, count) = self
            .store
            .select_rows_with_count_raw("wss_events", &spec)
            .map_err(|e| TickCacheError(e.message))?;
        let rows = parse_rows_text(&text)?;
        let data = rows
            .into_iter()
            .map(|r| WindowEventRow {
                token_address: r.get("token_address").cloned().unwrap_or(JsonValue::Null),
                platform: r.get("platform").cloned().unwrap_or(JsonValue::Null),
                payload: r.get("payload").cloned().unwrap_or(JsonValue::Null),
                block_time: r.get("block_time").cloned().unwrap_or(JsonValue::Null),
            })
            .collect();
        Ok(WindowPage {
            count: count.map(|n| n as f64),
            data,
        })
    }
}

impl GraduationSource for PostgrestBacktestClient {
    fn fetch_batch(
        &mut self,
        case_collection_id: Option<&str>,
        batch: &[String],
    ) -> Result<Vec<GradRow>, TickCacheError> {
        let table = if case_collection_id.is_some() {
            "case_events"
        } else {
            "wss_events"
        };
        let mut spec = SelectSpec::new()
            .columns("token_address, payload, block_time")
            .eq("kind", "graduation")
            .filter(PgFilter::in_("token_address", batch.to_vec()));
        if let Some(id) = case_collection_id {
            spec = spec.eq("collection_id", id);
        }
        let rows = self.query_rows(table, &spec)?;
        Ok(rows
            .into_iter()
            .map(|r| GradRow {
                token_address: r.get("token_address").cloned().unwrap_or(JsonValue::Null),
                payload: r.get("payload").cloned().unwrap_or(JsonValue::Null),
                block_time: r.get("block_time").cloned().unwrap_or(JsonValue::Null),
            })
            .collect())
    }
}

impl TpaProfileSource for PostgrestBacktestClient {
    fn load_token_profiles(&mut self, tokens: &[String]) -> Result<Vec<Value>, String> {
        let mut out: Vec<Value> = Vec::new();
        for chunk in tokens.chunks(100) {
            let spec = SelectSpec::new()
                .filter(PgFilter::in_("token_address", chunk.to_vec()))
                .limit(1000);
            let rows = self
                .store
                .select_rows("token_profiles", &spec)
                .map_err(|e| e.message)?;
            out.extend(rows);
        }
        Ok(out)
    }
}

impl WriteSink for PostgrestBacktestClient {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError> {
        let vals: Vec<Value> = rows.iter().map(js_to_serde).collect();
        self.store
            .insert_rows(table, &vals, false, None)
            .map_err(db_error_from_store)
    }

    fn update_signal(&self, signal_id: &JsonValue, update_data: &JsonValue) -> Result<(), DbError> {
        let id = match signal_id {
            JsonValue::String(s) => s.clone(),
            other => other.js_to_string(),
        };
        let data = js_to_serde(update_data);
        self.store
            .update_rows("strategy_signals", &[PgFilter::eq("id", id)], &data, false)
            .map(|_| ())
            .map_err(db_error_from_store)
    }

    fn update_token_status(
        &self,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
        status: &JsonValue,
        updated_at: &str,
    ) -> Result<(), DbError> {
        let exp = match experiment_id {
            JsonValue::String(s) => s.clone(),
            other => other.js_to_string(),
        };
        let addr = match token_address {
            JsonValue::String(s) => s.clone(),
            other => other.js_to_string(),
        };
        let data = js_obj_to_serde(vec![
            ("status", status.clone()),
            ("updated_at", JsonValue::String(updated_at.to_string())),
        ]);
        self.store
            .update_rows(
                "experiment_tokens",
                &[
                    PgFilter::eq("experiment_id", exp),
                    PgFilter::eq("token_address", addr),
                ],
                &data,
                false,
            )
            .map(|_| ())
            .map_err(db_error_from_store)
    }

    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError> {
        let vals: Vec<Value> = rows.iter().map(js_to_serde).collect();
        let oc = if on_conflict.is_empty() {
            None
        } else {
            Some(on_conflict)
        };
        self.store
            .upsert_rows(table, &vals, oc)
            .map_err(db_error_from_store)
    }
}

// ───────────────────────────── production ReplaySink ─────────────────────────────

struct ProdStatsClock<'a> {
    clock: &'a dyn Clock,
}

impl CoreClock for ProdStatsClock<'_> {
    fn now_ms(&self) -> f64 {
        self.clock
            .now_ms(ClockSite::StatsCalculatedAt)
            .map(|v| v as f64)
            .unwrap_or(0.0)
    }
}

struct DirectTradesSource {
    db: PostgrestBacktestClient,
}

impl TradesSource for DirectTradesSource {
    fn get_trades(&mut self, experiment_id: &str) -> Result<Vec<JsonValue>, StatsError> {
        let mut offset = 0usize;
        let mut all: Vec<JsonValue> = Vec::new();
        loop {
            let page = db_trades_page(&self.db, experiment_id, offset, TRADES_PAGE_SIZE);
            if let Some(err) = page.error {
                let code = err.code.as_deref().unwrap_or("");
                if code == "42P01" || code == "PGRST116" {
                    return Ok(Vec::new());
                }
                return Err(StatsError(format!("查询交易数据失败: {}", err.message)));
            }
            if page.data.is_empty() {
                break;
            }
            let has_more = page.data.len() == TRADES_PAGE_SIZE;
            all.extend(page.data);
            offset += TRADES_PAGE_SIZE;
            if !has_more {
                break;
            }
        }
        Ok(all)
    }
}

fn db_trades_page(
    db: &PostgrestBacktestClient,
    experiment_id: &str,
    offset: usize,
    limit: usize,
) -> TradesPage {
    // Strict deterministic order + range: created_at ASC, id ASC, offset/limit.
    let spec = SelectSpec::new()
        .columns("*")
        .eq("experiment_id", experiment_id)
        .order("created_at", true)
        .order("id", true)
        .offset(offset)
        .limit(limit);
    match db.store.select_rows("trades", &spec) {
        Ok(rows) => TradesPage {
            data: rows.iter().map(serde_to_js).collect(),
            error: None,
        },
        Err(e) => TradesPage {
            error: Some(TradesPageError {
                code: e.code,
                message: e.message,
            }),
            data: Vec::new(),
        },
    }
}

/// Production `ReplaySink`: routes buffered writes through the authoritative
/// `BacktestWriteBuffer` (+ direct PostgREST inserts when disabled), writes
/// experiment status/stats directly, and computes stats from DB `trades`.
pub struct ProdReplaySink {
    pub experiment_id: String,
    pub buffer_enabled: bool,
    pub db: PostgrestBacktestClient,
    pub clock: Arc<dyn Clock>,
    pub logger: Arc<dyn Logger>,
    buffer: Option<BacktestWriteBuffer<'static, PostgrestBacktestClient>>,
}

impl ProdReplaySink {
    pub fn new(
        experiment_id: &str,
        clock: Arc<dyn Clock>,
        logger: Arc<dyn Logger>,
        db: PostgrestBacktestClient,
        buffer_enabled: bool,
        sleeper: Arc<dyn Sleeper>,
    ) -> Self {
        let buffer = if buffer_enabled {
            Some(BacktestWriteBuffer::new_owned_with_obs_clock(
                Arc::new(db.clone()),
                Some(logger.clone()),
                Arc::new(BufferClockProd {
                    clock: clock.clone(),
                }),
                Arc::new(ObservationClockProd {
                    clock: clock.clone(),
                }),
                sleeper,
                crate::write_buffer::WriteBufferOptions::default(),
            ))
        } else {
            None
        };
        Self {
            experiment_id: experiment_id.to_string(),
            buffer_enabled,
            db,
            clock,
            logger,
            buffer,
        }
    }

    fn direct_insert(&self, table: &str, row: Value, fail_label: &str) {
        match self.db.store.insert_rows(table, &[row], false, None) {
            Ok(()) => {}
            Err(e) => self.logger.log(
                LogLevel::Error,
                Some(&self.experiment_id),
                "BacktestEngine",
                &format!("{} | {}", fail_label, e.message),
            ),
        }
    }

    fn direct_token_insert(&self, row: Value) -> Result<(), String> {
        match self.db.store.insert_rows("experiment_tokens", &[row], false, None) {
            Ok(()) => Ok(()),
            Err(e) if e.code.as_deref() == Some("23505") => Ok(()),
            Err(e) => Err(e.message),
        }
    }

    fn direct_token_status(&self, token_address: &str, status: &str) {
        let updated_at = self
            .clock
            .now_iso(ClockSite::TokenStatusUpdatedAt)
            .unwrap_or_else(|_| "Invalid Date".to_string());
        let data = json!({"status": status, "updated_at": updated_at});
        if let Err(e) = self.db.store.update_rows(
            "experiment_tokens",
            &[
                PgFilter::eq("experiment_id", self.experiment_id.clone()),
                PgFilter::eq("token_address", token_address.to_string()),
            ],
            &data,
            false,
        ) {
            self.logger.log(
                LogLevel::Error,
                Some(&self.experiment_id),
                "BacktestEngine",
                &format!(
                    "token status UPDATE 失败: {} → {}: {}",
                    token_address, status, e.message
                ),
            );
        }
    }
}

struct BufferClockProd {
    clock: Arc<dyn Clock>,
}

impl CoreClock for BufferClockProd {
    fn now_ms(&self) -> f64 {
        self.clock
            .now_ms(ClockSite::TokenStatusUpdatedAt)
            .map(|v| v as f64)
            .unwrap_or(0.0)
    }
}

struct ObservationClockProd {
    clock: Arc<dyn Clock>,
}

impl CoreClock for ObservationClockProd {
    fn now_ms(&self) -> f64 {
        self.clock
            .now_ms(ClockSite::ObservationOnly)
            .map(|v| v as f64)
            .unwrap_or(0.0)
    }
}

impl ReplaySink for ProdReplaySink {
    fn update_experiment_status(
        &mut self,
        _status: &str,
        payload: Value,
    ) -> Result<(), String> {
        self.db
            .store
            .update_rows(
                "experiments",
                &[PgFilter::eq("id", self.experiment_id.clone())],
                &payload,
                false,
            )
            .map(|_| ())
            .map_err(|e| e.message)
    }

    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        if self.buffer_enabled && via_buffer {
            if let Some(b) = self.buffer.as_ref() {
                b.add_snapshot_insert(serde_to_js(&row));
                return;
            }
        }
        self.direct_insert("portfolio_snapshots", row, "快照保存失败");
    }

    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        if self.buffer_enabled {
            if let Some(b) = self.buffer.as_ref() {
                b.add_token_insert(serde_to_js(&row));
                return Ok(());
            }
        }
        self.direct_token_insert(row)
    }

    fn add_token_status_update(&mut self, token_address: &str, status: &str, _updated_at: &str) {
        if self.buffer_enabled {
            if let Some(b) = self.buffer.as_ref() {
                b.add_token_status_update(TokenStatusUpdate {
                    experiment_id: JsonValue::String(self.experiment_id.clone()),
                    token_address: JsonValue::String(token_address.to_string()),
                    status: JsonValue::String(status.to_string()),
                });
                return;
            }
        }
        self.direct_token_status(token_address, status);
    }

    fn pending_flush_count(&self) -> usize {
        self.buffer
            .as_ref()
            .map(|b| b.pending_count())
            .unwrap_or(0)
    }

    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        if let Some(b) = self.buffer.as_ref() {
            let stats = b.flush(experiment_id);
            if !stats.errors.is_empty() {
                return Err(format!("write buffer flush errors: {}", stats.errors.len()));
            }
        }
        Ok(())
    }

    fn periodic_flush(&mut self, experiment_id: &str) {
        if let Some(b) = self.buffer.as_ref() {
            let stats = b.flush(experiment_id);
            if !stats.errors.is_empty() {
                self.logger.log(
                    LogLevel::Error,
                    Some(experiment_id),
                    "BacktestEngine",
                    &format!("周期性 flush 失败: {} errors", stats.errors.len()),
                );
            }
        }
    }

    fn calculate_stats(&mut self, experiment_id: &str) -> Result<StatsWriteSummary, String> {
        let mut source = DirectTradesSource {
            db: self.db.clone(),
        };
        let clk = ProdStatsClock {
            clock: &*self.clock,
        };
        let stats = calculate_experiment_stats_with_source(&mut source, experiment_id, &clk)
            .map_err(|e| e.0)?;
        let stats_json = serde_json::from_str(&stats.to_json().stringify()).unwrap_or(Value::Null);
        Ok(StatsWriteSummary {
            token_count: stats.token_count as u64,
            win_rate: stats.win_rate,
            bnb_change: stats.bnb_change,
            total_return: stats.total_return,
            stats_json,
        })
    }

    fn write_stats(&mut self, experiment_id: &str, stats: Value) -> Result<(), String> {
        let patch = json!({"stats": stats});
        self.db
            .store
            .update_rows(
                "experiments",
                &[PgFilter::eq("id", experiment_id.to_string())],
                &patch,
                false,
            )
            .map(|_| ())
            .map_err(|e| e.message)
    }

    fn destroy_tpa(&mut self) {}

    fn add_signal_insert(&mut self, row: Value) {
        if self.buffer_enabled {
            if let Some(b) = self.buffer.as_ref() {
                b.add_signal_insert(serde_to_js(&row));
                return;
            }
        }
        self.direct_insert("strategy_signals", row, "强平信号保存失败");
    }

    fn direct_signal_insert(&mut self, row: Value) {
        self.direct_insert("strategy_signals", row, "信号保存失败");
    }

    fn add_signal_update(&mut self, signal_id: Value, update_data: Value) {
        if !self.buffer_enabled {
            return;
        }
        if let Some(b) = self.buffer.as_ref() {
            b.add_signal_update(serde_to_js(&signal_id), serde_to_js(&update_data));
        }
    }

    fn add_trade_insert(&mut self, row: Value) {
        if self.buffer_enabled {
            if let Some(b) = self.buffer.as_ref() {
                b.add_trade_insert(serde_to_js(&row));
                return;
            }
        }
        self.direct_insert("trades", row, "交易保存失败");
    }

    fn add_token_status_update_direct(&mut self, token_address: &str, status: &str) {
        self.add_token_status_update(token_address, status, "");
    }
}

// ───────────────────────────── TPA preload port ─────────────────────────────

/// Production TPA port wired to a live `BacktestRuntime` (preload + wallet
/// index injection into the runtime's own `TpaGateService`).
pub struct RuntimeTpaPort<'a> {
    pub runtime: &'a mut crate::backtest_runtime::BacktestRuntime,
}

impl<'a> TpaGatePort for RuntimeTpaPort<'a> {
    fn preload_token_profiles(
        &mut self,
        tokens: &[String],
        source: &mut dyn TpaProfileSource,
    ) -> Result<TpaPreloadOutcome, String> {
        let mut cache = 0usize;
        for chunk in tokens.chunks(100) {
            let rows = source.load_token_profiles(chunk)?;
            let js_rows: Vec<richer_strategy::strategy::value::JsVal> = rows
                .iter()
                .map(|r| {
                    let j = serde_to_js(r);
                    crate::backtest_runtime::js_json_to_jsval(&j)
                })
                .collect();
            cache += self
                .runtime
                .preload_tpa_token_profile_rows(chunk, js_rows);
        }
        Ok(TpaPreloadOutcome {
            token_count: tokens.len(),
            cache_count: cache,
        })
    }

    fn set_wallet_ticks_index(
        &mut self,
        ticks: &[ReplayTick],
    ) -> Result<TpaWalletIndexOutcome, String> {
        let traders = self.runtime.set_tpa_wallet_ticks_index(ticks);
        let annotated = ticks.iter().filter(|t| t.block_time.is_some()).count();
        Ok(TpaWalletIndexOutcome {
            tick_count: ticks.len(),
            log: format!(
                "TPA 门钱包索引注入: {} 笔 → {} wallets（补 block_time {} 笔）",
                ticks.len(),
                traders,
                annotated
            ),
        })
    }

    fn destroy(&mut self) {}
}
