//! Backtest data-source seams (M2-T2): token metadata three channels
//! (source experiment / window / case set), graduation events + sidecar
//! wiring, deterministic window trace, filters, and the `_mapPool` pure helper.
//!
//! All DB access is injected via traits (`MetadataQueryClient`,
//! `TokenCreateSource`, `GraduationSource`); zero real DB/network/wall clock.

use std::path::Path;

use crate::determinism::{Clock, ClockSite};
use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::pure;
use crate::runtime::Sleeper;
use crate::time_iso;
use crate::tick_cache::codec::{self, TickCacheError};
use crate::tick_cache::sidecar::{
    self, GradEvent, GradRow, GraduationSource, TokenCreateSource, WindowCreateTrace,
    WindowEventRow,
};
use crate::tick_cache::store;

pub const TICK_PAGE_SIZE: usize = 500;
pub const MAX_TICK_PAGES: usize = 2000;
pub const EVENT_PAGE_LIMIT: usize = 1000;
pub const CASE_PRECHECK_LIMIT: usize = 1000;
pub const CASE_MEMBER_LIMIT: usize = 5000;
pub const CASE_PAGE_SIZE: usize = 500;
pub const GRAD_BATCH: usize = 50;

/// Insertion-ordered token meta map (`_tokenMeta`): JS `Map.set` semantics
/// (existing key overwrites value in place, keeping first insertion position).
#[derive(Debug, Clone, Default)]
pub struct TokenMetaMap {
    entries: Vec<(String, JsonValue)>,
    /// Key -> entry position (keeps `entries` insertion order while making
    /// `get`/`set` O(1); register_token/token lookup previously scanned all
    /// ~17k tokens linearly on every call).
    index: std::collections::HashMap<String, usize>,
}

impl PartialEq for TokenMetaMap {
    fn eq(&self, other: &Self) -> bool {
        self.entries == other.entries
    }
}

impl TokenMetaMap {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    pub fn entries(&self) -> &[(String, JsonValue)] {
        &self.entries
    }
    pub fn into_entries(self) -> Vec<(String, JsonValue)> {
        self.entries
    }
    pub fn get(&self, key: &str) -> Option<&JsonValue> {
        self.index
            .get(key)
            .and_then(|i| self.entries.get(*i))
            .map(|(_, v)| v)
    }
    pub fn keys(&self) -> Vec<String> {
        self.entries.iter().map(|(k, _)| k.clone()).collect()
    }
    pub fn set(&mut self, key: String, value: JsonValue) {
        if let Some(pos) = self.index.get(&key).copied() {
            self.entries[pos].1 = value;
        } else {
            self.index.insert(key.clone(), self.entries.len());
            self.entries.push((key, value));
        }
    }
    pub fn set_from_entries(&mut self, entries: &[(JsonValue, JsonValue)]) {
        for (k, v) in entries {
            let key = match k {
                JsonValue::String(s) => s.clone(),
                other => other.js_to_string(),
            };
            self.set(key, v.clone());
        }
    }
}

/// DB injection for token metadata channels (`experiment_tokens` /
/// `case_collections` / `case_collection_tokens`).
pub trait MetadataQueryClient {
    /// `experiment_tokens ... eq(experiment_id).order(created_at asc).range(from, from+limit-1)`.
    fn source_experiment_tokens_page(
        &mut self,
        experiment_id: &str,
        from: usize,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError>;

    /// `case_collections.select('id,name').eq('id', id).maybeSingle()`.
    fn case_collection(&mut self, id: &str) -> Result<Option<JsonValue>, TickCacheError>;

    /// `case_collection_tokens.select('token_address, platform, sync_state').eq(collection_id).limit(limit)`
    /// (no order, no pagination — Q-CASE-1 quirk).
    fn case_member_precheck(
        &mut self,
        collection_id: &str,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError>;

    /// `case_collection_tokens.select('id',{count:'exact',head:true}).eq(collection_id)`.
    fn case_member_count(&mut self, collection_id: &str) -> Result<Option<f64>, TickCacheError>;

    /// `case_collection_tokens.select('token_address, platform, token_meta').eq(collection_id).order(id asc).range(from, from+limit-1)`.
    fn case_member_page(
        &mut self,
        collection_id: &str,
        from: usize,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError>;
}

fn opt_truthy_str(v: Option<&JsonValue>) -> Option<String> {
    match v {
        Some(x) if x.truthy() => Some(match x {
            JsonValue::String(s) => s.clone(),
            other => other.js_to_string(),
        }),
        _ => None,
    }
}

fn num_or_zero(v: Option<&JsonValue>) -> f64 {
    match v {
        Some(x) => {
            let n = x.js_to_number();
            if n.is_nan() || n == 0.0 {
                0.0
            } else {
                n
            }
        }
        None => 0.0,
    }
}

fn positive_number_or_null(v: Option<&JsonValue>) -> Option<f64> {
    match v {
        Some(x) => {
            let n = x.js_to_number();
            if n > 0.0 {
                Some(n)
            } else {
                None
            }
        }
        None => None,
    }
}

/// `_loadTokenMetadataFromSourceExperiment` row -> nine-key meta.
fn source_row_to_meta(row: &JsonValue, ignore_launch_price_bnb: bool) -> JsonValue {
    let raw = row.get("raw_api_data");
    let symbol = opt_truthy_str(row.get("token_symbol")).unwrap_or_default();
    let name = raw
        .and_then(|r| r.get("name"))
        .filter(|v| v.truthy())
        .map(|v| match v {
            JsonValue::String(s) => s.clone(),
            other => other.js_to_string(),
        })
        .unwrap_or_default();
    let platform = opt_truthy_str(row.get("platform")).unwrap_or_else(|| "fourmeme".to_string());
    let created_at_val = match row.get("created_at") {
        Some(v) if v.truthy() => {
            let ms = time_iso::js_date_value_ms(Some(v));
            JsonValue::Number(ms / 1000.0)
        }
        _ => JsonValue::Null,
    };
    let total_supply = num_or_zero(raw.and_then(|r| r.get("totalSupply")));
    let creator = opt_truthy_str(row.get("creator_address"))
        .or_else(|| opt_truthy_str(raw.and_then(|r| r.get("creator"))))
        .map(JsonValue::String)
        .unwrap_or(JsonValue::Null);
    let grad = positive_number_or_null(raw.and_then(|r| r.get("gradAmtBnb")))
        .map(JsonValue::Number)
        .unwrap_or(JsonValue::Null);
    let create_tx_hash = opt_truthy_str(raw.and_then(|r| r.get("txHash")))
        .map(JsonValue::String)
        .unwrap_or(JsonValue::Null);
    let launch_price_bnb = if ignore_launch_price_bnb {
        JsonValue::Null
    } else {
        positive_number_or_null(row.get("launch_price_bnb"))
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null)
    };
    JsonValue::Object(vec![
        ("symbol".into(), JsonValue::String(symbol)),
        ("name".into(), JsonValue::String(name)),
        ("platform".into(), JsonValue::String(platform)),
        ("createdAtSec".into(), created_at_val),
        ("totalSupply".into(), JsonValue::Number(total_supply)),
        ("creator".into(), creator),
        ("graduationThresholdBnb".into(), grad),
        ("createTxHash".into(), create_tx_hash),
        ("launchPriceBnb".into(), launch_price_bnb),
    ])
}

/// Source-experiment channel (`_loadTokenMetadataFromSourceExperiment`).
/// Paging guard exact: page 2001 short page accepted; full 500-row page at
/// offset 1,000,000 throws `源实验代币数超出分页保护上限`.
pub fn load_token_metadata_from_source_experiment(
    client: &mut dyn MetadataQueryClient,
    source_experiment_id: &str,
    ignore_launch_price_bnb: bool,
) -> Result<TokenMetaMap, TickCacheError> {
    let mut meta = TokenMetaMap::new();
    let mut from: usize = 0;
    loop {
        let rows = client
            .source_experiment_tokens_page(source_experiment_id, from, TICK_PAGE_SIZE)
            .map_err(|e| TickCacheError(format!("读取源实验代币元数据失败: {}", e.0)))?;
        for row in &rows {
            let key = match row.get("token_address") {
                Some(JsonValue::String(s)) => s.clone(),
                Some(other) => other.js_to_string(),
                None => "undefined".to_string(),
            };
            meta.set(key, source_row_to_meta(row, ignore_launch_price_bnb));
        }
        if rows.len() < TICK_PAGE_SIZE {
            break;
        }
        from += TICK_PAGE_SIZE;
        if from > MAX_TICK_PAGES * TICK_PAGE_SIZE {
            return Err(TickCacheError("源实验代币数超出分页保护上限".to_string()));
        }
    }
    Ok(meta)
}

/// Result of Case-collection pre-validation (`_initializeDataSources`).
#[derive(Debug, Clone, PartialEq)]
pub struct CaseValidation {
    pub id: String,
    pub name: String,
    /// `[...new Set(members.map(m => m.platform))]` over the precheck rows
    /// (Q-CASE-1: first 1000 only, no order).
    pub platforms: Vec<String>,
    pub precheck_member_count: usize,
    pub not_synced_count: usize,
    pub allow_partial_case_sync: bool,
}

/// Case pre-validation: collection exists; precheck members (`limit(1000)`,
/// no order — Q-CASE-1 parity); non-empty; sync_state gate (allowPartial).
/// Emits the exact JS info log.
#[allow(clippy::too_many_arguments)]
pub fn validate_case_collection(
    client: &mut dyn MetadataQueryClient,
    case_id: &str,
    allow_partial_case_sync: bool,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> Result<CaseValidation, TickCacheError> {
    let col = client
        .case_collection(case_id)
        .map_err(|e| TickCacheError(format!("读取 Case 集合失败: {}", e.0)))?;
    let col = match col {
        Some(c) => c,
        None => return Err(TickCacheError(format!("Case 集合不存在: {}", case_id))),
    };
    let name = opt_truthy_str(col.get("name")).unwrap_or_default();
    let members = client
        .case_member_precheck(case_id, CASE_PRECHECK_LIMIT)
        .map_err(|e| TickCacheError(format!("读取 Case 集合成员失败: {}", e.0)))?;
    if members.is_empty() {
        return Err(TickCacheError(format!(
            "Case 集合为空（集合是显式资产，空集=配置错误，区别于窗口通道空集合法形状）: {}",
            name
        )));
    }
    let mut not_synced: Vec<String> = Vec::new();
    let mut platforms: Vec<String> = Vec::new();
    for m in &members {
        let sync_ok = matches!(m.get("sync_state"), Some(JsonValue::String(s)) if s == "synced");
        if !sync_ok {
            let addr = match m.get("token_address") {
                Some(JsonValue::String(s)) => s.clone(),
                Some(other) => other.js_to_string(),
                None => "undefined".to_string(),
            };
            not_synced.push(addr);
        }
        let plat = match m.get("platform") {
            Some(JsonValue::String(s)) => s.clone(),
            Some(other) => other.js_to_string(),
            None => "undefined".to_string(),
        };
        if !platforms.iter().any(|p| *p == plat) {
            platforms.push(plat);
        }
    }
    if !not_synced.is_empty() && !allow_partial_case_sync {
        let mut sample = not_synced
            .iter()
            .take(5)
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        if not_synced.len() > 5 {
            sample.push_str(" …");
        }
        return Err(TickCacheError(format!(
            "Case 集合含 {} 个未同步成员（{}）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true",
            not_synced.len(),
            sample
        )));
    }
    logger.log(
        LogLevel::Info,
        experiment_id,
        "BacktestEngine",
        &format!(
            "📊 Case 集合通道: {}（{} 票，平台并集={}，未同步={}{}）",
            name,
            members.len(),
            platforms.join(","),
            not_synced.len(),
            if allow_partial_case_sync {
                "（allowPartialCaseSync 豁免）"
            } else {
                ""
            }
        ),
    );
    Ok(CaseValidation {
        id: case_id.to_string(),
        name,
        platforms,
        precheck_member_count: members.len(),
        not_synced_count: not_synced.len(),
        allow_partial_case_sync,
    })
}

/// Case metadata loader (`_loadTokenMetadataFromCaseSet`). Copies Q-CASE-2:
/// `count == null` silently yields empty map (no throw); reconciliation uses
/// `count || 0`. Shape defence: token_meta must have truthy `payload` and own
/// `blockTimeIso` key.
#[allow(clippy::too_many_arguments)]
pub fn load_token_metadata_from_case_set(
    client: &mut dyn MetadataQueryClient,
    case_id: &str,
    case_name_or_id: &str,
    ignore_launch_price_bnb: bool,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> Result<TokenMetaMap, TickCacheError> {
    let count = client
        .case_member_count(case_id)
        .map_err(|e| TickCacheError(format!("读取 Case 集合成员数失败: {}", e.0)))?;
    if let Some(c) = count {
        if c > CASE_MEMBER_LIMIT as f64 {
            return Err(TickCacheError(format!(
                "Case 集合成员 {} 超总上限 {}（数据形状异常，宁拒不漏）",
                js_json::json_number_display(c),
                CASE_MEMBER_LIMIT
            )));
        }
    }
    // Q-CASE-2: count == null -> `for (from=0; from<count; ...)` never runs.
    let effective_count = count.unwrap_or(0.0);
    let mut list: Vec<JsonValue> = Vec::new();
    let mut from: usize = 0;
    while (from as f64) < effective_count {
        let page = client
            .case_member_page(case_id, from, CASE_PAGE_SIZE)
            .map_err(|e| TickCacheError(format!("读取 Case 集合成员元数据失败: {}", e.0)))?;
        if page.is_empty() {
            break;
        }
        let page_len = page.len();
        list.extend(page);
        if page_len < CASE_PAGE_SIZE {
            break;
        }
        from += CASE_PAGE_SIZE;
    }
    let expected = count.unwrap_or(0.0);
    if (list.len() as f64) != expected {
        return Err(TickCacheError(format!(
            "Case 集合成员对账失配（分页累计 {} ≠ count {}）",
            list.len(),
            js_json::json_number_display(expected)
        )));
    }
    let mut meta_map = TokenMetaMap::new();
    for row in &list {
        let meta = match row.get("token_meta") {
            Some(v) if v.truthy() => v,
            _ => &EMPTY_OBJ,
        };
        let payload = meta.get("payload");
        let has_block_time_iso = meta.get("blockTimeIso").is_some();
        let payload_truthy = payload.map(|p| p.truthy()).unwrap_or(false);
        if !payload_truthy || !has_block_time_iso {
            let addr = match row.get("token_address") {
                Some(JsonValue::String(s)) => s.clone(),
                Some(other) => other.js_to_string(),
                None => "undefined".to_string(),
            };
            return Err(TickCacheError(format!(
                "Case 集合成员 token_meta 非正式快照形状（缺 payload/blockTimeIso 键）: {}——旧扁平直铺形状会让装载静默落空（symbol=Unknown+出生锚回落首 tick），先跑 scripts/migrate-jg6-token-meta.cjs --collection <集合uuid|name> 迁移（宁拒不漏）",
                addr
            )));
        }
        let mut payload_val = payload.cloned().unwrap_or_else(|| JsonValue::Object(Vec::new()));
        if ignore_launch_price_bnb {
            if let JsonValue::Object(entries) = &mut payload_val {
                if let Some(slot) = entries.iter_mut().rev().find(|(k, _)| k == "launchPriceBnb") {
                    slot.1 = JsonValue::Null;
                } else {
                    entries.push(("launchPriceBnb".to_string(), JsonValue::Null));
                }
            }
        }
        let platform = meta
            .get("platform")
            .filter(|v| v.truthy())
            .or_else(|| row.get("platform").filter(|v| v.truthy()));
        let block_time_iso = meta.get("blockTimeIso").filter(|v| v.truthy());
        let derived = pure::token_meta_from_create_payload(platform, Some(&payload_val), block_time_iso);
        let key = match row.get("token_address") {
            Some(JsonValue::String(s)) => s.clone(),
            Some(other) => other.js_to_string(),
            None => "undefined".to_string(),
        };
        meta_map.set(key, derived);
    }
    logger.log(
        LogLevel::Info,
        experiment_id,
        "BacktestEngine",
        &format!(
            "Case 集合通道 token 集: {} 票（{}）",
            list.len(),
            case_name_or_id
        ),
    );
    Ok(meta_map)
}

static EMPTY_OBJ: JsonValue = JsonValue::Object(Vec::new());

/// Window-channel loader config (`_loadTokenMetadataFromEvents`).
pub struct WindowMetaConfig<'a> {
    pub platforms: &'a [String],
    pub scope_key: &'a str,
    pub start_ms: f64,
    pub end_ms: f64,
    pub cache_dir: &'a Path,
    pub can_use_sidecar: bool,
    pub frozen: bool,
    pub experiment_id: Option<&'a str>,
    pub clock: &'a dyn Clock,
    pub logger: &'a dyn Logger,
    pub sleeper: &'a dyn Sleeper,
    pub completion_order: Option<&'a [String]>,
}

/// Window-channel token metadata (`_loadTokenMetadataFromEvents`): frozen
/// sidecar read (zero DB), or normal binary-split fetch + sidecar write.
pub fn load_token_metadata_from_window(
    source: &mut dyn TokenCreateSource,
    cfg: &WindowMetaConfig<'_>,
    trace: &mut WindowCreateTrace,
) -> Result<TokenMetaMap, TickCacheError> {
    let platform_key = codec::platform_key(cfg.platforms);
    let file = codec::token_meta_filename(cfg.scope_key, &platform_key);
    let mut map = TokenMetaMap::new();
    if cfg.frozen && cfg.can_use_sidecar {
        let cached = store::read_meta_json(cfg.cache_dir, cfg.scope_key, &file)?;
        let frozen = sidecar::validate_token_meta_frozen(
            cached,
            cfg.scope_key,
            cfg.platforms,
            &platform_key,
            Some(cfg.start_ms),
            Some(cfg.end_ms),
            &file,
            cfg.logger,
            cfg.experiment_id,
        )?;
        map.set_from_entries(&frozen.entries);
        trace.platforms = cfg.platforms.to_vec();
        trace.entries = frozen.entries.clone();
        trace.platform_counts = frozen
            .platform_counts
            .iter()
            .map(|(p, n)| (p.clone(), *n as usize))
            .collect();
        return Ok(map);
    }
    let mut side = sidecar::build_token_meta_sidecar_traced(
        cfg.platforms,
        cfg.scope_key,
        Some(cfg.start_ms),
        Some(cfg.end_ms),
        source,
        cfg.sleeper,
        cfg.logger,
        cfg.experiment_id,
        "",
        cfg.completion_order,
        false,
        trace,
    )?;
    // N2: consume savedAt clock only after all queries succeeded (JS writes
    // sidecar after loading; failed fetch consumes zero clock sites).
    if cfg.can_use_sidecar {
        let saved_at = cfg
            .clock
            .now_iso(ClockSite::SidecarTokenMetaSavedAt)
            .map_err(|e| TickCacheError(e.0))?;
        if let JsonValue::Object(entries) = &mut side.json {
            for (k, v) in entries.iter_mut() {
                if k == "savedAt" {
                    *v = JsonValue::String(saved_at.clone());
                }
            }
        }
    }
    map.set_from_entries(&side.entries);
    if cfg.can_use_sidecar {
        if let Err(e) = store::write_meta_json(cfg.cache_dir, cfg.scope_key, &file, &side.json) {
            cfg.logger.log(
                LogLevel::Warn,
                cfg.experiment_id,
                "BacktestEngine",
                &format!(
                    "窗口 token 元数据 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: {}",
                    e.0
                ),
            );
        }
    }
    if map.is_empty() {
        cfg.logger.log(
            LogLevel::Warn,
            cfg.experiment_id,
            "BacktestEngine",
            &format!(
                "窗口内无 token_create 事件（{} ~ {}）——空 token 集合法形状，回放将零信号",
                time_iso::to_iso_string(cfg.start_ms).unwrap_or_else(|_| "Invalid Date".to_string()),
                time_iso::to_iso_string(cfg.end_ms).unwrap_or_else(|_| "Invalid Date".to_string())
            ),
        );
    }
    Ok(map)
}

/// Apply `backtest.tokenAddresses` filter to `_tokenMeta` in place and log
/// the exact warn line (double-defence metadata crop + tick row filter).
pub fn apply_token_address_filter(
    meta: &mut TokenMetaMap,
    filter: Option<&[String]>,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) {
    let Some(filter) = filter else {
        return;
    };
    let addresses: Vec<JsonValue> = filter
        .iter()
        .map(|s| JsonValue::String(s.clone()))
        .collect();
    let mut entries = meta.clone().into_entries();
    let res = pure::filter_token_meta_by_addresses(&mut entries, Some(&addresses));
    meta.entries = entries;
    let miss_note = if res.missing.is_empty() {
        String::new()
    } else {
        format!(
            "；⚠️ {} 个限定地址不在回测 token 集（将零 ticks 零信号）: {}",
            res.missing.len(),
            res.missing.join(", ")
        )
    };
    logger.log(
        LogLevel::Warn,
        experiment_id,
        "BacktestEngine",
        &format!(
            "token 集限定 (backtest.tokenAddresses): token 集 {} 票 → {} 票{}",
            res.before, res.kept, miss_note
        ),
    );
}

/// Per-batch graduation trace (spec §7.2 B `graduationTrace`).
#[derive(Debug, Clone, PartialEq)]
pub struct GraduationBatchTrace {
    pub batch_index: usize,
    pub addresses: Vec<String>,
    pub rows: Vec<JsonValue>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct GraduationTrace {
    pub token_meta_key_order: Vec<String>,
    pub batches: Vec<GraduationBatchTrace>,
    pub map_pool_completion_order: Option<Vec<String>>,
    pub sorted_events: Vec<GradEvent>,
}

/// Graduation loader config (`_loadGraduationEvents`).
pub struct GraduationLoadConfig<'a> {
    pub addresses: &'a [String],
    pub platforms: &'a [String],
    pub scope_key: Option<&'a str>,
    pub tick_cache_available: bool,
    pub frozen: bool,
    pub start_ms: Option<f64>,
    pub end_ms: Option<f64>,
    pub case_collection_id: Option<&'a str>,
    pub cache_dir: &'a Path,
    pub experiment_id: Option<&'a str>,
    pub clock: &'a dyn Clock,
    pub logger: &'a dyn Logger,
    pub sleeper: &'a dyn Sleeper,
}

/// Graduation event loader: frozen sidecar read (zero DB) or batched fetch
/// (50/batch, 3 attempts, blockTimeMs precedence, stable sort) + sidecar write.
pub fn load_graduation_events(
    source: &mut dyn GraduationSource,
    cfg: &GraduationLoadConfig<'_>,
    trace: &mut GraduationTrace,
) -> Result<Vec<GradEvent>, TickCacheError> {
    trace.token_meta_key_order = cfg.addresses.to_vec();
    let can_use = cfg.tick_cache_available && cfg.scope_key.is_some();
    let scope = cfg.scope_key.unwrap_or("");
    let platform_key = codec::platform_key(cfg.platforms);
    let digest = codec::addr_digest(cfg.addresses);
    let file = codec::graduation_filename(scope, &platform_key, cfg.start_ms, cfg.end_ms, &digest);
    if cfg.frozen && can_use {
        let cached = store::read_meta_json(cfg.cache_dir, scope, &file)?;
        let events = sidecar::validate_graduation_frozen(
            cached,
            scope,
            &platform_key,
            cfg.start_ms,
            cfg.end_ms,
            &digest,
            cfg.addresses.len(),
            &file,
            cfg.logger,
            cfg.experiment_id,
        )?;
        trace.sorted_events = events.clone();
        return Ok(events);
    }
    let mut events: Vec<GradEvent> = Vec::new();
    // JS `_mapPool(batches, 5, fetchGradBatch)`: concurrency 5; on error stop
    // dispatching new batches but in-flight (already-started) batches settle.
    let batches: Vec<Vec<String>> = cfg
        .addresses
        .chunks(GRAD_BATCH)
        .map(|b| b.to_vec())
        .collect();
    let n_workers = crate::tick_source::LOAD_POOL_CONCURRENCY.min(batches.len());
    let mut worker_clones = if n_workers > 1 {
        source.parallel_clones(n_workers)
    } else {
        None
    };
    let results = match worker_clones.as_mut() {
        Some(workers) if workers.len() > 1 => {
            // True concurrent batch fetch (JS `_mapPool(batches, 5, ...)`):
            // rounds of in-flight batches; on error finish the current round,
            // keep the first error in input order, stop dispatching new rounds.
            let limit = workers.len().min(crate::tick_source::LOAD_POOL_CONCURRENCY);
            let mut slots: Vec<Option<Vec<GradRow>>> = (0..batches.len()).map(|_| None).collect();
            let mut first_err: Option<TickCacheError> = None;
            let mut pos = 0usize;
            while pos < batches.len() && first_err.is_none() {
                let end = (pos + limit).min(batches.len());
                let round = &batches[pos..end];
                let case_collection_id = cfg.case_collection_id;
                let sleeper = cfg.sleeper;
                let round_res: Vec<Result<Vec<GradRow>, TickCacheError>> =
                    std::thread::scope(|scope| {
                        let handles: Vec<_> = round
                            .iter()
                            .zip(workers.iter_mut())
                            .map(|(batch, client)| {
                                scope.spawn(move || {
                                    sidecar::fetch_grad_retry(
                                        client.as_mut(),
                                        sleeper,
                                        case_collection_id,
                                        batch,
                                    )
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
            match first_err {
                Some(e) => Err(e),
                None => Ok(slots.into_iter().flatten().collect()),
            }
        }
        _ => map_pool(&batches, crate::tick_source::LOAD_POOL_CONCURRENCY, |_i, batch| {
            sidecar::fetch_grad_retry(source, cfg.sleeper, cfg.case_collection_id, batch)
        }),
    }?;
    for (i, rows) in results.into_iter().enumerate() {
        let mut batch_rows = Vec::new();
        for row in rows {
            let row_json = JsonValue::Object(vec![
                ("token_address".into(), row.token_address.clone()),
                ("payload".into(), row.payload.clone()),
                ("block_time".into(), row.block_time.clone()),
            ]);
            batch_rows.push(row_json);
            if let Some(ev) = sidecar::grad_row_to_event(
                row,
                cfg.start_ms,
                cfg.end_ms,
                cfg.logger,
                cfg.experiment_id,
            ) {
                events.push(ev);
            }
        }
        trace.batches.push(GraduationBatchTrace {
            batch_index: i,
            addresses: batches[i].clone(),
            rows: batch_rows,
        });
    }
    sidecar::sort_grad_events(&mut events);
    trace.sorted_events = events.clone();
    if can_use {
        let saved_at = cfg
            .clock
            .now_iso(ClockSite::SidecarGraduationSavedAt)
            .map_err(|e| TickCacheError(e.0))?;
        let json = sidecar::graduation_sidecar_json(
            scope,
            &platform_key,
            cfg.start_ms,
            cfg.end_ms,
            &digest,
            &saved_at,
            &events,
        );
        if let Err(e) = store::write_meta_json(cfg.cache_dir, scope, &file, &json) {
            cfg.logger.log(
                LogLevel::Warn,
                cfg.experiment_id,
                "BacktestEngine",
                &format!(
                    "graduation 事件 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: {}",
                    e.0
                ),
            );
        }
    }
    cfg.logger.log(
        LogLevel::Info,
        cfg.experiment_id,
        "BacktestEngine",
        &format!(
            "🎓 graduation 事件装载: {} 个（token 集合 {}，窗口内）",
            events.len(),
            cfg.addresses.len()
        ),
    );
    Ok(events)
}

/// `_mapPool(items, limit, fn)`: input-order results; JS-style pool dispatch:
/// `min(limit, n)` workers start their first items concurrently (all those
/// tasks are started before observing failure), then new items dispatch as
/// slots free; on first error no NEW items are dispatched and the error is
/// returned after in-flight work settles; empty input returns empty with zero
/// calls (Q-MAPPOOL-EMPTY).
pub fn map_pool<T, R, F>(
    items: &[T],
    limit: usize,
    mut f: F,
) -> Result<Vec<R>, TickCacheError>
where
    F: FnMut(usize, &T) -> Result<R, TickCacheError>,
{
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let n = items.len();
    let limit = limit.max(1).min(n);
    let mut slots: Vec<Option<R>> = (0..n).map(|_| None).collect();
    let mut next = 0usize;
    let mut err: Option<TickCacheError> = None;
    // Each round starts all available worker slots (deterministic logical
    // concurrency: synchronous closures are invoked for every in-flight slot
    // before any failure short-circuits further dispatch).
    while next < n && err.is_none() {
        let end = (next + limit).min(n);
        for i in next..end {
            match f(i, &items[i]) {
                Ok(v) => slots[i] = Some(v),
                Err(e) => {
                    if err.is_none() {
                        err = Some(e);
                    }
                }
            }
        }
        next = end;
    }
    if let Some(e) = err {
        return Err(e);
    }
    Ok(slots.into_iter().flatten().collect())
}

/// Deterministic `Promise.all` failure-winner protocol (§7.2 B).
#[derive(Debug, Clone, PartialEq)] 
pub struct SettleEvent {
    pub group_id: String,
    pub task_id: String,
    pub outcome: String,
    pub error: Option<String>,
    pub order: usize,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SettleScript {
    pub events: Vec<SettleEvent>,
}

impl SettleScript {
    /// Task ids in settle order for a group.
    pub fn settle_order(&self, group_id: &str) -> Vec<String> {
        let mut evs: Vec<&SettleEvent> = self
            .events
            .iter()
            .filter(|e| e.group_id == group_id)
            .collect();
        evs.sort_by_key(|e| e.order);
        evs.into_iter().map(|e| e.task_id.clone()).collect()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PromiseAllFailureWinner {
    pub group_id: String,
    pub winner_task_id: String,
    pub error: String,
    pub settle_order: Vec<String>,
}

/// Execute `Promise.all(tasks)` with deterministic settle order. JS invokes
/// ALL mapped tasks before awaiting, so every task closure is started; only
/// the returned rejection is the first error in `settle_order` (script order,
/// then input order for unlisted tasks). Results are returned in input order.
pub fn run_promise_all<T, F>(
    group_id: &str,
    mut tasks: Vec<(String, F)>,
    script: Option<&SettleScript>,
) -> (Result<Vec<T>, TickCacheError>, Option<PromiseAllFailureWinner>)
where
    F: FnMut() -> Result<T, TickCacheError>,
{
    let n = tasks.len();
    let mut order: Vec<usize> = Vec::with_capacity(n);
    if let Some(s) = script {
        for id in s.settle_order(group_id) {
            if let Some(pos) = tasks.iter().position(|(tid, _)| *tid == id) {
                if !order.contains(&pos) {
                    order.push(pos);
                }
            }
        }
    }
    for i in 0..n {
        if !order.contains(&i) {
            order.push(i);
        }
    }
    let next_settle_order: Vec<String> = order.iter().map(|i| tasks[*i].0.clone()).collect();
    // Start every task (Promise.all map contract).
    let mut results: Vec<Result<T, TickCacheError>> = Vec::with_capacity(n);
    for (_, func) in tasks.iter_mut() {
        results.push(func());
    }
    // Pick the first rejected task in settle order as the Promise.all winner.
    for &idx in &order {
        if let Err(e) = &results[idx] {
            let winner = PromiseAllFailureWinner {
                group_id: group_id.to_string(),
                winner_task_id: tasks[idx].0.clone(),
                error: e.0.clone(),
                settle_order: next_settle_order,
            };
            return (
                Err(TickCacheError(e.0.clone())),
                Some(winner),
            );
        }
    }
    let mut out = Vec::with_capacity(n);
    for r in results {
        match r {
            Ok(v) => out.push(v),
            Err(e) => return (Err(e), None),
        }
    }
    (Ok(out), None)
}

/// `ensureTicksBlockTime(ticks)` for `ReplayTick` (T148d): fills missing
/// falsy `block_time` from `timestamp` (ISO UTC), returning count patched.
pub fn ensure_ticks_block_time(ticks: &mut [crate::engine_load::ReplayTick]) -> Result<usize, String> {
    let mut n = 0usize;
    for t in ticks.iter_mut() {
        let has_bt = matches!(&t.block_time, Some(s) if !s.is_empty());
        if has_bt {
            continue;
        }
        let iso = time_iso::to_iso_string(t.timestamp)?;
        t.block_time = Some(iso);
        n += 1;
    }
    Ok(n)
}

/// Helper for tests/fixtures: build a `WindowEventRow` from serde JSON text.
pub fn window_event_row_from_json(text: &str) -> Result<WindowEventRow, TickCacheError> {
    let v = js_json::parse_json(text)
        .map_err(|e| TickCacheError(format!("window row JSON parse failed: {}", e)))?;
    Ok(WindowEventRow {
        token_address: v.get("token_address").cloned().unwrap_or(JsonValue::Null),
        platform: v.get("platform").cloned().unwrap_or(JsonValue::Null),
        payload: v.get("payload").cloned().unwrap_or(JsonValue::Null),
        block_time: v.get("block_time").cloned().unwrap_or(JsonValue::Null),
    })
}
