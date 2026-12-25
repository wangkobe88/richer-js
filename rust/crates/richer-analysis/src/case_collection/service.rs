//! `CaseCollectionService` port: CRUD/tags + serial sync executor.
//!
//! Every method mirrors `src/web/services/CaseCollectionService.js` call
//! shapes and error texts verbatim. Repo/clock/logger are injected seams.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::ops::{Deref, DerefMut};
use std::sync::Arc;

use richer_core::jsnum;
use richer_strategy::JsVal;

use super::repo::{
    CaseCollectionRepo, InsertSpec, QueryFilters, RepoError, SelectMode, SelectSpec, UpdateSpec,
    UpsertSpec,
};
use super::{
    build_token_meta_snapshot, js_max_ignore_nan, js_number_or_zero_f64,
    js_number_or_zero_value, js_number_value, js_slice_utf16, map_key, normalize_tag,
    normalize_tags, normalize_token_address, or_default_trimmed, raw_string, string_cmp_js,
    validate_collection_input, CaseCollectionError, CaseCollectionLogger, LIST_PAGE_ROWS,
    LIST_TOKENS_LIMIT, SWEEP_ERROR_TEXT, SYNC_EVENT_LIMIT, SYNC_LEASE_MS, SYNC_MAX_ROWS_PER_RUN,
    SYNC_TICK_PAGE, TAG_ADDR_BATCH,
};
use crate::jsutil::{obj_set, prop};
use crate::jstime::{date_ms_of, to_iso_string};

use richer_core::Clock;

const COLLECTION_COLUMNS: &str = "id, name, description, created_at, updated_at";
const MEMBER_COLUMNS: &str = "id, token_address, platform, note, token_meta, sync_state, sync_error, sync_started_at, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at, added_at";
const SYNC_MEMBER_COLUMNS: &str =
    "id, platform, sync_state, sync_started_at, tick_watermark_id, event_watermark_id";
const EVENT_KINDS: [&str; 3] = ["token_create", "graduation", "token_quote_set"];
const TICK_COLUMNS: &str = "id, token_address, tx_hash, log_index, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, price_outlier, block_number, block_time, received_at, platform, quote_token";
const TICK_INSERT_COLUMNS: [&str; 15] = [
    "tx_hash",
    "log_index",
    "trade_type",
    "trader_address",
    "sender_address",
    "price_bnb",
    "price_usd",
    "bnb_amount",
    "token_amount",
    "price_outlier",
    "block_number",
    "block_time",
    "received_at",
    "platform",
    "quote_token",
];
const SYNC_STATUS_COLUMNS: &str = "token_address, sync_state, sync_error, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at";

fn db_error(prefix: &str, err: &RepoError) -> CaseCollectionError {
    CaseCollectionError::with_status(500, format!("{}: {}", prefix, err.message))
}

fn prop_or_null(row: &JsVal, key: &str) -> JsVal {
    let v = prop(row, key);
    if matches!(v, JsVal::Undefined) {
        JsVal::Null
    } else {
        v
    }
}

fn obj_entries(pairs: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(pairs)
}

fn clock_iso(now_ms: f64) -> Result<String, CaseCollectionError> {
    to_iso_string(now_ms).map_err(CaseCollectionError::plain)
}

/// Clock seam for the shared core: borrowed (`CaseCollectionService`) or
/// owned/Send+Sync (`OwnedCaseCollectionService`, long-lived web runtime).
pub trait CaseCollectionClock {
    fn now_ms(&self) -> f64;
}

/// Borrowed clock wrapper (single-threaded hosts such as `richer-cli`).
#[doc(hidden)]
pub struct BorrowedClock<'c> {
    clock: &'c dyn Clock,
}

impl CaseCollectionClock for BorrowedClock<'_> {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms()
    }
}

/// Owned clock wrapper (Send+Sync hosts such as the M6 W4 web runtime).
#[doc(hidden)]
pub struct OwnedClock {
    clock: Arc<dyn Clock + Send + Sync>,
}

impl CaseCollectionClock for OwnedClock {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms()
    }
}

fn js_number_float(x: f64) -> String {
    jsnum::number_to_string(x)
}

fn truthy_row(row: Option<&JsVal>) -> bool {
    matches!(row, Some(v) if v.js_truthy())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnqueueResult {
    pub queued: bool,
    pub key: String,
}

impl EnqueueResult {
    pub fn to_json(&self) -> JsVal {
        obj_entries(vec![
            ("queued", JsVal::Bool(self.queued)),
            ("key", JsVal::str(self.key.clone())),
        ])
    }
}

#[derive(Debug, Clone)]
pub struct SyncJob {
    pub collection_id: JsVal,
    pub token_address: String,
    pub key: String,
}

/// Case collection service core (shared implementation). Holds only
/// in-process runtime state: boot time, one-shot sweep flag, serial sync
/// queue and `_running` set. Hosts use the borrowed
/// [`CaseCollectionService`] (single-threaded) or
/// [`OwnedCaseCollectionService`] (Send+Sync, behind a mutex) wrappers.
#[doc(hidden)]
pub struct CaseCollectionCore<C: CaseCollectionClock> {
    clock: C,
    boot_at: String,
    swept: bool,
    running: BTreeSet<String>,
    queue: VecDeque<SyncJob>,
}

impl<C: CaseCollectionClock> CaseCollectionCore<C> {
    pub fn boot_at(&self) -> &str {
        &self.boot_at
    }

    // ─────────────────────────── sweep ───────────────────────────

    /// One-shot restart recovery: stale `syncing` rows (< bootAt) → `failed`.
    /// Query errors are ignored (supabase-js resolves `{error}`, JS only catches
    /// a throwing `_client()`; with an injected client `_swept` stays true).
    pub fn ensure_sweep(&mut self, repo: &mut dyn CaseCollectionRepo) {
        if self.swept {
            return;
        }
        self.swept = true;
        let values = obj_entries(vec![
            ("sync_state", JsVal::str("failed")),
            ("sync_error", JsVal::str(SWEEP_ERROR_TEXT)),
        ]);
        let filters = QueryFilters::new()
            .eq_str("sync_state", "syncing")
            .lt("sync_started_at", JsVal::str(self.boot_at.clone()));
        let _ = repo.update(&UpdateSpec::new("case_collection_tokens", values, filters));
    }

    // ─────────────────────────── collection CRUD ───────────────────────────

    /// `list()` — collections (`created_at desc`) + keyset-paged member
    /// aggregation (1000/page; exact count reconcile; fail-loud guards).
    pub fn list(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
    ) -> Result<Vec<JsVal>, CaseCollectionError> {
        self.ensure_sweep(repo);
        let cols_resp = repo
            .select(
                &SelectSpec::new("case_collections", COLLECTION_COLUMNS)
                    .order("created_at", false),
            )
            .map_err(|e| db_error("读取集合列表失败", &e))?;
        let cols = cols_resp.rows;

        let mut toks: Vec<JsVal> = Vec::new();
        let mut cursor: Option<JsVal> = None;
        let mut total: Option<i64> = None;
        loop {
            let mut filters = QueryFilters::new();
            if let Some(c) = &cursor {
                if c.js_truthy() {
                    filters = filters.gt("id", c.clone());
                }
            }
            let spec = SelectSpec::new(
                "case_collection_tokens",
                "id, collection_id, sync_state, tick_count, event_count",
            )
            .count_exact()
            .order("id", true)
            .order_before_filters()
            .limit(LIST_PAGE_ROWS)
            .filters(filters);
            let page = repo
                .select(&spec)
                .map_err(|e| db_error("读取集合成员失败", &e))?;
            if total.is_none() {
                total = page.count;
            }
            let data = page.rows;
            let len = data.len();
            toks.extend(data.iter().cloned());
            if len == 0 || len < LIST_PAGE_ROWS as usize {
                break;
            }
            cursor = data.last().map(|row| prop(row, "id"));
        }
        if let Some(t) = total {
            if t > LIST_TOKENS_LIMIT {
                return Err(CaseCollectionError::with_status(
                    500,
                    format!(
                        "集合成员行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                        t, LIST_TOKENS_LIMIT
                    ),
                ));
            }
            if (toks.len() as i64) < t {
                return Err(CaseCollectionError::with_status(
                    500,
                    format!(
                        "集合成员聚合被截断：取回 {} 行 < count {}（翻页期间成员有变动，fail-loud 不出残缺汇总）",
                        toks.len(),
                        t
                    ),
                ));
            }
        }

        struct Agg {
            token_count: i64,
            synced: i64,
            failed: i64,
            pending: i64,
            syncing: i64,
            tick_total: f64,
            event_total: f64,
        }
        let mut agg: HashMap<String, Agg> = HashMap::new();
        for t in &toks {
            let key = map_key(&prop(t, "collection_id"));
            let a = agg.entry(key).or_insert(Agg {
                token_count: 0,
                synced: 0,
                failed: 0,
                pending: 0,
                syncing: 0,
                tick_total: 0.0,
                event_total: 0.0,
            });
            a.token_count += 1;
            match prop(t, "sync_state") {
                JsVal::String(s) if s == "synced" => a.synced += 1,
                JsVal::String(s) if s == "failed" => a.failed += 1,
                JsVal::String(s) if s == "syncing" => a.syncing += 1,
                _ => a.pending += 1,
            }
            a.tick_total += js_number_or_zero_f64(&prop(t, "tick_count"));
            a.event_total += js_number_or_zero_f64(&prop(t, "event_count"));
        }

        let mut out: Vec<JsVal> = Vec::with_capacity(cols.len());
        for row in cols {
            let mut obj = match row {
                JsVal::Object(_) => row,
                _ => JsVal::object(),
            };
            match agg.get(&map_key(&prop(&obj, "id"))) {
                Some(a) => {
                    obj_set(&mut obj, "tokenCount", JsVal::Number(a.token_count as f64));
                    obj_set(&mut obj, "synced", JsVal::Number(a.synced as f64));
                    obj_set(&mut obj, "failed", JsVal::Number(a.failed as f64));
                    obj_set(&mut obj, "pending", JsVal::Number(a.pending as f64));
                    obj_set(&mut obj, "syncing", JsVal::Number(a.syncing as f64));
                    obj_set(&mut obj, "tickTotal", js_number_value(a.tick_total));
                    obj_set(&mut obj, "eventTotal", js_number_value(a.event_total));
                }
                None => {
                    obj_set(&mut obj, "tokenCount", JsVal::Number(0.0));
                    obj_set(&mut obj, "synced", JsVal::Number(0.0));
                    obj_set(&mut obj, "failed", JsVal::Number(0.0));
                    obj_set(&mut obj, "pending", JsVal::Number(0.0));
                    obj_set(&mut obj, "syncing", JsVal::Number(0.0));
                    obj_set(&mut obj, "tickTotal", JsVal::Number(0.0));
                    obj_set(&mut obj, "eventTotal", JsVal::Number(0.0));
                }
            }
            out.push(obj);
        }
        Ok(out)
    }

    pub fn create(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        name: Option<&JsVal>,
        description: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        let (name_trimmed, desc) = validate_collection_input(name, description)?;
        let body = obj_entries(vec![
            ("name", JsVal::str(name_trimmed.clone())),
            ("description", JsVal::str(desc)),
        ]);
        let spec = InsertSpec::new("case_collections", vec![body])
            .returning(COLLECTION_COLUMNS, SelectMode::Single)
            .object_body();
        match repo.insert(&spec) {
            Ok(resp) => Ok(resp.rows.into_iter().next().unwrap_or(JsVal::Null)),
            Err(err) => {
                if err.code.as_deref() == Some("23505") {
                    return Err(CaseCollectionError::with_status(
                        409,
                        format!("集合名已存在: {}", name_trimmed),
                    ));
                }
                Err(db_error("创建集合失败", &err))
            }
        }
    }

    pub fn update(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        id: &JsVal,
        name: Option<&JsVal>,
        description: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        let (name_trimmed, desc) = validate_collection_input(name, description)?;
        let now = clock_iso(self.clock.now_ms())?;
        let body = obj_entries(vec![
            ("name", JsVal::str(name_trimmed.clone())),
            ("description", JsVal::str(desc)),
            ("updated_at", JsVal::str(now)),
        ]);
        let filters = QueryFilters::new().eq("id", id.clone());
        let spec = UpdateSpec::new("case_collections", body, filters)
            .returning(COLLECTION_COLUMNS, SelectMode::Single);
        match repo.update(&spec) {
            Ok(resp) => match resp.rows.into_iter().next() {
                Some(row) if row.js_truthy() => Ok(row),
                _ => {
                    let id_text = id.js_to_string_checked().map_err(CaseCollectionError::plain)?;
                    Err(CaseCollectionError::with_status(
                        404,
                        format!("集合不存在: {}", id_text),
                    ))
                }
            },
            Err(err) => {
                if err.code.as_deref() == Some("23505") {
                    return Err(CaseCollectionError::with_status(
                        409,
                        format!("集合名已存在: {}", name_trimmed),
                    ));
                }
                Err(db_error("更新集合失败", &err))
            }
        }
    }

    pub fn remove(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        id: &JsVal,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let toks = repo
            .select(
                &SelectSpec::new("case_collection_tokens", "tick_count, event_count")
                    .filters(QueryFilters::new().eq("collection_id", id.clone())),
            )
            .map_err(|e| db_error("查询集合规模失败", &e))?
            .rows;
        let mut ticks = 0.0;
        let mut events = 0.0;
        for t in &toks {
            ticks += js_number_or_zero_f64(&prop(t, "tick_count"));
            events += js_number_or_zero_f64(&prop(t, "event_count"));
        }
        let removed = obj_entries(vec![
            ("tokens", JsVal::Number(toks.len() as f64)),
            ("ticks", js_number_value(ticks)),
            ("events", js_number_value(events)),
        ]);
        repo.delete("case_collections", &QueryFilters::new().eq("id", id.clone()))
            .map_err(|e| db_error("删除集合失败", &e))?;
        Ok(obj_entries(vec![
            ("id", id.clone()),
            ("removed", removed),
        ]))
    }

    pub fn get_detail(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        id: &JsVal,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let col_q = SelectSpec::new("case_collections", COLLECTION_COLUMNS)
            .filters(QueryFilters::new().eq("id", id.clone()))
            .single();
        let col = match repo.select(&col_q) {
            Ok(resp) => match resp.rows.into_iter().next() {
                Some(row) if row.js_truthy() => row,
                _ => {
                    let id_text = id.js_to_string_checked().map_err(CaseCollectionError::plain)?;
                    return Err(CaseCollectionError::with_status(
                        404,
                        format!("集合不存在: {}", id_text),
                    ));
                }
            },
            Err(_) => {
                let id_text = id.js_to_string_checked().map_err(CaseCollectionError::plain)?;
                return Err(CaseCollectionError::with_status(
                    404,
                    format!("集合不存在: {}", id_text),
                ));
            }
        };
        let tok_q = SelectSpec::new("case_collection_tokens", MEMBER_COLUMNS)
            .filters(QueryFilters::new().eq("collection_id", id.clone()))
            .order("added_at", true)
            .limit(LIST_TOKENS_LIMIT);
        let tokens = repo
            .select(&tok_q)
            .map_err(|e| db_error("读取集合成员失败", &e))?
            .rows;
        let mut out = match col {
            JsVal::Object(_) => col,
            _ => JsVal::object(),
        };
        obj_set(&mut out, "tokens", JsVal::array(tokens));
        Ok(out)
    }

    // ─────────────────────────── members ───────────────────────────

    pub fn add_token(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
        token_address: Option<&JsVal>,
        note: Option<&JsVal>,
        tags: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let addr = normalize_token_address(token_address)?;
        let tag_list = normalize_tags(tags)?;

        // Collection existence (query errors ignored → 404, baseline quirk).
        let col_q = SelectSpec::new("case_collections", "id, name")
            .filters(QueryFilters::new().eq("id", collection_id.clone()))
            .single();
        let col_ok = match repo.select(&col_q) {
            Ok(resp) => truthy_row(resp.rows.first()),
            Err(_) => false,
        };
        if !col_ok {
            let id_text = collection_id
                .js_to_string_checked()
                .map_err(CaseCollectionError::plain)?;
            return Err(CaseCollectionError::with_status(
                404,
                format!("集合不存在: {}", id_text),
            ));
        }

        // token_create rows — unordered limit + count reconcile.
        let ev_q = SelectSpec::new(
            "wss_events",
            "id, token_address, platform, payload, block_time",
        )
        .count_exact()
        .filters(
            QueryFilters::new()
                .eq_str("kind", "token_create")
                .eq_str("token_address", &addr),
        )
        .limit(SYNC_EVENT_LIMIT);
        let ev_resp = repo
            .select(&ev_q)
            .map_err(|e| db_error("查询 token_create 失败", &e))?;
        if let Some(count) = ev_resp.count {
            if count > SYNC_EVENT_LIMIT {
                return Err(CaseCollectionError::with_status(
                    500,
                    format!(
                        "token_create 事件行 {} 超上限（数据形状异常，宁拒不漏）: {}",
                        count, addr
                    ),
                ));
            }
        }
        let rows = ev_resp.rows;
        if rows.is_empty() {
            return Err(CaseCollectionError::with_status(
                400,
                format!(
                    "wss_events 无该代币 token_create 事件（地址错误或采集未覆盖）——宁拒不漏，不走 experiment_tokens 兜底: {}",
                    addr
                ),
            ));
        }
        let mut chosen = rows[0].clone();
        let mut chosen_ms = date_ms_of(&prop(&chosen, "block_time"));
        for row in &rows {
            let ms = date_ms_of(&prop(row, "block_time"));
            if ms < chosen_ms {
                chosen = row.clone();
                chosen_ms = ms;
            }
        }
        let platform_check = match prop(&chosen, "platform") {
            JsVal::String(s) => super::CASE_PLATFORMS.contains(&s.as_str()),
            _ => false,
        };
        if !platform_check {
            return Err(CaseCollectionError::with_status(
                500,
                format!(
                    "token_create 行 platform 异常: {}（{}）",
                    raw_string(Some(&prop(&chosen, "platform"))),
                    addr
                ),
            ));
        }

        // Tags first (idempotent upsert; independent from member insert).
        if !tag_list.is_empty() {
            let tag_rows: Vec<JsVal> = tag_list
                .iter()
                .map(|tag| {
                    obj_entries(vec![
                        ("token_address", JsVal::str(addr.clone())),
                        ("tag", JsVal::str(tag.clone())),
                    ])
                })
                .collect();
            repo.upsert(&UpsertSpec::new(
                "case_token_tags",
                tag_rows,
                "token_address,tag",
                true,
            ))
            .map_err(|e| db_error("写入标签失败", &e))?;
        }

        // Duplicate member check (maybeSingle error ignored).
        let dup_q = SelectSpec::new("case_collection_tokens", "id")
            .filters(
                QueryFilters::new()
                    .eq("collection_id", collection_id.clone())
                    .eq_str("token_address", &addr),
            )
            .maybe_single();
        let dup = match repo.select(&dup_q) {
            Ok(resp) => truthy_row(resp.rows.first()),
            Err(_) => false,
        };
        if dup {
            return Err(CaseCollectionError::with_status(
                409,
                format!("该代币已在本集合中: {}", addr),
            ));
        }

        let note_trimmed = or_default_trimmed(note)?;
        let insert_body = obj_entries(vec![
            ("collection_id", collection_id.clone()),
            ("token_address", JsVal::str(addr.clone())),
            ("platform", prop_or_null(&chosen, "platform")),
            ("note", JsVal::str(note_trimmed)),
            ("token_meta", build_token_meta_snapshot(&chosen)),
        ]);
        let ins_spec = InsertSpec::new("case_collection_tokens", vec![insert_body])
            .returning(MEMBER_COLUMNS, SelectMode::Single)
            .object_body();
        let token = match repo.insert(&ins_spec) {
            Ok(resp) => resp.rows.into_iter().next().unwrap_or(JsVal::Null),
            Err(err) => return Err(db_error("添加代币失败", &err)),
        };
        // Auto background copy (queued onto the serial chain; caller drains).
        let _ = self.enqueue_sync(collection_id.clone(), &addr);
        Ok(token)
    }

    pub fn update_token_note(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
        token_address: Option<&JsVal>,
        note: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        let addr = normalize_token_address(token_address)?;
        let note_trimmed = or_default_trimmed(note)?;
        let body = obj_entries(vec![("note", JsVal::str(note_trimmed))]);
        let filters = QueryFilters::new()
            .eq("collection_id", collection_id.clone())
            .eq_str("token_address", &addr);
        let spec = UpdateSpec::new("case_collection_tokens", body, filters).returning(
            "id, token_address, platform, note, sync_state, tick_count",
            SelectMode::Single,
        );
        match repo.update(&spec) {
            Ok(resp) => match resp.rows.into_iter().next() {
                Some(row) if row.js_truthy() => Ok(row),
                _ => Err(CaseCollectionError::with_status(
                    404,
                    format!("成员不存在: {}", addr),
                )),
            },
            Err(_) => Err(CaseCollectionError::with_status(
                404,
                format!("成员不存在: {}", addr),
            )),
        }
    }

    pub fn remove_token(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
        token_address: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let addr = normalize_token_address(token_address)?;
        let row_q = SelectSpec::new("case_collection_tokens", "tick_count, event_count")
            .filters(
                QueryFilters::new()
                    .eq("collection_id", collection_id.clone())
                    .eq_str("token_address", &addr),
            )
            .maybe_single();
        let row = match repo.select(&row_q) {
            Ok(resp) => match resp.rows.into_iter().next() {
                Some(r) if r.js_truthy() => Some(r),
                _ => None,
            },
            Err(_) => None,
        };
        let row = match row {
            Some(r) => r,
            None => {
                return Err(CaseCollectionError::with_status(
                    404,
                    format!("成员不存在: {}", addr),
                ))
            }
        };
        let del_filters = QueryFilters::new()
            .eq("collection_id", collection_id.clone())
            .eq_str("token_address", &addr);
        repo.delete("case_collection_tokens", &del_filters)
            .map_err(|e| db_error("移除代币失败", &e))?;
        let removed = obj_entries(vec![
            ("ticks", js_number_or_zero_value(&prop(&row, "tick_count"))),
            ("events", js_number_or_zero_value(&prop(&row, "event_count"))),
        ]);
        Ok(obj_entries(vec![
            ("collectionId", collection_id.clone()),
            ("tokenAddress", JsVal::str(addr)),
            ("removed", removed),
        ]))
    }

    // ─────────────────────────── tags ───────────────────────────

    fn fetch_tag_rows_by_addresses(
        repo: &mut dyn CaseCollectionRepo,
        addresses: &[JsVal],
    ) -> Result<Vec<JsVal>, CaseCollectionError> {
        let mut rows: Vec<JsVal> = Vec::new();
        let mut i = 0usize;
        while i < addresses.len() {
            let end = (i + TAG_ADDR_BATCH).min(addresses.len());
            let batch = addresses[i..end].to_vec();
            let q = SelectSpec::new("case_token_tags", "token_address, tag")
                .count_exact()
                .filters(QueryFilters::new().in_list("token_address", batch))
                .limit(LIST_TOKENS_LIMIT);
            let resp = repo
                .select(&q)
                .map_err(|e| db_error("读取标签失败", &e))?;
            if let Some(count) = resp.count {
                if count > LIST_TOKENS_LIMIT {
                    return Err(CaseCollectionError::with_status(
                        500,
                        format!(
                            "标签行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                            count, LIST_TOKENS_LIMIT
                        ),
                    ));
                }
            }
            rows.extend(resp.rows);
            i = end;
        }
        Ok(rows)
    }

    pub fn get_tags_for_token(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        token_address: Option<&JsVal>,
    ) -> Result<Vec<JsVal>, CaseCollectionError> {
        let addr = normalize_token_address(token_address)?;
        let q = SelectSpec::new("case_token_tags", "token_address, tag, created_at")
            .filters(QueryFilters::new().eq_str("token_address", &addr))
            .order("created_at", true)
            .limit(LIST_TOKENS_LIMIT);
        let rows = repo
            .select(&q)
            .map_err(|e| db_error("读取代币标签失败", &e))?
            .rows;
        Ok(rows
            .iter()
            .map(|r| prop(r, "tag"))
            .collect::<Vec<JsVal>>())
    }

    pub fn add_token_tag(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        token_address: Option<&JsVal>,
        tag: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        let addr = normalize_token_address(token_address)?;
        let v = normalize_tag(tag)?;
        let body = obj_entries(vec![
            ("token_address", JsVal::str(addr.clone())),
            ("tag", JsVal::str(v)),
        ]);
        repo.upsert(
            &UpsertSpec::new("case_token_tags", vec![body], "token_address,tag", true)
                .object_body(),
        )
        .map_err(|e| db_error("添加标签失败", &e))?;
        let tags = self.get_tags_for_token(repo, Some(&JsVal::str(addr.clone())))?;
        Ok(obj_entries(vec![
            ("tokenAddress", JsVal::str(addr)),
            ("tags", JsVal::array(tags)),
        ]))
    }

    pub fn remove_token_tag(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        token_address: Option<&JsVal>,
        tag: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        let addr = normalize_token_address(token_address)?;
        let v = normalize_tag(tag)?;
        let hit_q = SelectSpec::new("case_token_tags", "tag")
            .filters(
                QueryFilters::new()
                    .eq_str("token_address", &addr)
                    .eq_str("tag", &v),
            )
            .maybe_single();
        let hit = match repo.select(&hit_q) {
            Ok(resp) => truthy_row(resp.rows.first()),
            Err(_) => false,
        };
        if !hit {
            return Err(CaseCollectionError::with_status(
                404,
                format!("标签不存在: {} / {}", addr, v),
            ));
        }
        let del_filters = QueryFilters::new()
            .eq_str("token_address", &addr)
            .eq_str("tag", &v);
        repo.delete("case_token_tags", &del_filters)
            .map_err(|e| db_error("移除标签失败", &e))?;
        let tags = self.get_tags_for_token(repo, Some(&JsVal::str(addr.clone())))?;
        Ok(obj_entries(vec![
            ("tokenAddress", JsVal::str(addr)),
            ("tags", JsVal::array(tags)),
        ]))
    }

    /// `listTags()` — global `[{tag, tokenCount}]` sorted count desc, tag asc
    /// (UTF-16 code-unit tie order; DIV-M6-010).
    pub fn list_tags(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
    ) -> Result<Vec<JsVal>, CaseCollectionError> {
        let q = SelectSpec::new("case_token_tags", "tag, token_address")
            .count_exact()
            .limit(LIST_TOKENS_LIMIT);
        let resp = repo
            .select(&q)
            .map_err(|e| db_error("读取标签聚合失败", &e))?;
        if let Some(count) = resp.count {
            if count > LIST_TOKENS_LIMIT {
                return Err(CaseCollectionError::with_status(
                    500,
                    format!(
                        "标签行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                        count, LIST_TOKENS_LIMIT
                    ),
                ));
            }
        }
        let mut order: Vec<String> = Vec::new();
        let mut entries: HashMap<String, (JsVal, Vec<String>)> = HashMap::new();
        for row in &resp.rows {
            let tag = prop(row, "tag");
            let key = map_key(&tag);
            let addr_key = map_key(&prop(row, "token_address"));
            if !entries.contains_key(&key) {
                order.push(key.clone());
                entries.insert(key.clone(), (tag, Vec::new()));
            }
            if let Some((_, addrs)) = entries.get_mut(&key) {
                if !addrs.contains(&addr_key) {
                    addrs.push(addr_key);
                }
            }
        }
        let mut items: Vec<(JsVal, i64)> = order
            .iter()
            .filter_map(|k| entries.get(k).map(|(tag, addrs)| (tag.clone(), addrs.len() as i64)))
            .collect();
        items.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| string_cmp_js(&a.0.js_to_string(), &b.0.js_to_string()))
        });
        Ok(items
            .into_iter()
            .map(|(tag, count)| {
                obj_entries(vec![
                    ("tag", tag),
                    ("tokenCount", JsVal::Number(count as f64)),
                ])
            })
            .collect())
    }

    pub fn find_tokens_by_tag(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        tag: Option<&JsVal>,
    ) -> Result<JsVal, CaseCollectionError> {
        let v = normalize_tag(tag)?;
        let q = SelectSpec::new("case_token_tags", "token_address, tag, created_at")
            .count_exact()
            .filters(QueryFilters::new().eq_str("tag", &v))
            .order("created_at", true)
            .limit(LIST_TOKENS_LIMIT);
        let resp = repo
            .select(&q)
            .map_err(|e| db_error("按标签查询失败", &e))?;
        if let Some(count) = resp.count {
            if count > LIST_TOKENS_LIMIT {
                return Err(CaseCollectionError::with_status(
                    500,
                    format!(
                        "标签命中行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                        count, LIST_TOKENS_LIMIT
                    ),
                ));
            }
        }
        let tag_rows = resp.rows;
        let mut addresses: Vec<JsVal> = Vec::new();
        let mut seen_addr: Vec<String> = Vec::new();
        for r in &tag_rows {
            let addr = prop(r, "token_address");
            let key = map_key(&addr);
            if !seen_addr.contains(&key) {
                seen_addr.push(key);
                addresses.push(addr);
            }
        }
        struct MemberEntry {
            collection_id: JsVal,
            collection_name: JsVal,
            sync_state: JsVal,
            note: JsVal,
        }
        let mut membership_order: Vec<String> = Vec::new();
        let mut memberships: HashMap<String, Vec<MemberEntry>> = HashMap::new();
        let mut i = 0usize;
        while i < addresses.len() {
            let end = (i + TAG_ADDR_BATCH).min(addresses.len());
            let batch = addresses[i..end].to_vec();
            let mq = SelectSpec::new(
                "case_collection_tokens",
                "token_address, collection_id, sync_state, note",
            )
            .filters(QueryFilters::new().in_list("token_address", batch))
            .limit(LIST_TOKENS_LIMIT);
            let mems = repo
                .select(&mq)
                .map_err(|e| db_error("查询成员归属失败", &e))?
                .rows;
            for m in &mems {
                let key = map_key(&prop(m, "token_address"));
                if !memberships.contains_key(&key) {
                    membership_order.push(key.clone());
                }
                memberships.entry(key).or_default().push(MemberEntry {
                    collection_id: prop_or_null(m, "collection_id"),
                    collection_name: JsVal::Null,
                    sync_state: prop_or_null(m, "sync_state"),
                    note: prop_or_null(m, "note"),
                });
            }
            i = end;
        }
        let mut col_ids: Vec<JsVal> = Vec::new();
        let mut seen_col: Vec<String> = Vec::new();
        for key in &membership_order {
            if let Some(list) = memberships.get(key) {
                for m in list {
                    if !m.collection_id.is_nullish() {
                        let ck = map_key(&m.collection_id);
                        if !seen_col.contains(&ck) {
                            seen_col.push(ck);
                            col_ids.push(m.collection_id.clone());
                        }
                    }
                }
            }
        }
        if !col_ids.is_empty() {
            let cq = SelectSpec::new("case_collections", "id, name")
                .filters(QueryFilters::new().in_list("id", col_ids))
                .limit(LIST_TOKENS_LIMIT);
            let cols = repo
                .select(&cq)
                .map_err(|e| db_error("查询集合名失败", &e))?
                .rows;
            let mut name_of: HashMap<String, JsVal> = HashMap::new();
            for c in &cols {
                if let JsVal::Object(_) = c {
                    let idv = prop(c, "id");
                    let name = prop_or_null(c, "name");
                    name_of.insert(map_key(&idv), name);
                }
            }
            for key in &membership_order {
                if let Some(list) = memberships.get_mut(key) {
                    for m in list.iter_mut() {
                        let found = name_of.get(&map_key(&m.collection_id)).cloned();
                        m.collection_name = match found {
                            Some(f) if f.js_truthy() => f,
                            _ => JsVal::Null,
                        };
                    }
                }
            }
        }
        let mut tokens: Vec<JsVal> = Vec::new();
        for r in &tag_rows {
            let mut map: Vec<(String, JsVal)> = Vec::new();
            let addr_val = prop(r, "token_address");
            if !matches!(addr_val, JsVal::Undefined) {
                map.push(("tokenAddress".to_string(), addr_val.clone()));
            }
            let created = prop(r, "created_at");
            if !matches!(created, JsVal::Undefined) {
                map.push(("taggedAt".to_string(), created));
            }
            let key = map_key(&addr_val);
            let cols: Vec<JsVal> = match memberships.get(&key) {
                Some(list) => list
                    .iter()
                    .map(|m| {
                        let mut obj: Vec<(String, JsVal)> = Vec::new();
                        if !matches!(m.collection_id, JsVal::Undefined) {
                            obj.push(("collectionId".to_string(), m.collection_id.clone()));
                        }
                        obj.push(("collectionName".to_string(), m.collection_name.clone()));
                        if !matches!(m.sync_state, JsVal::Undefined) {
                            obj.push(("syncState".to_string(), m.sync_state.clone()));
                        }
                        if !matches!(m.note, JsVal::Undefined) {
                            obj.push(("note".to_string(), m.note.clone()));
                        }
                        JsVal::object_from(obj)
                    })
                    .collect(),
                None => Vec::new(),
            };
            map.push(("collections".to_string(), JsVal::array(cols)));
            tokens.push(JsVal::object_from(map));
        }
        Ok(obj_entries(vec![
            ("tag", JsVal::str(v)),
            ("tokens", JsVal::array(tokens)),
        ]))
    }

    pub fn get_collection_tags(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let q = SelectSpec::new("case_collection_tokens", "token_address")
            .filters(QueryFilters::new().eq("collection_id", collection_id.clone()))
            .limit(LIST_TOKENS_LIMIT);
        let toks = repo
            .select(&q)
            .map_err(|e| db_error("读取集合成员失败", &e))?
            .rows;
        let addresses: Vec<JsVal> = toks.iter().map(|t| prop(t, "token_address")).collect();
        let rows = Self::fetch_tag_rows_by_addresses(repo, &addresses)?;
        let mut token_tags_order: Vec<String> = Vec::new();
        let mut token_tags: HashMap<String, Vec<JsVal>> = HashMap::new();
        let mut count_order: Vec<String> = Vec::new();
        let mut count_of: HashMap<String, (JsVal, i64)> = HashMap::new();
        for r in &rows {
            let addr_val = prop(r, "token_address");
            let key = addr_val.js_to_string();
            if !token_tags.contains_key(&key) {
                token_tags_order.push(key.clone());
                token_tags.insert(key.clone(), Vec::new());
            }
            let tag_val = prop(r, "tag");
            if let Some(list) = token_tags.get_mut(&key) {
                list.push(tag_val.clone());
            }
            let tkey = map_key(&tag_val);
            if !count_of.contains_key(&tkey) {
                count_order.push(tkey.clone());
                count_of.insert(tkey.clone(), (tag_val, 0));
            }
            if let Some((_, c)) = count_of.get_mut(&tkey) {
                *c += 1;
            }
        }
        let mut tags: Vec<(JsVal, i64)> = count_order
            .iter()
            .filter_map(|k| count_of.get(k).map(|(t, c)| (t.clone(), *c)))
            .collect();
        tags.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| string_cmp_js(&a.0.js_to_string(), &b.0.js_to_string()))
        });
        let tags_json: Vec<JsVal> = tags
            .into_iter()
            .map(|(tag, count)| {
                obj_entries(vec![
                    ("tag", tag),
                    ("count", JsVal::Number(count as f64)),
                ])
            })
            .collect();
        let mut tt_entries: Vec<(String, JsVal)> = Vec::new();
        for key in token_tags_order {
            if let Some(list) = token_tags.get(&key) {
                tt_entries.push((key, JsVal::array(list.clone())));
            }
        }
        Ok(obj_entries(vec![
            ("tags", JsVal::array(tags_json)),
            ("tokenTags", JsVal::object_from(tt_entries)),
        ]))
    }

    // ─────────────────────────── sync queue ───────────────────────────

    /// `enqueueSync(collectionId, tokenAddress)` — enqueue onto the global
    /// serial chain (never concurrent: `case_ticks.id` is the headAnchor cursor).
    pub fn enqueue_sync(&mut self, collection_id: JsVal, token_address: &str) -> EnqueueResult {
        let addr_lc = token_address.to_lowercase();
        let key = format!("{}::{}", collection_id.js_to_string(), addr_lc);
        if self.running.contains(&key) {
            return EnqueueResult {
                queued: false,
                key,
            };
        }
        self.running.insert(key.clone());
        self.queue.push_back(SyncJob {
            collection_id,
            token_address: addr_lc,
            key: key.clone(),
        });
        EnqueueResult { queued: true, key }
    }

    pub fn is_running(&self, key: &str) -> bool {
        self.running.contains(key)
    }

    pub fn running_snapshot(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.running.iter().cloned().collect();
        keys.sort_by(|a, b| string_cmp_js(a, b));
        keys
    }

    pub fn pending_queue_len(&self) -> usize {
        self.queue.len()
    }

    /// Pop the next serial job (host-driven worker loop; `drain_queue` uses
    /// the same primitive). The job stays in `_running` until `complete_job`.
    pub fn dequeue_job(&mut self) -> Option<SyncJob> {
        self.queue.pop_front()
    }

    /// Retire a dequeued job: remove its `_running` key and log job failures
    /// (chain continues).
    pub fn complete_job(
        &mut self,
        job: &SyncJob,
        outcome: Result<(), CaseCollectionError>,
        logger: &mut dyn CaseCollectionLogger,
    ) {
        self.running.remove(&job.key);
        if let Err(err) = outcome {
            logger.warn(&format!(
                "[CaseCollectionService] 同步任务异常退出（{}）: {}",
                job.key, err.message
            ));
        }
    }

    /// Drain the serial queue in FIFO order. Each job failure is caught and
    /// logged (chain continues); `_running` entry is removed in all cases.
    pub fn drain_queue(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        logger: &mut dyn CaseCollectionLogger,
    ) -> usize {
        let mut processed = 0usize;
        while let Some(job) = self.dequeue_job() {
            processed += 1;
            let outcome = self.sync_token(repo, logger, &job.collection_id, &job.token_address);
            self.complete_job(&job, outcome, logger);
        }
        processed
    }

    /// `enqueueSyncAll(collectionId)` — enqueue pending/failed members.
    pub fn enqueue_sync_all(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let q = SelectSpec::new("case_collection_tokens", "token_address, sync_state").filters(
            QueryFilters::new()
                .eq("collection_id", collection_id.clone())
                .in_strs("sync_state", &["pending", "failed"]),
        );
        let toks = repo
            .select(&q)
            .map_err(|e| db_error("读取待同步成员失败", &e))?
            .rows;
        let mut queued = 0i64;
        for t in &toks {
            let addr = prop(t, "token_address").js_to_string();
            let r = self.enqueue_sync(collection_id.clone(), &addr);
            if r.queued {
                queued += 1;
            }
        }
        Ok(obj_entries(vec![
            ("queued", JsVal::Number(queued as f64)),
            ("total", JsVal::Number(toks.len() as f64)),
        ]))
    }

    /// CLI 集合解析 helper: uuid → `id`, else → `name` (maybeSingle; errors ignored).
    pub fn resolve_collection_ref(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_ref: &str,
    ) -> Option<JsVal> {
        let spec = if super::is_uuid(collection_ref) {
            SelectSpec::new("case_collections", "id, name")
                .filters(QueryFilters::new().eq_str("id", collection_ref))
                .maybe_single()
        } else {
            SelectSpec::new("case_collections", "id, name")
                .filters(QueryFilters::new().eq_str("name", collection_ref))
                .maybe_single()
        };
        match repo.select(&spec) {
            Ok(resp) => match resp.rows.into_iter().next() {
                Some(row) if row.js_truthy() => Some(row),
                _ => None,
            },
            Err(_) => None,
        }
    }

    // ─────────────────────────── sync executor ───────────────────────────

    /// Core copy executor (`CaseCollectionService._syncToken`).
    pub fn sync_token(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        logger: &mut dyn CaseCollectionLogger,
        collection_id: &JsVal,
        addr: &str,
    ) -> Result<(), CaseCollectionError> {
        let member_q = SelectSpec::new("case_collection_tokens", SYNC_MEMBER_COLUMNS)
            .filters(
                QueryFilters::new()
                    .eq("collection_id", collection_id.clone())
                    .eq_str("token_address", addr),
            )
            .single();
        let token = match repo.select(&member_q) {
            Ok(resp) => match resp.rows.into_iter().next() {
                Some(row) if row.js_truthy() => row,
                _ => return Ok(()), // removed — silent skip
            },
            Err(_) => return Ok(()),
        };

        // Lease guard: fresh `syncing` lease from another worker → yield.
        let sync_state = prop(&token, "sync_state");
        let is_syncing = matches!(&sync_state, JsVal::String(s) if s == "syncing");
        let started_raw = prop(&token, "sync_started_at");
        if is_syncing && started_raw.js_truthy() {
            let started_ms = date_ms_of(&started_raw);
            let lease_age = self.clock.now_ms() - started_ms;
            if lease_age >= 0.0 && lease_age < SYNC_LEASE_MS {
                let rounded = jsnum::round(lease_age / 1000.0);
                logger.warn(&format!(
                    "[CaseCollectionService] 同步租约冲突让位（{}@{}，租约 {}s）",
                    addr,
                    collection_id.js_to_string(),
                    js_number_float(rounded)
                ));
                return Ok(());
            }
        }

        // `new Date().toISOString()` is evaluated BEFORE the JS try-block, so
        // an invalid clock rejects without flipping `failed`.
        let syncing_started = clock_iso(self.clock.now_ms())?;
        let syncing_vals = obj_entries(vec![
            ("sync_state", JsVal::str("syncing")),
            ("sync_started_at", JsVal::str(syncing_started)),
            ("sync_error", JsVal::Null),
        ]);
        let member_filters = QueryFilters::new()
            .eq("collection_id", collection_id.clone())
            .eq_str("token_address", addr);
        let _ = repo.update(&UpdateSpec::new(
            "case_collection_tokens",
            syncing_vals,
            member_filters.clone(),
        ));

        let result = self.sync_token_body(repo, logger, collection_id, addr, &token);
        if let Err(err) = &result {
            let err_text = if err.message.is_empty() {
                "Error".to_string()
            } else {
                err.message.clone()
            };
            let sliced = js_slice_utf16(&err_text, 0, 500);
            let failed_vals = obj_entries(vec![
                ("sync_state", JsVal::str("failed")),
                ("sync_error", JsVal::str(sliced)),
            ]);
            let _ = repo.update(&UpdateSpec::new(
                "case_collection_tokens",
                failed_vals,
                member_filters,
            ));
            return Err(CaseCollectionError::plain(err_text));
        }
        result
    }

    fn sync_token_body(
        &self,
        repo: &mut dyn CaseCollectionRepo,
        logger: &mut dyn CaseCollectionLogger,
        collection_id: &JsVal,
        addr: &str,
        token: &JsVal,
    ) -> Result<(), CaseCollectionError> {
        let tick_watermark0 = js_number_or_zero_f64(&prop(token, "tick_watermark_id"));
        let event_watermark0 = js_number_or_zero_f64(&prop(token, "event_watermark_id"));
        let member_filters = QueryFilters::new()
            .eq("collection_id", collection_id.clone())
            .eq_str("token_address", addr);

        // ── Events step: 3 low-frequency kinds, count reconcile ──
        let ev_q = SelectSpec::new("wss_events", "id, kind, platform, payload, block_time")
            .count_exact()
            .filters(
                QueryFilters::new()
                    .eq_str("token_address", addr)
                    .in_strs("kind", &EVENT_KINDS)
                    .gt("id", js_number_value(event_watermark0)),
            )
            .limit(SYNC_EVENT_LIMIT);
        let ev_resp = repo
            .select(&ev_q)
            .map_err(|e| CaseCollectionError::plain(format!("事件步查询失败: {}", e.message)))?;
        let ev_rows = ev_resp.rows;
        let ev_count = ev_resp.count;
        if let Some(count) = ev_count {
            if count > SYNC_EVENT_LIMIT {
                return Err(CaseCollectionError::plain(format!(
                    "事件行 {} 超上限 {}（数据形状异常，宁拒不漏）",
                    count, SYNC_EVENT_LIMIT
                )));
            }
        }
        let displayed_count = ev_count.unwrap_or(0);
        if ev_rows.len() as i64 != displayed_count {
            let count_text = match ev_count {
                Some(c) => c.to_string(),
                None => "null".to_string(),
            };
            return Err(CaseCollectionError::plain(format!(
                "事件步对账失配（无序页 {} ≠ count {}）",
                ev_rows.len(),
                count_text
            )));
        }
        if !ev_rows.is_empty() {
            let mut ev_insert: Vec<JsVal> = Vec::with_capacity(ev_rows.len());
            for row in &ev_rows {
                ev_insert.push(obj_entries(vec![
                    (
                        "source_event_id",
                        js_number_value(prop(row, "id").js_to_number()),
                    ),
                    ("collection_id", collection_id.clone()),
                    ("token_address", JsVal::str(addr)),
                    ("kind", prop_or_null(row, "kind")),
                    ("platform", prop_or_null(row, "platform")),
                    ("payload", prop_or_null(row, "payload")),
                    ("block_time", prop_or_null(row, "block_time")),
                ]));
            }
            // Plain insert (NOT upsert/ignoreDuplicates) — B11 crash-window
            // duplicate-event quirk intentionally preserved.
            repo.insert(&InsertSpec::new("case_events", ev_insert))
                .map_err(|e| {
                    CaseCollectionError::plain(format!("case_events 写入失败: {}", e.message))
                })?;
            let ids: Vec<f64> = ev_rows
                .iter()
                .map(|row| prop(row, "id").js_to_number())
                .collect();
            let ev_max = js_max_ignore_nan(&ids);
            let vals = obj_entries(vec![(
                "event_watermark_id",
                js_number_value(ev_max),
            )]);
            let _ = repo.update(&UpdateSpec::new(
                "case_collection_tokens",
                vals,
                member_filters.clone(),
            ));
        }

        // ── Ticks step: single-token equality keyset, 500/page ──
        let platform = prop(token, "platform");
        let mut watermark = tick_watermark0;
        let mut copied: i64 = 0;
        loop {
            let ticks_q = SelectSpec::new("wss_price_ticks", TICK_COLUMNS)
                .filters(
                    QueryFilters::new()
                        .eq_str("token_address", addr)
                        .eq("platform", platform.clone())
                        .gt("id", js_number_value(watermark)),
                )
                .order("id", true)
                .limit(SYNC_TICK_PAGE);
            let batch = repo
                .select(&ticks_q)
                .map_err(|e| CaseCollectionError::plain(format!("ticks 拉取失败: {}", e.message)))?
                .rows;
            if batch.is_empty() {
                break;
            }
            let mut rows: Vec<JsVal> = Vec::with_capacity(batch.len());
            for r in &batch {
                let mut entries: Vec<(String, JsVal)> = Vec::with_capacity(18);
                entries.push((
                    "source_tick_id".to_string(),
                    js_number_value(prop(r, "id").js_to_number()),
                ));
                entries.push(("collection_id".to_string(), collection_id.clone()));
                entries.push(("token_address".to_string(), JsVal::str(addr)));
                for col in TICK_INSERT_COLUMNS {
                    entries.push((col.to_string(), prop_or_null(r, col)));
                }
                rows.push(JsVal::object_from(entries));
            }
            repo.upsert(&UpsertSpec::new(
                "case_ticks",
                rows,
                "collection_id,tx_hash,log_index",
                true,
            ))
            .map_err(|e| CaseCollectionError::plain(format!("case_ticks 写入失败: {}", e.message)))?;
            let last_id = batch
                .last()
                .map(|r| prop(r, "id").js_to_number())
                .unwrap_or(f64::NAN);
            watermark = last_id;
            copied += batch.len() as i64;
            let vals = obj_entries(vec![
                ("tick_watermark_id", js_number_value(watermark)),
            ]);
            let _ = repo.update(&UpdateSpec::new(
                "case_collection_tokens",
                vals,
                member_filters.clone(),
            ));
            if (copied as f64) >= SYNC_MAX_ROWS_PER_RUN {
                return Err(CaseCollectionError::plain(format!(
                    "单次同步护栏 {} 行已复制 {} 行——置 failed 保留进度，再次点击同步续传",
                    js_number_float(SYNC_MAX_ROWS_PER_RUN),
                    copied
                )));
            }
            if batch.len() < SYNC_TICK_PAGE as usize {
                break;
            }
        }

        // ── Final count reconcile + mark synced ──
        let tk = repo
            .select(
                &SelectSpec::new("case_ticks", "id")
                    .count_exact()
                    .head()
                    .filters(member_filters.clone()),
            )
            .map_err(|e| {
                CaseCollectionError::plain(format!("tick_count 对账失败: {}", e.message))
            })?
            .count
            .unwrap_or(0);
        let ec = repo
            .select(
                &SelectSpec::new("case_events", "id")
                    .count_exact()
                    .head()
                    .filters(member_filters.clone()),
            )
            .map_err(|e| {
                CaseCollectionError::plain(format!("event_count 对账失败: {}", e.message))
            })?
            .count
            .unwrap_or(0);
        let last_synced = clock_iso(self.clock.now_ms())?;
        let done_vals = obj_entries(vec![
            ("sync_state", JsVal::str("synced")),
            ("sync_error", JsVal::Null),
            ("sync_started_at", JsVal::Null),
            ("last_synced_at", JsVal::str(last_synced)),
            ("tick_count", JsVal::Number(tk as f64)),
            ("event_count", JsVal::Number(ec as f64)),
        ]);
        let _ = repo.update(&UpdateSpec::new(
            "case_collection_tokens",
            done_vals,
            member_filters,
        ));
        logger.info(&format!(
            "[CaseCollectionService] 同步完成: {}@{} ticks={} events={}（本次复制 {}）",
            addr,
            collection_id.js_to_string(),
            tk,
            ec,
            copied
        ));
        Ok(())
    }

    // ─────────────────────────── status / derived ───────────────────────────

    /// `syncStatus(id)` — DB truth + in-memory running set. Silent truncation
    /// at `LIST_TOKENS_LIMIT=10000` (no throw; spec §2.9 B11).
    pub fn sync_status(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
    ) -> Result<JsVal, CaseCollectionError> {
        self.ensure_sweep(repo);
        let q = SelectSpec::new("case_collection_tokens", SYNC_STATUS_COLUMNS)
            .filters(QueryFilters::new().eq("collection_id", collection_id.clone()))
            .order("added_at", true)
            .limit(LIST_TOKENS_LIMIT);
        let toks = repo
            .select(&q)
            .map_err(|e| db_error("读取同步状态失败", &e))?
            .rows;
        let mut summary = obj_entries(vec![
            ("total", JsVal::Number(0.0)),
            ("synced", JsVal::Number(0.0)),
            ("failed", JsVal::Number(0.0)),
            ("pending", JsVal::Number(0.0)),
            ("syncing", JsVal::Number(0.0)),
        ]);
        let mut tokens: Vec<JsVal> = Vec::new();
        for t in &toks {
            let total_now = prop(&summary, "total").js_to_number();
            let total_next = if total_now.is_nan() { 1.0 } else { total_now + 1.0 };
            obj_set(&mut summary, "total", js_number_value(total_next));
            let state_key = raw_string(Some(&prop(t, "sync_state")));
            let prev = prop(&summary, &state_key).js_to_number();
            let next = if prev.is_nan() { 1.0 } else { prev + 1.0 };
            obj_set(&mut summary, &state_key, js_number_value(next));
            let mut entries: Vec<(String, JsVal)> = Vec::new();
            let addr_v = prop(t, "token_address");
            if !matches!(addr_v, JsVal::Undefined) {
                entries.push(("tokenAddress".to_string(), addr_v.clone()));
            }
            let st_v = prop(t, "sync_state");
            if !matches!(st_v, JsVal::Undefined) {
                entries.push(("syncState".to_string(), st_v));
            }
            let err_v = prop(t, "sync_error");
            if !matches!(err_v, JsVal::Undefined) {
                entries.push(("syncError".to_string(), err_v));
            }
            entries.push((
                "tickCount".to_string(),
                js_number_or_zero_value(&prop(t, "tick_count")),
            ));
            entries.push((
                "eventCount".to_string(),
                js_number_or_zero_value(&prop(t, "event_count")),
            ));
            entries.push((
                "tickWatermarkId".to_string(),
                js_number_or_zero_value(&prop(t, "tick_watermark_id")),
            ));
            entries.push((
                "eventWatermarkId".to_string(),
                js_number_or_zero_value(&prop(t, "event_watermark_id")),
            ));
            let last_v = prop(t, "last_synced_at");
            if !matches!(last_v, JsVal::Undefined) {
                entries.push(("lastSyncedAt".to_string(), last_v));
            }
            let token_key = raw_string(Some(&prop(t, "token_address")));
            let running_key = format!("{}::{}", collection_id.js_to_string(), token_key);
            entries.push((
                "running".to_string(),
                JsVal::Bool(self.running.contains(&running_key)),
            ));
            tokens.push(JsVal::object_from(entries));
        }
        Ok(obj_entries(vec![
            ("summary", summary),
            ("tokens", JsVal::array(tokens)),
        ]))
    }

    /// `listDerivedExperiments(id)`.
    pub fn list_derived_experiments(
        &mut self,
        repo: &mut dyn CaseCollectionRepo,
        collection_id: &JsVal,
    ) -> Result<Vec<JsVal>, CaseCollectionError> {
        let q = SelectSpec::new(
            "experiments",
            "id, experiment_name, status, trading_mode, created_at",
        )
        .filters(
            QueryFilters::new().eq("config->backtest->>caseCollectionId", collection_id.clone()),
        )
        .order("created_at", false)
        .limit(200);
        Ok(repo
            .select(&q)
            .map_err(|e| db_error("派生实验反查失败", &e))?
            .rows)
    }
}


/// Borrowed-clock case collection service (CLI / single-threaded tests).
pub struct CaseCollectionService<'c> {
    core: CaseCollectionCore<BorrowedClock<'c>>,
}

impl<'c> CaseCollectionService<'c> {
    pub fn new(clock: &'c dyn Clock) -> Self {
        let boot_at = to_iso_string(clock.now_ms())
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        Self::new_with_boot_at(clock, boot_at)
    }

    pub fn new_with_boot_at(clock: &'c dyn Clock, boot_at: String) -> Self {
        Self {
            core: CaseCollectionCore {
                clock: BorrowedClock { clock },
                boot_at,
                swept: false,
                running: BTreeSet::new(),
                queue: VecDeque::new(),
            },
        }
    }
}

impl<'c> Deref for CaseCollectionService<'c> {
    type Target = CaseCollectionCore<BorrowedClock<'c>>;
    fn deref(&self) -> &Self::Target {
        &self.core
    }
}

impl DerefMut for CaseCollectionService<'_> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.core
    }
}

/// Owned, Send+Sync case collection service for long-lived hosts (M6 W4 web
/// runtime); state lives behind `Mutex<OwnedCaseCollectionService>`.
pub struct OwnedCaseCollectionService {
    core: CaseCollectionCore<OwnedClock>,
}

impl OwnedCaseCollectionService {
    pub fn new(clock: Arc<dyn Clock + Send + Sync>) -> Self {
        let boot_at = to_iso_string(clock.now_ms())
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        Self::new_with_boot_at(clock, boot_at)
    }

    pub fn new_with_boot_at(clock: Arc<dyn Clock + Send + Sync>, boot_at: String) -> Self {
        Self {
            core: CaseCollectionCore {
                clock: OwnedClock { clock },
                boot_at,
                swept: false,
                running: BTreeSet::new(),
                queue: VecDeque::new(),
            },
        }
    }
}

impl Deref for OwnedCaseCollectionService {
    type Target = CaseCollectionCore<OwnedClock>;
    fn deref(&self) -> &Self::Target {
        &self.core
    }
}

impl DerefMut for OwnedCaseCollectionService {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.core
    }
}
