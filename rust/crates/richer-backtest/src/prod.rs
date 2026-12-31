//! Production DB adapters for the BacktestEngine (M2 production wiring).
//!
//! All I/O goes through the M5 production `PostgrestStore` (safe-curl transport
//! + PostgREST query builders); tests inject a fake transport or a loopback
//! HTTP server. Zero global state / zero wall-clock calls in this module.

use std::path::Path;
use std::sync::Arc;

use richer_core::Clock as CoreClock;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, PostgrestStore, SelectSpec};
use richer_engine::traits::FreshWalletProfilesLoader;
use richer_fa::rosters::{
    self, paginate_wallet_rows, wallet_rows_to_set, RosterDbError, WalletRosterDb,
    WalletRosterQuery, WalletRosterRow,
};
use serde_json::{json, Value};

use crate::data_sources::MetadataQueryClient;
use crate::determinism::{Clock, ClockSite};
use crate::engine_load::ReplayTick;
use crate::init::{TpaGatePort, TpaPreloadOutcome, TpaProfileSource, TpaWalletIndexOutcome};
use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::replay::{ReplaySink, RichFa, StatsWriteSummary};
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
    js_json::to_serde_value(v)
}

fn serde_to_js(v: &Value) -> JsonValue {
    js_json::from_serde_value(v)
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

    /// 代币税率档案（全局 `token_tax_profiles`；按 token 分批 `.in` ≤100）。
    pub fn load_token_tax_profiles(&self, tokens: &[String]) -> Result<Vec<Value>, String> {
        let mut out: Vec<Value> = Vec::new();
        for chunk in tokens.chunks(100) {
            if chunk.is_empty() {
                continue;
            }
            let lowered: Vec<String> = chunk.iter().map(|a| a.to_lowercase()).collect();
            let spec = SelectSpec::new()
                .columns(
                    "token_address,buy_tax_bps,sell_tax_bps,is_tax_token,protocol_fee_bps,read_status",
                )
                .filter(PgFilter::in_("token_address", lowered));
            let rows = self
                .query_rows("token_tax_profiles", &spec)
                .map_err(|e| e.0)?;
            out.extend(rows.iter().map(js_to_serde));
        }
        Ok(out)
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

    fn parallel_clones(&self, n: usize) -> Option<Vec<Box<dyn TickQueryClient + Send>>> {
        if !self.store.is_per_request_transport() {
            return None;
        }
        Some(
            (0..n)
                .map(|_| Box::new(self.clone()) as Box<dyn TickQueryClient + Send>)
                .collect(),
        )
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

    fn parallel_clones(&self, n: usize) -> Option<Vec<Box<dyn GraduationSource + Send>>> {
        if !self.store.is_per_request_transport() {
            return None;
        }
        Some(
            (0..n)
                .map(|_| Box::new(self.clone()) as Box<dyn GraduationSource + Send>)
                .collect(),
        )
    }
}

impl TpaProfileSource for PostgrestBacktestClient {
    fn load_token_profiles(&mut self, tokens: &[String]) -> Result<Vec<Value>, String> {
        let chunks: Vec<&[String]> = tokens.chunks(100).collect();
        if chunks.len() > 1 && self.store.is_per_request_transport() {
            // Concurrent token_profiles chunk fetch (bounded 5, input-order
            // results, first error in chunk order). Serial fallback below for
            // shared-transport stores/fakes.
            let limit = crate::tick_source::LOAD_POOL_CONCURRENCY.min(chunks.len());
            let mut slots: Vec<Option<Vec<Value>>> = (0..chunks.len()).map(|_| None).collect();
            let mut first_err: Option<String> = None;
            let mut pos = 0usize;
            while pos < chunks.len() && first_err.is_none() {
                let end = (pos + limit).min(chunks.len());
                let round = &chunks[pos..end];
                let round_res: Vec<Result<Vec<Value>, String>> = std::thread::scope(|scope| {
                    let handles: Vec<_> = round
                        .iter()
                        .map(|chunk| {
                            let client = self.clone();
                            scope.spawn(move || {
                                let spec = SelectSpec::new()
                                    .columns("token_address,category,profile,classified_at,category_visible_at")
                                    .filter(PgFilter::in_("token_address", chunk.to_vec()));
                                client
                                    .store
                                    .select_rows("token_profiles", &spec)
                                    .map_err(|e| e.message)
                            })
                        })
                        .collect();
                    handles
                        .into_iter()
                        .map(|h| match h.join() {
                            Ok(r) => r,
                            Err(p) => std::panic::resume_unwind(p),
                        })
                        .collect()
                });
                for (offset, r) in round_res.into_iter().enumerate() {
                    match r {
                        Ok(rows) => slots[pos + offset] = Some(rows),
                        Err(e) => {
                            if first_err.is_none() {
                                first_err = Some(e);
                            }
                        }
                    }
                }
                pos = end;
            }
            if let Some(e) = first_err {
                return Err(e);
            }
            return Ok(slots.into_iter().flatten().flatten().collect());
        }
        let mut out: Vec<Value> = Vec::new();
        for chunk in chunks {
            let spec = SelectSpec::new()
                .columns("token_address,category,profile,classified_at,category_visible_at")
                .filter(PgFilter::in_("token_address", chunk.to_vec()));
            let rows = self
                .store
                .select_rows("token_profiles", &spec)
                .map_err(|e| e.message)?;
            out.extend(rows);
        }
        Ok(out)
    }
}

// ───────────────────────────── FA roster / fresh profiles init ─────────────────────────────

/// Production FA startup inputs (JS `BacktestEngine._initializeDataSources`
/// step 4): fresh wallet profiles (DB, fail-fast) + 11 roster loaders
/// (smartBot/sniper from `wallets` DB; 9 file loaders from `config/rosters`).
pub struct FaRosterInit<'a> {
    pub roster_dir: &'a Path,
    pub store: &'a PostgrestStore,
    pub ws_config: &'a JsonValue,
    pub logger: &'a dyn Logger,
    pub experiment_id: Option<&'a str>,
    pub sleeper: &'a dyn Sleeper,
}

struct StoreWalletRosterDb<'a> {
    store: &'a PostgrestStore,
    logger: &'a dyn Logger,
    experiment_id: Option<&'a str>,
    sleeper: &'a dyn Sleeper,
    label: &'a str,
}

impl WalletRosterDb for StoreWalletRosterDb<'_> {
    fn fetch_wallets_page(
        &self,
        query: &WalletRosterQuery,
    ) -> Result<Vec<WalletRosterRow>, RosterDbError> {
        let mut spec = SelectSpec::new()
            .columns("id,address")
            .eq("chain", query.chain);
        if let Some(cat) = &query.category {
            spec = spec.eq("category", cat.clone());
        }
        if let Some(min) = query.min_token_count {
            spec = spec.filter(PgFilter::gte("token_count", min.to_string()));
        }
        spec = spec
            .filter(PgFilter::gt("id", query.after_id.to_string()))
            .order("id", true)
            .limit(query.limit);
        let mut last_err = String::new();
        for attempt in 1..=4u64 {
            match self.store.select_rows("wallets", &spec) {
                Ok(rows) => {
                    let mut out = Vec::with_capacity(rows.len());
                    for row in rows {
                        let id = match row.get("id") {
                            Some(Value::Number(n)) => n
                                .as_i64()
                                .or_else(|| n.as_f64().map(|f| f as i64))
                                .unwrap_or(0),
                            Some(Value::String(s)) => s.parse::<i64>().unwrap_or(0),
                            _ => 0,
                        };
                        let address = match row.get("address") {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Null) | None => String::new(),
                            Some(other) => other.to_string(),
                        };
                        out.push(WalletRosterRow { id, address });
                    }
                    return Ok(out);
                }
                Err(e) => {
                    let msg = if e.message.is_empty() {
                        e.code.clone().unwrap_or_default()
                    } else {
                        e.message.clone()
                    };
                    last_err = msg.clone();
                    if attempt < 4 {
                        self.logger.log(
                            LogLevel::Warn,
                            self.experiment_id,
                            "BacktestEngine",
                            &format!(
                                "{} 名单分页查询失败 {}/4: {}，重试...",
                                self.label, attempt, msg
                            ),
                        );
                        self.sleeper.sleep_ms(2000 * attempt);
                    }
                }
            }
        }
        Err(RosterDbError { message: last_err })
    }
}

#[allow(clippy::too_many_arguments)]
fn load_wallet_roster_set(
    store: &PostgrestStore,
    category: Option<String>,
    min_token_count: Option<i64>,
    label: &str,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
    sleeper: &dyn Sleeper,
) -> Result<Vec<String>, String> {
    let db = StoreWalletRosterDb {
        store,
        logger,
        experiment_id,
        sleeper,
        label,
    };
    let rows = paginate_wallet_rows(&db, category, min_token_count).map_err(|e| e.message)?;
    Ok(wallet_rows_to_set(&rows).into_iter().collect())
}

fn roster_log_info(init: &FaRosterInit<'_>, msg: &str) {
    init.logger.log(
        LogLevel::Info,
        init.experiment_id,
        "FourMemeFA",
        msg,
    );
}

fn roster_log_warn(init: &FaRosterInit<'_>, msg: &str) {
    init.logger.log(
        LogLevel::Warn,
        init.experiment_id,
        "BacktestEngine",
        msg,
    );
}

/// Load FA fresh-wallet profiles + all rosters for a production backtest.
///
/// Order / failure semantics mirror JS `BacktestEngine._initializeDataSources`:
/// - `gmgn_wallet_profiles` fresh profiles: parse/all-error is fail-fast
///   (`新钱包画像集注入失败（freshWalletHoldPct 依赖）: …`);
/// - rosters: all failures are caught + warned (fail-open); the static loaders
///   themselves keep JS null/empty-set fail-closed semantics (copy roster
///   missing => `None`, famous/etc missing => `Some(empty)`).
pub fn init_fa_rosters_and_fresh_profile(
    fa: &RichFa,
    init: &FaRosterInit<'_>,
) -> Result<(), String> {
    // 1. Fresh wallet profiles (fail-fast).
    let map = <PostgrestStore as FreshWalletProfilesLoader>::load_fresh_wallet_winrates(
        init.store,
    )
    .map_err(|e| format!("新钱包画像集注入失败（freshWalletHoldPct 依赖）: {}", e))?;
    let pairs: Vec<(String, f64)> = map.into_iter().collect();
    fa.inner().set_fresh_wallet_profiles(Some(pairs));

    init_fa_rosters(fa.inner(), init);
    Ok(())
}

/// Load the 11 FA rosters only (JS live `_initializeDataSources` step 3.1;
/// fresh wallet profiles are loaded separately by the engine lifecycle port).
/// Failures are caught + warned (fail-open) with the same log lines as the
/// backtest initializer.
pub fn init_fa_rosters(fa: &richer_fa::FactorAggregator, init: &FaRosterInit<'_>) {
    fa.set_roster_dir(init.roster_dir.to_string_lossy().to_string());

    // 2. smart_bot (DB) — category from wsConfig.factorParams.smartBotCategory.
    let category = init
        .ws_config
        .get("factorParams")
        .and_then(|fp| fp.get("smartBotCategory"))
        .map(|v| v.js_to_string())
        .unwrap_or_else(|| rosters::SMART_BOT_DEFAULT_CATEGORY.to_string());
    match load_wallet_roster_set(
        init.store,
        Some(category.clone()),
        None,
        "smart_bot",
        init.logger,
        init.experiment_id,
        init.sleeper,
    ) {
        Ok(wallets) => {
            let n = wallets.len();
            fa.set_smart_bot_wallets(wallets);
            roster_log_info(
                init,
                &format!(
                    "加载 smart_bot（聪明Bot）名单: {} 个（chain='bsc', category='{}'）",
                    n, category
                ),
            );
        }
        Err(e) => roster_log_warn(init, &format!("smart_bot 名单加载失败(fail-open): {}", e)),
    }

    // 3. sniper (DB, token_count >= 50).
    match load_wallet_roster_set(
        init.store,
        None,
        Some(rosters::SNIPER_TOKEN_COUNT_THR),
        "sniper",
        init.logger,
        init.experiment_id,
        init.sleeper,
    ) {
        Ok(wallets) => {
            let n = wallets.len();
            fa.set_sniper_wallets(wallets);
            roster_log_info(
                init,
                &format!(
                    "加载 sniper（早期快速买入类）名单: {} 个（chain='bsc', token_count≥{}）",
                    n,
                    rosters::SNIPER_TOKEN_COUNT_THR
                ),
            );
        }
        Err(e) => roster_log_warn(
            init,
            &format!(
                "sniper 名单加载失败(fail-open, sniperHolderShare 将恒 null): {}",
                e
            ),
        ),
    }

    // 4. 9 file rosters in JS call order.
    let copy_path = init.roster_dir.join(rosters::COPY_ROSTER_FILE);
    match fa.load_copy_wallet_roster() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载跟单簇名单: {} 个（{}）",
                set.len(),
                copy_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "跟单簇名单加载失败(fail-closed, maxCopyWalletHolderCircPct 将恒 null=门拦): {}",
                e.message
            ),
        ),
    }

    let famous_path = init.roster_dir.join(rosters::FAMOUS_COPY_FILE);
    match fa.load_famous_copy_wallets() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载极著名钱包名单: {} 个（{}）",
                set.len(),
                famous_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "极著名钱包名单加载失败(fail-open, famousCopyWalletCircPct 恒 0=裸比较放行): {}",
                e.message
            ),
        ),
    }

    match fa.load_famous_behavior_groups_with_warnings() {
        Ok(parsed) => {
            for w in &parsed.warns {
                init.logger.log(
                    LogLevel::Warn,
                    init.experiment_id,
                    "FourMemeFA",
                    w,
                );
            }
            roster_log_info(
                init,
                &format!(
                    "加载 famous 行为分组: {} 个钱包（{}）",
                    parsed.map.len(),
                    famous_path.to_string_lossy()
                ),
            );
        }
        Err(e) => roster_log_warn(
            init,
            &format!(
                "famous 行为分组加载失败(fail-open, 分组命中因子恒 0 / null): {}",
                e.message
            ),
        ),
    }

    let notorious_path = init.roster_dir.join(rosters::NOTORIOUS_FILE);
    match fa.load_notorious_wallets() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载臭名昭著钱包集合: {} 个（{}）",
                set.len(),
                notorious_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "臭名昭著钱包集合加载失败(fail-open, notoriousWalletCircPct 恒 0=放行): {}",
                e.message
            ),
        ),
    }

    let smart_path = init.roster_dir.join(rosters::SMART_MONEY_FILE);
    match fa.load_smart_money_wallets() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载聪明钱名单: {} 个（{}）",
                set.len(),
                smart_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "聪明钱名单加载失败(fail-open, smartHold 卖出过滤臂恒放行): {}",
                e.message
            ),
        ),
    }

    let machine_path = init.roster_dir.join(rosters::MACHINE_FILE);
    match fa.load_machine_wallets() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载机器钱包名单: {} 个（{}）",
                set.len(),
                machine_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "机器钱包名单加载失败(fail-open, machineHold 卖出过滤臂恒放行): {}",
                e.message
            ),
        ),
    }

    let sybil_path = init.roster_dir.join(rosters::SYBIL_FILE);
    match fa.load_sybil_clusters() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载 sybil 大簇名单: {} 个（{}）",
                set.len(),
                sybil_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "sybil 大簇名单加载失败(fail-open, sybilClusterHolderCircPct 恒 0=裸比较放行): {}",
                e.message
            ),
        ),
    }

    let cheat_path = init.roster_dir.join(rosters::CHEAT_CREW_FILE);
    match fa.load_cheat_crew_wallets() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载做市/作弊团队名单: {} 个（{}）",
                set.len(),
                cheat_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "做市/作弊团队名单加载失败(fail-open, cheatCrewBuyBnb 恒 0=裸比较放行): {}",
                e.message
            ),
        ),
    }

    let gmgn_path = init.roster_dir.join(rosters::GMGN_PROFILED_FILE);
    match fa.load_gmgn_profiled_wallets() {
        Ok(set) => roster_log_info(
            init,
            &format!(
                "加载 GMGN 画像钱包名单: {} 个（{}）",
                set.len(),
                gmgn_path.to_string_lossy()
            ),
        ),
        Err(e) => roster_log_warn(
            init,
            &format!(
                "GMGN 画像钱包名单加载失败(fail-open, 散户包场保护门恒放行): {}",
                e.message
            ),
        ),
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

    fn update_signals_batch(
        &self,
        ids: &[&JsonValue],
        updates: &[&JsonValue],
    ) -> Vec<Result<(), DbError>> {
        let n = ids.len().min(updates.len());
        let mut items: Vec<(Vec<PgFilter>, Value)> = Vec::with_capacity(n);
        for i in 0..n {
            let id = match ids[i] {
                JsonValue::String(s) => s.clone(),
                other => other.js_to_string(),
            };
            let data = js_to_serde(updates[i]);
            items.push((vec![PgFilter::eq("id", id)], data));
        }
        self.store
            .update_rows_batch("strategy_signals", &items)
            .into_iter()
            .map(|r| r.map_err(db_error_from_store))
            .collect()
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
    buffer: Option<Arc<BacktestWriteBuffer<'static, PostgrestBacktestClient>>>,
    /// Fire-and-forget blocked-signal INSERTs (JS `_persistFactorSellFilterSignal`
    /// is not awaited). Off by default so direct-write tests/fixtures stay
    /// deterministic; production CLI opts in.
    async_direct_signal_inserts: bool,
    direct_write_handles: Vec<std::thread::JoinHandle<()>>,
    /// Fire-and-forget segment-boundary flush (JS `_writeBuffer.flush(...)`
    /// without await at the 5000-tick boundary). Off by default so direct-write
    /// tests/fixtures stay deterministic; production CLI opts in.
    async_periodic_flush: bool,
    /// Single background flush worker (QA N7: bounded thread usage; periodic
    /// boundaries coalesce into at most one in-flight + one queued flush
    /// instead of spawning one OS thread per boundary).
    flush_worker: Option<FlushWorker>,
}

struct FlushWorker {
    tx: Option<std::sync::mpsc::SyncSender<String>>,
    handle: Option<std::thread::JoinHandle<()>>,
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
            Some(Arc::new(BacktestWriteBuffer::new_owned_with_obs_clock(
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
            )))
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
            async_direct_signal_inserts: false,
            direct_write_handles: Vec::new(),
            async_periodic_flush: false,
            flush_worker: None,
        }
    }

    /// Opt into JS fire-and-forget direct blocked-signal inserts (production
    /// CLI only; default stays synchronous for fixture/test determinism).
    pub fn with_async_direct_signal_inserts(mut self, enabled: bool) -> Self {
        self.async_direct_signal_inserts = enabled;
        self
    }

    /// Opt into JS fire-and-forget segment-boundary flush (production CLI only;
    /// default stays synchronous for fixture/test determinism). The inner
    /// `BacktestWriteBuffer` serializes flushes with its own gate, so an
    /// in-flight background flush and the terminal synchronous `flush()` never
    /// overlap their swap-and-write batches; the terminal `flush()` first joins
    /// every background flush, then writes whatever accumulated since.
    pub fn with_async_periodic_flush(mut self, enabled: bool) -> Self {
        self.async_periodic_flush = enabled;
        self
    }

    fn log_flush_thread_panic(&self) {
        self.logger.log(
            LogLevel::Error,
            Some(&self.experiment_id),
            "BacktestEngine",
            "周期性 flush 线程异常",
        );
    }

    fn spawn_flush_worker(&self, buffer: Arc<BacktestWriteBuffer<'static, PostgrestBacktestClient>>) -> Option<FlushWorker> {
        let (tx, rx) = std::sync::mpsc::sync_channel::<String>(1);
        let logger = self.logger.clone();
        let spawned = std::thread::Builder::new()
            .name("backtest-periodic-flush".to_string())
            .spawn(move || {
                while let Ok(exp) = rx.recv() {
                    let stats = buffer.flush(&exp);
                    if !stats.errors.is_empty() {
                        logger.log(
                            LogLevel::Error,
                            Some(&exp),
                            "BacktestEngine",
                            &format!("周期性 flush 失败: {} errors", stats.errors.len()),
                        );
                    }
                }
            });
        match spawned {
            Ok(handle) => Some(FlushWorker {
                tx: Some(tx),
                handle: Some(handle),
            }),
            Err(_) => None,
        }
    }

    /// Wait for every in-flight / queued background periodic flush to finish.
    pub fn drain_background_flushes(&mut self) {
        if let Some(mut worker) = self.flush_worker.take() {
            // Closing the channel lets the worker drain already-queued flush
            // requests and exit; no new requests can arrive after this point.
            worker.tx.take();
            if let Some(h) = worker.handle.take() {
                if h.join().is_err() {
                    self.log_flush_thread_panic();
                }
            }
        }
    }

    fn reap_finished_direct_writes(&mut self) {
        if self.direct_write_handles.is_empty() {
            return;
        }
        let handles = std::mem::take(&mut self.direct_write_handles);
        let mut keep = Vec::with_capacity(handles.len());
        for h in handles {
            if h.is_finished() {
                let _ = h.join();
            } else {
                keep.push(h);
            }
        }
        self.direct_write_handles = keep;
    }

    pub fn drain_direct_writes(&mut self) {
        let handles = std::mem::take(&mut self.direct_write_handles);
        for h in handles {
            let _ = h.join();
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
            Err(e) => {
                // JS `ExperimentDataService.saveToken` catches non-23505
                // errors, logs on the data-service logger (not the experiment
                // ERROR log), returns false and callers ignore it. Emit a WARN
                // (no [ERROR] / 落库失败 integrity markers).
                self.logger.log(
                    LogLevel::Warn,
                    Some(&self.experiment_id),
                    "DataService",
                    &format!("保存代币失败: {}", e.message),
                );
                Ok(())
            }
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
            // JS `ExperimentDataService.updateTokenStatus` logs only on the
            // data-service logger (not the experiment ERROR log).
            self.logger.log(
                LogLevel::Warn,
                Some(&self.experiment_id),
                "DataService",
                &format!(
                    "更新代币状态失败: {} → {}: {}",
                    token_address, status, e.message
                ),
            );
        }
    }

    fn log_signal_insert_failure(&self, row: &Value, err: &str) {
        let meta = match row.get("metadata") {
            Some(Value::Object(m)) => Some(Value::Object(m.clone())),
            Some(Value::String(s)) => serde_json::from_str::<Value>(s).ok(),
            _ => None,
        };
        let mget = |key: &str| -> &str {
            meta.as_ref()
                .and_then(|m| m.get(key))
                .and_then(|v| v.as_str())
                .unwrap_or("")
        };
        let action = row
            .get("action")
            .and_then(|v| v.as_str())
            .or_else(|| row.get("signal_type").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_ascii_lowercase();
        let reason = row.get("reason").and_then(|v| v.as_str()).unwrap_or("");
        let is_force = mget("strategyId") == "force_sell"
            || mget("strategyName") == "回放结束强平"
            || reason == "回放结束强平";
        let err_msg = format!("保存信号失败: {}", err);
        if is_force {
            let addr = row
                .get("token_address")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            self.logger.log(
                LogLevel::Error,
                Some(&self.experiment_id),
                "BacktestEngine",
                &format!("强平信号保存失败 | {} {}", addr, err_msg),
            );
        } else {
            let symbol = row
                .get("token_symbol")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tag = if action == "buy" { "BuyEval" } else { "SellEval" };
            self.logger.log(
                LogLevel::Error,
                Some(&self.experiment_id),
                tag,
                &format!("信号保存失败 | {} {}", symbol, err_msg),
            );
        }
    }
}

impl Drop for ProdReplaySink {
    fn drop(&mut self) {
        self.drain_background_flushes();
        self.drain_direct_writes();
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
        self.direct_insert("portfolio_snapshots", row, "创建投资组合快照失败");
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
        // Join in-flight segment-boundary flushes first; then swap-and-write
        // everything that accumulated since, mirroring JS `await _flushChain`
        // followed by the final awaited flush.
        self.drain_background_flushes();
        if let Some(b) = self.buffer.as_ref() {
            let stats = b.flush(experiment_id);
            if !stats.errors.is_empty() {
                return Err(format!("write buffer flush errors: {}", stats.errors.len()));
            }
        }
        Ok(())
    }

    fn periodic_flush(&mut self, experiment_id: &str) {
        if let Some(b) = self.buffer.clone() {
            if self.async_periodic_flush {
                // Reap an unexpectedly-finished worker (e.g. panic) so the
                // next send does not hit a dead channel; log like before.
                let worker_finished = self
                    .flush_worker
                    .as_ref()
                    .map(|w| {
                        w.handle
                            .as_ref()
                            .map(|h| h.is_finished())
                            .unwrap_or(true)
                    })
                    .unwrap_or(false);
                if worker_finished {
                    if let Some(mut w) = self.flush_worker.take() {
                        w.tx.take();
                        if let Some(h) = w.handle.take() {
                            if h.join().is_err() {
                                self.log_flush_thread_panic();
                            }
                        }
                    }
                }
                if self.flush_worker.is_none() {
                    self.flush_worker = self.spawn_flush_worker(b.clone());
                }
                if let Some(w) = self.flush_worker.as_ref() {
                    if let Some(tx) = &w.tx {
                        match tx.try_send(experiment_id.to_string()) {
                            Ok(()) => return,
                            Err(std::sync::mpsc::TrySendError::Full(_)) => {
                                // A queued flush will run soon and swaps all
                                // pending rows at execution time; coalescing
                                // this boundary loses no rows.
                                return;
                            }
                            Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
                                // Worker died: join/log, clear, fall through to
                                // synchronous flush so rows still land now.
                                if let Some(mut w) = self.flush_worker.take() {
                                    w.tx.take();
                                    if let Some(h) = w.handle.take() {
                                        if h.join().is_err() {
                                            self.log_flush_thread_panic();
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                // Spawn failed or worker dead: fall back to synchronous path.
            }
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

    fn drain_direct_writes(&mut self) {
        ProdReplaySink::drain_direct_writes(self);
    }

    fn drain_background_flushes(&mut self) {
        ProdReplaySink::drain_background_flushes(self);
    }

    fn add_signal_insert(&mut self, row: Value) {
        if self.buffer_enabled {
            if let Some(b) = self.buffer.as_ref() {
                b.add_signal_insert(serde_to_js(&row));
                return;
            }
        }
        // JS buffer-off path: `tradeSignal.save()` throws `保存信号失败: <msg>`
        // and the buy/sell/force-sell callers log with their own context.
        if let Err(e) = self.db.store.insert_rows("strategy_signals", &[row.clone()], false, None)
        {
            self.log_signal_insert_failure(&row, &e.message);
        }
    }

    fn direct_signal_insert(&mut self, row: Value) {
        // Factor-sell-filter blocked row (JS `_persistFactorSellFilterSignal`:
        // fire-and-forget; catch logs WARN `因子卖出过滤拦截行落库失败（已吞） | <symbol> ...`).
        if self.async_direct_signal_inserts {
            self.reap_finished_direct_writes();
            let db = self.db.clone();
            let logger = self.logger.clone();
            let experiment_id = self.experiment_id.clone();
            let handle = std::thread::spawn(move || {
                if let Err(e) =
                    db.store
                        .insert_rows("strategy_signals", &[row.clone()], false, None)
                {
                    let symbol = row
                        .get("token_symbol")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    logger.log(
                        LogLevel::Warn,
                        Some(&experiment_id),
                        "SellEval",
                        &format!(
                            "因子卖出过滤拦截行落库失败（已吞） | {} 保存信号失败: {}",
                            symbol, e.message
                        ),
                    );
                }
            });
            self.direct_write_handles.push(handle);
            return;
        }
        if let Err(e) = self.db.store.insert_rows("strategy_signals", &[row.clone()], false, None)
        {
            let symbol = row
                .get("token_symbol")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            self.logger.log(
                LogLevel::Warn,
                Some(&self.experiment_id),
                "SellEval",
                &format!(
                    "因子卖出过滤拦截行落库失败（已吞） | {} 保存信号失败: {}",
                    symbol, e.message
                ),
            );
        }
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

    fn ensure_lifecycle_run(
        &mut self,
        experiment_id: &str,
        classifier_version: &str,
        definitions: &Value,
        source: &str,
    ) -> Result<i64, String> {
        let spec = SelectSpec::new()
            .columns("id")
            .eq("experiment_id", experiment_id)
            .eq("classifier_version", classifier_version)
            .eq("source", source)
            .limit(1);
        let parse_id = |row: &Value| -> Result<i64, String> {
            match row.get("id") {
                Some(Value::Number(n)) => n
                    .as_i64()
                    .ok_or_else(|| "token_lifecycle_runs.id 非整数".to_string()),
                Some(Value::String(s)) => s
                    .parse::<i64>()
                    .map_err(|_| "token_lifecycle_runs.id 非整数".to_string()),
                _ => Err("token_lifecycle_runs.id 缺失".to_string()),
            }
        };
        if let Some(row) = self
            .db
            .store
            .select_single("token_lifecycle_runs", &spec)
            .map_err(|e| e.message)?
        {
            return parse_id(&row);
        }
        let row = json!({
            "experiment_id": experiment_id,
            "classifier_version": classifier_version,
            "definitions": definitions,
            "source": source,
            "status": "active",
        });
        match self.db.store.insert_row("token_lifecycle_runs", &row, true, false, None) {
            Ok(rows) => match rows.first() {
                Some(r) => parse_id(r),
                None => Err("token_lifecycle_runs 插入无返回".to_string()),
            },
            Err(e) => {
                if e.code.as_deref() == Some("23505") {
                    if let Some(row) = self
                        .db
                        .store
                        .select_single("token_lifecycle_runs", &spec)
                        .map_err(|e2| e2.message)?
                    {
                        return parse_id(&row);
                    }
                }
                Err(e.message)
            }
        }
    }

    fn upsert_lifecycle_segments(&mut self, _run_id: i64, rows: &[Value]) -> Result<(), String> {
        if rows.is_empty() {
            return Ok(());
        }
        self.db
            .store
            .upsert_row(
                "token_lifecycle_segments",
                &Value::Array(rows.to_vec()),
                Some("run_id,token_address,start_block"),
                false,
                false,
            )
            .map(|_| ())
            .map_err(|e| e.message)
    }
}

// ───────────────────────────── TPA preload port ─────────────────────────────

/// Production TPA port wired to a live `BacktestRuntime` (preload + wallet
/// index injection into the runtime's own `TpaGateService`).
pub struct RuntimeTpaPort<'a> {
    pub runtime: &'a mut crate::backtest_runtime::BacktestRuntime,
    pub logger: &'a dyn Logger,
    pub experiment_id: Option<&'a str>,
}

impl<'a> TpaGatePort for RuntimeTpaPort<'a> {
    fn preload_token_profiles(
        &mut self,
        tokens: &[String],
        source: &mut dyn TpaProfileSource,
    ) -> Result<TpaPreloadOutcome, String> {
        let mut cache = 0usize;
        for chunk in tokens.chunks(100) {
            // JS `_queryTokenProfileChunk` error => warn + skip chunk (do not
            // write cache; tokens stay uncached) — fail-open, never abort load.
            let rows = match source.load_token_profiles(chunk) {
                Ok(rows) => rows,
                Err(e) => {
                    self.logger.log(
                        LogLevel::Warn,
                        self.experiment_id,
                        "TpaGate",
                        &format!(
                            "token_profiles 批量查询失败（{} token）: {}",
                            chunk.len(),
                            e
                        ),
                    );
                    continue;
                }
            };
            let js_rows: Vec<richer_strategy::strategy::value::JsVal> = rows
                .iter()
                .map(|r| {
                    let j = serde_to_js(r);
                    crate::backtest_runtime::js_json_to_jsval(&j)
                })
                .collect();
            // JS `preloadTokenProfiles` returns the cumulative `_tokenProfileCache.size`
            // (not a per-chunk delta) — assign, never accumulate.
            cache = self
                .runtime
                .preload_tpa_token_profile_rows(chunk, js_rows);
        }
        self.logger.log(
            LogLevel::Info,
            self.experiment_id,
            "BacktestEngine",
            &format!(
                "TPA 门 token 分类预载: {} token → cache {}",
                tokens.len(),
                cache
            ),
        );
        Ok(TpaPreloadOutcome {
            token_count: tokens.len(),
            cache_count: cache,
        })
    }

    fn set_wallet_ticks_index(
        &mut self,
        ticks: &[ReplayTick],
        patched_block_time: usize,
    ) -> Result<TpaWalletIndexOutcome, String> {
        let traders = self.runtime.set_tpa_wallet_ticks_index(ticks);
        // JS: `const annotated = ensureTicksBlockTime(this._ticks)` (patched
        // count), not the number of rows that already had block_time.
        Ok(TpaWalletIndexOutcome {
            tick_count: ticks.len(),
            log: format!(
                "TPA 门钱包索引注入: {} 笔 → {} wallets（补 block_time {} 笔）",
                ticks.len(),
                traders,
                patched_block_time
            ),
        })
    }

    fn destroy(&mut self) {}
}
