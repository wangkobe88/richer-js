//! Case collection serial sync executor (`CaseSyncRunner`) + in-process
//! single-worker queue runtime (spec §6.2 / OQ-7).
//!
//! JS baseline: `CaseCollectionService.enqueueSync` schedules tasks onto a
//! single promise chain (`_chain`); tasks never run concurrently because
//! `case_ticks.id` is an IDENTITY cursor for backtest headAnchor. Rust keeps a
//! per-process FIFO queue drained by exactly one worker thread (lazy-started
//! on first enqueue), with the same `_running` dedupe set, lease guard,
//! dual watermarks and reconcile guards.

use std::collections::{BTreeSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

use serde_json::{Map, Value};

use crate::db::WebDb;
use crate::js;
use crate::logger::Log;
use crate::repo::{self, Query};
use crate::time_fmt::{iso_now, WebClock};

use super::service::{
    js_number_value, SYNC_EVENT_LIMIT, SYNC_LEASE_MS, SYNC_MAX_ROWS_PER_RUN, SYNC_TICK_PAGE,
};
use super::service::js_slice_utf16;

struct SyncJob {
    collection_id: Value,
    token_address: String,
    key: String,
}

struct RuntimeState {
    running: BTreeSet<String>,
    queue: VecDeque<SyncJob>,
    executing: bool,
    worker_started: bool,
    inline_fallback: bool,
    shutdown: bool,
}

struct RuntimeShared {
    state: Mutex<RuntimeState>,
    cv: Condvar,
    pump_lock: Mutex<()>,
    db: Arc<dyn WebDb>,
    logger: Arc<dyn Log>,
    clock: Arc<dyn WebClock>,
}

/// Per-`WebAppState` case-collection runtime state: one-shot restart sweep
/// flag + serial sync queue. Holding the last clone drops the worker thread.
pub struct CaseCollectionRuntime {
    pub boot_at: String,
    swept: AtomicBool,
    shared: Arc<RuntimeShared>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

fn lock_state(shared: &RuntimeShared) -> std::sync::MutexGuard<'_, RuntimeState> {
    match shared.state.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn lock_unit(mutex: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn wait_cv<'a>(
    cv: &Condvar,
    guard: std::sync::MutexGuard<'a, RuntimeState>,
) -> std::sync::MutexGuard<'a, RuntimeState> {
    match cv.wait(guard) {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

impl CaseCollectionRuntime {
    pub fn new(
        clock: Arc<dyn WebClock>,
        db: Arc<dyn WebDb>,
        logger: Arc<dyn Log>,
    ) -> Self {
        let boot_at = iso_now(clock.as_ref()).unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        Self::new_with_boot_at(boot_at, clock, db, logger)
    }

    pub fn new_with_boot_at(
        boot_at: String,
        clock: Arc<dyn WebClock>,
        db: Arc<dyn WebDb>,
        logger: Arc<dyn Log>,
    ) -> Self {
        Self {
            boot_at,
            swept: AtomicBool::new(false),
            shared: Arc::new(RuntimeShared {
                state: Mutex::new(RuntimeState {
                    running: BTreeSet::new(),
                    queue: VecDeque::new(),
                    executing: false,
                    worker_started: false,
                    inline_fallback: false,
                    shutdown: false,
                }),
                cv: Condvar::new(),
                pump_lock: Mutex::new(()),
                db,
                logger,
                clock,
            }),
            worker: Mutex::new(None),
        }
    }

    /// `_ensureSweep()`: process-boot leftover `syncing` rows (< bootAt) →
    /// `failed` (retryable, watermarks idempotent). Runs once; query errors
    /// are ignored and `_swept` stays true, mirroring the real JS baseline
    /// (supabase-js returns `{error}` without throwing; see spec §6.2 N5
    /// erratum and fixture `w4-sync-sweep-error-ignored`).
    pub fn ensure_sweep(&self, db: &dyn WebDb, logger: &dyn Log) {
        if self.swept.load(Ordering::SeqCst) {
            return;
        }
        self.swept.store(true, Ordering::SeqCst);
        let q = Query::update(
            "case_collection_tokens",
            super::obj_req(vec![
                ("sync_state", Value::String("failed".to_string())),
                (
                    "sync_error",
                    Value::String("web-server 重启中断（可重试）".to_string()),
                ),
            ]),
        )
        .eq_str("sync_state", "syncing")
        .lt("sync_started_at", Value::String(self.boot_at.clone()));
        // supabase-js resolves query errors as `{error}` (not a throw); the JS
        // catch block only fires if `_client()` itself throws (e.g. missing DB
        // env). With an injected client the query error is ignored — `_swept`
        // stays true (baseline quirk locked by w4-sync-sweep-error-ignored).
        let _ = logger;
        let _ = repo::exec(db, q);
    }

    pub fn running_snapshot(&self) -> Vec<String> {
        let guard = lock_state(&self.shared);
        let mut keys: Vec<String> = guard.running.iter().cloned().collect();
        keys.sort_by(|a, b| js::string_cmp_js(a, b));
        keys
    }

    pub fn is_running(&self, key: &str) -> bool {
        let guard = lock_state(&self.shared);
        guard.running.contains(key)
    }

    fn maybe_spawn_worker(&self) {
        let mut guard = lock_state(&self.shared);
        if guard.worker_started || guard.queue.is_empty() || guard.shutdown {
            return;
        }
        guard.worker_started = true;
        drop(guard);
        let shared = self.shared.clone();
        let builder = std::thread::Builder::new().name("richer-web-case-sync".to_string());
        match builder.spawn(move || worker_loop(shared)) {
            Ok(handle) => {
                let mut slot = match self.worker.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                *slot = Some(handle);
            }
            Err(err) => {
                let mut guard = lock_state(&self.shared);
                guard.inline_fallback = true;
                drop(guard);
                self.shared.logger.warn(
                    "CaseCollectionService",
                    &format!("同步执行器启动失败（退化为内联串行）: {}", err),
                );
            }
        }
        self.shared.cv.notify_all();
    }
}

impl Drop for CaseCollectionRuntime {
    fn drop(&mut self) {
        {
            let mut guard = lock_state(&self.shared);
            guard.shutdown = true;
            self.shared.cv.notify_all();
        }
        let handle = match self.worker.lock() {
            Ok(mut g) => g.take(),
            Err(poisoned) => poisoned.into_inner().take(),
        };
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

fn worker_loop(shared: Arc<RuntimeShared>) {
    loop {
        let job = {
            let mut state = lock_state(&shared);
            loop {
                if state.shutdown && state.queue.is_empty() {
                    return;
                }
                if let Some(job) = state.queue.pop_front() {
                    state.executing = true;
                    break job;
                }
                state = wait_cv(&shared.cv, state);
            }
        };
        run_job_and_notify(&shared, job);
    }
}

fn drain_inline(shared: &Arc<RuntimeShared>) {
    let _pump = lock_unit(&shared.pump_lock);
    loop {
        let job = {
            let mut state = lock_state(shared);
            match state.queue.pop_front() {
                Some(job) => {
                    state.executing = true;
                    job
                }
                None => {
                    state.executing = false;
                    shared.cv.notify_all();
                    break;
                }
            }
        };
        run_job_and_notify(shared, job);
    }
}

fn run_job_and_notify(shared: &Arc<RuntimeShared>, job: SyncJob) {
    let outcome = sync_token(
        shared.db.as_ref(),
        shared.logger.as_ref(),
        shared.clock.as_ref(),
        &job.collection_id,
        &job.token_address,
    );
    if let Err(message) = &outcome {
        shared.logger.warn(
            "CaseCollectionService",
            &format!("同步任务异常退出（{}）: {}", job.key, message),
        );
    }
    let mut state = lock_state(shared);
    state.executing = false;
    state.running.remove(&job.key);
    shared.cv.notify_all();
}

/// One enqueue result (`{queued, key}`) mirroring `enqueueSync`'s return.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnqueueResult {
    pub queued: bool,
    pub key: String,
}

impl EnqueueResult {
    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("queued".to_string(), Value::Bool(self.queued));
        map.insert("key".to_string(), Value::String(self.key.clone()));
        Value::Object(map)
    }
}

/// Enqueue a batch atomically (matches JS synchronous loop of `enqueueSync`
/// calls before any promise continuation can run). Returns per-item results
/// plus the `_running` snapshot observed right after the loop.
pub fn enqueue_batch(
    runtime: &CaseCollectionRuntime,
    items: &[(Value, Value)],
) -> (Vec<EnqueueResult>, Vec<String>) {
    let mut results = Vec::with_capacity(items.len());
    let snapshot;
    {
        let mut state = lock_state(&runtime.shared);
        for (collection_id, token_address) in items {
            let addr = js::to_string_js(token_address).to_lowercase();
            let key = format!("{}::{}", js::to_string_js(collection_id), addr);
            if state.running.contains(&key) {
                results.push(EnqueueResult { queued: false, key });
                continue;
            }
            state.running.insert(key.clone());
            state.queue.push_back(SyncJob {
                collection_id: collection_id.clone(),
                token_address: addr,
                key: key.clone(),
            });
            results.push(EnqueueResult { queued: true, key });
        }
        let mut keys: Vec<String> = state.running.iter().cloned().collect();
        keys.sort_by(|a, b| js::string_cmp_js(a, b));
        snapshot = keys;
    }
    runtime.maybe_spawn_worker();
    // Wake an already-running idle worker (`worker_started` short-circuits
    // spawn; without this notify a second batch would sit queued forever).
    runtime.shared.cv.notify_all();
    let inline_fallback = lock_state(&runtime.shared).inline_fallback;
    if inline_fallback {
        drain_inline(&runtime.shared);
    }
    (results, snapshot)
}

/// Single `enqueueSync(collectionId, tokenAddress)`.
pub fn enqueue_one(
    runtime: &CaseCollectionRuntime,
    collection_id: Value,
    token_address: Value,
) -> EnqueueResult {
    let (mut results, _) = enqueue_batch(runtime, &[(collection_id, token_address)]);
    match results.pop() {
        Some(r) => r,
        None => EnqueueResult {
            queued: false,
            key: String::new(),
        },
    }
}

/// Block until the serial queue is empty and no job is executing/registered.
pub fn wait_idle(runtime: &CaseCollectionRuntime) {
    let mut state = lock_state(&runtime.shared);
    while !state.queue.is_empty() || state.executing || !state.running.is_empty() {
        state = wait_cv(&runtime.shared.cv, state);
    }
}

fn clock_iso(clock: &dyn WebClock) -> Result<String, String> {
    iso_now(clock).map_err(|err| err.message().to_string())
}

fn js_max_ignore_nan(values: &[f64]) -> f64 {
    let mut any_nan = false;
    let mut out = f64::NEG_INFINITY;
    for &v in values {
        if v.is_nan() {
            any_nan = true;
            break;
        }
        if v > out {
            out = v;
        }
    }
    if any_nan {
        f64::NAN
    } else {
        out
    }
}

/// Reusable copy executor (`CaseCollectionService._syncToken`) for the web
/// process and future `richer-cli case-sync` (OQ-7). Returns `Err(message)`
/// after persisting `sync_state='failed'` + `sync_error` (watermarks retained
/// for resume).
pub struct CaseSyncRunner {
    db: Arc<dyn WebDb>,
    logger: Arc<dyn Log>,
    clock: Arc<dyn WebClock>,
}

impl CaseSyncRunner {
    pub fn new(db: Arc<dyn WebDb>, logger: Arc<dyn Log>, clock: Arc<dyn WebClock>) -> Self {
        Self { db, logger, clock }
    }

    pub fn sync_token(&self, collection_id: &Value, addr: &str) -> Result<(), String> {
        sync_token(
            self.db.as_ref(),
            self.logger.as_ref(),
            self.clock.as_ref(),
            collection_id,
            addr,
        )
    }
}

/// Core copy executor (`CaseCollectionService._syncToken`).
pub fn sync_token(
    db: &dyn WebDb,
    logger: &dyn Log,
    clock: &dyn WebClock,
    collection_id: &Value,
    addr: &str,
) -> Result<(), String> {
    sync_token_inner(db, logger, clock, collection_id, addr)
}

fn sync_token_inner(
    db: &dyn WebDb,
    logger: &dyn Log,
    clock: &dyn WebClock,
    collection_id: &Value,
    addr: &str,
) -> Result<(), String> {
    let member_q = Query::select(
        "case_collection_tokens",
        "id, platform, sync_state, sync_started_at, tick_watermark_id, event_watermark_id",
    )
    .eq("collection_id", collection_id.clone())
    .eq_str("token_address", addr)
    .single();
    let token = match repo::exec(db, member_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) if js::truthy(&row) => row,
            _ => return Ok(()),
        },
        Err(_) => return Ok(()),
    };
    // Lease guard: active syncing lease from another worker → yield silently.
    let sync_state = js::prop(Some(&token), "sync_state");
    let is_syncing = matches!(sync_state, Some(Value::String(s)) if s == "syncing");
    let started_raw = js::prop(Some(&token), "sync_started_at");
    if is_syncing && js::truthy_opt(started_raw) {
        let started_ms = js::date_get_time(started_raw);
        let lease_age = clock.now_ms() - started_ms;
        if lease_age >= 0.0 && lease_age < SYNC_LEASE_MS {
            let rounded = richer_core::js::js_math_round(lease_age / 1000.0);
            logger.warn(
                "CaseCollectionService",
                &format!(
                    "同步租约冲突让位（{}@{}，租约 {}s）",
                    addr,
                    js::to_string_js(collection_id),
                    richer_core::jsnum::number_to_string(rounded)
                ),
            );
            return Ok(());
        }
    }
    // `new Date().toISOString()` in the syncing update is evaluated BEFORE the
    // JS try-block, so an invalid clock rejects without flipping `failed`.
    let syncing_started = match clock_iso(clock) {
        Ok(v) => v,
        Err(msg) => return Err(msg),
    };
    let set_syncing = Query::update(
        "case_collection_tokens",
        super::obj_req(vec![
            ("sync_state", Value::String("syncing".to_string())),
            ("sync_started_at", Value::String(syncing_started)),
            ("sync_error", Value::Null),
        ]),
    )
    .eq("collection_id", collection_id.clone())
    .eq_str("token_address", addr);
    let _ = repo::exec(db, set_syncing);

    let result = sync_token_body(db, logger, clock, collection_id, addr, &token);
    if let Err(message) = &result {
        let err_text = if message.is_empty() {
            "Error".to_string()
        } else {
            message.clone()
        };
        let sliced = js_slice_utf16(&err_text, 0, 500);
        let failed_q = Query::update(
            "case_collection_tokens",
            super::obj_req(vec![
                ("sync_state", Value::String("failed".to_string())),
                ("sync_error", Value::String(sliced)),
            ]),
        )
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", addr);
        let _ = repo::exec(db, failed_q);
        return Err(err_text);
    }
    result
}

fn sync_token_body(
    db: &dyn WebDb,
    logger: &dyn Log,
    clock: &dyn WebClock,
    collection_id: &Value,
    addr: &str,
    token: &Value,
) -> Result<(), String> {
    let tick_watermark0 = js::js_number(js::prop(Some(token), "tick_watermark_id"));
    let tick_watermark0 = if tick_watermark0.is_nan() || tick_watermark0 == 0.0 {
        0.0
    } else {
        tick_watermark0
    };
    let event_watermark0 = js::js_number(js::prop(Some(token), "event_watermark_id"));
    let event_watermark0 = if event_watermark0.is_nan() || event_watermark0 == 0.0 {
        0.0
    } else {
        event_watermark0
    };

    // ── Events step: 3 low-frequency event kinds, count reconcile ──
    let ev_q = Query::select_count(
        "wss_events",
        "id, kind, platform, payload, block_time",
    )
    .eq_str("token_address", addr)
    .in_strs("kind", &["token_create", "graduation", "token_quote_set"])
    .gt("id", js_number_value(event_watermark0))
    .limit(SYNC_EVENT_LIMIT);
    let ev_resp = repo::exec(db, ev_q).map_err(|e| format!("事件步查询失败: {}", e.message))?;
    let ev_rows = ev_resp.rows;
    let ev_count = ev_resp.count;
    if let Some(count) = ev_count {
        if count > SYNC_EVENT_LIMIT {
            return Err(format!(
                "事件行 {} 超上限 {}（数据形状异常，宁拒不漏）",
                count, SYNC_EVENT_LIMIT
            ));
        }
    }
    let displayed_count = match ev_count {
        Some(c) => c,
        None => 0,
    };
    if ev_rows.len() as i64 != displayed_count {
        let count_text = match ev_count {
            Some(c) => c.to_string(),
            None => "null".to_string(),
        };
        return Err(format!(
            "事件步对账失配（无序页 {} ≠ count {}）",
            ev_rows.len(),
            count_text
        ));
    }
    if !ev_rows.is_empty() {
        let mut ev_insert: Vec<Value> = Vec::with_capacity(ev_rows.len());
        for row in &ev_rows {
            let mut map = Map::new();
            map.insert(
                "source_event_id".to_string(),
                js_number_value(js::js_number(js::prop(Some(row), "id"))),
            );
            map.insert("collection_id".to_string(), collection_id.clone());
            map.insert("token_address".to_string(), Value::String(addr.to_string()));
            map.insert(
                "kind".to_string(),
                js::prop(Some(row), "kind").cloned().unwrap_or(Value::Null),
            );
            map.insert(
                "platform".to_string(),
                js::prop(Some(row), "platform").cloned().unwrap_or(Value::Null),
            );
            map.insert(
                "payload".to_string(),
                js::prop(Some(row), "payload").cloned().unwrap_or(Value::Null),
            );
            map.insert(
                "block_time".to_string(),
                js::prop(Some(row), "block_time").cloned().unwrap_or(Value::Null),
            );
            ev_insert.push(Value::Object(map));
        }
        let ins_q = Query::insert("case_events", Value::Array(ev_insert));
        repo::exec(db, ins_q).map_err(|e| format!("case_events 写入失败: {}", e.message))?;
        let mut ids: Vec<f64> = Vec::with_capacity(ev_rows.len());
        for row in &ev_rows {
            ids.push(js::js_number(js::prop(Some(row), "id")));
        }
        let ev_max = js_max_ignore_nan(&ids);
        let upd_q = Query::update(
            "case_collection_tokens",
            super::obj_req(vec![("event_watermark_id", js_number_value(ev_max))]),
        )
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", addr);
        let _ = repo::exec(db, upd_q);
    }

    // ── Ticks step: single-token equality keyset, 500/page ──
    let platform = js::prop(Some(token), "platform")
        .cloned()
        .unwrap_or(Value::Null);
    let mut watermark = tick_watermark0;
    let mut copied: i64 = 0;
    loop {
        let ticks_q = Query::select(
            "wss_price_ticks",
            "id, token_address, tx_hash, log_index, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, price_outlier, block_number, block_time, received_at, platform, quote_token",
        )
        .eq_str("token_address", addr)
        .eq("platform", platform.clone())
        .gt("id", js_number_value(watermark))
        .order("id", true)
        .limit(SYNC_TICK_PAGE);
        let resp = repo::exec(db, ticks_q)
            .map_err(|e| format!("ticks 拉取失败: {}", e.message))?;
        let batch = resp.rows;
        if batch.is_empty() {
            break;
        }
        let mut rows: Vec<Value> = Vec::with_capacity(batch.len());
        for r in &batch {
            let mut map = Map::new();
            map.insert(
                "source_tick_id".to_string(),
                js_number_value(js::js_number(js::prop(Some(r), "id"))),
            );
            map.insert("collection_id".to_string(), collection_id.clone());
            map.insert("token_address".to_string(), Value::String(addr.to_string()));
            for col in [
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
            ] {
                map.insert(
                    col.to_string(),
                    js::prop(Some(r), col).cloned().unwrap_or(Value::Null),
                );
            }
            rows.push(Value::Object(map));
        }
        let up_q = Query::upsert_conflict(
            "case_ticks",
            Value::Array(rows),
            "collection_id,tx_hash,log_index",
            true,
        );
        repo::exec(db, up_q).map_err(|e| format!("case_ticks 写入失败: {}", e.message))?;
        let last = batch.last().and_then(|r| js::prop(Some(r), "id"));
        watermark = js::js_number(last);
        copied += batch.len() as i64;
        let upd_q = Query::update(
            "case_collection_tokens",
            super::obj_req(vec![("tick_watermark_id", js_number_value(watermark))]),
        )
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", addr);
        let _ = repo::exec(db, upd_q);
        if (copied as f64) >= SYNC_MAX_ROWS_PER_RUN {
            return Err(format!(
                "单次同步护栏 {} 行已复制 {} 行——置 failed 保留进度，再次点击同步续传",
                SYNC_MAX_ROWS_PER_RUN as i64, copied
            ));
        }
        if batch.len() < SYNC_TICK_PAGE as usize {
            break;
        }
    }

    // ── Reconcile final counts + mark synced ──
    let tk_q = Query::count_head_columns("case_ticks", "id")
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", addr);
    let tk = repo::exec(db, tk_q)
        .map_err(|e| format!("tick_count 对账失败: {}", e.message))?
        .count
        .unwrap_or(0);
    let ec_q = Query::count_head_columns("case_events", "id")
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", addr);
    let ec = repo::exec(db, ec_q)
        .map_err(|e| format!("event_count 对账失败: {}", e.message))?
        .count
        .unwrap_or(0);
    let last_synced = match clock_iso(clock) {
        Ok(v) => v,
        Err(msg) => return Err(msg),
    };
    let done_q = Query::update(
        "case_collection_tokens",
        super::obj_req(vec![
            ("sync_state", Value::String("synced".to_string())),
            ("sync_error", Value::Null),
            ("sync_started_at", Value::Null),
            ("last_synced_at", Value::String(last_synced)),
            ("tick_count", Value::from(tk)),
            ("event_count", Value::from(ec)),
        ]),
    )
    .eq("collection_id", collection_id.clone())
    .eq_str("token_address", addr);
    let _ = repo::exec(db, done_q);
    logger.info(
        "CaseCollectionService",
        &format!(
            "同步完成: {}@{} ticks={} events={}（本次复制 {}）",
            addr,
            js::to_string_js(collection_id),
            tk,
            ec,
            copied
        ),
    );
    Ok(())
}
