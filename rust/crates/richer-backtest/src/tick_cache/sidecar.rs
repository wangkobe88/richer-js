//! Window token-meta / graduation sidecars: naming, normal-mode derivation,
//! and frozen-mode validation (spec §2.2.4 / §2.2.5, B3/B11).

use std::cmp::Ordering;

use richer_core::jsnum;

use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::runtime::Sleeper;
use crate::time_iso;

use super::codec::{self, TickCacheError};

// ── JS Map key semantics (SameValueZero primitives; objects by reference) ──

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum JsMapKey {
    Null,
    Bool(bool),
    /// Normalized f64 bits: -0 == 0, NaN canonical.
    Number(u64),
    String(String),
    /// Non-primitive key: JS objects compare by reference, so each occurrence
    /// is unique (duplicates never merge).
    Other(u64),
}

impl JsMapKey {
    pub fn from_value(v: &JsonValue, next_other: &mut u64) -> JsMapKey {
        match v {
            JsonValue::Null => JsMapKey::Null,
            JsonValue::Bool(b) => JsMapKey::Bool(*b),
            JsonValue::Number(x) => {
                let normalized = if *x == 0.0 {
                    0.0f64
                } else if x.is_nan() {
                    f64::NAN
                } else {
                    *x
                };
                JsMapKey::Number(normalized.to_bits())
            }
            JsonValue::String(s) => JsMapKey::String(s.clone()),
            JsonValue::Array(_) | JsonValue::Object(_) | JsonValue::Raw(_) => {
                let id = *next_other;
                *next_other = next_other.saturating_add(1);
                JsMapKey::Other(id)
            }
        }
    }

    pub fn from_json(v: &JsonValue) -> JsMapKey {
        let mut next = 0u64;
        Self::from_value(v, &mut next)
    }
}

/// Map preserving JS Map insertion order (existing key update keeps position).
#[derive(Debug, Clone, Default)]
pub struct JsMap {
    entries: Vec<(JsMapKey, JsonValue)>,
    key_values: Vec<JsonValue>,
    next_other: u64,
}

impl JsMap {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    pub fn entries(&self) -> &[(JsMapKey, JsonValue)] {
        &self.entries
    }
    pub fn get(&self, key: &JsMapKey) -> Option<&JsonValue> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
    pub fn set(&mut self, key: JsMapKey, value: JsonValue) {
        if let Some(pos) = self.entries.iter().position(|(k, _)| *k == key) {
            self.entries[pos].1 = value;
        } else {
            self.key_values.push(JsonValue::Null);
            self.entries.push((key, value));
        }
    }
    pub fn set_from_value(&mut self, key_value: &JsonValue, value: JsonValue) {
        let key = JsMapKey::from_value(key_value, &mut self.next_other);
        if let Some(pos) = self.entries.iter().position(|(k, _)| *k == key) {
            self.entries[pos].1 = value;
        } else {
            self.key_values.push(key_value.clone());
            self.entries.push((key, value));
        }
    }
    /// Original key JSON values paired with current values in JS Map order.
    pub fn raw_entries(&self) -> Vec<(JsonValue, JsonValue)> {
        self.entries
            .iter()
            .enumerate()
            .map(|(i, (_, v))| {
                let k = self
                    .key_values
                    .get(i)
                    .cloned()
                    .unwrap_or(JsonValue::Null);
                (k, v.clone())
            })
            .collect()
    }
    pub fn keys(&self) -> Vec<JsMapKey> {
        self.entries.iter().map(|(k, _)| k.clone()).collect()
    }
}

// ── Normal token-meta derivation ──

#[derive(Debug, Clone, PartialEq)]
pub struct WindowEventRow {
    pub token_address: JsonValue,
    pub platform: JsonValue,
    pub payload: JsonValue,
    pub block_time: JsonValue,
}

#[derive(Debug, Clone)]
pub struct WindowPage {
    pub count: Option<f64>,
    pub data: Vec<WindowEventRow>,
}

/// Engine DB injection point: query `wss_events` kind='token_create' for
/// platform in closed `[start_ms, end_ms]`, limit 1000, no ORDER BY.
pub trait TokenCreateSource {
    fn fetch_window(
        &mut self,
        platform: &str,
        start_ms: f64,
        end_ms: f64,
    ) -> Result<WindowPage, TickCacheError>;
}

#[derive(Debug)]
pub struct TokenMetaSidecar {
    pub scope_key: String,
    pub platform_key: String,
    pub start_ms: Option<f64>,
    pub end_ms: Option<f64>,
    pub platform_counts: Vec<(String, usize)>,
    /// Per-platform collected maps in platform order (entries preserve first
    /// insertion order; earlier block_time replaces value in place).
    pub per_platform: Vec<(String, Vec<(JsonValue, WindowEventRow)>)>,
    pub entries: Vec<(JsonValue, JsonValue)>,
    pub json: JsonValue,
}

fn iso_of(ms: f64) -> String {
    time_iso::to_iso_string(ms).unwrap_or_else(|_| "Invalid Date".to_string())
}

fn fetch_window_retry(
    source: &mut dyn TokenCreateSource,
    sleeper: &dyn Sleeper,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
) -> Result<WindowPage, TickCacheError> {
    let mut last_err = String::new();
    for attempt in 1..=3 {
        match source.fetch_window(platform, start_ms, end_ms) {
            Ok(page) => return Ok(page),
            Err(e) => {
                last_err = e.0;
                if attempt < 3 {
                    sleeper.sleep_ms(1000);
                }
            }
        }
    }
    Err(TickCacheError(format!(
        "读取窗口 token_create 事件失败（{} {}~{}，连续 3 次）: {}",
        platform,
        iso_of(start_ms),
        iso_of(end_ms),
        last_err
    )))
}

fn absorb_rows(
    collected: &mut Vec<(JsMapKey, WindowEventRow)>,
    rows: Vec<WindowEventRow>,
) {
    for row in rows {
        let key = JsMapKey::from_json(&row.token_address);
        let new_ts = time_iso::js_date_value_ms(Some(&row.block_time));
        if let Some(slot) = collected.iter_mut().find(|(k, _)| *k == key) {
            let prev_ts = time_iso::js_date_value_ms(Some(&slot.1.block_time));
            if new_ts < prev_ts {
                slot.1 = row;
            }
        } else {
            collected.push((key, row));
        }
    }
}

fn load_window_recursive(
    source: &mut dyn TokenCreateSource,
    sleeper: &dyn Sleeper,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
    collected: &mut Vec<(JsMapKey, WindowEventRow)>,
) -> Result<(), TickCacheError> {
    let page = fetch_window_retry(source, sleeper, platform, start_ms, end_ms)?;
    let count = match page.count {
        Some(c) => c,
        None => {
            return Err(TickCacheError(format!(
                "wss_events token_create count 形状异常（null）: platform={}",
                platform
            )))
        }
    };
    if count == 0.0 {
        return Ok(());
    }
    if count <= 1000.0 {
        if page.data.len() as f64 != count {
            return Err(TickCacheError(format!(
                "窗口 token_create 对账失配（无序页 {} ≠ count {}）: platform={} {}~{}",
                page.data.len(),
                js_json::json_number_display(count),
                platform,
                iso_of(start_ms),
                iso_of(end_ms)
            )));
        }
        absorb_rows(collected, page.data);
        return Ok(());
    }
    if end_ms - start_ms < 1000.0 {
        return Err(TickCacheError(format!(
            "窗口二分到 ≤1s 仍 {} 行 > 页上限（数据形状异常，宁拒不漏）: platform={} {}~{}",
            js_json::json_number_display(count),
            platform,
            iso_of(start_ms),
            iso_of(end_ms)
        )));
    }
    let mid = jsnum::floor((start_ms + end_ms) / 2.0);
    load_window_recursive(source, sleeper, platform, start_ms, mid, collected)?;
    load_window_recursive(source, sleeper, platform, mid + 1.0, end_ms, collected)?;
    Ok(())
}

/// Normal-mode token-meta sidecar derivation (B11). Platforms processed in
/// `_platforms` order; platform results merged in that order.
pub fn build_token_meta_sidecar(
    platforms: &[String],
    scope_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    source: &mut dyn TokenCreateSource,
    sleeper: &dyn Sleeper,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
    saved_at: &str,
) -> Result<TokenMetaSidecar, TickCacheError> {
    let pk = codec::platform_key(platforms);
    let mut platform_counts: Vec<(String, usize)> = Vec::new();
    let mut per_platform: Vec<(String, Vec<(JsonValue, WindowEventRow)>)> = Vec::new();
    let mut entries: Vec<(JsonValue, JsonValue)> = Vec::new();
    let mut total_entries = 0usize;
    let (s, e) = match (start_ms, end_ms) {
        (Some(s), Some(e)) => (s, e),
        _ => {
            // Window channel always has both; without them there is no query span.
            for p in platforms {
                platform_counts.push((p.clone(), 0));
            }
            let json = token_meta_sidecar_json(scope_key, &pk, start_ms, end_ms, saved_at, &platform_counts, &entries);
            return Ok(TokenMetaSidecar {
                scope_key: scope_key.to_string(),
                platform_key: pk,
                start_ms,
                end_ms,
                platform_counts,
                per_platform,
                entries,
                json,
            });
        }
    };
    for platform in platforms {
        let mut collected: Vec<(JsMapKey, WindowEventRow)> = Vec::new();
        load_window_recursive(source, sleeper, platform, s, e, &mut collected)?;
        platform_counts.push((platform.clone(), collected.len()));
        let mut platform_rows: Vec<(JsonValue, WindowEventRow)> = Vec::new();
        for (_, row) in collected.iter() {
            let meta = codec::token_meta_from_create_payload(
                Some(&row.platform),
                Some(&row.payload),
                Some(&row.block_time),
            );
            entries.push((row.token_address.clone(), meta));
            platform_rows.push((row.token_address.clone(), row.clone()));
            total_entries += 1;
        }
        logger.log(
            LogLevel::Info,
            experiment_id,
            "BacktestEngine",
            &format!(
                "时间范围通道 token 集 ({}): 窗口 token_create {} 票",
                platform,
                collected.len()
            ),
        );
        per_platform.push((platform.clone(), platform_rows));
    }
    if total_entries == 0 {
        logger.log(
            LogLevel::Warn,
            experiment_id,
            "BacktestEngine",
            &format!(
                "窗口内无 token_create 事件（{} ~ {}）——空 token 集合法形状，回放将零信号",
                iso_of(s),
                iso_of(e)
            ),
        );
    }
    let json = token_meta_sidecar_json(scope_key, &pk, start_ms, end_ms, saved_at, &platform_counts, &entries);
    Ok(TokenMetaSidecar {
        scope_key: scope_key.to_string(),
        platform_key: pk,
        start_ms,
        end_ms,
        platform_counts,
        per_platform,
        entries,
        json,
    })
}


/// Per-leaf trace entry for the window token_create 二分 tree (`windowCreateTrace`, §7.2 B).
#[derive(Debug, Clone, PartialEq)]
pub struct WindowLeafTrace {
    pub platform: String,
    pub id: String,
    pub start_ms: f64,
    pub end_ms: f64,
    pub count: f64,
    pub rows: Vec<WindowEventRow>,
}

/// Deterministic `windowCreateTrace` (spec §7.2 B): leaf spans, completion
/// order, absorb order, and final merged entries/platformCounts.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct WindowCreateTrace {
    pub platforms: Vec<String>,
    pub leaves: Vec<WindowLeafTrace>,
    pub completion_order: Vec<String>,
    pub absorb_order: Vec<String>,
    pub entries: Vec<(JsonValue, JsonValue)>,
    pub platform_counts: Vec<(String, usize)>,
}

fn leaf_id(platform: &str, start_ms: f64, end_ms: f64) -> String {
    format!(
        "{}:{}:{}",
        platform,
        js_json::json_number_display(start_ms),
        js_json::json_number_display(end_ms)
    )
}

fn script_rank(order: Option<&[String]>, id: &str, fallback: usize) -> (usize, usize) {
    match order.and_then(|o| o.iter().position(|x| x == id)) {
        Some(pos) => (0, pos),
        None => (1, fallback),
    }
}

/// Error propagated through the binary window tree, carrying the originating
/// leaf id + settle rank so nested double-errors pick the globally earliest
/// settling leaf (JS `Promise.all` rejection winner, Q-PROMISE-WINNER).
struct WindowFail {
    err: TickCacheError,
    leaf_id: String,
    rank: (usize, usize),
}

impl WindowFail {
    fn at_node(err: TickCacheError, platform: &str, start_ms: f64, end_ms: f64, completion_order: Option<&[String]>, error_seq: &mut usize) -> Self {
        let id = leaf_id(platform, start_ms, end_ms);
        let rank = script_rank(completion_order, &id, *error_seq);
        *error_seq += 1;
        Self { err, leaf_id: id, rank }
    }
}

/// Plan/query the binary-split window tree (JS `loadWindow` shape), recording
/// leaves in DFS dispatch order. Both siblings are queried; when both error,
/// the error whose originating leaf settles first per `completion_order` wins.
fn plan_window_tree(
    source: &mut dyn TokenCreateSource,
    sleeper: &dyn Sleeper,
    platform: &str,
    start_ms: f64,
    end_ms: f64,
    leaves: &mut Vec<WindowLeafTrace>,
    completion_order: Option<&[String]>,
    error_seq: &mut usize,
) -> Result<WindowNode, WindowFail> {
    let page = match fetch_window_retry(source, sleeper, platform, start_ms, end_ms) {
        Ok(p) => p,
        Err(e) => {
            return Err(WindowFail::at_node(
                e,
                platform,
                start_ms,
                end_ms,
                completion_order,
                error_seq,
            ))
        }
    };
    let count = match page.count {
        Some(c) => c,
        None => {
            return Err(WindowFail::at_node(
                TickCacheError(format!(
                    "wss_events token_create count 形状异常（null）: platform={}",
                    platform
                )),
                platform,
                start_ms,
                end_ms,
                completion_order,
                error_seq,
            ))
        }
    };
    if count == 0.0 {
        return Ok(WindowNode::Empty);
    }
    if count <= 1000.0 {
        if page.data.len() as f64 != count {
            return Err(WindowFail::at_node(
                TickCacheError(format!(
                    "窗口 token_create 对账失配（无序页 {} ≠ count {}）: platform={} {}~{}",
                    page.data.len(),
                    js_json::json_number_display(count),
                    platform,
                    iso_of(start_ms),
                    iso_of(end_ms)
                )),
                platform,
                start_ms,
                end_ms,
                completion_order,
                error_seq,
            ));
        }
        let id = leaf_id(platform, start_ms, end_ms);
        let idx = leaves.len();
        leaves.push(WindowLeafTrace {
            platform: platform.to_string(),
            id,
            start_ms,
            end_ms,
            count,
            rows: page.data,
        });
        return Ok(WindowNode::Leaf(idx));
    }
    if end_ms - start_ms < 1000.0 {
        return Err(WindowFail::at_node(
            TickCacheError(format!(
                "窗口二分到 ≤1s 仍 {} 行 > 页上限（数据形状异常，宁拒不漏）: platform={} {}~{}",
                js_json::json_number_display(count),
                platform,
                iso_of(start_ms),
                iso_of(end_ms)
            )),
            platform,
            start_ms,
            end_ms,
            completion_order,
            error_seq,
        ));
    }
    let mid = jsnum::floor((start_ms + end_ms) / 2.0);
    let left = plan_window_tree(
        source,
        sleeper,
        platform,
        start_ms,
        mid,
        leaves,
        completion_order,
        error_seq,
    );
    let right = plan_window_tree(
        source,
        sleeper,
        platform,
        mid + 1.0,
        end_ms,
        leaves,
        completion_order,
        error_seq,
    );
    match (left, right) {
        (Ok(l), Ok(r)) => Ok(WindowNode::Split(Box::new(l), Box::new(r))),
        (Err(e), Ok(_)) => Err(e),
        (Ok(_), Err(e)) => Err(e),
        (Err(el), Err(er)) => {
            // Propagate the error from the leaf whose global completion rank
            // is earliest (ties: deterministic leaf-id order).
            if er.rank < el.rank || (er.rank == el.rank && er.leaf_id < el.leaf_id) {
                Err(er)
            } else {
                Err(el)
            }
        }
    }
}

enum WindowNode {
    Empty,
    Leaf(usize),
    Split(Box<WindowNode>, Box<WindowNode>),
}

fn collect_leaf_indices(node: &WindowNode, out: &mut Vec<usize>) {
    match node {
        WindowNode::Empty => {}
        WindowNode::Leaf(i) => out.push(*i),
        WindowNode::Split(l, r) => {
            collect_leaf_indices(l, out);
            collect_leaf_indices(r, out);
        }
    }
}

/// Traced window token-meta derivation. Normal-mode loader uses this so
/// absorb order follows JS completion order (`windowCreateTrace`); existing
/// [`build_token_meta_sidecar`] keeps left-then-right behavior for fixtures.
#[allow(clippy::too_many_arguments)]
pub fn build_token_meta_sidecar_traced(
    platforms: &[String],
    scope_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    source: &mut dyn TokenCreateSource,
    sleeper: &dyn Sleeper,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
    saved_at: &str,
    completion_order: Option<&[String]>,
    emit_empty_warn: bool,
    trace: &mut WindowCreateTrace,
) -> Result<TokenMetaSidecar, TickCacheError> {
    let pk = codec::platform_key(platforms);
    let mut platform_counts: Vec<(String, usize)> = Vec::new();
    let mut per_platform: Vec<(String, Vec<(JsonValue, WindowEventRow)>)> = Vec::new();
    let mut entries: Vec<(JsonValue, JsonValue)> = Vec::new();
    let mut total_entries = 0usize;
    trace.platforms = platforms.to_vec();
    let (s, e) = match (start_ms, end_ms) {
        (Some(s), Some(e)) => (s, e),
        _ => {
            for p in platforms {
                platform_counts.push((p.clone(), 0));
            }
            let json = token_meta_sidecar_json(scope_key, &pk, start_ms, end_ms, saved_at, &platform_counts, &entries);
            trace.platform_counts = platform_counts.clone();
            trace.entries = entries.clone();
            return Ok(TokenMetaSidecar {
                scope_key: scope_key.to_string(),
                platform_key: pk,
                start_ms,
                end_ms,
                platform_counts,
                per_platform,
                entries,
                json,
            });
        }
    };
    for platform in platforms {
        let mut leaves: Vec<WindowLeafTrace> = Vec::new();
        let mut error_seq = 0usize;
        let tree = plan_window_tree(
            source,
            sleeper,
            platform,
            s,
            e,
            &mut leaves,
            completion_order,
            &mut error_seq,
        )
        .map_err(|f| f.err)?;
        let mut leaf_indices: Vec<usize> = Vec::new();
        collect_leaf_indices(&tree, &mut leaf_indices);
        let mut ordered: Vec<((usize, usize), usize)> = leaf_indices
            .iter()
            .enumerate()
            .map(|(fallback, idx)| (script_rank(completion_order, &leaves[*idx].id, fallback), *idx))
            .collect();
        ordered.sort_by_key(|(rank, _)| *rank);
        let mut collected: Vec<(JsMapKey, WindowEventRow)> = Vec::new();
        for (_, idx) in ordered {
            let leaf = &leaves[idx];
            trace.completion_order.push(leaf.id.clone());
            if !leaf.rows.is_empty() {
                trace.absorb_order.push(leaf.id.clone());
                absorb_rows(&mut collected, leaf.rows.clone());
            }
        }
        trace.leaves.extend(leaves);
        platform_counts.push((platform.clone(), collected.len()));
        let mut platform_rows: Vec<(JsonValue, WindowEventRow)> = Vec::new();
        for (_, row) in collected.iter() {
            let meta = codec::token_meta_from_create_payload(
                Some(&row.platform),
                Some(&row.payload),
                Some(&row.block_time),
            );
            entries.push((row.token_address.clone(), meta));
            platform_rows.push((row.token_address.clone(), row.clone()));
            total_entries += 1;
        }
        logger.log(
            LogLevel::Info,
            experiment_id,
            "BacktestEngine",
            &format!(
                "时间范围通道 token 集 ({}): 窗口 token_create {} 票",
                platform,
                collected.len()
            ),
        );
        per_platform.push((platform.clone(), platform_rows));
    }
    if total_entries == 0 && emit_empty_warn {
        logger.log(
            LogLevel::Warn,
            experiment_id,
            "BacktestEngine",
            &format!(
                "窗口内无 token_create 事件（{} ~ {}）——空 token 集合法形状，回放将零信号",
                iso_of(s),
                iso_of(e)
            ),
        );
    }
    let json = token_meta_sidecar_json(scope_key, &pk, start_ms, end_ms, saved_at, &platform_counts, &entries);
    trace.entries = entries.clone();
    trace.platform_counts = platform_counts.clone();
    Ok(TokenMetaSidecar {
        scope_key: scope_key.to_string(),
        platform_key: pk,
        start_ms,
        end_ms,
        platform_counts,
        per_platform,
        entries,
        json,
    })
}

fn sidecar_ms(v: Option<f64>) -> JsonValue {
    match v {
        Some(x) => JsonValue::Number(x),
        None => JsonValue::Null,
    }
}

fn token_meta_sidecar_json(
    scope_key: &str,
    platform_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    saved_at: &str,
    platform_counts: &[(String, usize)],
    entries: &[(JsonValue, JsonValue)],
) -> JsonValue {
    let counts = JsonValue::Object(
        platform_counts
            .iter()
            .map(|(p, n)| (p.clone(), JsonValue::Number(*n as f64)))
            .collect(),
    );
    let entries_json = JsonValue::Array(
        entries
            .iter()
            .map(|(a, m)| JsonValue::Array(vec![a.clone(), m.clone()]))
            .collect(),
    );
    JsonValue::Object(vec![
        ("version".into(), JsonValue::Number(1.0)),
        ("scopeKey".into(), JsonValue::String(scope_key.to_string())),
        ("platformKey".into(), JsonValue::String(platform_key.to_string())),
        ("startMs".into(), sidecar_ms(start_ms)),
        ("endMs".into(), sidecar_ms(end_ms)),
        ("savedAt".into(), JsonValue::String(saved_at.to_string())),
        ("platformCounts".into(), counts),
        ("entries".into(), entries_json),
    ])
}

/// Build the engine `_tokenMeta` map from sidecar entries in file order
/// (B3: duplicate keys overwrite value in place, preserving first position;
/// `entry[0]` arbitrary JSON keys follow JS Map semantics).
pub fn token_meta_map_from_entries(entries: &[(JsonValue, JsonValue)]) -> JsMap {
    let mut map = JsMap::new();
    for (k, v) in entries {
        map.set_from_value(k, v.clone());
    }
    map
}

// ── Frozen token-meta validation ──

#[derive(Debug)]
pub struct FrozenTokenMeta {
    pub entries: Vec<(JsonValue, JsonValue)>,
    pub map: JsMap,
    pub platform_counts: Vec<(String, f64)>,
}

fn expected_ms_value(v: Option<f64>) -> JsonValue {
    sidecar_ms(v)
}

fn check_ms_field(actual: Option<&JsonValue>, expected: Option<f64>) -> bool {
    let exp = expected_ms_value(expected);
    match actual {
        Some(a) => codec::js_strict_equal(a, &exp),
        None => false, // missing !== null/number
    }
}

/// Validate frozen token-meta sidecar (any mismatch -> fail-loud, no file mutation).
#[allow(clippy::too_many_arguments)]
pub fn validate_token_meta_frozen(
    sidecar: Option<JsonValue>,
    scope_key: &str,
    platforms: &[String],
    platform_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    file: &str,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> Result<FrozenTokenMeta, TickCacheError> {
    let sidecar = match sidecar {
        Some(v) => v,
        None => {
            return Err(TickCacheError(format!(
                "frozen 只读模式缺少窗口 token 元数据快照（{}/{}）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存",
                scope_key, file
            )))
        }
    };
    let shape_err = || {
        TickCacheError(format!(
            "窗口 token 元数据快照形状不符（{}/{}）：清掉该 sidecar 后用正常模式重跑预热",
            scope_key, file
        ))
    };
    if !matches!(sidecar, JsonValue::Object(_)) {
        return Err(shape_err());
    }
    let version_ok = matches!(sidecar.get("version"), Some(JsonValue::Number(x)) if *x == 1.0);
    let scope_ok = matches!(sidecar.get("scopeKey"), Some(JsonValue::String(s)) if s == scope_key);
    let pk_ok = matches!(sidecar.get("platformKey"), Some(JsonValue::String(s)) if s == platform_key);
    let start_ok = check_ms_field(sidecar.get("startMs"), start_ms);
    let end_ok = check_ms_field(sidecar.get("endMs"), end_ms);
    let entries_arr = match sidecar.get("entries") {
        Some(JsonValue::Array(a)) => a,
        _ => return Err(shape_err()),
    };
    let counts_val = match sidecar.get("platformCounts") {
        Some(v) if js_json::is_object_including_array(v) => v,
        _ => return Err(shape_err()),
    };
    if !(version_ok && scope_ok && pk_ok && start_ok && end_ok) {
        return Err(shape_err());
    }
    let mut platform_counts = Vec::new();
    for p in platforms {
        let cnt = match counts_val.get(p) {
            Some(JsonValue::Number(x)) => *x,
            _ => {
                return Err(TickCacheError(format!(
                    "窗口 token 元数据快照缺平台计数 {}（{}/{}）",
                    p, scope_key, file
                )))
            }
        };
        if !cnt.is_finite() {
            return Err(TickCacheError(format!(
                "窗口 token 元数据快照缺平台计数 {}（{}/{}）",
                p, scope_key, file
            )));
        }
        platform_counts.push((p.clone(), cnt));
    }
    let mut map = JsMap::new();
    let mut entries_out = Vec::new();
    for entry in entries_arr {
        let arr = match entry {
            JsonValue::Array(a) => a,
            _ => {
                return Err(TickCacheError(format!(
                    "窗口 token 元数据快照条目形状不符（{}/{}）",
                    scope_key, file
                )))
            }
        };
        if arr.len() != 2 {
            return Err(TickCacheError(format!(
                "窗口 token 元数据快照条目形状不符（{}/{}）",
                scope_key, file
            )));
        }
        // B3: entry[0] unchecked; entry[1] must be truthy object (JS arrays count as object).
        if !js_json::is_object_including_array(&arr[1]) {
            return Err(TickCacheError(format!(
                "窗口 token 元数据快照条目形状不符（{}/{}）",
                scope_key, file
            )));
        }
        map.set_from_value(&arr[0], arr[1].clone());
        entries_out.push((arr[0].clone(), arr[1].clone()));
    }
    for (p, cnt) in &platform_counts {
        logger.log(
            LogLevel::Info,
            experiment_id,
            "BacktestEngine",
            &format!(
                "时间范围通道 token 集 ({}): 窗口 token_create {} 票",
                p,
                js_json::json_number_display(*cnt)
            ),
        );
    }
    let saved_at = match sidecar.get("savedAt") {
        Some(v) if v.truthy() => v.js_to_string(),
        _ => "?".to_string(),
    };
    logger.log(
        LogLevel::Info,
        experiment_id,
        "BacktestEngine",
        &format!(
            "🧊 token 元数据 frozen 快照命中: {} 票（{}，零 DB 查询；savedAt={}）",
            entries_out.len(),
            file,
            saved_at
        ),
    );
    if entries_out.is_empty() {
        let s_iso = start_ms.map(iso_of).unwrap_or_else(|| "Invalid Date".to_string());
        let e_iso = end_ms.map(iso_of).unwrap_or_else(|| "Invalid Date".to_string());
        logger.log(
            LogLevel::Warn,
            experiment_id,
            "BacktestEngine",
            &format!(
                "窗口内无 token_create 事件（{} ~ {}）——空 token 集合法形状，回放将零信号",
                s_iso, e_iso
            ),
        );
    }
    Ok(FrozenTokenMeta {
        entries: entries_out,
        map,
        platform_counts,
    })
}

// ── Graduation sidecar ──

#[derive(Debug, Clone, PartialEq)]
pub struct GradRow {
    pub token_address: JsonValue,
    pub payload: JsonValue,
    pub block_time: JsonValue,
}

/// Engine DB injection point: select token_address,payload,block_time from
/// wss_events (or case_events w/ collection_id) kind='graduation' for token batch.
pub trait GraduationSource {
    fn fetch_batch(
        &mut self,
        case_collection_id: Option<&str>,
        batch: &[String],
    ) -> Result<Vec<GradRow>, TickCacheError>;

    /// Optional factory for concurrent batch fetch (`_mapPool(batches, 5,
    /// fetchGradBatch)`). `None` (default) keeps the deterministic serial pool
    /// for fixtures/fakes; production returns clones when the underlying store
    /// uses per-request HTTP transports.
    fn parallel_clones(&self, _n: usize) -> Option<Vec<Box<dyn GraduationSource + Send>>> {
        None
    }
}

pub(crate) fn fetch_grad_retry(
    source: &mut dyn GraduationSource,
    sleeper: &dyn Sleeper,
    case_collection_id: Option<&str>,
    batch: &[String],
) -> Result<Vec<GradRow>, TickCacheError> {
    let mut last_err = String::new();
    for attempt in 1..=3 {
        match source.fetch_batch(case_collection_id, batch) {
            Ok(rows) => return Ok(rows),
            Err(e) => {
                last_err = e.0;
                if attempt < 3 {
                    sleeper.sleep_ms(1000);
                }
            }
        }
    }
    Err(TickCacheError(format!(
        "读取 wss_events graduation 失败（连续 3 次）: {}",
        last_err
    )))
}

#[derive(Debug, Clone, PartialEq)]
pub struct GradEvent {
    pub token: String,
    pub ts_ms: f64,
    pub funds_bnb: JsonValue,
    pub quote_token: JsonValue,
}

impl GradEvent {
    pub fn to_json(&self) -> JsonValue {
        JsonValue::Object(vec![
            ("token".into(), JsonValue::String(self.token.clone())),
            ("tsMs".into(), JsonValue::Number(self.ts_ms)),
            ("fundsBnb".into(), self.funds_bnb.clone()),
            ("quoteToken".into(), self.quote_token.clone()),
        ])
    }
}

#[derive(Debug)]
pub struct GraduationSidecar {
    pub platform_key: String,
    pub addr_digest: String,
    pub events: Vec<GradEvent>,
    pub json: JsonValue,
}

fn js_truthy_f64(x: f64) -> bool {
    !(x == 0.0 || x.is_nan())
}

/// Convert one graduation row to a `GradEvent` (timestamp precedence
/// `payload.blockTimeMs` -> `block_time`, closed window filter, zero/NaN
/// funds -> null, missing anchor warn+skip). Shared by sidecar and loader.
pub(crate) fn grad_row_to_event(
    row: GradRow,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> Option<GradEvent> {
    let empty = JsonValue::Object(Vec::new());
    let payload = if row.payload.truthy() {
        &row.payload
    } else {
        &empty
    };
    let btm = payload.get("blockTimeMs").map(|v| v.js_to_number()).unwrap_or(f64::NAN);
    let ts_ms = if js_truthy_f64(btm) {
        btm
    } else if row.block_time.truthy() {
        time_iso::js_date_value_ms(Some(&row.block_time))
    } else {
        0.0
    };
    if !js_truthy_f64(ts_ms) {
        let token_display = row.token_address.js_to_string();
        logger.log(
            LogLevel::Warn,
            experiment_id,
            "BacktestEngine",
            &format!("graduation 事件缺时间锚，跳过 | {}", token_display),
        );
        return None;
    }
    if let Some(s) = start_ms {
        if js_truthy_f64(s) && ts_ms < s {
            return None;
        }
    }
    if let Some(e) = end_ms {
        if js_truthy_f64(e) && ts_ms > e {
            return None;
        }
    }
    let funds_raw = payload.get("fundsBnb").map(|v| v.js_to_number()).unwrap_or(f64::NAN);
    let funds_bnb = if funds_raw.is_nan() || funds_raw == 0.0 {
        JsonValue::Null
    } else {
        JsonValue::Number(funds_raw)
    };
    let quote_token = match payload.get("quoteToken") {
        None | Some(JsonValue::Null) => JsonValue::Null,
        Some(v) => v.clone(),
    };
    let token = match &row.token_address {
        JsonValue::String(s) => s.clone(),
        other => other.js_to_string(),
    };
    Some(GradEvent {
        token,
        ts_ms,
        funds_bnb,
        quote_token,
    })
}

/// JS stable sort by `(a.tsMs - b.tsMs)` (NaN-equivalent diff treated equal).
pub(crate) fn sort_grad_events(events: &mut [GradEvent]) {
    events.sort_by(|a, b| {
        let d = a.ts_ms - b.ts_ms;
        if d.is_nan() || d == 0.0 {
            Ordering::Equal
        } else if d < 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        }
    });
}

/// Normal-mode graduation derivation (B11): batches of 50, retries (1 try + 2
/// retries with 1000ms sleep), blockTimeMs fallback, window filter, stable sort.
#[allow(clippy::too_many_arguments)]
pub fn build_graduation_sidecar(
    scope_key: &str,
    platforms: &[String],
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    addresses: &[String],
    case_collection_id: Option<&str>,
    source: &mut dyn GraduationSource,
    sleeper: &dyn Sleeper,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
    saved_at: &str,
) -> Result<GraduationSidecar, TickCacheError> {
    let pk = codec::platform_key(platforms);
    let digest = codec::addr_digest(addresses);
    let mut events: Vec<GradEvent> = Vec::new();
    for batch in addresses.chunks(50) {
        let rows = fetch_grad_retry(source, sleeper, case_collection_id, batch)?;
        for row in rows {
            if let Some(ev) = grad_row_to_event(row, start_ms, end_ms, logger, experiment_id) {
                events.push(ev);
            }
        }
    }
    sort_grad_events(&mut events);
    let total = events.len();
    logger.log(
        LogLevel::Info,
        experiment_id,
        "BacktestEngine",
        &format!(
            "🎓 graduation 事件装载: {} 个（token 集合 {}，窗口内）",
            total,
            addresses.len()
        ),
    );
    let json = graduation_sidecar_json(
        scope_key,
        &pk,
        start_ms,
        end_ms,
        &digest,
        saved_at,
        &events,
    );
    Ok(GraduationSidecar {
        platform_key: pk,
        addr_digest: digest,
        events,
        json,
    })
}

pub(crate) fn graduation_sidecar_json(
    scope_key: &str,
    platform_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    addr_digest: &str,
    saved_at: &str,
    events: &[GradEvent],
) -> JsonValue {
    JsonValue::Object(vec![
        ("version".into(), JsonValue::Number(1.0)),
        ("scopeKey".into(), JsonValue::String(scope_key.to_string())),
        ("platformKey".into(), JsonValue::String(platform_key.to_string())),
        ("startMs".into(), sidecar_ms(start_ms)),
        ("endMs".into(), sidecar_ms(end_ms)),
        ("addrDigest".into(), JsonValue::String(addr_digest.to_string())),
        ("savedAt".into(), JsonValue::String(saved_at.to_string())),
        (
            "events".into(),
            JsonValue::Array(events.iter().map(|e| e.to_json()).collect()),
        ),
    ])
}

/// Validate frozen graduation sidecar. Quirk: does NOT validate `scopeKey`.
#[allow(clippy::too_many_arguments)]
pub fn validate_graduation_frozen(
    sidecar: Option<JsonValue>,
    scope_key: &str,
    platform_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    addr_digest: &str,
    addresses_len: usize,
    file: &str,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> Result<Vec<GradEvent>, TickCacheError> {
    let sidecar = match sidecar {
        Some(v) => v,
        None => {
            return Err(TickCacheError(format!(
                "frozen 只读模式缺少 graduation 事件快照（{}/{}）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存",
                scope_key, file
            )))
        }
    };
    let shape_err = || {
        TickCacheError(format!(
            "graduation 事件快照形状不符（{}/{}）——清掉该 sidecar 后用正常模式重跑预热",
            scope_key, file
        ))
    };
    let version_ok = matches!(sidecar.get("version"), Some(JsonValue::Number(x)) if *x == 1.0);
    let digest_ok = matches!(sidecar.get("addrDigest"), Some(JsonValue::String(s)) if s == addr_digest);
    let pk_ok = matches!(sidecar.get("platformKey"), Some(JsonValue::String(s)) if s == platform_key);
    let start_ok = check_ms_field(sidecar.get("startMs"), start_ms);
    let end_ok = check_ms_field(sidecar.get("endMs"), end_ms);
    let events_arr = match sidecar.get("events") {
        Some(JsonValue::Array(a)) => a,
        _ => return Err(shape_err()),
    };
    if !(version_ok && digest_ok && pk_ok && start_ok && end_ok) {
        return Err(shape_err());
    }
    let mut events = Vec::new();
    for ev in events_arr {
        let token = ev.get("token").and_then(|v| v.as_str());
        let ts_ms = ev.get("tsMs").and_then(|v| v.as_f64());
        let (token, ts_ms) = match (token, ts_ms) {
            (Some(t), Some(ts)) if ts.is_finite() => (t.to_string(), ts),
            _ => {
                return Err(TickCacheError(format!(
                    "graduation 事件快照条目形状不符（{}/{}）",
                    scope_key, file
                )))
            }
        };
        let funds_bnb = match ev.get("fundsBnb") {
            None | Some(JsonValue::Null) => JsonValue::Null,
            Some(v) => v.clone(),
        };
        let quote_token = match ev.get("quoteToken") {
            None | Some(JsonValue::Null) => JsonValue::Null,
            Some(v) => v.clone(),
        };
        events.push(GradEvent {
            token,
            ts_ms,
            funds_bnb,
            quote_token,
        });
    }
    events.sort_by(|a, b| {
        let d = a.ts_ms - b.ts_ms;
        if d.is_nan() || d == 0.0 {
            Ordering::Equal
        } else if d < 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        }
    });
    logger.log(
        LogLevel::Info,
        experiment_id,
        "BacktestEngine",
        &format!(
            "🎓 graduation 事件装载: {} 个（token 集合 {}，窗口内；frozen 快照，零 DB 查询）",
            events.len(),
            addresses_len
        ),
    );
    Ok(events)
}
