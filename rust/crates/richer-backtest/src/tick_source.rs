//! Tick source seams (S4): query shapes, retry semantics, maxTickRows guard,
//! and a `TickSource` adapter over an injectable query client.
//!
//! No DB client is bound here; production adapters implement `TickQueryClient`
//! over `richer-supabase` with exactly the shapes described below.

use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::runtime::Sleeper;
use crate::tick_cache::codec::{TickCacheError, TickRow};
use crate::tick_cache::state::TickSource;

pub const TOKEN_CHUNK_SIZE: usize = 50;
pub const TICK_UNORDERED_LIMIT: usize = 1000;
pub const TICK_PAGE_SIZE: usize = 500;
pub const MAX_TICK_PAGES: usize = 2000;
pub const LOAD_POOL_CONCURRENCY: usize = 5;
/// "最多尝试 3 次" = 1 initial + 2 retries (2 sleeps of 1000ms) (B8).
pub const PAGE_ATTEMPTS: usize = 3;
pub const PROBE_ATTEMPTS: usize = 3;
pub const RETRY_SLEEP_MS: u64 = 1000;

/// Query shape descriptor: probe (`select id`, chunks 50, no ORDER BY; anchored
/// adds `id > afterId` + `limit 1`; un-anchored has no limit).
#[derive(Debug, Clone, PartialEq)]
pub struct ProbeQuery {
    pub tokens: Vec<String>,
    pub platform: String,
    pub gt_id: Option<f64>,
    pub limit: Option<usize>,
}

pub fn build_probe_queries(tokens: &[String], platform: &str, after_id: f64) -> Vec<ProbeQuery> {
    let anchored = after_id.is_finite() && after_id > 0.0;
    tokens
        .chunks(TOKEN_CHUNK_SIZE)
        .map(|chunk| ProbeQuery {
            tokens: chunk.to_vec(),
            platform: platform.to_string(),
            gt_id: if anchored { Some(after_id) } else { None },
            limit: Some(1),
        })
        .collect()
}

/// Query shape descriptor: count + unordered limit-1000 page over closed
/// `(after_id, head_anchor]` interval (no ORDER BY).
#[derive(Debug, Clone, PartialEq)]
pub struct CountFetchQuery {
    pub tokens: Vec<String>,
    pub platform: String,
    pub gt_id: f64,
    pub lte_id: f64,
    pub limit: usize,
    pub count_exact: bool,
}

pub fn build_count_fetch_queries(
    tokens: &[String],
    platform: &str,
    after_id: f64,
    head_anchor: f64,
) -> Vec<CountFetchQuery> {
    tokens
        .chunks(TOKEN_CHUNK_SIZE)
        .map(|chunk| CountFetchQuery {
            tokens: chunk.to_vec(),
            platform: platform.to_string(),
            gt_id: after_id,
            lte_id: head_anchor,
            limit: TICK_UNORDERED_LIMIT,
            count_exact: true,
        })
        .collect()
}

/// Query shape descriptor: single-token keyset pagination (the only place
/// ORDER BY id ascending is allowed), page size 500.
#[derive(Debug, Clone, PartialEq)]
pub struct KeysetQuery {
    pub token: String,
    pub platform: String,
    pub gt_id: f64,
    pub lte_id: f64,
    pub limit: usize,
    pub order_id_asc: bool,
}

pub fn build_keyset_query(token: &str, platform: &str, cursor: f64, head_anchor: f64) -> KeysetQuery {
    KeysetQuery {
        token: token.to_string(),
        platform: platform.to_string(),
        gt_id: cursor,
        lte_id: head_anchor,
        limit: TICK_PAGE_SIZE,
        order_id_asc: true,
    }
}

/// `maxTickRows = config?.backtest?.maxTickRows || 2000*500`.
/// JS `||`: 0/NaN/undefined fall back to 1,000,000.
pub fn resolve_max_tick_rows(config_value: Option<&JsonValue>) -> f64 {
    const DEFAULT: f64 = (MAX_TICK_PAGES as f64) * (TICK_PAGE_SIZE as f64);
    // JS: `maxTickRows = backtest.maxTickRows || 1_000_000`. A truthy value is
    // kept as-is and compared with `rows > maxTickRows` (JS numeric coercion):
    // e.g. non-numeric string "abc" → NaN → comparison always false (guard
    // never trips); "100" → 100; `[]` → 0. Mirror that by returning JS
    // `Number(v)` for truthy inputs (NaN preserved), not falling back to default.
    match config_value {
        Some(v) if v.truthy() => v.js_to_number(),
        _ => DEFAULT,
    }
}

/// `guardMaxRows`: fail-loud (never truncate) when total rows exceed limit.
pub fn guard_max_rows(prior_row_count: usize, rows_len: usize, max_tick_rows: f64) -> Result<(), TickCacheError> {
    if (prior_row_count + rows_len) as f64 > max_tick_rows {
        return Err(TickCacheError(format!(
            "回放 tick 总量超出分页保护上限（{}）",
            js_json::json_number_display(max_tick_rows)
        )));
    }
    Ok(())
}

/// Engine-level DB query injection seam. Method names encode the SQL shapes
/// (see descriptor builders above); implementations must not add ORDER BY to
/// probe/count-fetch and must keep single-value `.eq('platform', platform)`.
pub trait TickQueryClient {
    /// `select id from <tick table> [case collection_id eq] order by id desc limit 1`
    fn head_id(&mut self, case_collection_id: Option<&str>) -> Result<Option<f64>, TickCacheError>;

    /// Probe chunk: `select id ... in(tokens) eq(platform) [gt(id,after)] [limit 1]`, no ORDER BY.
    fn probe_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        platform: &str,
        query: &ProbeQuery,
    ) -> Result<Vec<f64>, TickCacheError>;

    /// `select id ... eq(id, id) limit 1` single query.
    fn anchor_exists(&mut self, case_collection_id: Option<&str>, id: f64) -> Result<bool, TickCacheError>;

    /// `select cols, count exact ... in(tokens) eq(platform) gt(id,after) lte(id,head) limit 1000`, no ORDER BY.
    fn count_fetch_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        query: &CountFetchQuery,
    ) -> Result<CountFetchPage, TickCacheError>;

    /// Single-token keyset page `... eq(token_address) eq(platform) gt(id,cursor) lte(id,head)
    /// order by id asc limit 500`.
    fn keyset_page(
        &mut self,
        case_collection_id: Option<&str>,
        query: &KeysetQuery,
    ) -> Result<Vec<TickRow>, TickCacheError>;
}

#[derive(Debug, Clone)]
pub struct CountFetchPage {
    pub count: Option<f64>,
    pub data: Vec<TickRow>,
}

/// `_fetchPlatformTicksRows` + probe/anchor adapter implementing `TickSource`.
/// `case_collection_id` is fixed at construction (`None` = wss_price_ticks).
pub struct DbTickSource<'a, C: TickQueryClient + ?Sized> {
    pub client: &'a mut C,
    pub tokens: Vec<String>,
    pub platform: String,
    pub case_collection_id: Option<String>,
    pub prior_row_count: usize,
    pub max_tick_rows: f64,
    pub sleeper: &'a dyn Sleeper,
    pub logger: Option<&'a dyn Logger>,
    pub experiment_id: Option<String>,
    pub processed_data_points: usize,
    /// Head anchor fetched up front (engine loader two-platform ordering seam).
    pub prefetched_head: Option<f64>,
}

impl<'a, C: TickQueryClient + ?Sized> DbTickSource<'a, C> {
    pub fn new(
        client: &'a mut C,
        tokens: Vec<String>,
        platform: impl Into<String>,
        case_collection_id: Option<String>,
        prior_row_count: usize,
        max_tick_rows: f64,
        sleeper: &'a dyn Sleeper,
    ) -> Self {
        Self {
            client,
            tokens,
            platform: platform.into(),
            case_collection_id,
            prior_row_count,
            max_tick_rows,
            sleeper,
            logger: None,
            experiment_id: None,
            processed_data_points: 0,
            prefetched_head: None,
        }
    }

    fn with_retry<T, F>(&mut self, attempts: usize, err_prefix: &str, mut f: F) -> Result<T, TickCacheError>
    where
        F: FnMut(&mut C) -> Result<T, TickCacheError>,
    {
        let mut last = String::new();
        for attempt in 1..=attempts {
            match f(self.client) {
                Ok(v) => return Ok(v),
                Err(e) => {
                    last = e.0;
                    if attempt < attempts {
                        self.sleeper.sleep_ms(RETRY_SLEEP_MS);
                    }
                }
            }
        }
        Err(TickCacheError(format!(
            "{}（连续 {} 次）: {}",
            err_prefix, attempts, last
        )))
    }
}

impl<'a, C: TickQueryClient + ?Sized> TickSource for DbTickSource<'a, C> {
    fn probe_max_id(&mut self, anchor: f64) -> Result<Option<f64>, TickCacheError> {
        let queries = build_probe_queries(&self.tokens, &self.platform, anchor);
        if queries.is_empty() {
            return Ok(None);
        }
        let case = self.case_collection_id.clone();
        let mut observed: Option<f64> = None;
        // JS `_mapPool(chunks, 5, ...)`: all slots in a concurrency round start
        // before failure short-circuits new chunk dispatch.
        for chunk in queries.chunks(LOAD_POOL_CONCURRENCY) {
            let mut results: Vec<Result<Vec<f64>, TickCacheError>> = Vec::with_capacity(chunk.len());
            for q in chunk {
                let case_ref = case.as_deref();
                let ids = self.with_retry(PROBE_ATTEMPTS, "wss_price_ticks 增量探针失败", |client| {
                    client.probe_chunk(case_ref, &q.platform, q)
                });
                results.push(ids);
            }
            for r in results {
                match r {
                    Ok(ids) => {
                        for id in ids {
                            if id.is_finite() {
                                observed = Some(match observed {
                                    Some(prev) if prev >= id => prev,
                                    _ => id,
                                });
                            }
                        }
                    }
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(observed)
    }

    fn anchor_exists(&mut self, id: f64) -> Result<bool, TickCacheError> {
        let case = self.case_collection_id.clone();
        self.client
            .anchor_exists(case.as_deref(), id)
            .map_err(|e| TickCacheError(format!("wss_price_ticks 锚行核验失败: {}", e)))
    }

    fn fetch_rows(&mut self, after_id: f64) -> Result<Vec<TickRow>, TickCacheError> {
        let head = match self.prefetched_head.take() {
            Some(h) => h,
            None => self.fetch_head_tick_id()?,
        };
        self.fetch_rows_with_head(after_id, head)
    }
}

impl<'a, C: TickQueryClient + ?Sized> DbTickSource<'a, C> {
    /// `_fetchPlatformTicksRows` body given an already-fetched head anchor.
    pub fn fetch_rows_with_head(&mut self, after_id: f64, head: f64) -> Result<Vec<TickRow>, TickCacheError> {
        if let Some(l) = self.logger {
            l.log(
                LogLevel::Info,
                self.experiment_id.as_deref(),
                "BacktestEngine",
                &format!(
                    "{} ticks 装载锚定 headId={}（闭区间 ({}, {}]，{} token）",
                    self.platform,
                    js_json::json_number_display(head),
                    js_json::json_number_display(after_id),
                    js_json::json_number_display(head),
                    self.tokens.len()
                ),
            );
        }
        let queries = build_count_fetch_queries(&self.tokens, &self.platform, after_id, head);
        let mut rows: Vec<TickRow> = Vec::new();
        // JS `_mapPool(chunks, 5, loadChunk)`: chunks in a round all start; on
        // error stop dispatching new rounds; results merge in input order.
        for chunk in queries.chunks(LOAD_POOL_CONCURRENCY) {
            let mut results: Vec<(Vec<TickRow>, Result<(), TickCacheError>)> = Vec::with_capacity(chunk.len());
            for q in chunk {
                let mut local: Vec<TickRow> = Vec::new();
                let r = self.load_chunk(q, &mut local);
                results.push((local, r));
            }
            let mut first_err: Option<TickCacheError> = None;
            for (local, r) in results {
                match r {
                    Ok(()) => rows.extend(local),
                    Err(e) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                }
            }
            if let Some(e) = first_err {
                return Err(e);
            }
            // Cumulative maxTickRows guard across chunks (prior_row_count + all
            // rows merged so far; boundary exactly at limit allowed, > rejects).
            self.guard(&rows)?;
        }
        Ok(rows)
    }

    /// `_fetchHeadTickId`: table head (max id) with up to 3 attempts; empty -> 0.
    pub fn fetch_head_tick_id(&mut self) -> Result<f64, TickCacheError> {
        let case = self.case_collection_id.clone();
        let head = self.with_retry(PAGE_ATTEMPTS, "wss_price_ticks 表头锚获取失败", |client| {
            client.head_id(case.as_deref())
        })?;
        Ok(head.unwrap_or(0.0))
    }

    fn guard(&self, rows: &[TickRow]) -> Result<(), TickCacheError> {
        guard_max_rows(self.prior_row_count, rows.len(), self.max_tick_rows)
    }

    fn load_chunk(&mut self, query: &CountFetchQuery, rows: &mut Vec<TickRow>) -> Result<(), TickCacheError> {
        let case = self.case_collection_id.clone();
        let platform = query.platform.clone();
        let page = self.with_retry(PAGE_ATTEMPTS, "读取 wss_price_ticks 失败", |client| {
            client.count_fetch_chunk(case.as_deref(), query)
        })?;
        let count = match page.count {
            Some(c) => c,
            None => {
                return Err(TickCacheError(format!(
                    "wss_price_ticks count 形状异常（null）: platform={}",
                    platform
                )))
            }
        };
        if count == 0.0 {
            return Ok(());
        }
        if count <= TICK_UNORDERED_LIMIT as f64 && page.data.len() as f64 == count {
            let n = page.data.len();
            for r in page.data {
                rows.push(r);
            }
            self.processed_data_points += n;
            self.guard(rows)?;
            return Ok(());
        }
        // count > 1000 or reconciliation mismatch: single-token keyset, else split.
        if query.tokens.len() == 1 {
            let token = query.tokens[0].clone();
            return self.keyset_fetch_token(&token, &platform, query.gt_id, query.lte_id, count, rows);
        }
        let mid = query.tokens.len() / 2;
        let left = CountFetchQuery {
            tokens: query.tokens[..mid].to_vec(),
            platform: platform.clone(),
            gt_id: query.gt_id,
            lte_id: query.lte_id,
            limit: query.limit,
            count_exact: query.count_exact,
        };
        let right = CountFetchQuery {
            tokens: query.tokens[mid..].to_vec(),
            platform: platform.clone(),
            gt_id: query.gt_id,
            lte_id: query.lte_id,
            limit: query.limit,
            count_exact: query.count_exact,
        };
        self.load_chunk(&left, rows)?;
        self.load_chunk(&right, rows)?;
        Ok(())
    }

    fn keyset_fetch_token(
        &mut self,
        token: &str,
        platform: &str,
        after_id: f64,
        head_anchor: f64,
        expected_count: f64,
        rows: &mut Vec<TickRow>,
    ) -> Result<(), TickCacheError> {
        let case = self.case_collection_id.clone();
        let mut cursor = after_id;
        let mut got: usize = 0;
        for _page in 0..MAX_TICK_PAGES {
            let q = build_keyset_query(token, platform, cursor, head_anchor);
            let page = self.with_retry(PAGE_ATTEMPTS, "读取 wss_price_ticks 失败", |client| {
                client.keyset_page(case.as_deref(), &q)
            })?;
            if page.is_empty() {
                break;
            }
            let page_len = page.len();
            for r in &page {
                got += 1;
                rows.push(r.clone());
            }
            self.processed_data_points += page_len;
            self.guard(rows)?;
            if page_len < TICK_PAGE_SIZE {
                break;
            }
            match page.last() {
                Some(last) => cursor = last.id_number,
                None => break,
            }
        }
        if got as f64 != expected_count {
            return Err(TickCacheError(format!(
                "wss_price_ticks 单 token 对账失配（keyset 拉到 {} ≠ count {}）: {}",
                got,
                js_json::json_number_display(expected_count),
                token
            )));
        }
        Ok(())
    }
}
