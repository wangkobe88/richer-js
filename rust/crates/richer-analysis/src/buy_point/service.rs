//! BuyPointCheckService — unified gate-layer slice (BP-9).
//!
//! Implements only the current unified path (`prepare_gate_layer` / `evaluate_factor_bp`),
//! plus the v2 observation helpers `arbBot` preload and `participant_profile`.
//! Legacy `gateBuyPoint` / `_chain` / Jev v1 / state-builder are intentionally not migrated
//! (Lead Gate 0 ruling).
//!
//! Zero DB/network/system-clock in pure paths: clock / DB / pullTicks / waitIdle / sleeper /
//! logger are injected via traits in this module.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;

use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::buy_point::mapper::build_buy_point_observation;
use crate::buy_point::responder::{answer_buy_point_questions, BUY_POINT_FACTOR_VERSION};
use crate::buy_point::snapshot::build_buy_point_snapshot_checked;
use crate::buy_point::BpError;
use crate::jstime::{date_ms_of, to_iso_string};
use crate::jsutil::*;
use crate::tpa_io::Logger;

pub const DEFAULTS_TIMEOUT_MS: f64 = 30000.0;
pub const DEFAULTS_SETTLE_DELAY_MS: f64 = 4000.0;
pub const DEFAULTS_MIN_TICKS: f64 = 6.0;
pub const DEFAULTS_FAIL_COOLDOWN_MS: f64 = 10000.0;
pub const DEFAULTS_PULL_LIMIT: f64 = 3000.0;
pub const DEFAULTS_HEAD_LIMIT: f64 = 300.0;
pub const DEFAULTS_GATE_AWAIT_MS: f64 = 15000.0;
pub const DEFAULTS_SETTLE_FLUSH_MS: f64 = 600.0;

/// `BUY_POINT_CHECK_DEFAULTS` (JS export key `BUY_POINT_CHECK_DEFAULTS`, value = DEFAULTS).
pub const BUY_POINT_CHECK_DEFAULTS: [(&str, f64); 8] = [
    ("timeoutMs", DEFAULTS_TIMEOUT_MS),
    ("settleDelayMs", DEFAULTS_SETTLE_DELAY_MS),
    ("minTicks", DEFAULTS_MIN_TICKS),
    ("failCooldownMs", DEFAULTS_FAIL_COOLDOWN_MS),
    ("pullLimit", DEFAULTS_PULL_LIMIT),
    ("headLimit", DEFAULTS_HEAD_LIMIT),
    ("gateAwaitMs", DEFAULTS_GATE_AWAIT_MS),
    ("settleFlushMs", DEFAULTS_SETTLE_FLUSH_MS),
];

/// Alias of [`defaults_jsval`] (JS `BUY_POINT_CHECK_DEFAULTS` value).
pub fn buy_point_check_defaults() -> JsVal {
    defaults_jsval()
}
pub const ARB_BOT_TAGS: [&str; 3] = ["arbitrager", "sandwich_bot", "wash_trader"];
pub const TICK_SELECT_COLUMNS: &str = "block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token";

/// Injected pullTicks seam (`opts.pullTicks(token, anchorMs)`).
pub trait PullTicks {
    /// `Err(message)` models a JS throw; returns `JsVal` (Null/Undefined/object).
    fn pull(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String>;
}

/// Injected waitIdle seam: returns true when resolved before timeout (immediate/false),
/// false for a hanging promise whose race falls back to the settle delay.
pub trait WaitIdle {
    fn wait_idle(&mut self, token: &str) -> bool;
}

/// Injected sleeper seam (virtual in fixtures).
pub trait Sleeper {
    fn sleep_ms(&mut self, ms: f64);
}

pub struct NoopSleeper;
impl Sleeper for NoopSleeper {
    fn sleep_ms(&mut self, _ms: f64) {}
}

/// Injected DB client seam (mirrors the three supabase queries used by this service).
pub trait DbClient: Send {
    fn query_arb_bot_page(&mut self, after: Option<&str>, limit: usize) -> Result<Vec<JsVal>, String>;
    fn query_participant_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String>;
    fn insert_buy_point_analysis(&mut self, row: &JsVal) -> Result<(), String>;
    /// `wss_price_ticks` tail query: eq token_address (+ optional lte block_time anchor_iso),
    /// order block_number desc, log_index desc, limit `limit`.
    fn query_ticks_tail(
        &mut self,
        _token: &str,
        _anchor_iso: Option<&str>,
        _limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        Err("query_ticks_tail_unavailable".to_string())
    }
    /// `wss_price_ticks` head query: eq token_address (+ optional lte block_time anchor_iso),
    /// order block_number asc, log_index asc, limit `limit`.
    fn query_ticks_head(
        &mut self,
        _token: &str,
        _anchor_iso: Option<&str>,
        _limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        Err("query_ticks_head_unavailable".to_string())
    }
    /// `wss_events` token_create lookup: select payload, eq token_address, eq kind='token_create',
    /// limit 1 -> payload object (or None when no row).
    fn query_token_create_event(&mut self, _token: &str) -> Result<Option<JsVal>, String> {
        Err("query_token_create_event_unavailable".to_string())
    }
}

/// Latency trace seam (`latency-trace.markActive(token, name, now)`); optional.
pub trait LatencyTracer {
    fn mark_active(&mut self, token: &str, name: &str, at_ms: f64);
}

/// One deferred BP analysis row write job (row payload already built at call time,
/// mirroring JS `_writeRow` executing synchronously up to the first `await`).
pub struct DeferredWriteJob {
    pub token: String,
    pub prompt_key: String,
    pub is_first: bool,
    pub has_raw: bool,
    pub row: JsVal,
}

/// Completion of one deferred row write.
pub enum DeferredWriteOutcome {
    Written {
        prompt_key: String,
        is_first: bool,
        has_raw: bool,
    },
    Failed {
        token: String,
        message: String,
    },
}

/// Asynchronous write offload seam for `evaluateFactorBp(..., {deferWriteRow:true})`
/// (LAT-11: live gate pass path must not block on DB insert).
///
/// Contract:
/// - `submit` MUST be non-blocking.
/// - `poll` returns completed outcomes once (removed from the writer's queue).
/// - `pending` = submitted jobs whose outcome has not been collected yet.
/// - `drain` MUST return all still-pending outcomes (already completed-but-unpolled
///   plus still-running/queued jobs; a real executor waits for in-flight jobs).
///   It MUST NOT double-execute jobs that already ran in the background.
/// The default [`ThreadedDeferredWriter`] starts a background worker thread on
/// first `submit`; M5 may inject another executor-backed implementation.
pub trait DeferredWriter {
    fn submit(&mut self, job: DeferredWriteJob);
    /// Non-blocking collection of completed write outcomes (each returned once).
    fn poll(&mut self) -> Vec<DeferredWriteOutcome>;
    /// Number of submitted jobs whose outcome has not yet been collected.
    fn pending(&self) -> usize;
    /// Blocking flush: wait for/execute all not-yet-collected jobs and return
    /// their outcomes in FIFO order (without re-executing completed jobs).
    fn drain(&mut self, insert: &mut dyn FnMut(&JsVal) -> Result<(), String>) -> Vec<DeferredWriteOutcome>;
}

#[derive(Default)]
pub struct QueuedDeferredWriter {
    jobs: VecDeque<DeferredWriteJob>,
}

impl QueuedDeferredWriter {
    pub fn pending_jobs(&self) -> usize {
        self.jobs.len()
    }
}

impl DeferredWriter for QueuedDeferredWriter {
    fn submit(&mut self, job: DeferredWriteJob) {
        self.jobs.push_back(job);
    }
    fn poll(&mut self) -> Vec<DeferredWriteOutcome> {
        Vec::new()
    }
    fn pending(&self) -> usize {
        self.jobs.len()
    }
    fn drain(
        &mut self,
        insert: &mut dyn FnMut(&JsVal) -> Result<(), String>,
    ) -> Vec<DeferredWriteOutcome> {
        let mut out = Vec::with_capacity(self.jobs.len());
        while let Some(job) = self.jobs.pop_front() {
            match insert(&job.row) {
                Ok(()) => out.push(DeferredWriteOutcome::Written {
                    prompt_key: job.prompt_key,
                    is_first: job.is_first,
                    has_raw: job.has_raw,
                }),
                Err(message) => out.push(DeferredWriteOutcome::Failed {
                    token: job.token,
                    message,
                }),
            }
        }
        out
    }
}

pub struct NoopDb;
impl DbClient for NoopDb {
    fn query_arb_bot_page(&mut self, _after: Option<&str>, _limit: usize) -> Result<Vec<JsVal>, String> {
        Err("no db client".to_string())
    }
    fn query_participant_profiles(&mut self, _batch: &[String]) -> Result<Vec<JsVal>, String> {
        Err("no db client".to_string())
    }
    fn insert_buy_point_analysis(&mut self, _row: &JsVal) -> Result<(), String> {
        Err("no db client".to_string())
    }
}

/// Optional FP judge seam for `evaluate_factor_pre_buy` prebuilt path
/// (FP judgment is owned by `factor-checks.md`).
pub trait FactorPreBuyJudge {
    fn judge(&mut self, snapshot: &JsVal, opts: &JsVal) -> Result<JsVal, String>;
}

pub struct ServiceDeps {
    pub db: Box<dyn DbClient>,
    pub clock: Box<dyn Clock>,
    pub logger: Box<dyn Logger>,
    pub arb_bot_wallets: Option<Vec<String>>,
    pub wait_idle: Option<Box<dyn WaitIdle>>,
    pub sleeper: Box<dyn Sleeper>,
    pub pull_ticks: Option<Box<dyn PullTicks>>,
    pub factor_mode: bool,
    pub prebuy_judge: Option<Box<dyn FactorPreBuyJudge>>,
    pub deferred_writer: Option<Box<dyn DeferredWriter>>,
    pub latency_tracer: Option<Box<dyn LatencyTracer>>,
}

impl Default for ServiceDeps {
    fn default() -> Self {
        Self {
            db: Box::new(NoopDb),
            clock: Box::new(richer_core::FixedClock::new(0.0)),
            logger: Box::new(crate::tpa_io::NoopLogger),
            arb_bot_wallets: None,
            wait_idle: None,
            sleeper: Box::new(NoopSleeper),
            pull_ticks: None,
            factor_mode: false,
            prebuy_judge: None,
            deferred_writer: None,
            latency_tracer: None,
        }
    }
}

pub type SharedDb = Arc<Mutex<Box<dyn DbClient>>>;

/// Lock the shared DB handle, recovering from poisoning without panicking.
pub(crate) fn lock_db(db: &SharedDb) -> MutexGuard<'_, Box<dyn DbClient>> {
    match db.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

enum WriteCommand {
    Job(DeferredWriteJob),
    Sync(Sender<()>),
    Stop,
}

/// Default deferred writer: lazily starts a real background worker thread that
/// executes DB inserts via the shared `DbClient`, reporting outcomes through a
/// channel. `poll` collects completed outcomes; `drain` syncs with the worker
/// (FIFO: all previously submitted jobs completed) and collects every outcome;
/// `Drop` stops and joins the worker.
pub struct ThreadedDeferredWriter {
    db: SharedDb,
    cmd_tx: Option<Sender<WriteCommand>>,
    res_rx: Option<Receiver<DeferredWriteOutcome>>,
    handle: Option<JoinHandle<()>>,
    outstanding: usize,
    local_outcomes: VecDeque<DeferredWriteOutcome>,
}

impl ThreadedDeferredWriter {
    pub fn new(db: SharedDb) -> Self {
        Self {
            db,
            cmd_tx: None,
            res_rx: None,
            handle: None,
            outstanding: 0,
            local_outcomes: VecDeque::new(),
        }
    }

    fn ensure_started(&mut self) {
        if self.handle.is_some() {
            return;
        }
        let worker_db = self.db.clone();
        let (cmd_tx, cmd_rx) = channel::<WriteCommand>();
        let (res_tx, res_rx) = channel::<DeferredWriteOutcome>();
        let join = std::thread::spawn(move || {
            while let Ok(cmd) = cmd_rx.recv() {
                match cmd {
                    WriteCommand::Job(job) => {
                        let res = {
                            let mut db = lock_db(&worker_db);
                            db.insert_buy_point_analysis(&job.row)
                        };
                        let outcome = match res {
                            Ok(()) => DeferredWriteOutcome::Written {
                                prompt_key: job.prompt_key,
                                is_first: job.is_first,
                                has_raw: job.has_raw,
                            },
                            Err(message) => DeferredWriteOutcome::Failed {
                                token: job.token,
                                message,
                            },
                        };
                        if res_tx.send(outcome).is_err() {
                            break;
                        }
                    }
                    WriteCommand::Sync(ack) => {
                        let _ = ack.send(());
                    }
                    WriteCommand::Stop => break,
                }
            }
        });
        self.cmd_tx = Some(cmd_tx);
        self.res_rx = Some(res_rx);
        self.handle = Some(join);
    }

    /// Explicit worker stop (idempotent): drains/stops FIFO then joins the thread.
    pub fn stop(&mut self) {
        if let Some(tx) = self.cmd_tx.take() {
            let _ = tx.send(WriteCommand::Stop);
        }
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        self.res_rx = None;
    }

    fn collect_ready(&mut self) -> Vec<DeferredWriteOutcome> {
        let mut out = Vec::new();
        while let Some(o) = self.local_outcomes.pop_front() {
            self.outstanding = self.outstanding.saturating_sub(1);
            out.push(o);
        }
        if let Some(rx) = &self.res_rx {
            loop {
                match rx.try_recv() {
                    Ok(o) => {
                        self.outstanding = self.outstanding.saturating_sub(1);
                        out.push(o);
                    }
                    Err(TryRecvError::Empty) | Err(TryRecvError::Disconnected) => break,
                }
            }
        }
        out
    }
}

impl DeferredWriter for ThreadedDeferredWriter {
    fn submit(&mut self, job: DeferredWriteJob) {
        self.ensure_started();
        self.outstanding += 1;
        let send_err = match &self.cmd_tx {
            Some(tx) => tx.send(WriteCommand::Job(job)).err(),
            None => None,
        };
        if let Some(err) = send_err {
            if let WriteCommand::Job(job) = err.0 {
                self.local_outcomes.push_back(DeferredWriteOutcome::Failed {
                    token: job.token,
                    message: "deferred writer worker unavailable".to_string(),
                });
            }
        }
    }
    fn poll(&mut self) -> Vec<DeferredWriteOutcome> {
        self.collect_ready()
    }
    fn pending(&self) -> usize {
        self.outstanding
    }
    fn drain(
        &mut self,
        _insert: &mut dyn FnMut(&JsVal) -> Result<(), String>,
    ) -> Vec<DeferredWriteOutcome> {
        if self.handle.is_none() {
            return self.collect_ready();
        }
        self.ensure_started();
        if self.outstanding > 0 {
            if let Some(tx) = &self.cmd_tx {
                let (ack_tx, ack_rx) = channel::<()>();
                if tx.send(WriteCommand::Sync(ack_tx)).is_ok() {
                    let _ = ack_rx.recv();
                }
            }
        }
        self.collect_ready()
    }
}

impl Drop for ThreadedDeferredWriter {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Debug, Clone, Default)]
pub struct BpStats {
    pub analyzed: u64,
    pub skipped_insufficient_ticks: u64,
    pub cooldown_skipped: u64,
    pub rows_written: u64,
    pub write_failed: u64,
    pub timeouts: u64,
    pub errors: u64,
    pub inflight_joined: u64,
    pub gate_noted: u64,
    pub gate_timeouts: u64,
    pub gate_assessed: u64,
    pub settle_idle_hits: u64,
    pub settle_idle_timeouts: u64,
    pub shadow_audits: u64,
    pub shadow_mismatches: u64,
    pub shadow_errors: u64,
    pub persist_skipped: u64,
    pub factor_answered: u64,
    pub factor_noted: u64,
    pub factor_assessed: u64,
    pub factor_blocked: u64,
    pub factor_insufficient: u64,
    pub factor_errors: u64,
    pub pp_aggregated: u64,
    pub pp_errors: u64,
    pub pp_skipped_disabled: u64,
    pub gate_layer_prepared: u64,
    pub insufficient_history: u64,
}

impl BpStats {
    pub fn to_jsval(&self) -> JsVal {
        let n = |x: u64| JsVal::Number(x as f64);
        JsVal::object_pairs([
            ("analyzed", n(self.analyzed)),
            ("skippedInsufficientTicks", n(self.skipped_insufficient_ticks)),
            ("cooldownSkipped", n(self.cooldown_skipped)),
            ("rowsWritten", n(self.rows_written)),
            ("writeFailed", n(self.write_failed)),
            ("timeouts", n(self.timeouts)),
            ("errors", n(self.errors)),
            ("inflightJoined", n(self.inflight_joined)),
            ("gateNoted", n(self.gate_noted)),
            ("gateTimeouts", n(self.gate_timeouts)),
            ("gateAssessed", n(self.gate_assessed)),
            ("settleIdleHits", n(self.settle_idle_hits)),
            ("settleIdleTimeouts", n(self.settle_idle_timeouts)),
            ("shadowAudits", n(self.shadow_audits)),
            ("shadowMismatches", n(self.shadow_mismatches)),
            ("shadowErrors", n(self.shadow_errors)),
            ("persistSkipped", n(self.persist_skipped)),
            ("factorAnswered", n(self.factor_answered)),
            ("factorNoted", n(self.factor_noted)),
            ("factorAssessed", n(self.factor_assessed)),
            ("factorBlocked", n(self.factor_blocked)),
            ("factorInsufficient", n(self.factor_insufficient)),
            ("factorErrors", n(self.factor_errors)),
            ("ppAggregated", n(self.pp_aggregated)),
            ("ppErrors", n(self.pp_errors)),
            ("ppSkippedDisabled", n(self.pp_skipped_disabled)),
            ("gateLayerPrepared", n(self.gate_layer_prepared)),
            ("insufficientHistory", n(self.insufficient_history)),
        ])
    }
}

pub fn defaults_jsval() -> JsVal {
    JsVal::object_pairs([
        ("timeoutMs", JsVal::Number(DEFAULTS_TIMEOUT_MS)),
        ("settleDelayMs", JsVal::Number(DEFAULTS_SETTLE_DELAY_MS)),
        ("minTicks", JsVal::Number(DEFAULTS_MIN_TICKS)),
        ("failCooldownMs", JsVal::Number(DEFAULTS_FAIL_COOLDOWN_MS)),
        ("pullLimit", JsVal::Number(DEFAULTS_PULL_LIMIT)),
        ("headLimit", JsVal::Number(DEFAULTS_HEAD_LIMIT)),
        ("gateAwaitMs", JsVal::Number(DEFAULTS_GATE_AWAIT_MS)),
        ("settleFlushMs", JsVal::Number(DEFAULTS_SETTLE_FLUSH_MS)),
    ])
}

fn num_cfg(v: &JsVal, dflt: f64, min: f64) -> f64 {
    match v {
        JsVal::Number(n) if n.is_finite() && *n >= min => *n,
        _ => dflt,
    }
}

fn truthy_or_null(v: JsVal) -> JsVal {
    if v.js_truthy() {
        v
    } else {
        JsVal::Null
    }
}

/// Hooks for `evaluate_factor_bp` test seams (eq. JS getter/mapper injection).
pub struct EvalBpHooks<'a> {
    /// Replaces `buildBuyPointObservation(res.answers, snapshot.buyDerived)`.
    /// Receives `(answers, snapshot)` and returns observation or throws.
    pub mapper: Option<&'a mut dyn FnMut(&JsVal, &JsVal) -> Result<JsVal, BpError>>,
    /// Models a throwing `prebuilt.meta` getter (outer catch → chain_error).
    pub prebuilt_meta_error: Option<&'a str>,
    /// Models a throwing `prebuilt.token` getter (JS quirk: escapes evaluateFactorBp).
    pub prebuilt_token_error: Option<&'a str>,
}

impl<'a> EvalBpHooks<'a> {
    pub fn none() -> Self {
        Self {
            mapper: None,
            prebuilt_meta_error: None,
            prebuilt_token_error: None,
        }
    }
}

/// Minimal prepare options (only `opts.anchorMs` is consumed by unified path).
#[derive(Debug, Clone)]
pub struct PrepareOpts {
    pub anchor_ms: JsVal,
}

impl PrepareOpts {
    pub fn from_jsval(opts: &JsVal) -> Self {
        Self {
            anchor_ms: prop(opts, "anchorMs"),
        }
    }
    pub fn empty() -> Self {
        Self {
            anchor_ms: JsVal::Undefined,
        }
    }
}

pub struct BuyPointCheckService {
    pub enabled_flag: bool,
    pub factor_enabled_flag: bool,
    pub factor_mode_flag: bool,
    pub pp_enabled: bool,
    pub audit_shadow: bool,
    pub persist: bool,
    pub timeout_ms: f64,
    pub settle_delay_ms: f64,
    pub min_ticks: f64,
    pub fail_cooldown_ms: f64,
    pub pull_limit: f64,
    pub head_limit: f64,
    pub gate_await_ms: f64,
    pub settle_flush_ms: f64,
    pub stats: BpStats,
    arb_bot_wallets: Option<Vec<String>>,
    arb_bot_loaded: bool,
    prompt_written: HashSet<String>,
    db: SharedDb,
    clock: Box<dyn Clock>,
    logger: Box<dyn Logger>,
    wait_idle: Option<Box<dyn WaitIdle>>,
    sleeper: Box<dyn Sleeper>,
    pull_ticks: Option<Box<dyn PullTicks>>,
    prebuy_judge: Option<Box<dyn FactorPreBuyJudge>>,
    deferred: Box<dyn DeferredWriter>,
    latency_tracer: Option<Box<dyn LatencyTracer>>,
    create_meta_cache: HashMap<String, JsVal>,
}

impl BuyPointCheckService {
    pub fn new(config: &JsVal, deps: ServiceDeps) -> Self {
        let cfg = if config.js_truthy() { config.clone() } else { JsVal::object() };
        let enabled = matches!(prop(&cfg, "enabled"), JsVal::Bool(true));
        let timeout_ms = num_cfg(&prop(&cfg, "timeoutMs"), DEFAULTS_TIMEOUT_MS, 1.0);
        let settle_delay_ms = num_cfg(&prop(&cfg, "settleDelayMs"), DEFAULTS_SETTLE_DELAY_MS, 0.0);
        let min_ticks = num_cfg(&prop(&cfg, "minTicks"), DEFAULTS_MIN_TICKS, 1.0);
        let fail_cooldown_ms = num_cfg(&prop(&cfg, "failCooldownMs"), DEFAULTS_FAIL_COOLDOWN_MS, 0.0);
        let pull_limit = num_cfg(&prop(&cfg, "pullLimit"), DEFAULTS_PULL_LIMIT, 10.0);
        let head_limit = num_cfg(&prop(&cfg, "headLimit"), DEFAULTS_HEAD_LIMIT, 10.0);
        let gate_raw = prop(&cfg, "gate");
        let gate_await_raw = if gate_raw.js_truthy() {
            prop(&gate_raw, "awaitMs")
        } else {
            JsVal::Undefined
        };
        let gate_await_ms = num_cfg(&gate_await_raw, DEFAULTS_GATE_AWAIT_MS, 1.0);
        let settle_flush_ms = num_cfg(&prop(&cfg, "settleFlushMs"), DEFAULTS_SETTLE_FLUSH_MS, 0.0);
        let factor_check = prop(&cfg, "factorCheck");
        let factor_enabled = factor_check.js_truthy()
            && matches!(prop(&factor_check, "enabled"), JsVal::Bool(true));
        let pp_cfg = prop(&cfg, "participantProfile");
        let pp_enabled = pp_cfg.js_truthy()
            && matches!(prop(&pp_cfg, "enabled"), JsVal::Bool(true));
        let mem_source = prop(&cfg, "memSource");
        let audit_shadow = if mem_source.js_truthy() {
            !matches!(prop(&mem_source, "auditShadow"), JsVal::Bool(false))
        } else {
            true
        };
        let persist = !matches!(prop(&cfg, "persist"), JsVal::Bool(false));
        let factor_mode = deps.factor_mode;
        let injected_arb = deps.arb_bot_wallets.map(|list| {
            let mut out: Vec<String> = Vec::new();
            for s in list {
                if !out.contains(&s) {
                    out.push(s);
                }
            }
            out
        });
        let db_arc: SharedDb = Arc::new(Mutex::new(deps.db));
        let deferred: Box<dyn DeferredWriter> = match deps.deferred_writer {
            Some(w) => w,
            None => Box::new(ThreadedDeferredWriter::new(db_arc.clone())),
        };
        let mut svc = Self {
            enabled_flag: enabled,
            factor_enabled_flag: factor_enabled,
            factor_mode_flag: factor_mode,
            pp_enabled,
            audit_shadow,
            persist,
            timeout_ms,
            settle_delay_ms,
            min_ticks,
            fail_cooldown_ms,
            pull_limit,
            head_limit,
            gate_await_ms,
            settle_flush_ms,
            stats: BpStats::default(),
            arb_bot_wallets: injected_arb,
            arb_bot_loaded: false,
            prompt_written: HashSet::new(),
            db: db_arc,
            clock: deps.clock,
            logger: deps.logger,
            wait_idle: deps.wait_idle,
            sleeper: deps.sleeper,
            pull_ticks: deps.pull_ticks,
            prebuy_judge: deps.prebuy_judge,
            deferred,
            latency_tracer: deps.latency_tracer,
            create_meta_cache: HashMap::new(),
        };
        if (svc.factor_enabled_flag || svc.enabled_flag) && svc.arb_bot_wallets.is_none() {
            let _ = svc.load_arb_bot_wallets();
        }
        svc
    }

    pub fn enabled(&self) -> bool {
        self.enabled_flag
    }
    pub fn factor_enabled(&self) -> bool {
        self.factor_enabled_flag
    }
    pub fn factor_mode(&self) -> bool {
        self.factor_mode_flag
    }

    pub fn version(&self) -> JsVal {
        if self.factor_mode_flag {
            JsVal::str(BUY_POINT_FACTOR_VERSION)
        } else {
            JsVal::Null
        }
    }

    pub fn config_probe_value(&self) -> JsVal {
        JsVal::object_pairs([
            ("enabled", JsVal::Bool(self.enabled_flag)),
            ("factorEnabled", JsVal::Bool(self.factor_enabled_flag)),
            ("factorMode", JsVal::Bool(self.factor_mode_flag)),
            ("_timeoutMs", JsVal::Number(self.timeout_ms)),
            ("_settleDelayMs", JsVal::Number(self.settle_delay_ms)),
            ("_minTicks", JsVal::Number(self.min_ticks)),
            ("_failCooldownMs", JsVal::Number(self.fail_cooldown_ms)),
            ("_pullLimit", JsVal::Number(self.pull_limit)),
            ("_headLimit", JsVal::Number(self.head_limit)),
            ("_gateAwaitMs", JsVal::Number(self.gate_await_ms)),
            ("_settleFlushMs", JsVal::Number(self.settle_flush_ms)),
            ("_factorEnabled", JsVal::Bool(self.factor_enabled_flag)),
            ("_ppEnabled", JsVal::Bool(self.pp_enabled)),
            ("_auditShadow", JsVal::Bool(self.audit_shadow)),
            ("_persist", JsVal::Bool(self.persist)),
            ("_factorMode", JsVal::Bool(self.factor_mode_flag)),
        ])
    }

    fn now(&mut self) -> f64 {
        self.clock.now_ms()
    }

    fn log(&mut self, level: &str, msg: &str) {
        self.logger.log(level, msg);
    }

    pub fn set_pull_ticks(&mut self, p: Option<Box<dyn PullTicks>>) {
        self.pull_ticks = p;
    }

    fn mark_active(&mut self, token: &str, name: &str) {
        let at = self.clock.now_ms();
        if let Some(tr) = self.latency_tracer.as_mut() {
            tr.mark_active(token, name, at);
        }
    }

    pub fn pending_deferred_writes(&self) -> usize {
        self.deferred.pending()
    }

    /// Collect completed deferred writes (non-blocking) and apply their stats/log effects.
    pub fn poll_deferred_writes(&mut self) -> usize {
        let outcomes = self.deferred.poll();
        let n = outcomes.len();
        for o in outcomes {
            self.apply_write_outcome(o);
        }
        n
    }

    /// Flush all pending deferred writes: first collect already-completed outcomes
    /// via `poll`, then block on `drain` for still-pending/in-flight jobs, then
    /// poll once more. Every outcome is applied (stats/logs) exactly once.
    pub fn flush_deferred_writes(&mut self) -> usize {
        let mut total = 0usize;
        let polled = self.deferred.poll();
        total += polled.len();
        for o in polled {
            self.apply_write_outcome(o);
        }
        let outcomes = {
            let Self { db, deferred, .. } = self;
            deferred.drain(&mut |row| lock_db(db).insert_buy_point_analysis(row))
        };
        total += outcomes.len();
        for o in outcomes {
            self.apply_write_outcome(o);
        }
        let polled2 = self.deferred.poll();
        total += polled2.len();
        for o in polled2 {
            self.apply_write_outcome(o);
        }
        total
    }

    /// Stop/shutdown hook: flushes pending deferred writes (same as Drop).
    pub fn shutdown(&mut self) {
        self.flush_deferred_writes();
    }

    fn apply_write_outcome(&mut self, outcome: DeferredWriteOutcome) {
        match outcome {
            DeferredWriteOutcome::Written {
                prompt_key,
                is_first,
                has_raw,
            } => {
                if has_raw && is_first {
                    self.prompt_written.insert(prompt_key);
                }
                self.stats.rows_written += 1;
            }
            DeferredWriteOutcome::Failed { token, message } => {
                self.stats.write_failed += 1;
                self.log(
                    "error",
                    &format!("落库失败（行丢，loud 留痕） | {} {}", token, message),
                );
            }
        }
    }

    fn settle_wait(&mut self, token: &str) {
        if self.settle_delay_ms <= 0.0 {
            return;
        }
        match self.wait_idle.as_mut() {
            Some(w) => {
                let resolved = w.wait_idle(token);
                if !resolved {
                    self.sleeper.sleep_ms(self.settle_delay_ms);
                }
            }
            None => {
                self.sleeper.sleep_ms(self.settle_delay_ms);
            }
        }
    }

    fn watermark_of(rows: &JsVal) -> JsVal {
        let list = match rows {
            JsVal::Array(items) => items.as_ref().clone(),
            _ => Vec::new(),
        };
        let Some(last) = list.last() else {
            return JsVal::Null;
        };
        let block = prop(last, "block_number");
        if block.is_nullish() {
            return JsVal::Null;
        }
        let log_raw = prop(last, "log_index");
        let log = if log_raw.is_nullish() { JsVal::Null } else { log_raw };
        let log_or_zero = if log.is_nullish() {
            JsVal::Number(0.0)
        } else {
            log.clone()
        };
        let key = format!(
            "{}:{}",
            js_template_value(&block),
            js_template_value(&log_or_zero)
        );
        JsVal::object_pairs([
            ("block", block),
            ("log", log),
            ("key", JsVal::String(key)),
        ])
    }

    fn latest_quote_token(rows: &JsVal) -> JsVal {
        let list = match rows {
            JsVal::Array(items) => items.as_ref().clone(),
            _ => Vec::new(),
        };
        for r in list.iter().rev() {
            let q = prop(r, "quote_token");
            if q.js_truthy() {
                return q;
            }
        }
        JsVal::Null
    }

    fn normalize_meta(
        token: &str,
        token_meta: &JsVal,
        pull: &JsVal,
        create_meta: Option<&JsVal>,
    ) -> Result<JsVal, String> {
        let created_ms_raw = prop(token_meta, "createdAtMs");
        let created_at = if created_ms_raw.js_truthy() {
            let ms = date_ms_of(&created_ms_raw);
            JsVal::String(to_iso_string(ms)?)
        } else {
            truthy_or_null(prop(token_meta, "createdAt"))
        };
        let creator = {
            let a = prop(token_meta, "creatorAddress");
            if a.js_truthy() {
                a
            } else if let Some(cm) = create_meta {
                truthy_or_null(prop(cm, "creator"))
            } else {
                JsVal::Null
            }
        };
        let create_tx = match create_meta {
            Some(cm) => truthy_or_null(prop(cm, "txHash")),
            None => JsVal::Null,
        };
        Ok(JsVal::object_pairs([
            ("address", JsVal::String(token.to_string())),
            ("symbol", truthy_or_null(prop(token_meta, "symbol"))),
            ("name", truthy_or_null(prop(token_meta, "name"))),
            ("platform", truthy_or_null(prop(token_meta, "platform"))),
            ("quoteToken", truthy_or_null(prop(pull, "quoteToken"))),
            ("createdAt", created_at),
            (
                "totalSupply",
                nullish_coalesce(&prop(token_meta, "totalSupply"), JsVal::Null),
            ),
            ("creatorAddress", creator),
            ("createTxHash", create_tx),
        ]))
    }

    /// `_loadArbBotWallets()` (instance-cached; injected set short-circuits).
    pub fn load_arb_bot_wallets(&mut self) -> Result<Vec<String>, String> {
        if let Some(set) = &self.arb_bot_wallets {
            return Ok(set.clone());
        }
        if self.arb_bot_loaded {
            return Ok(Vec::new());
        }
        let mut set: Vec<String> = Vec::new();
        let mut after: Option<String> = None;
        let mut failed: Option<String> = None;
        loop {
            let page_res = {
                let mut db = lock_db(&self.db);
                db.query_arb_bot_page(after.as_deref(), 1000)
            };
            match page_res {
                Ok(page) => {
                    if page.is_empty() {
                        break;
                    }
                    for r in page.iter() {
                        let tags = prop(r, "tags");
                        let matched = match &tags {
                            JsVal::Array(items) => items.iter().any(|t| {
                                matches!(t, JsVal::String(s) if ARB_BOT_TAGS.contains(&s.as_str()))
                            }),
                            _ => false,
                        };
                        if matched {
                            let a = prop(r, "address");
                            let addr = if a.js_truthy() { a.js_to_string() } else { String::new() };
                            let lower = js_lowercase(&addr);
                            if !set.contains(&lower) {
                                set.push(lower);
                            }
                        }
                    }
                    let last = page.last().map(|r| prop(r, "address")).unwrap_or(JsVal::Undefined);
                    after = if last.js_truthy() {
                        Some(last.js_to_string())
                    } else {
                        None
                    };
                    if page.len() < 1000 {
                        break;
                    }
                }
                Err(msg) => {
                    failed = Some(msg);
                    break;
                }
            }
        }
        if let Some(msg) = failed {
            self.log(
                "warn",
                &format!("arbBot 钱包集加载失败（fail-open 空集=臂钝化） | {}", msg),
            );
        } else {
            self.log(
                "info",
                &format!(
                    "arbBot 钱包集预加载完成：{} 址（FP30 臂原料，静态快照重启生效）",
                    set.len()
                ),
            );
        }
        self.arb_bot_wallets = Some(set.clone());
        self.arb_bot_loaded = true;
        Ok(set)
    }

    fn arb_bot_wallets_jsval(&mut self) -> JsVal {
        let list = self.load_arb_bot_wallets().unwrap_or_default();
        JsVal::object_pairs([(
            "injected",
            JsVal::array(list.into_iter().map(JsVal::String).collect()),
        )])
    }

    /// `prepareGateLayer(tokenAddress, tokenMeta, context, opts)` (unified gate layer).
    pub fn prepare_gate_layer(
        &mut self,
        token_address: &JsVal,
        token_meta: &JsVal,
        _context: &JsVal,
        opts: &PrepareOpts,
    ) -> JsVal {
        let token = js_lowercase(&token_address_or_empty(token_address));
        if token.is_empty() {
            return JsVal::object_pairs([
                ("ok", JsVal::Bool(false)),
                ("status", JsVal::str("error")),
                ("reason", JsVal::str("invalid_token")),
            ]);
        }
        self.stats.gate_layer_prepared += 1;
        self.mark_active(&token, "settleStartAt");
        let result = (|| -> Result<JsVal, String> {
            self.settle_wait(&token);
            self.mark_active(&token, "settleDoneAt");
            let pull_ticks = match self.pull_ticks.as_mut() {
                None => {
                    self.stats.insufficient_history += 1;
                    return Ok(JsVal::object_pairs([
                        ("ok", JsVal::Bool(false)),
                        ("status", JsVal::str("insufficient_history")),
                        ("reason", JsVal::str("pullTicks_absent")),
                        ("anchorTickCount", JsVal::Number(0.0)),
                    ]));
                }
                Some(p) => p,
            };
            let anchor_ms: Option<f64> = match &opts.anchor_ms {
                JsVal::Number(n) if n.is_finite() && *n > 0.0 => Some(*n),
                _ => None,
            };
            let mem = match pull_ticks.pull(&token, anchor_ms) {
                Ok(v) => v,
                Err(msg) => return Err(msg),
            };
            let rows = if mem.js_truthy() {
                prop(&mem, "rows")
            } else {
                JsVal::Undefined
            };
            let row_list = match &rows {
                JsVal::Array(items) if !items.is_empty() => items.as_ref().clone(),
                _ => {
                    self.stats.insufficient_history += 1;
                    return Ok(JsVal::object_pairs([
                        ("ok", JsVal::Bool(false)),
                        ("status", JsVal::str("insufficient_history")),
                        ("reason", JsVal::str("ring_miss")),
                        ("anchorTickCount", JsVal::Number(0.0)),
                    ]));
                }
            };
            let rows_val = JsVal::array(row_list.clone());
            let mem_partial = matches!(prop(&mem, "partial"), JsVal::Bool(true));
            if mem_partial {
                self.stats.insufficient_history += 1;
                let anchor_raw = prop(&mem, "anchorTickCount");
                let anchor_tc = if anchor_raw.is_nullish() {
                    JsVal::Number(row_list.len() as f64)
                } else {
                    anchor_raw
                };
                return Ok(JsVal::object_pairs([
                    ("ok", JsVal::Bool(false)),
                    ("status", JsVal::str("insufficient_history")),
                    ("reason", JsVal::str("ring_partial")),
                    ("anchorTickCount", anchor_tc),
                ]));
            }
            let mem_capped = prop(&mem, "capped");
            let pull = JsVal::object_pairs([
                ("rows", rows_val.clone()),
                ("anchorTickCount", prop(&mem, "anchorTickCount")),
                ("capped", JsVal::Bool(mem_capped.js_truthy())),
                ("partial", JsVal::Bool(false)),
                ("fromMem", JsVal::Bool(true)),
                ("watermark", Self::watermark_of(&rows_val)),
                ("quoteToken", Self::latest_quote_token(&rows_val)),
            ]);
            let anchor_tc = prop(&pull, "anchorTickCount");
            let below = js_lt(&anchor_tc, &JsVal::Number(self.min_ticks));
            if below {
                self.stats.skipped_insufficient_ticks += 1;
                return Ok(JsVal::object_pairs([
                    ("ok", JsVal::Bool(false)),
                    ("status", JsVal::str("insufficient_ticks")),
                    ("anchorTickCount", anchor_tc),
                ]));
            }
            let meta = Self::normalize_meta(&token, token_meta, &pull, None)?;
            let arb = self.arb_bot_wallets_jsval();
            let snap_opts = JsVal::object_pairs([
                ("capped", prop(&pull, "capped")),
                ("anchorTickCount", prop(&pull, "anchorTickCount")),
                ("arbBotWallets", arb),
            ]);
            let snapshot = build_buy_point_snapshot_checked(&rows_val, &meta, &snap_opts)
                .map_err(|e| e.message)?;
            self.mark_active(&token, "prepareDoneAt");
            Ok(JsVal::object_pairs([
                ("ok", JsVal::Bool(true)),
                ("token", JsVal::String(token.clone())),
                ("snapshot", snapshot),
                ("pull", pull),
                ("meta", meta),
            ]))
        })();
        match result {
            Ok(v) => v,
            Err(msg) => {
                self.stats.errors += 1;
                self.log(
                    "warn",
                    &format!("门层取数异常 | {} {}", token, msg),
                );
                JsVal::object_pairs([
                    ("ok", JsVal::Bool(false)),
                    ("status", JsVal::str("error")),
                    ("reason", JsVal::String(msg)),
                ])
            }
        }
    }

    /// Build the `buy_point_analyses` row + prompt-key bookkeeping (the synchronous
    /// part of JS `_writeRow` before `await client.from(...).insert`).
    fn prepare_write_job(
        &self,
        token: &JsVal,
        meta: &JsVal,
        pull: &JsVal,
        mapped: &JsVal,
        raw: Option<&JsVal>,
        context: &JsVal,
        snapshot: &JsVal,
        participant_profile: &JsVal,
    ) -> Result<DeferredWriteJob, String> {
        let token_s = js_template_value(token);
        let version = self.version();
        let prompt_key = format!("{}\u{0}{}", token_s, js_template_value(&version));
        let is_first = !self.prompt_written.contains(&prompt_key);
        let has_raw = match raw {
            Some(r) if r.js_truthy() => true,
            _ => false,
        };
        let rows = prop(pull, "rows");
        let mut buy_bnb = JsVal::Number(0.0);
        let mut sell_bnb = JsVal::Number(0.0);
        match &rows {
            JsVal::Array(items) => {
                for r in items.iter() {
                    if r.is_nullish() {
                        let word = if matches!(r, JsVal::Undefined) {
                            "undefined"
                        } else {
                            "null"
                        };
                        return Err(format!(
                            "Cannot read properties of {} (reading 'trade_type')",
                            word
                        ));
                    }
                    let b = js_or_zero(&prop(r, "bnb_amount"));
                    if matches!(prop(r, "trade_type"), JsVal::String(s) if s == "buy") {
                        buy_bnb = js_add(&buy_bnb, &b);
                    } else {
                        sell_bnb = js_add(&sell_bnb, &b);
                    }
                }
            }
            JsVal::String(_) => {
                // JS string is iterable; each char has no bnb_amount -> 0 contribution.
            }
            JsVal::Object(entries)
                if entries.len() == 1
                    && (entries[0].0 == "$jsSet" || entries[0].0 == "$jsMap") => {}
            _ => return Err("pull.rows is not iterable".to_string()),
        }
        let buy_r = js_to_fixed_expr(&buy_bnb, 4, "buyBnb").map_err(|e| e.message)?;
        let sell_r = js_to_fixed_expr(&sell_bnb, 4, "sellBnb").map_err(|e| e.message)?;
        let b = if snapshot.js_truthy() {
            let bd = prop(snapshot, "buyDerived");
            if bd.js_truthy() { bd } else { JsVal::object() }
        } else {
            JsVal::object()
        };
        let bp_field = |k: &str| nullish_coalesce(&prop(&b, k), JsVal::Null);
        let digest = JsVal::object_pairs([
            ("tickCount", prop(pull, "anchorTickCount")),
            ("capped", prop(pull, "capped")),
            ("watermark", prop(pull, "watermark")),
            (
                "quoteToken",
                truthy_or_null(prop(pull, "quoteToken")),
            ),
            ("buyBnb", JsVal::Number(buy_r)),
            ("sellBnb", JsVal::Number(sell_r)),
            (
                "assessment",
                nullish_coalesce(&prop(mapped, "assessment"), JsVal::Null),
            ),
            (
                "qualities",
                nullish_coalesce(&prop(mapped, "qualities"), JsVal::Null),
            ),
            (
                "dimensions",
                nullish_coalesce(&prop(mapped, "dimensions"), JsVal::Null),
            ),
            (
                "anchors",
                nullish_coalesce(&prop(mapped, "anchors"), JsVal::Null),
            ),
            (
                "bp",
                JsVal::object_pairs([
                    ("tokenAgeSec", bp_field("tokenAgeSec")),
                    ("spanSec", bp_field("spanSec")),
                    ("currentVsAthPct", bp_field("currentVsAthPct")),
                    ("chg5Pct", bp_field("chg5Pct")),
                    ("chg10Pct", bp_field("chg10Pct")),
                    ("chg30Pct", bp_field("chg30Pct")),
                    ("swingHighCount", bp_field("swingHighCount")),
                    ("swingLowCount", bp_field("swingLowCount")),
                    ("swingLastDir", bp_field("swingLastDir")),
                    ("secSinceSwingHigh", bp_field("secSinceSwingHigh")),
                    ("currentVsSwingHighPct", bp_field("currentVsSwingHighPct")),
                    ("currentVsSwingLowPct", bp_field("currentVsSwingLowPct")),
                    ("swingMaxAmplPct", bp_field("swingMaxAmplPct")),
                    ("mcapBnb", bp_field("mcapBnb")),
                    ("mcapPeakBnb", bp_field("mcapPeakBnb")),
                    ("mcapFromPeakPct", bp_field("mcapFromPeakPct")),
                    ("holdersNow", bp_field("holdersNow")),
                    ("holdersDelta60", bp_field("holdersDelta60")),
                ]),
            ),
            ("participantProfile", participant_profile.clone()),
        ]);
        let assessment_bucket = {
            let a = prop(mapped, "assessment");
            if a.js_truthy() {
                prop(&a, "bucket")
            } else {
                JsVal::Null
            }
        };
        let verdict_raw = prop(mapped, "verdict");
        let verdict = if verdict_raw.is_nullish() {
            JsVal::str("assessed")
        } else {
            verdict_raw
        };
        let answers_raw = match raw {
            Some(r) if r.js_truthy() => JsVal::object_pairs([
                ("answers", prop(r, "answers")),
                ("model", truthy_or_null(prop(r, "model"))),
                ("usage", truthy_or_null(prop(r, "usage"))),
            ]),
            _ => JsVal::Null,
        };
        let jev_prompt = match raw {
            Some(r) if r.js_truthy() && is_first => prop(r, "state"),
            _ => JsVal::Null,
        };
        let row = JsVal::object_pairs([
            ("token_address", token.clone()),
            ("platform", truthy_or_null(prop(meta, "platform"))),
            ("question_version", version),
            ("verdict", verdict),
            ("assessment", assessment_bucket),
            (
                "dimensions",
                nullish_coalesce(&prop(mapped, "dimensions"), JsVal::Null),
            ),
            ("answers_raw", answers_raw),
            ("jev_prompt", jev_prompt),
            ("snapshot_digest", digest),
            ("anchor_tick_count", prop(pull, "anchorTickCount")),
            (
                "fail_reason",
                truthy_or_null(prop(mapped, "failReason")),
            ),
            ("signal_id", truthy_or_null(prop(context, "signalId"))),
            (
                "source_experiment_id",
                truthy_or_null(prop(context, "experimentId")),
            ),
        ]);
        Ok(DeferredWriteJob {
            token: token_s,
            prompt_key,
            is_first,
            has_raw,
            row,
        })
    }

    fn write_row(
        &mut self,
        token: &JsVal,
        meta: &JsVal,
        pull: &JsVal,
        mapped: &JsVal,
        raw: Option<&JsVal>,
        context: &JsVal,
        snapshot: &JsVal,
        participant_profile: &JsVal,
    ) {
        if !self.persist {
            self.stats.persist_skipped += 1;
            return;
        }
        let token_s = js_template_value(token);
        let job = match self.prepare_write_job(
            token,
            meta,
            pull,
            mapped,
            raw,
            context,
            snapshot,
            participant_profile,
        ) {
            Ok(j) => j,
            Err(msg) => {
                self.apply_write_outcome(DeferredWriteOutcome::Failed {
                    token: token_s,
                    message: msg,
                });
                return;
            }
        };
        let insert_res = {
            let mut db = lock_db(&self.db);
            db.insert_buy_point_analysis(&job.row)
        };
        let outcome = match insert_res {
            Ok(()) => DeferredWriteOutcome::Written {
                prompt_key: job.prompt_key,
                is_first: job.is_first,
                has_raw: job.has_raw,
            },
            Err(msg) => DeferredWriteOutcome::Failed {
                token: job.token,
                message: msg,
            },
        };
        self.apply_write_outcome(outcome);
    }

    pub fn evaluate_factor_bp(
        &mut self,
        prebuilt: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, BpError> {
        let mut hooks = EvalBpHooks::none();
        self.evaluate_factor_bp_hooked(prebuilt, context, opts, &mut hooks)
    }

    /// `evaluateFactorBp(prebuilt, context, opts)` (unified gate layer) with test hooks.
    pub fn evaluate_factor_bp_hooked(
        &mut self,
        prebuilt: &JsVal,
        context: &JsVal,
        opts: &JsVal,
        hooks: &mut EvalBpHooks,
    ) -> Result<JsVal, BpError> {
        // destructure (throws on meta/token getter seams or null prebuilt)
        let destructure: Result<(JsVal, JsVal, JsVal, JsVal), BpError> = (|| {
            if let Some(msg) = hooks.prebuilt_token_error {
                return Err(BpError::error(msg));
            }
            if prebuilt.is_nullish() {
                let word = if matches!(prebuilt, JsVal::Undefined) {
                    "undefined"
                } else {
                    "null"
                };
                return Err(BpError::type_error(format!(
                    "Cannot destructure property 'token' of 'prebuilt' as it is {}.",
                    word
                )));
            }
            let token = prop(prebuilt, "token");
            if let Some(msg) = hooks.prebuilt_meta_error {
                return Err(BpError::error(msg));
            }
            let meta = prop(prebuilt, "meta");
            let pull = prop(prebuilt, "pull");
            let snapshot = prop(prebuilt, "snapshot");
            Ok((token, meta, pull, snapshot))
        })();
        let (token, meta, pull, snapshot) = match destructure {
            Ok(v) => v,
            Err(err) => {
                self.stats.errors += 1;
                let token_for_log = if prebuilt.js_truthy() {
                    if let Some(msg) = hooks.prebuilt_token_error {
                        return Err(BpError::error(msg));
                    }
                    prop(prebuilt, "token")
                } else {
                    prebuilt.clone()
                };
                let err_text = format!("{}: {}", err.name, err.message);
                self.log(
                    "error",
                    &format!(
                        "BP 统一门层判定异常（已吞，调用方拒） | {} {}",
                        js_template_value(&token_for_log),
                        err_text
                    ),
                );
                return Ok(JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::str("chain_error")),
                ]));
            }
        };

        let body = self.evaluate_factor_bp_body(
            &token, &meta, &pull, &snapshot, context, opts, hooks,
        );
        match body {
            Ok(v) => Ok(v),
            Err(err) => {
                self.stats.errors += 1;
                let token_for_log = prop(prebuilt, "token");
                let err_text = format!("{}: {}", err.name, err.message);
                self.log(
                    "error",
                    &format!(
                        "BP 统一门层判定异常（已吞，调用方拒） | {} {}",
                        js_template_value(&token_for_log),
                        err_text
                    ),
                );
                Ok(JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::str("chain_error")),
                ]))
            }
        }
    }

    fn evaluate_factor_bp_body(
        &mut self,
        token: &JsVal,
        meta: &JsVal,
        pull: &JsVal,
        snapshot: &JsVal,
        context: &JsVal,
        opts: &JsVal,
        hooks: &mut EvalBpHooks,
    ) -> Result<JsVal, BpError> {
        if matches!(prop(opts, "stuffingOnly"), JsVal::Bool(true)) {
            let bd_raw = read_buy_derived(snapshot)?;
            let bd = if bd_raw.js_truthy() {
                bd_raw
            } else {
                JsVal::object()
            };
            let eq_raw = prop(&bd, "exactEqualBlockMaxWallets");
            let eq_w = match eq_raw {
                JsVal::Number(n) => Some(n),
                _ => None,
            };
            let hit = match eq_w {
                Some(n) => n >= 8.0,
                None => false,
            };
            self.stats.analyzed += 1;
            let eq_disp = match eq_w {
                Some(n) => jsnum::number_to_string(n),
                None => "-".to_string(),
            };
            self.log(
                "info",
                &format!(
                    "BP 塞单门-only（包策略） | eqWallets={} → {} | {}",
                    eq_disp,
                    if hit { "拒" } else { "放行" },
                    js_template_value(token)
                ),
            );
            let mut entries: Vec<(String, JsVal)> = vec![
                ("status".to_string(), JsVal::str("assessed")),
                (
                    "assessment".to_string(),
                    JsVal::object_pairs([
                        (
                            "bucket",
                            JsVal::str(if hit { "poor" } else { "neutral" }),
                        ),
                        ("prob", JsVal::Null),
                        (
                            "rule",
                            JsVal::str(if hit { "stuffing_gate" } else { "policy_stuffing_only" }),
                        ),
                    ]),
                ),
                ("dimensions".to_string(), JsVal::Null),
                ("anchors".to_string(), JsVal::Null),
                ("model".to_string(), JsVal::Null),
                ("usage".to_string(), JsVal::Null),
                ("policy".to_string(), JsVal::str("stuffingOnly")),
            ];
            if let Some(n) = eq_w {
                entries.push(("stuffingEqWallets".to_string(), JsVal::Number(n)));
            }
            return Ok(JsVal::object_from(entries));
        }
        let res = answer_buy_point_questions(snapshot);
        self.stats.factor_answered += 1;
        let obs_res: Result<JsVal, BpError> = (|| {
            let answers = prop(&res, "answers");
            if let Some(m) = hooks.mapper.as_mut() {
                return m(&answers, snapshot);
            }
            let bd_raw = read_buy_derived(snapshot)?;
            let anchors_opt = if bd_raw.is_nullish() {
                None
            } else {
                Some(&bd_raw)
            };
            build_buy_point_observation(&answers, anchors_opt, false)
        })();
        let obs = match obs_res {
            Ok(o) => o,
            Err(err) => {
                self.stats.errors += 1;
                self.log(
                    "error",
                    &format!(
                        "BP 因子代观测组装异常（调用方拒） | {} {}",
                        js_template_value(token),
                        err.message
                    ),
                );
                return Ok(JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::str("mapper_error")),
                ]));
            }
        };
        if matches!(prop(opts, "writeRow"), JsVal::Bool(true)) && self.persist {
            let raw = JsVal::object_pairs([
                ("answers", prop(&res, "answers")),
                ("model", prop(&res, "model")),
                ("usage", prop(&res, "usage")),
                ("state", JsVal::Null),
            ]);
            if matches!(prop(opts, "deferWriteRow"), JsVal::Bool(true)) {
                // LAT-11: async write offload — evaluate returns immediately with
                // rowsWritten=0; completion is applied via poll/flush/Drop.
                match self.prepare_write_job(
                    token,
                    meta,
                    pull,
                    &obs,
                    Some(&raw),
                    context,
                    snapshot,
                    &JsVal::Null,
                ) {
                    Ok(job) => self.deferred.submit(job),
                    Err(msg) => {
                        let token_s = js_template_value(token);
                        self.apply_write_outcome(DeferredWriteOutcome::Failed {
                            token: token_s,
                            message: msg,
                        });
                    }
                }
            } else {
                self.write_row(token, meta, pull, &obs, Some(&raw), context, snapshot, &JsVal::Null);
            }
        }
        self.stats.analyzed += 1;
        Ok(JsVal::object_pairs([
            ("status", JsVal::str("assessed")),
            ("assessment", prop(&obs, "assessment")),
            ("dimensions", prop(&obs, "dimensions")),
            ("anchors", prop(&obs, "anchors")),
            ("model", truthy_or_null(prop(&res, "model"))),
            ("usage", truthy_or_null(prop(&res, "usage"))),
        ]))
    }

    fn load_create_meta(&mut self, token: &str) -> JsVal {
        if let Some(v) = self.create_meta_cache.get(token) {
            return v.clone();
        }
        let mut out = JsVal::object();
        let create_res = {
            let mut db = lock_db(&self.db);
            db.query_token_create_event(token)
        };
        if let Ok(Some(p)) = create_res {
            if p.js_truthy() {
                let creator = prop(&p, "creator");
                let c = if creator.js_truthy() { creator } else { JsVal::Null };
                let th1 = prop(&p, "txHash");
                let th2 = prop(&p, "tx_hash");
                let tx = if th1.js_truthy() {
                    th1
                } else if th2.js_truthy() {
                    th2
                } else {
                    JsVal::Null
                };
                out = JsVal::object_pairs([("creator", c), ("txHash", tx)]);
            }
        }
        self.create_meta_cache.insert(token.to_string(), out.clone());
        out
    }

    fn pull_ticks_db(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        let anchor_iso: Option<String> = match anchor_ms {
            Some(ms) => Some(to_iso_string(ms)?),
            None => None,
        };
        let tail_rows = {
            let mut db = lock_db(&self.db);
            db.query_ticks_tail(token, anchor_iso.as_deref(), self.pull_limit)
        }
        .map_err(|m| format!("ticks 拉取失败: {}", m))?;
        if tail_rows.is_empty() {
            return Ok(JsVal::object_pairs([
                ("rows", JsVal::array(Vec::new())),
                ("anchorTickCount", JsVal::Number(0.0)),
                ("capped", JsVal::Bool(false)),
                ("watermark", JsVal::Null),
                ("quoteToken", JsVal::Null),
            ]));
        }
        if (tail_rows.len() as f64) < self.pull_limit {
            let mut rows = tail_rows;
            rows.reverse();
            let rows_val = JsVal::array(rows.clone());
            return Ok(JsVal::object_pairs([
                ("rows", rows_val.clone()),
                ("anchorTickCount", JsVal::Number(rows.len() as f64)),
                ("capped", JsVal::Bool(false)),
                ("watermark", Self::watermark_of(&rows_val)),
                ("quoteToken", Self::latest_quote_token(&rows_val)),
            ]));
        }
        let head_rows = {
            let mut db = lock_db(&self.db);
            db.query_ticks_head(token, anchor_iso.as_deref(), self.head_limit)
        }
        .map_err(|m| format!("ticks 首段拉取失败: {}", m))?;
        let mut seen: HashSet<String> = HashSet::new();
        for r in tail_rows.iter() {
            seen.insert(format!(
                "{}:{}",
                js_template_value(&prop(r, "block_number")),
                js_template_value(&prop(r, "log_index"))
            ));
        }
        let mut head_only: Vec<JsVal> = Vec::new();
        for r in head_rows.into_iter() {
            let key = format!(
                "{}:{}",
                js_template_value(&prop(&r, "block_number")),
                js_template_value(&prop(&r, "log_index"))
            );
            if !seen.contains(&key) {
                head_only.push(r);
            }
        }
        let mut tail_rev = tail_rows;
        tail_rev.reverse();
        let anchor_count = tail_rev.len() as f64;
        let mut rows = head_only;
        rows.extend(tail_rev);
        let rows_val = JsVal::array(rows);
        Ok(JsVal::object_pairs([
            ("rows", rows_val.clone()),
            ("anchorTickCount", JsVal::Number(anchor_count)),
            ("capped", JsVal::Bool(true)),
            ("watermark", Self::watermark_of(&rows_val)),
            ("quoteToken", Self::latest_quote_token(&rows_val)),
        ]))
    }

    fn pull_ticks_full(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        if self.pull_ticks.is_some() {
            let mem = {
                let p = self.pull_ticks.as_mut();
                match p {
                    Some(p) => p.pull(token, anchor_ms)?,
                    None => JsVal::Undefined,
                }
            };
            let rows = if mem.js_truthy() {
                prop(&mem, "rows")
            } else {
                JsVal::Undefined
            };
            let rows_ok = match &rows {
                JsVal::Array(items) => !items.is_empty(),
                _ => false,
            };
            if rows_ok {
                let mem_capped = prop(&mem, "capped");
                return Ok(JsVal::object_pairs([
                    ("rows", rows.clone()),
                    ("anchorTickCount", prop(&mem, "anchorTickCount")),
                    ("capped", JsVal::Bool(mem_capped.js_truthy())),
                    ("watermark", Self::watermark_of(&rows)),
                    ("quoteToken", Self::latest_quote_token(&rows)),
                    ("fromMem", JsVal::Bool(true)),
                ]));
            }
            let anchor_disp = match anchor_ms {
                Some(n) => num_str(n),
                None => "无".to_string(),
            };
            self.log(
                "info",
                &format!(
                    "mem拉数miss（600ms+DB 兜底）| {} anchor={}",
                    token, anchor_disp
                ),
            );
            self.sleeper.sleep_ms(self.settle_flush_ms);
        }
        self.pull_ticks_db(token, anchor_ms)
    }

    fn build_prebuy_judge_opts(opts: &JsVal) -> JsVal {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        if matches!(prop(opts, "armClass"), JsVal::String(ref s) if s == "cheat") {
            entries.push(("armClass".to_string(), JsVal::str("cheat")));
        }
        for key in ["armExempt", "armAllow", "armAdd"] {
            let v = prop(opts, key);
            if let JsVal::Array(a) = &v {
                if !a.is_empty() {
                    entries.push((key.to_string(), v));
                }
            }
        }
        if matches!(prop(opts, "pruneInactiveArms"), JsVal::Bool(true)) {
            entries.push(("pruneInactiveArms".to_string(), JsVal::Bool(true)));
        }
        let tf = prop(opts, "trendFactors");
        if tf.js_truthy() {
            entries.push(("trendFactors".to_string(), tf));
        }
        JsVal::object_from(entries)
    }

    /// `evaluateFactorPreBuy` (FP gate seam). Prebuilt path uses `opts.prebuilt.snapshot`;
    /// non-prebuilt path implements the full JS settle -> pullTicks (mem + DB fallback)
    /// -> minTicks -> loadCreateMeta -> normalizeMeta -> snapshot chain.
    /// A missing `prebuy_judge` is a wiring error (`Err`) — never a fail-open result.
    pub fn evaluate_factor_pre_buy(
        &mut self,
        token_address: &JsVal,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, BpError> {
        if !self.factor_enabled_flag {
            return Ok(JsVal::object_pairs([
                ("status", JsVal::str("disabled")),
                ("reason", JsVal::str("factor_check_disabled")),
            ]));
        }
        let token = js_lowercase(&token_address_or_empty(token_address));
        if token.is_empty() {
            return Ok(JsVal::object_pairs([
                ("status", JsVal::str("error")),
                ("reason", JsVal::str("invalid_token")),
            ]));
        }
        if self.prebuy_judge.is_none() {
            return Err(BpError::error("factor_prebuy_judge_unavailable"));
        }
        self.stats.factor_noted += 1;
        let res = (|| -> Result<JsVal, String> {
            let prebuilt_raw = prop(opts, "prebuilt");
            let prebuilt = if prebuilt_raw.js_truthy()
                && matches!(prop(&prebuilt_raw, "ok"), JsVal::Bool(true))
            {
                Some(prebuilt_raw)
            } else {
                None
            };
            let snapshot = if let Some(pb) = prebuilt {
                prop(&pb, "snapshot")
            } else {
                // settle (waitIdle race cap; when no pullTicks injected, + settleFlushMs)
                if self.settle_delay_ms > 0.0 {
                    let has_wait = self.wait_idle.is_some();
                    let resolved = match self.wait_idle.as_mut() {
                        Some(w) => w.wait_idle(&token),
                        None => true,
                    };
                    if has_wait {
                        if !resolved {
                            self.sleeper.sleep_ms(self.settle_delay_ms);
                        }
                        if self.pull_ticks.is_none() {
                            self.sleeper.sleep_ms(self.settle_flush_ms);
                        }
                    } else {
                        self.sleeper.sleep_ms(self.settle_delay_ms);
                    }
                }
                let anchor_ms: Option<f64> = match prop(opts, "anchorMs") {
                    JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
                    _ => None,
                };
                let pull = self.pull_ticks_full(&token, anchor_ms)?;
                let anchor_tc = prop(&pull, "anchorTickCount");
                if js_lt(&anchor_tc, &JsVal::Number(self.min_ticks)) {
                    self.stats.factor_insufficient += 1;
                    return Ok(JsVal::object_pairs([
                        ("status", JsVal::str("insufficient_ticks")),
                        ("anchorTickCount", anchor_tc),
                    ]));
                }
                let create_meta = self.load_create_meta(&token);
                let meta = Self::normalize_meta(&token, token_meta, &pull, Some(&create_meta))?;
                let rows_val = prop(&pull, "rows");
                let arb = self.arb_bot_wallets_jsval();
                let sid = prop(context, "signalId");
                let signal_info = if sid.js_truthy() {
                    JsVal::object_pairs([
                        ("signalId", sid),
                        ("createdAt", truthy_or_null(prop(context, "signalCreatedAt"))),
                        (
                            "firePriceBnb",
                            nullish_coalesce(&prop(context, "firePriceBnb"), JsVal::Null),
                        ),
                        ("strategyName", truthy_or_null(prop(context, "strategyName"))),
                    ])
                } else {
                    JsVal::Null
                };
                let snap_opts = JsVal::object_pairs([
                    ("capped", prop(&pull, "capped")),
                    ("anchorTickCount", prop(&pull, "anchorTickCount")),
                    ("signalInfo", signal_info),
                    ("arbBotWallets", arb),
                ]);
                build_buy_point_snapshot_checked(&rows_val, &meta, &snap_opts)
                    .map_err(|e| e.message)?
            };
            let judge_opts = Self::build_prebuy_judge_opts(opts);
            let verdict = match self.prebuy_judge.as_mut() {
                Some(j) => j.judge(&snapshot, &judge_opts)?,
                None => return Err("factor_prebuy_judge_unavailable".to_string()),
            };
            self.stats.factor_assessed += 1;
            if verdict.is_nullish() {
                let word = if matches!(verdict, JsVal::Undefined) {
                    "undefined"
                } else {
                    "null"
                };
                return Err(format!(
                    "Cannot read properties of {} (reading 'pass')",
                    word
                ));
            }
            let pass = prop(&verdict, "pass").js_truthy();
            if !pass {
                self.stats.factor_blocked += 1;
            }
            let mut entries: Vec<(String, JsVal)> = vec![("status".to_string(), JsVal::str("assessed"))];
            spread_js_obj(&mut entries, &verdict);
            Ok(JsVal::object_from(entries))
        })();
        match res {
            Ok(v) => Ok(v),
            Err(msg) => {
                self.stats.factor_errors += 1;
                self.log(
                    "warn",
                    &format!("因子门异常（fail-open 放行） | {} {}", token, msg),
                );
                Ok(JsVal::object_pairs([
                    ("status", JsVal::str("error")),
                    ("reason", JsVal::String(msg)),
                ]))
            }
        }
    }

    /// `_participantProfile(tickRows)` v2 observation helper (default off, zero DB if unused).
    pub fn participant_profile(&mut self, tick_rows: &JsVal) -> JsVal {
        use crate::buy_point::participant_profile::{
            aggregate_participant_profile, select_top_buyers, PARTICIPANT_PROFILE_VERSION,
        };
        let run = (|| -> Result<JsVal, String> {
            let top = select_top_buyers(tick_rows, &JsVal::object())?;
            if top.is_empty() {
                return Ok(JsVal::object_pairs([
                    ("version", JsVal::str(PARTICIPANT_PROFILE_VERSION)),
                    ("selected", JsVal::Number(0.0)),
                    ("profiled", JsVal::Number(0.0)),
                ]));
            }
            let mut profiles_entries: Vec<(String, JsVal)> = Vec::new();
            let now_ms = self.now();
            let mut i = 0usize;
            while i < top.len() {
                let end = (i + 50).min(top.len());
                let batch: Vec<String> = top[i..end].iter().map(|(w, _)| w.clone()).collect();
                let rows = {
                    let mut db = lock_db(&self.db);
                    db.query_participant_profiles(&batch)?
                };
                for r in rows.iter() {
                    let addr = prop(r, "address");
                    let key = js_lowercase(&address_string(&addr));
                    if let Some(pos) = profiles_entries.iter().position(|(k, _)| *k == key) {
                        profiles_entries[pos].1 = r.clone();
                    } else {
                        profiles_entries.push((key, r.clone()));
                    }
                }
                i += 50;
            }
            let map_val = JsVal::object_pairs([(
                "$jsMap",
                JsVal::array(
                    profiles_entries
                        .into_iter()
                        .map(|(k, v)| JsVal::array(vec![JsVal::String(k), v]))
                        .collect(),
                ),
            )]);
            let top_val = JsVal::array(
                top.iter()
                    .map(|(w, b)| {
                        JsVal::object_pairs([
                            ("wallet", JsVal::String(w.clone())),
                            ("bnb", JsVal::Number(*b)),
                        ])
                    })
                    .collect(),
            );
            let now_sec = floor(now_ms / 1000.0);
            let opts = JsVal::object_pairs([("nowSec", JsVal::Number(now_sec))]);
            let seg_value = aggregate_participant_profile(&top_val, &map_val, &opts)?;
            let seg = decode_fixture(&seg_value)?;
            self.stats.pp_aggregated += 1;
            Ok(seg)
        })();
        match run {
            Ok(v) => v,
            Err(msg) => {
                self.stats.pp_errors += 1;
                self.log(
                    "warn",
                    &format!("参与者画像聚合失败（fail-open 段级容错） | {}", msg),
                );
                JsVal::object_pairs([
                    ("version", JsVal::str("PP1")),
                    ("error", JsVal::String(msg)),
                ])
            }
        }
    }
}

impl Drop for BuyPointCheckService {
    fn drop(&mut self) {
        self.flush_deferred_writes();
    }
}

fn read_buy_derived(snapshot: &JsVal) -> Result<JsVal, BpError> {
    if snapshot.is_nullish() {
        let word = if matches!(snapshot, JsVal::Undefined) {
            "undefined"
        } else {
            "null"
        };
        return Err(BpError::type_error(format!(
            "Cannot read properties of {} (reading 'buyDerived')",
            word
        )));
    }
    Ok(prop(snapshot, "buyDerived"))
}

fn address_string(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        other => other.js_to_string(),
    }
}

fn token_address_or_empty(v: &JsVal) -> String {
    // JS: String(tokenAddress || '').toLowerCase()
    if v.js_truthy() {
        match v {
            JsVal::String(s) => s.clone(),
            other => other.js_to_string(),
        }
    } else {
        String::new()
    }
}

/// JS template-literal `${v}` (undefined → "undefined"; null → "null").
fn js_template_value(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Number(n) => jsnum::number_to_string(*n),
        other => other.js_to_string(),
    }
}
