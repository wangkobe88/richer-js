//! BacktestWriteBuffer (W1 pure logic + W2 executor with injectable Sink).
//!
//! Mirrors `src/trading-engine/backtest/BacktestWriteBuffer.js`: opts `Number()`
//! coercion, transient classifier, metadata accumulation/shallow merge, batch
//! limits 100/500, 4-phase flush order, bounded concurrent signal updates,
//! retry/downgrade ERROR semantics. Synchronous core (no tokio offline).

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use richer_core::jsnum;
use richer_core::Clock;

use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::runtime::Sleeper;
use crate::time_iso;

pub const BATCH_INSERT_LIMIT: usize = 500;
pub const STRATEGY_SIGNALS_INSERT_LIMIT: usize = 100;
pub const DEFAULT_DB_WRITE_MAX_ATTEMPTS: usize = 4;
pub const DEFAULT_DB_WRITE_RETRY_BASE_MS: f64 = 500.0;
pub const MAX_DB_WRITE_RETRY_DELAY_MS: f64 = 4000.0;
pub const DEFAULT_SIGNAL_UPDATE_CONCURRENCY: usize = 8;

pub fn batch_limit_for(table: &str) -> usize {
    if table == "strategy_signals" {
        STRATEGY_SIGNALS_INSERT_LIMIT
    } else {
        BATCH_INSERT_LIMIT
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DbError {
    pub message: String,
    pub code: Option<String>,
    pub status: f64,
}

impl DbError {
    pub fn message(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
            status: 0.0,
        }
    }
    pub fn with_code(message: impl Into<String>, code: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
            status: 0.0,
        }
    }
    pub fn with_status(message: impl Into<String>, status: f64) -> Self {
        Self {
            message: message.into(),
            code: None,
            status,
        }
    }
    pub fn full(message: impl Into<String>, code: Option<&str>, status: Option<f64>) -> Self {
        Self {
            message: message.into(),
            code: code.map(|s| s.to_string()),
            status: status.unwrap_or(0.0),
        }
    }
    pub fn code_str(&self) -> &str {
        match &self.code {
            Some(c) => c.as_str(),
            None => "",
        }
    }
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    // ASCII case-insensitive for patterns with ASCII; Chinese bytes unchanged.
    let h: String = haystack.to_lowercase();
    let n: String = needle.to_lowercase();
    h.contains(&n)
}

/// `isTransientDbError(err)` exact decision order (spec §3.5).
pub fn is_transient_db_error(err: Option<&DbError>) -> bool {
    let err = match err {
        Some(e) => e,
        None => return false,
    };
    let msg = if err.message.is_empty() {
        String::new()
    } else {
        err.message.clone()
    };
    let code = err.code_str();
    if code.starts_with("22") || code.starts_with("23") {
        return false;
    }
    if code.starts_with("PGRST") && !contains_ci(&msg, "timeout") {
        return false;
    }
    if code == "57014" {
        return true;
    }
    let st = err.status;
    if st == 408.0 || st == 425.0 || st == 429.0 || (st >= 500.0 && st < 600.0) {
        return true;
    }
    const PATTERNS: [&str; 16] = [
        "fetch failed",
        "ECONNRESET",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "EPIPE",
        "EAI_AGAIN",
        "ENOTFOUND",
        "socket hang up",
        "UND_ERR",
        "aborted",
        "network",
        "请求超时",
        "超过 72 秒",
        "timeout",
        "timed out",
        "",
    ];
    for p in PATTERNS.iter() {
        if p.is_empty() {
            continue;
        }
        if contains_ci(&msg, p) {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone, PartialEq)]
pub struct WriteBufferOptions {
    pub db_write_max_attempts: usize,
    pub db_write_retry_base_ms: f64,
    pub signal_update_concurrency: usize,
}

impl Default for WriteBufferOptions {
    fn default() -> Self {
        Self {
            db_write_max_attempts: DEFAULT_DB_WRITE_MAX_ATTEMPTS,
            db_write_retry_base_ms: DEFAULT_DB_WRITE_RETRY_BASE_MS,
            signal_update_concurrency: DEFAULT_SIGNAL_UPDATE_CONCURRENCY,
        }
    }
}

fn js_number_of(v: Option<&JsonValue>) -> f64 {
    match v {
        None => f64::NAN, // Number(undefined) = NaN
        Some(x) => x.js_to_number(),
    }
}

fn is_js_integer(x: f64) -> bool {
    x.is_finite() && x.fract() == 0.0
}

impl WriteBufferOptions {
    /// Resolve JS `Number(v)` coercion table (spec §3.1 B2).
    pub fn resolve(
        db_write_max_attempts: Option<&JsonValue>,
        db_write_retry_base_ms: Option<&JsonValue>,
        signal_update_concurrency: Option<&JsonValue>,
    ) -> Self {
        let max_a = js_number_of(db_write_max_attempts);
        let attempts = if is_js_integer(max_a) && max_a > 0.0 {
            max_a as usize
        } else {
            DEFAULT_DB_WRITE_MAX_ATTEMPTS
        };
        let retry_base = js_number_of(db_write_retry_base_ms);
        let base = if retry_base.is_finite() && retry_base >= 0.0 {
            retry_base
        } else {
            DEFAULT_DB_WRITE_RETRY_BASE_MS
        };
        let conc = js_number_of(signal_update_concurrency);
        let concurrency = if is_js_integer(conc) && conc > 0.0 {
            conc as usize
        } else {
            DEFAULT_SIGNAL_UPDATE_CONCURRENCY
        };
        Self {
            db_write_max_attempts: attempts,
            db_write_retry_base_ms: base,
            signal_update_concurrency: concurrency,
        }
    }
}

// ── Sink traits ──

pub trait WriteSink: Send + Sync {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError>;
    fn update_signal(&self, signal_id: &JsonValue, update_data: &JsonValue) -> Result<(), DbError>;
    fn update_token_status(
        &self,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
        status: &JsonValue,
        updated_at: &str,
    ) -> Result<(), DbError>;
    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError>;
    /// One attempt for a batch of independent signal UPDATEs, in input order.
    /// Returns exactly one result per input item (same len/order). The default
    /// issues `update_signal` per item; production overrides it to send the
    /// whole batch through one HTTP connection batch (per-item errors stay
    /// isolated). Retries/logging remain owned by the write buffer.
    fn update_signals_batch(
        &self,
        ids: &[&JsonValue],
        updates: &[&JsonValue],
    ) -> Vec<Result<(), DbError>> {
        ids.iter()
            .zip(updates.iter())
            .map(|(id, data)| self.update_signal(id, data))
            .collect()
    }
}

/// PostgREST-like client seam for the Supabase sink adapter (no real DB).
pub trait PostgrestClient: Send + Sync {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError>;
    fn update_signal_eq_id(&self, table: &str, data: &JsonValue, id: &JsonValue) -> Result<(), DbError>;
    fn update_token_status_eq(
        &self,
        table: &str,
        data: &JsonValue,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
    ) -> Result<(), DbError>;
    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError>;
}

pub struct SupabaseWriteSink<'a, C: PostgrestClient> {
    pub client: &'a C,
}

impl<'a, C: PostgrestClient> WriteSink for SupabaseWriteSink<'a, C> {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError> {
        self.client.insert(table, rows)
    }
    fn update_signal(&self, signal_id: &JsonValue, update_data: &JsonValue) -> Result<(), DbError> {
        self.client
            .update_signal_eq_id("strategy_signals", update_data, signal_id)
    }
    fn update_token_status(
        &self,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
        status: &JsonValue,
        updated_at: &str,
    ) -> Result<(), DbError> {
        let data = JsonValue::Object(vec![
            ("status".into(), status.clone()),
            ("updated_at".into(), JsonValue::String(updated_at.to_string())),
        ]);
        self.client
            .update_token_status_eq("experiment_tokens", &data, experiment_id, token_address)
    }
    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError> {
        self.client.upsert(table, rows, on_conflict)
    }
}

// ── JSON object helpers ──

fn obj_get<'a>(v: &'a JsonValue, key: &str) -> Option<&'a JsonValue> {
    v.get(key)
}

fn obj_set(v: &mut JsonValue, key: &str, value: JsonValue) {
    if let JsonValue::Object(entries) = v {
        if let Some(slot) = entries.iter_mut().find(|(k, _)| k == key) {
            slot.1 = value;
        } else {
            entries.push((key.to_string(), value));
        }
    }
}

/// JS object spread `{...base, ...over}`: base keys first, over overrides in
/// place or appends, preserving key order.
fn obj_spread(base: &JsonValue, over: &JsonValue) -> JsonValue {
    let mut out: Vec<(String, JsonValue)> = match base {
        JsonValue::Object(e) => e.clone(),
        _ => Vec::new(),
    };
    if let JsonValue::Object(e) = over {
        for (k, v) in e {
            if let Some(slot) = out.iter_mut().find(|(ek, _)| ek == k) {
                slot.1 = v.clone();
            } else {
                out.push((k.clone(), v.clone()));
            }
        }
    }
    JsonValue::Object(out)
}

/// `obj_spread` on already-extracted object entry slices (base keys in order,
/// over entries override in place / append). Mirrors `obj_spread` for plain
/// objects without cloning the source values first.
fn obj_spread_entries(
    base: &[(String, JsonValue)],
    over: Option<&[(String, JsonValue)]>,
) -> JsonValue {
    let mut out: Vec<(String, JsonValue)> = base.to_vec();
    if let Some(over) = over {
        for (k, v) in over {
            if let Some(slot) = out.iter_mut().find(|(ek, _)| ek == k) {
                slot.1 = v.clone();
            } else {
                out.push((k.clone(), v.clone()));
            }
        }
    }
    JsonValue::Object(out)
}

/// `{...existing, ...update, metadata: merged}` without deep-cloning the
/// existing/update metadata values that the override immediately discards.
/// Key order mirrors `obj_spread` followed by `obj_set(.., "metadata", ..)`.
fn obj_spread_with_metadata(existing: &JsonValue, update: &JsonValue, merged_md: JsonValue) -> JsonValue {
    let mut out: Vec<(String, JsonValue)> = Vec::new();
    let mut md: Option<JsonValue> = Some(merged_md);
    if let JsonValue::Object(e) = existing {
        for (k, v) in e {
            if k == "metadata" {
                out.push((k.clone(), md.take().unwrap_or(JsonValue::Null)));
            } else {
                out.push((k.clone(), v.clone()));
            }
        }
    }
    if let JsonValue::Object(e) = update {
        for (k, v) in e {
            if k == "metadata" {
                if let Some(m) = md.take() {
                    out.push((k.clone(), m));
                }
            } else if let Some(slot) = out.iter_mut().find(|(ek, _)| ek == k) {
                slot.1 = v.clone();
            } else {
                out.push((k.clone(), v.clone()));
            }
        }
    }
    if let Some(m) = md.take() {
        out.push(("metadata".to_string(), m));
    }
    JsonValue::Object(out)
}

fn js_template_value(v: Option<&JsonValue>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => x.js_to_string(),
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

// ── Queue structures ──

#[derive(Debug, Clone, PartialEq)]
pub struct SignalUpdate {
    pub signal_id: JsonValue,
    pub update_data: JsonValue,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TokenStatusUpdate {
    pub experiment_id: JsonValue,
    pub token_address: JsonValue,
    pub status: JsonValue,
}

#[derive(Debug, Default)]
struct Inner {
    pending_signal_inserts: Vec<JsonValue>,
    pending_trade_inserts: Vec<JsonValue>,
    pending_snapshot_inserts: Vec<JsonValue>,
    pending_signal_updates: Vec<SignalUpdate>,
    pending_token_inserts: Vec<JsonValue>,
    pending_token_status_updates: Vec<TokenStatusUpdate>,
    signal_meta_acc: Vec<(MetaKey, JsonValue)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum MetaKey {
    Null,
    Bool(bool),
    Number(u64),
    String(String),
    Other(u64),
}

impl MetaKey {
    fn from_value(v: &JsonValue, next_other: &mut u64) -> MetaKey {
        match v {
            JsonValue::Null => MetaKey::Null,
            JsonValue::Bool(b) => MetaKey::Bool(*b),
            JsonValue::Number(x) => {
                let n = if *x == 0.0 {
                    0.0
                } else if x.is_nan() {
                    f64::NAN
                } else {
                    *x
                };
                MetaKey::Number(n.to_bits())
            }
            JsonValue::String(s) => MetaKey::String(s.clone()),
            _ => {
                let id = *next_other;
                *next_other += 1;
                MetaKey::Other(id)
            }
        }
    }
}

impl Inner {
    fn acc_get(&self, key: &MetaKey) -> Option<&JsonValue> {
        self.signal_meta_acc
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }
    fn acc_set(&mut self, key: MetaKey, val: JsonValue) {
        if let Some(slot) = self.signal_meta_acc.iter_mut().find(|(k, _)| *k == key) {
            slot.1 = val;
        } else {
            self.signal_meta_acc.push((key, val));
        }
    }
    fn pending_count(&self) -> usize {
        self.pending_signal_inserts.len()
            + self.pending_trade_inserts.len()
            + self.pending_snapshot_inserts.len()
            + self.pending_signal_updates.len()
            + self.pending_token_inserts.len()
            + self.pending_token_status_updates.len()
    }
}

#[derive(Debug, Default, Clone)]
pub struct PendingBatch {
    pub signal_inserts: Vec<JsonValue>,
    pub trade_inserts: Vec<JsonValue>,
    pub snapshot_inserts: Vec<JsonValue>,
    pub signal_updates: Vec<SignalUpdate>,
    pub token_inserts: Vec<JsonValue>,
    pub token_status_updates: Vec<TokenStatusUpdate>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WriteBufferStats {
    pub signals_inserted: usize,
    pub trades_inserted: usize,
    pub snapshots_inserted: usize,
    pub signals_updated: usize,
    pub analyses_upserted: usize,
    pub tokens_inserted: usize,
    pub token_status_updated: usize,
    pub duration_ms: f64,
    pub errors: Vec<JsonValue>,
}

impl WriteBufferStats {
    pub fn to_json(&self) -> JsonValue {
        JsonValue::Object(vec![
            ("signalsInserted".into(), JsonValue::Number(self.signals_inserted as f64)),
            ("tradesInserted".into(), JsonValue::Number(self.trades_inserted as f64)),
            ("snapshotsInserted".into(), JsonValue::Number(self.snapshots_inserted as f64)),
            ("signalsUpdated".into(), JsonValue::Number(self.signals_updated as f64)),
            ("analysesUpserted".into(), JsonValue::Number(self.analyses_upserted as f64)),
            ("tokensInserted".into(), JsonValue::Number(self.tokens_inserted as f64)),
            ("tokenStatusUpdated".into(), JsonValue::Number(self.token_status_updated as f64)),
            ("durationMs".into(), JsonValue::Number(self.duration_ms)),
            ("errors".into(), JsonValue::Array(self.errors.clone())),
        ])
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DbCallResult {
    pub ok: bool,
    pub error: Option<DbError>,
    pub attempts: usize,
}

/// Single write call + transient backoff retry (spec §3.5); never throws.
/// Public so fixture parity / adapter layers can exercise the exact classifier/retry contract.
#[allow(clippy::too_many_arguments)]
pub fn db_call_with_retry<F: Fn() -> Result<(), DbError>>(
    logger: Option<&dyn Logger>,
    sleeper: &dyn Sleeper,
    opts: &WriteBufferOptions,
    experiment_id: &str,
    op: &str,
    table: &str,
    f: F,
) -> DbCallResult {
    let _ = std::marker::PhantomData::<()>;
    let mut last_error: Option<DbError> = None;
    for attempt in 1..=opts.db_write_max_attempts {
        match f() {
            Ok(()) => {
                return DbCallResult {
                    ok: true,
                    error: None,
                    attempts: attempt,
                }
            }
            Err(e) => {
                last_error = Some(e);
            }
        }
        let transient = is_transient_db_error(last_error.as_ref());
        if !transient || attempt >= opts.db_write_max_attempts {
            return DbCallResult {
                ok: false,
                error: last_error,
                attempts: attempt,
            };
        }
        if let Some(l) = logger {
            let msg = format!(
                "{} {} 瞬断重试 {}/{}: {}",
                op,
                table,
                attempt,
                opts.db_write_max_attempts,
                last_error
                    .as_ref()
                    .map(|e| e.message.clone())
                    .unwrap_or_default()
            );
            l.log(LogLevel::Warn, Some(experiment_id), "BacktestWriteBuffer", &msg);
        }
        let delay = f64::min(
            MAX_DB_WRITE_RETRY_DELAY_MS,
            opts.db_write_retry_base_ms * 2f64.powi((attempt - 1) as i32),
        );
        if delay > 0.0 {
            sleeper.sleep_ms(jsnum::round(delay) as u64);
        }
    }
    DbCallResult {
        ok: false,
        error: last_error,
        attempts: opts.db_write_max_attempts,
    }
}

/// Finish one signal UPDATE after its (batched) first attempt: retry transient
/// errors individually with the exact `db_call_with_retry` WARN/sleep schedule
/// and log the same final ERROR text on failure. Returns true when updated.
fn finish_signal_update<S: WriteSink>(
    sink: &S,
    logger: Option<&dyn Logger>,
    sleeper: &dyn Sleeper,
    opts: &WriteBufferOptions,
    experiment_id: &str,
    u: &SignalUpdate,
    first: Result<(), DbError>,
) -> bool {
    let mut error = match first {
        Ok(()) => return true,
        Err(e) => e,
    };
    let mut attempts = 1usize;
    loop {
        if !is_transient_db_error(Some(&error)) || attempts >= opts.db_write_max_attempts {
            break;
        }
        if let Some(l) = logger {
            let msg = format!(
                "更新信号 strategy_signals 瞬断重试 {}/{}: {}",
                attempts, opts.db_write_max_attempts, error.message
            );
            l.log(LogLevel::Warn, Some(experiment_id), "BacktestWriteBuffer", &msg);
        }
        let delay = f64::min(
            MAX_DB_WRITE_RETRY_DELAY_MS,
            opts.db_write_retry_base_ms * 2f64.powi((attempts - 1) as i32),
        );
        if delay > 0.0 {
            sleeper.sleep_ms(jsnum::round(delay) as u64);
        }
        attempts += 1;
        match sink.update_signal(&u.signal_id, &u.update_data) {
            Ok(()) => return true,
            Err(e) => error = e,
        }
    }
    if let Some(l) = logger {
        let attempt_note = if attempts > 1 {
            format!("（已尝试{}次）", attempts)
        } else {
            String::new()
        };
        let msg = format!(
            "更新信号失败: {}, signalId={}{}",
            error.message,
            js_template_value(Some(&u.signal_id)),
            attempt_note
        );
        l.log(LogLevel::Error, Some(experiment_id), "BacktestWriteBuffer", &msg);
    }
    false
}

// ── Buffer ──

enum SinkRef<'a, S: WriteSink> {
    Borrowed(&'a S),
    Owned(Arc<S>),
}

impl<'a, S: WriteSink> SinkRef<'a, S> {
    fn get(&self) -> &S {
        match self {
            SinkRef::Borrowed(s) => s,
            SinkRef::Owned(s) => s,
        }
    }
}

enum LoggerRef<'a> {
    None,
    Borrowed(&'a dyn Logger),
    Owned(Arc<dyn Logger + Send + Sync>),
}

impl<'a> LoggerRef<'a> {
    fn get(&self) -> Option<&dyn Logger> {
        match self {
            LoggerRef::None => None,
            LoggerRef::Borrowed(l) => Some(*l),
            LoggerRef::Owned(l) => Some(&**l),
        }
    }
}

enum ClockRef<'a> {
    Borrowed(&'a (dyn Clock + Sync)),
    Owned(Arc<dyn Clock + Send + Sync>),
}

impl<'a> ClockRef<'a> {
    fn get(&self) -> &(dyn Clock + Sync) {
        match self {
            ClockRef::Borrowed(c) => *c,
            ClockRef::Owned(c) => &**c,
        }
    }
}

enum SleeperRef<'a> {
    Borrowed(&'a dyn Sleeper),
    Owned(Arc<dyn Sleeper + Send + Sync>),
}

impl<'a> SleeperRef<'a> {
    fn get(&self) -> &(dyn Sleeper + Sync) {
        match self {
            SleeperRef::Borrowed(s) => *s,
            SleeperRef::Owned(s) => &**s,
        }
    }
}

pub struct BacktestWriteBuffer<'a, S: WriteSink> {
    sink: SinkRef<'a, S>,
    logger: LoggerRef<'a>,
    clock: ClockRef<'a>,
    obs_clock: Option<Arc<dyn Clock + Send + Sync>>,
    sleeper: SleeperRef<'a>,
    opts: WriteBufferOptions,
    inner: Mutex<Inner>,
    /// Serializes concurrent flush calls (JS `_flushChain` queue semantics).
    flush_gate: Mutex<bool>,
    flush_cv: Condvar,
}

/// Releases the flush gate and notifies waiters on drop (including unwinds).
struct FlushGateGuard<'a> {
    flush_gate: &'a Mutex<bool>,
    flush_cv: &'a Condvar,
}

impl Drop for FlushGateGuard<'_> {
    fn drop(&mut self) {
        let mut gate = self
            .flush_gate
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *gate = false;
        self.flush_cv.notify_all();
    }
}

impl<'a, S: WriteSink> BacktestWriteBuffer<'a, S> {
    pub fn new(
        sink: &'a S,
        logger: Option<&'a dyn Logger>,
        clock: &'a (dyn Clock + Sync),
        sleeper: &'a dyn Sleeper,
        opts: WriteBufferOptions,
    ) -> Self {
        Self {
            sink: SinkRef::Borrowed(sink),
            logger: match logger {
                Some(l) => LoggerRef::Borrowed(l),
                None => LoggerRef::None,
            },
            clock: ClockRef::Borrowed(clock),
            obs_clock: None,
            sleeper: SleeperRef::Borrowed(sleeper),
            opts,
            inner: Mutex::new(Inner::default()),
            flush_gate: Mutex::new(false),
            flush_cv: Condvar::new(),
        }
    }

    /// Owned-dependency constructor (no self-referential borrows; used by
    /// ReplaySink adapters that own the sink/clock/logger/sleeper).
    pub fn new_owned(
        sink: Arc<S>,
        logger: Option<Arc<dyn Logger + Send + Sync>>,
        clock: Arc<dyn Clock + Send + Sync>,
        sleeper: Arc<dyn Sleeper + Send + Sync>,
        opts: WriteBufferOptions,
    ) -> BacktestWriteBuffer<'static, S> {
        BacktestWriteBuffer {
            sink: SinkRef::Owned(sink),
            logger: match logger {
                Some(l) => LoggerRef::Owned(l),
                None => LoggerRef::None,
            },
            clock: ClockRef::Owned(clock),
            obs_clock: None,
            sleeper: SleeperRef::Owned(sleeper),
            opts,
            inner: Mutex::new(Inner::default()),
            flush_gate: Mutex::new(false),
            flush_cv: Condvar::new(),
        }
    }

    /// Owned-dependency constructor with a separate observation clock for
    /// flush duration (`t0`/`durationMs` -> ObservationOnly; TokenStatusUpdatedAt
    /// reserved exclusively for token status updated_at).
    pub fn new_owned_with_obs_clock(
        sink: Arc<S>,
        logger: Option<Arc<dyn Logger + Send + Sync>>,
        clock: Arc<dyn Clock + Send + Sync>,
        obs_clock: Arc<dyn Clock + Send + Sync>,
        sleeper: Arc<dyn Sleeper + Send + Sync>,
        opts: WriteBufferOptions,
    ) -> BacktestWriteBuffer<'static, S> {
        let mut b = BacktestWriteBuffer::new_owned(sink, logger, clock, sleeper, opts);
        b.obs_clock = Some(obs_clock);
        b
    }

    fn observation_now_ms(&self) -> f64 {
        match &self.obs_clock {
            Some(c) => c.now_ms(),
            None => self.clock().now_ms(),
        }
    }

    fn sink(&self) -> &S {
        self.sink.get()
    }

    fn logger(&self) -> Option<&dyn Logger> {
        self.logger.get()
    }

    fn clock(&self) -> &(dyn Clock + Sync) {
        self.clock.get()
    }

    fn sleeper(&self) -> &(dyn Sleeper + Sync) {
        self.sleeper.get()
    }

    pub fn opts(&self) -> &WriteBufferOptions {
        &self.opts
    }

    pub fn is_flushing(&self) -> bool {
        *self.flush_gate.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn pending_count(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_count()
    }

    pub fn add_signal_insert(&self, db_data: JsonValue) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // Seed accumulator: `{...dbData.metadata, ...prev}` (update keys win if any).
        if let Some(id) = obj_get(&db_data, "id").filter(|v| v.truthy()) {
            if let Some(md) = obj_get(&db_data, "metadata").filter(|m| m.truthy()) {
                let mut next_other = 0u64;
                // Use a fresh key allocation namespace for objects; ids are primitives in practice.
                let key = MetaKey::from_value(id, &mut next_other);
                let merged = match inner.acc_get(&key) {
                    Some(prev) => obj_spread(md, prev),
                    None => md.clone(),
                };
                inner.acc_set(key, merged);
            }
        }
        inner.pending_signal_inserts.push(db_data);
    }

    pub fn add_trade_insert(&self, db_data: JsonValue) {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_trade_inserts
            .push(db_data);
    }

    pub fn add_snapshot_insert(&self, snapshot_data: JsonValue) {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_snapshot_inserts
            .push(snapshot_data);
    }

    pub fn add_token_insert(&self, db_data: JsonValue) {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_token_inserts
            .push(db_data);
    }

    pub fn add_token_status_update(&self, entry: TokenStatusUpdate) {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_token_status_updates
            .push(entry);
    }

    pub fn add_signal_update(&self, signal_id: JsonValue, update_data: JsonValue) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut update = update_data;
        if obj_get(&update, "metadata").map(|m| m.truthy()).unwrap_or(false) {
            // 1) merge into pending insert row metadata (in place) when found
            let mut merged_for_update: Option<JsonValue> = None;
            if let Some(insert_row) = inner.pending_signal_inserts.iter_mut().find(|r| {
                obj_get(r, "id")
                    .map(|id| crate::tick_cache::codec::js_strict_equal(id, &signal_id))
                    .unwrap_or(false)
            }) {
                let merged_pair = {
                    let insert_md = obj_get(insert_row, "metadata").filter(|m| m.truthy());
                    let update_md = obj_get(&update, "metadata").filter(|m| m.truthy());
                    match (insert_md, update_md) {
                        (Some(a), Some(b)) => Some(obj_spread(a, b)),
                        _ => None,
                    }
                };
                if let Some(merged) = merged_pair {
                    obj_set(insert_row, "metadata", merged.clone());
                    merged_for_update = Some(merged);
                }
            }
            if let Some(merged) = merged_for_update {
                obj_set(&mut update, "metadata", merged);
            }
            // 2) accumulator merge (cross-batch initial keys retention)
            let mut next_other = 0u64;
            let key = MetaKey::from_value(&signal_id, &mut next_other);
            let acc_pos = inner
                .signal_meta_acc
                .iter()
                .position(|(k, _)| *k == key);
            let acc_entries: &[(String, JsonValue)] = match acc_pos {
                Some(i) => match &inner.signal_meta_acc[i].1 {
                    JsonValue::Object(e) => e.as_slice(),
                    _ => &[],
                },
                None => &[],
            };
            let current_over: Option<&[(String, JsonValue)]> =
                match obj_get(&update, "metadata").filter(|m| m.truthy()) {
                    Some(JsonValue::Object(e)) => Some(e.as_slice()),
                    _ => None,
                };
            if acc_entries.is_empty() {
                // `{...{}, ...current_over}` == current_over itself. When update
                // metadata is already an object, keep it in place and store the
                // same object as the accumulator (one copy instead of two).
                match current_over {
                    Some(entries) => {
                        inner.acc_set(key, JsonValue::Object(entries.to_vec()));
                    }
                    None => {
                        let empty = JsonValue::Object(Vec::new());
                        inner.acc_set(key, empty.clone());
                        obj_set(&mut update, "metadata", empty);
                    }
                }
            } else {
                let merged_acc = obj_spread_entries(acc_entries, current_over);
                inner.acc_set(key, merged_acc.clone());
                obj_set(&mut update, "metadata", merged_acc);
            }
        }
        // Merge with existing pending update for same signalId
        let existing_idx = inner.pending_signal_updates.iter().position(|u| {
            crate::tick_cache::codec::js_strict_equal(&u.signal_id, &signal_id)
        });
        if let Some(idx) = existing_idx {
            let merged = {
                let existing_ref = &inner.pending_signal_updates[idx].update_data;
                let ex_md = obj_get(existing_ref, "metadata").filter(|m| m.truthy());
                let up_md = obj_get(&update, "metadata").filter(|m| m.truthy());
                match (ex_md, up_md) {
                    (Some(a), Some(b)) => {
                        let merged_md = obj_spread(a, b);
                        obj_spread_with_metadata(existing_ref, &update, merged_md)
                    }
                    _ => obj_spread(existing_ref, &update),
                }
            };
            inner.pending_signal_updates[idx].update_data = merged;
        } else {
            inner
                .pending_signal_updates
                .push(SignalUpdate { signal_id, update_data: update });
        }
    }

    /// Swap-then-write primitive: detach all pending arrays synchronously.
    pub fn take_batch(&self) -> PendingBatch {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        PendingBatch {
            signal_inserts: std::mem::take(&mut inner.pending_signal_inserts),
            trade_inserts: std::mem::take(&mut inner.pending_trade_inserts),
            snapshot_inserts: std::mem::take(&mut inner.pending_snapshot_inserts),
            signal_updates: std::mem::take(&mut inner.pending_signal_updates),
            token_inserts: std::mem::take(&mut inner.pending_token_inserts),
            token_status_updates: std::mem::take(&mut inner.pending_token_status_updates),
        }
    }

    /// Debug/parity snapshot of pending queues, metadata accumulator and flush gate
    /// (mirrors JS `snapInternals` in fixture harness).
    pub fn snapshot_json(&self) -> JsonValue {
        let flushing = *self.flush_gate.lock().unwrap_or_else(|e| e.into_inner());
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let key_json = |k: &MetaKey| -> JsonValue {
            match k {
                MetaKey::Null => JsonValue::Null,
                MetaKey::Bool(b) => JsonValue::Bool(*b),
                MetaKey::Number(bits) => JsonValue::Number(f64::from_bits(*bits)),
                MetaKey::String(s) => JsonValue::String(s.clone()),
                MetaKey::Other(_) => JsonValue::Null,
            }
        };
        let meta_acc = JsonValue::Array(
            inner
                .signal_meta_acc
                .iter()
                .map(|(k, v)| JsonValue::Array(vec![key_json(k), v.clone()]))
                .collect(),
        );
        let pending_updates = JsonValue::Array(
            inner
                .pending_signal_updates
                .iter()
                .map(|u| {
                    JsonValue::Object(vec![
                        ("signalId".into(), u.signal_id.clone()),
                        ("updateData".into(), u.update_data.clone()),
                    ])
                })
                .collect(),
        );
        JsonValue::Object(vec![
            ("pendingCount".into(), JsonValue::Number(inner.pending_count() as f64)),
            (
                "pending".into(),
                JsonValue::Object(vec![
                    ("signals".into(), JsonValue::Number(inner.pending_signal_inserts.len() as f64)),
                    ("trades".into(), JsonValue::Number(inner.pending_trade_inserts.len() as f64)),
                    ("snapshots".into(), JsonValue::Number(inner.pending_snapshot_inserts.len() as f64)),
                    ("updates".into(), JsonValue::Number(inner.pending_signal_updates.len() as f64)),
                    ("tokens".into(), JsonValue::Number(inner.pending_token_inserts.len() as f64)),
                    ("tokenStatus".into(), JsonValue::Number(inner.pending_token_status_updates.len() as f64)),
                ]),
            ),
            ("metaAcc".into(), meta_acc),
            (
                "pendingSignalInserts".into(),
                JsonValue::Array(inner.pending_signal_inserts.clone()),
            ),
            ("pendingSignalUpdates".into(), pending_updates),
            ("flushChainActive".into(), JsonValue::Bool(flushing)),
        ])
    }

    pub fn flush(&self, experiment_id: &str) -> WriteBufferStats {
        // Serialize concurrent flushes: wait while a prior flush is in flight
        // (before swapping pending arrays, matching JS `while (_flushChain) await`).
        {
            let mut gate = self.flush_gate.lock().unwrap_or_else(|e| e.into_inner());
            while *gate {
                gate = self
                    .flush_cv
                    .wait(gate)
                    .unwrap_or_else(|e| e.into_inner());
            }
            *gate = true;
        }
        // RAII guard: releases the gate and wakes waiters on every exit path,
        // including an unwind inside `do_flush` (QA N7: a panic must not leave
        // the gate permanently closed and deadlock later flushes).
        let _gate_guard = FlushGateGuard {
            flush_gate: &self.flush_gate,
            flush_cv: &self.flush_cv,
        };
        let batch = self.take_batch();
        self.do_flush(&batch, experiment_id)
    }

    pub fn flush_batch(&self, batch: &PendingBatch, experiment_id: &str) -> WriteBufferStats {
        self.do_flush(batch, experiment_id)
    }

    fn log(&self, level: LogLevel, exp: &str, msg: &str) {
        if let Some(l) = self.logger() {
            l.log(level, Some(exp), "BacktestWriteBuffer", msg);
        }
    }

    fn do_flush(&self, batch: &PendingBatch, experiment_id: &str) -> WriteBufferStats {
        let t0 = self.observation_now_ms();
        let mut stats = WriteBufferStats {
            signals_inserted: 0,
            trades_inserted: 0,
            snapshots_inserted: 0,
            signals_updated: 0,
            analyses_upserted: 0,
            tokens_inserted: 0,
            token_status_updated: 0,
            duration_ms: 0.0,
            errors: Vec::new(),
        };
        // Phase 1: signals INSERT first (trades.signal_id FK)
        if !batch.signal_inserts.is_empty() {
            stats.signals_inserted =
                self.batch_insert("strategy_signals", &batch.signal_inserts, experiment_id);
        }
        // Phase 2: remaining INSERTs (JS `Promise.all(insertTasks)`): the three
        // independent tables run concurrently (one worker per non-empty table,
        // each table's batches stay sequential in input order). JS
        // `_batchInsert` never throws (transient retries + deterministic
        // per-row downgrade, all logged), so result order across tables does
        // not affect any state; counts merge by table.
        {
            let tables: [(&str, &[JsonValue]); 3] = [
                ("trades", &batch.trade_inserts),
                ("portfolio_snapshots", &batch.snapshot_inserts),
                ("experiment_tokens", &batch.token_inserts),
            ];
            let active: Vec<(&str, &[JsonValue])> = tables
                .iter()
                .filter(|(_, rows)| !rows.is_empty())
                .map(|(table, rows)| (*table, *rows))
                .collect();
            let counts: Vec<usize> = if active.len() <= 1 {
                active
                    .iter()
                    .map(|(table, rows)| self.batch_insert(table, rows, experiment_id))
                    .collect()
            } else {
                std::thread::scope(|scope| {
                    let handles: Vec<(&str, std::thread::ScopedJoinHandle<'_, usize>)> = active
                        .iter()
                        .map(|(table, rows)| {
                            let table_ref = *table;
                            let rows_ref = *rows;
                            (
                                table_ref,
                                scope.spawn(move || {
                                    self.batch_insert(table_ref, rows_ref, experiment_id)
                                }),
                            )
                        })
                        .collect();
                    handles
                        .into_iter()
                        .map(|(table, handle)| match handle.join() {
                            Ok(n) => n,
                            Err(panic) => {
                                let _ = table;
                                std::panic::resume_unwind(panic)
                            }
                        })
                        .collect()
                })
            };
            for ((table, _), inserted) in active.iter().zip(counts.into_iter()) {
                match *table {
                    "trades" => stats.trades_inserted += inserted,
                    "portfolio_snapshots" => stats.snapshots_inserted += inserted,
                    "experiment_tokens" => stats.tokens_inserted += inserted,
                    _ => {}
                }
            }
        }
        // Phase 3: signal UPDATEs (after INSERT)
        if !batch.signal_updates.is_empty() {
            stats.signals_updated = self.batch_signal_updates(&batch.signal_updates, experiment_id);
        }
        // Phase 4: token status UPDATEs (serial enqueue order, after token INSERT)
        if !batch.token_status_updates.is_empty() {
            stats.token_status_updated =
                self.batch_token_status_updates(&batch.token_status_updates, experiment_id);
        }
        stats.duration_ms = self.observation_now_ms() - t0;
        if let Some(l) = self.logger() {
            let any = stats.signals_inserted > 0
                || stats.trades_inserted > 0
                || stats.snapshots_inserted > 0
                || stats.signals_updated > 0
                || stats.analyses_upserted > 0
                || stats.tokens_inserted > 0
                || stats.token_status_updated > 0;
            if any {
                let msg = format!(
                    "flush 完成 | signals={}, trades={}, snapshots={}, signalUpdates={}, analyses={}, tokens={}, tokenStatus={} | 用时 {}ms",
                    stats.signals_inserted,
                    stats.trades_inserted,
                    stats.snapshots_inserted,
                    stats.signals_updated,
                    stats.analyses_upserted,
                    stats.tokens_inserted,
                    stats.token_status_updated,
                    js_json::json_number_display(stats.duration_ms)
                );
                l.log(LogLevel::Info, Some(experiment_id), "BacktestWriteBuffer", &msg);
            }
        }
        stats
    }

    fn batch_insert(&self, table: &str, records: &[JsonValue], experiment_id: &str) -> usize {
        let mut inserted = 0usize;
        let limit = batch_limit_for(table);
        let mut i = 0usize;
        while i < records.len() {
            let end = (i + limit).min(records.len());
            inserted += self.insert_batch(table, &records[i..end], i / limit + 1, experiment_id);
            i += limit;
        }
        inserted
    }

    fn insert_batch(
        &self,
        table: &str,
        batch: &[JsonValue],
        batch_no: usize,
        experiment_id: &str,
    ) -> usize {
        let mut inserted = 0usize;
        {
            let r = db_call_with_retry(
                self.logger(),
                self.sleeper(),
                &self.opts,
                experiment_id,
                "批量插入",
                table,
                || self.sink().insert(table, batch),
            );
            if r.ok {
                return batch.len();
            }
            let error = r.error.clone().unwrap_or_else(|| DbError::message("unknown"));
            let attempt_note = if r.attempts > 1 {
                format!("，已尝试{}次", r.attempts)
            } else {
                String::new()
            };
            self.log(
                LogLevel::Error,
                experiment_id,
                &format!(
                    "批量插入 {} 失败: {} (batch {}{})",
                    table, error.message, batch_no, attempt_note
                ),
            );
            if is_transient_db_error(Some(&error)) {
                return 0;
            }
            // Deterministic error: downgrade to single-row inserts
            for record in batch {
                let sr = db_call_with_retry(
                    self.logger(),
                    self.sleeper(),
                    &self.opts,
                    experiment_id,
                    "单条插入",
                    table,
                    || self.sink().insert(table, std::slice::from_ref(record)),
                );
                if sr.ok {
                    inserted += 1;
                } else {
                    let single_error = sr
                        .error
                        .clone()
                        .unwrap_or_else(|| DbError::message("unknown"));
                    let mut long_cols: Vec<String> = Vec::new();
                    if let JsonValue::Object(entries) = record {
                        for (k, v) in entries {
                            if let JsonValue::String(s) = v {
                                let len = utf16_len(s);
                                if len > 50 {
                                    long_cols.push(format!("{}({})", k, len));
                                }
                            }
                        }
                    }
                    let id_disp = js_template_value(obj_get(record, "id"));
                    let suffix = if long_cols.is_empty() {
                        String::new()
                    } else {
                        format!(" | 超 50 字符列: {}", long_cols.join(" "))
                    };
                    self.log(
                        LogLevel::Error,
                        experiment_id,
                        &format!(
                            "单条插入 {} 失败: {}, id={}{}",
                            table, single_error.message, id_disp, suffix
                        ),
                    );
                }
            }
        }
        inserted
    }

    fn batch_signal_updates(&self, updates: &[SignalUpdate], experiment_id: &str) -> usize {
        let n = updates.len();
        if n == 0 {
            return 0;
        }
        let concurrency = self
            .opts
            .signal_update_concurrency
            .min(n)
            .max(1);
        // Partition into `concurrency` contiguous chunks; each worker sends
        // its chunk's first attempts as one sink batch (production: one curl
        // process reusing one connection across the whole chunk), then runs
        // the exact per-update retry/log sequence for any failures in input
        // order. Signal ids are unique within a pending flush batch (updates
        // for the same signal merge before flush), so batching cannot alter
        // row-level ordering semantics; total attempts/errors/logs are
        // unchanged.
        let chunk = (n + concurrency - 1) / concurrency;
        let updated = AtomicUsize::new(0);
        let sink = self.sink();
        let logger = self.logger();
        let sleeper = self.sleeper();
        let opts = &self.opts;
        std::thread::scope(|scope| {
            for worker in 0..concurrency {
                let start = worker * chunk;
                if start >= n {
                    break;
                }
                let end = (start + chunk).min(n);
                let slice = &updates[start..end];
                let updated_ref = &updated;
                scope.spawn(move || {
                    let ids: Vec<&JsonValue> = slice.iter().map(|u| &u.signal_id).collect();
                    let datas: Vec<&JsonValue> = slice.iter().map(|u| &u.update_data).collect();
                    let first = sink.update_signals_batch(&ids, &datas);
                    for (idx, u) in slice.iter().enumerate() {
                        let first_result = match first.get(idx) {
                            Some(r) => r.clone(),
                            None => Err(DbError::message("批量更新缺少结果")),
                        };
                        if finish_signal_update(
                            sink,
                            logger,
                            sleeper,
                            opts,
                            experiment_id,
                            u,
                            first_result,
                        ) {
                            updated_ref.fetch_add(1, Ordering::SeqCst);
                        }
                    }
                });
            }
        });
        updated.load(Ordering::SeqCst)
    }

    fn batch_token_status_updates(
        &self,
        updates: &[TokenStatusUpdate],
        experiment_id: &str,
    ) -> usize {
        let mut updated = 0usize;
        for u in updates {
            let updated_at = time_iso::format_now_iso(self.clock().now_ms())
                .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
            let r = db_call_with_retry(
                self.logger(),
                self.sleeper(),
                &self.opts,
                experiment_id,
                "token status UPDATE",
                "experiment_tokens",
                || {
                    self.sink().update_token_status(
                        &u.experiment_id,
                        &u.token_address,
                        &u.status,
                        &updated_at,
                    )
                },
            );
            if r.ok {
                updated += 1;
            } else {
                let err = r
                    .error
                    .clone()
                    .unwrap_or_else(|| DbError::message("unknown"));
                self.log(
                    LogLevel::Error,
                    experiment_id,
                    &format!(
                        "token status UPDATE 失败: {} → {}: {}",
                        js_template_value(Some(&u.token_address)),
                        js_template_value(Some(&u.status)),
                        err.message
                    ),
                );
            }
        }
        updated
    }

    /// `_batchUpsert` (WB-OQ-2 default: ported, not called by flush).
    pub fn batch_upsert(
        &self,
        table: &str,
        records: &[JsonValue],
        on_conflict: &str,
        experiment_id: &str,
        max_retries: Option<usize>,
    ) -> usize {
        let max_retries = max_retries.unwrap_or(3);
        let mut upserted = 0usize;
        let mut i = 0usize;
        while i < records.len() {
            let end = (i + BATCH_INSERT_LIMIT).min(records.len());
            let batch = &records[i..end];
            let batch_no = i / BATCH_INSERT_LIMIT + 1;
            let mut last_error: Option<DbError> = None;
            let mut ok = false;
            for attempt in 1..=max_retries {
                match self.sink().upsert(table, batch, on_conflict) {
                    Ok(()) => {
                        ok = true;
                        break;
                    }
                    Err(e) => {
                        self.log(
                            LogLevel::Error,
                            experiment_id,
                            &format!(
                                "批量 upsert {} 失败 (尝试 {}/{}): {} (batch {})",
                                table, attempt, max_retries, e.message, batch_no
                            ),
                        );
                        last_error = Some(e);
                        self.sleeper().sleep_ms((500 * attempt) as u64);
                    }
                }
            }
            if ok {
                upserted += batch.len();
                i += BATCH_INSERT_LIMIT;
                continue;
            }
            self.log(
                LogLevel::Error,
                experiment_id,
                &format!(
                    "批量 upsert {} 重试耗尽，降级单条: {} (batch {})",
                    table,
                    last_error
                        .as_ref()
                        .map(|e| e.message.clone())
                        .unwrap_or_else(|| "unknown".to_string()),
                    batch_no
                ),
            );
            for record in batch {
                match self.sink().upsert(table, std::slice::from_ref(record), on_conflict) {
                    Ok(()) => upserted += 1,
                    Err(e) => {
                        self.log(
                            LogLevel::Error,
                            experiment_id,
                            &format!(
                                "单条 upsert {} 失败: {}, token={}",
                                table,
                                e.message,
                                js_template_value(obj_get(record, "token_address"))
                            ),
                        );
                    }
                }
            }
            i += BATCH_INSERT_LIMIT;
        }
        upserted
    }
}

// Re-export helper used by tests to build isolated inner state? Not needed.

/// Helper for tests: JSON object from `(key, value)` list.
pub fn json_obj(entries: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        entries
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

