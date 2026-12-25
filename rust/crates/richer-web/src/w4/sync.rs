//! W4 Case collection serial sync runtime: drives the shared
//! `richer-analysis::case_collection` service (`enqueueSync` queue,
//! `_running` dedupe set, sweep/watermarks/lease/reconcile live in the shared
//! core). This module only owns the web-specific pieces: the `WebDb` →
//! `CaseCollectionRepo` adapter, the single background worker thread
//! (per-process FIFO queue), and the `Arc<Log>`/`Arc<WebClock>` seams.
//!
//! JS baseline: `CaseCollectionService.enqueueSync` schedules tasks onto a
//! single promise chain (`_chain`); tasks never run concurrently because
//! `case_ticks.id` is an IDENTITY cursor for backtest headAnchor. Rust keeps a
//! per-process single worker thread (lazy-started on first enqueue) draining
//! the shared service queue; the worker executes `_syncToken` without
//! holding the service lock so status/list reads stay responsive.

use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

use serde_json::{Map, Value};

use richer_analysis::case_collection::{
    CaseCollectionError, CaseCollectionLogger, CaseCollectionRepo, CaseCollectionService,
    Filter, InsertSpec, OwnedCaseCollectionService, QueryFilters, SelectMode, SelectResult,
    SelectSpec, UpdateSpec, UpsertSpec,
};
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::db::WebDb;
use crate::js;
use crate::logger::Log;
use crate::repo::{self, Query};
use crate::time_fmt::{iso_now, WebClock};

/// `WebClock` → `richer_core::Clock` adapter for the shared service.
struct CoreClock {
    clock: Arc<dyn WebClock>,
}

impl Clock for CoreClock {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms()
    }
}

fn jsv(v: &JsVal) -> Value {
    js::jsval_to_value(v).unwrap_or(Value::Null)
}

fn repo_err(err: crate::db::DbError) -> richer_analysis::case_collection::RepoError {
    richer_analysis::case_collection::RepoError {
        message: err.message,
        code: err.code,
    }
}

fn apply_filters(mut q: Query, filters: &QueryFilters) -> Query {
    for filter in &filters.ops {
        q = match filter {
            Filter::Eq(col, v) => q.eq(col, jsv(v)),
            Filter::Gt(col, v) => q.gt(col, jsv(v)),
            Filter::Gte(col, v) => q.gte(col, jsv(v)),
            Filter::Lt(col, v) => q.lt(col, jsv(v)),
            Filter::Lte(col, v) => q.lte(col, jsv(v)),
            Filter::In(col, vals) => q.in_list(col, vals.iter().map(jsv).collect()),
        };
    }
    q
}

/// `CaseCollectionRepo` over the web `WebDb` injection surface. Every query
/// shape (filters/order/limit/count/single/body) mirrors the recorded W4
/// fixtures call for call.
struct WebDbRepo {
    db: Arc<dyn WebDb>,
}

impl CaseCollectionRepo for WebDbRepo {
    fn select(&mut self, spec: &SelectSpec) -> Result<SelectResult, richer_analysis::case_collection::RepoError> {
        let mut q = if spec.head {
            Query::count_head_columns(&spec.table, &spec.columns)
        } else if spec.count_exact {
            Query::select_count(&spec.table, &spec.columns)
        } else {
            Query::select(&spec.table, &spec.columns)
        };
        if spec.order_before_filters {
            if let Some((col, asc)) = &spec.order {
                q = q.order(col, *asc);
            }
            q = apply_filters(q, &spec.filters);
        } else {
            q = apply_filters(q, &spec.filters);
            if let Some((col, asc)) = &spec.order {
                q = q.order(col, *asc);
            }
        }
        if let Some(limit) = spec.limit {
            q = q.limit(limit);
        }
        match spec.mode {
            SelectMode::Single => q = q.single(),
            SelectMode::MaybeSingle => q = q.maybe_single(),
            SelectMode::Many => {}
        }
        let resp = repo::exec(self.db.as_ref(), q).map_err(repo_err)?;
        Ok(SelectResult {
            rows: resp.rows.iter().map(JsVal::from_json_value).collect(),
            count: resp.count,
        })
    }

    fn insert(&mut self, spec: &InsertSpec) -> Result<SelectResult, richer_analysis::case_collection::RepoError> {
        let body = if spec.object_body {
            spec.rows.first().map(jsv).unwrap_or(Value::Null)
        } else {
            Value::Array(spec.rows.iter().map(jsv).collect())
        };
        let mut q = Query::insert(&spec.table, body);
        if let Some(cols) = &spec.returning {
            q = q.select_after(cols);
        }
        match spec.mode {
            SelectMode::Single => q = q.single(),
            SelectMode::MaybeSingle => q = q.maybe_single(),
            SelectMode::Many => {}
        }
        let resp = repo::exec(self.db.as_ref(), q).map_err(repo_err)?;
        Ok(SelectResult {
            rows: resp.rows.iter().map(JsVal::from_json_value).collect(),
            count: resp.count,
        })
    }

    fn upsert(&mut self, spec: &UpsertSpec) -> Result<(), richer_analysis::case_collection::RepoError> {
        let body = if spec.object_body {
            spec.rows.first().map(jsv).unwrap_or(Value::Null)
        } else {
            Value::Array(spec.rows.iter().map(jsv).collect())
        };
        let q = Query::upsert_conflict(
            &spec.table,
            body,
            &spec.on_conflict,
            spec.ignore_duplicates,
        );
        repo::exec(self.db.as_ref(), q).map_err(repo_err)?;
        Ok(())
    }

    fn update(&mut self, spec: &UpdateSpec) -> Result<SelectResult, richer_analysis::case_collection::RepoError> {
        let q = Query::update(&spec.table, jsv(&spec.values));
        let mut q = apply_filters(q, &spec.filters);
        if let Some(cols) = &spec.returning {
            q = q.select_after(cols);
        }
        match spec.mode {
            SelectMode::Single => q = q.single(),
            SelectMode::MaybeSingle => q = q.maybe_single(),
            SelectMode::Many => {}
        }
        let resp = repo::exec(self.db.as_ref(), q).map_err(repo_err)?;
        Ok(SelectResult {
            rows: resp.rows.iter().map(JsVal::from_json_value).collect(),
            count: resp.count,
        })
    }

    fn delete(&mut self, table: &str, filters: &QueryFilters) -> Result<(), richer_analysis::case_collection::RepoError> {
        let q = apply_filters(Query::delete(table), filters);
        repo::exec(self.db.as_ref(), q).map_err(repo_err)?;
        Ok(())
    }
}

/// `CaseCollectionLogger` over `Arc<dyn Log>`: keeps the baseline web log
/// shape (component `CaseCollectionService`, message without the prefix that
/// the shared core prepends for CLI stdout/stderr).
struct WebLogger {
    log: Arc<dyn Log>,
}

fn strip_component_prefix(message: &str) -> &str {
    message
        .strip_prefix("[CaseCollectionService] ")
        .unwrap_or(message)
}

impl CaseCollectionLogger for WebLogger {
    fn info(&mut self, message: &str) {
        self.log
            .info("CaseCollectionService", strip_component_prefix(message));
    }
    fn warn(&mut self, message: &str) {
        self.log
            .warn("CaseCollectionService", strip_component_prefix(message));
    }
}

struct RuntimeState {
    service: OwnedCaseCollectionService,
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

/// Per-`WebAppState` case-collection runtime state: shared
/// `CaseCollectionService` (one-shot sweep flag + serial sync queue +
/// `_running` set) and the background worker thread. Holding the last clone
/// drops the worker thread.
pub struct CaseCollectionRuntime {
    pub boot_at: String,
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
        let core_clock: Arc<dyn Clock + Send + Sync> = Arc::new(CoreClock {
            clock: clock.clone(),
        });
        let service = OwnedCaseCollectionService::new_with_boot_at(core_clock, boot_at.clone());
        Self {
            boot_at,
            shared: Arc::new(RuntimeShared {
                state: Mutex::new(RuntimeState {
                    service,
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

    /// Run one shared-core service operation against the web DB adapter.
    /// The service state lock is held during the operation; if the operation
    /// enqueued sync jobs, the worker is spawned/woken after the lock is
    /// released.
    pub fn with_service<T>(
        &self,
        f: impl FnOnce(
            &mut OwnedCaseCollectionService,
            &mut dyn CaseCollectionRepo,
            &mut dyn CaseCollectionLogger,
        ) -> T,
    ) -> T {
        let result = {
            let mut state = lock_state(&self.shared);
            let mut repo = WebDbRepo {
                db: self.shared.db.clone(),
            };
            let mut logger = WebLogger {
                log: self.shared.logger.clone(),
            };
            f(&mut state.service, &mut repo, &mut logger)
        };
        self.after_service_call();
        result
    }

    fn after_service_call(&self) {
        let has_pending = {
            let state = lock_state(&self.shared);
            state.service.pending_queue_len() > 0
        };
        if !has_pending {
            return;
        }
        self.maybe_spawn_worker();
        self.shared.cv.notify_all();
        let inline_fallback = {
            let state = lock_state(&self.shared);
            state.inline_fallback
        };
        if inline_fallback {
            drain_inline(&self.shared);
        }
    }

    pub fn running_snapshot(&self) -> Vec<String> {
        let guard = lock_state(&self.shared);
        guard.service.running_snapshot()
    }

    pub fn is_running(&self, key: &str) -> bool {
        let guard = lock_state(&self.shared);
        guard.service.is_running(key)
    }

    pub fn enqueue_sync_value(
        &self,
        collection_id: &Value,
        token_address: &Value,
    ) -> EnqueueResult {
        let (mut results, _) = enqueue_batch(self, &[(collection_id.clone(), token_address.clone())]);
        results.pop().unwrap_or(EnqueueResult {
            queued: false,
            key: String::new(),
        })
    }

    pub fn enqueue_sync_many_values(
        &self,
        items: &[(Value, Value)],
    ) -> (Vec<EnqueueResult>, Vec<String>) {
        enqueue_batch(self, items)
    }

    fn maybe_spawn_worker(&self) {
        let start = {
            let mut guard = lock_state(&self.shared);
            if guard.worker_started || guard.service.pending_queue_len() == 0 || guard.shutdown {
                false
            } else {
                guard.worker_started = true;
                true
            }
        };
        if !start {
            return;
        }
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
                if state.shutdown && state.service.pending_queue_len() == 0 {
                    return;
                }
                if let Some(job) = state.service.dequeue_job() {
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
            match state.service.dequeue_job() {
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

fn run_job_and_notify(shared: &Arc<RuntimeShared>, job: richer_analysis::case_collection::SyncJob) {
    // Execute the shared `_syncToken` without holding the service lock so
    // `syncStatus` / CRUD remain responsive while a large copy is running.
    let core_clock = CoreClock {
        clock: shared.clock.clone(),
    };
    let mut executor = CaseCollectionService::new(&core_clock);
    let mut repo = WebDbRepo {
        db: shared.db.clone(),
    };
    let mut logger = WebLogger {
        log: shared.logger.clone(),
    };
    let outcome = executor.sync_token(
        &mut repo,
        &mut logger,
        &job.collection_id,
        &job.token_address,
    );
    let mut state = lock_state(shared);
    state.service.complete_job(&job, outcome, &mut logger);
    state.executing = false;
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
    let (results, snapshot) = {
        let mut state = lock_state(&runtime.shared);
        let mut results = Vec::with_capacity(items.len());
        for (collection_id, token_address) in items {
            let collection_js = JsVal::from_json_value(collection_id);
            let addr = js::to_string_js(token_address);
            let r = state.service.enqueue_sync(collection_js, &addr);
            results.push(EnqueueResult {
                queued: r.queued,
                key: r.key,
            });
        }
        let snapshot = state.service.running_snapshot();
        (results, snapshot)
    };
    runtime.after_service_call();
    (results, snapshot)
}

/// Single `enqueueSync(collectionId, tokenAddress)`.
pub fn enqueue_one(
    runtime: &CaseCollectionRuntime,
    collection_id: Value,
    token_address: Value,
) -> EnqueueResult {
    runtime.enqueue_sync_value(&collection_id, &token_address)
}

/// Block until the serial queue is empty and no job is executing/registered.
pub fn wait_idle(runtime: &CaseCollectionRuntime) {
    let mut state = lock_state(&runtime.shared);
    while state.service.pending_queue_len() > 0
        || state.executing
        || !state.service.running_snapshot().is_empty()
    {
        state = wait_cv(&runtime.shared.cv, state);
    }
}

/// Reusable copy executor (`CaseCollectionService._syncToken`) over the web
/// DB injection surface (mirrors the retired direct implementation; delegates
/// to the shared core).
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
        let core_clock = CoreClock {
            clock: self.clock.clone(),
        };
        let mut svc = CaseCollectionService::new(&core_clock);
        let mut repo = WebDbRepo {
            db: self.db.clone(),
        };
        let mut logger = WebLogger {
            log: self.logger.clone(),
        };
        let id_js = JsVal::from_json_value(collection_id);
        svc.sync_token(&mut repo, &mut logger, &id_js, addr)
            .map_err(|err: CaseCollectionError| err.message)
    }
}
