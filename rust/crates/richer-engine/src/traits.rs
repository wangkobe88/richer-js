//! M5 external-dependency injection seams (abstract-engine-mechanisms.md §11.1).
//!
//! All traits are synchronous and deterministic so the pure M5 logic can be
//! exercised with in-memory fakes (zero DB / network / wall clock). Production
//! adapters (tokio/reqwest/alloy, DB, filesystem, ...) live in the dedicated
//! adapter layers (`traders/`, `support/`, `abstract/live/adapters.rs`) and are
//! injected by the CLI/web entrypoints.
//!
//! This module contains no `SystemTime`, `Date.now`, randomness or I/O.

use std::collections::BTreeMap;

use richer_fa::types::FactorsUpdatedEvent;
use serde_json::Value;

pub type TimeMs = f64;

// ───────────────────────────── Clock / ISO ─────────────────────────────

/// Engine clock. Mirrors `Date.now()` (`number` ms) and `new Date().toISOString()`.
///
/// `now_iso` has a provided UTC formatter so fakes only implement `now_ms`.
pub trait Clock {
    fn now_ms(&self) -> TimeMs;

    fn now_iso(&self) -> String {
        iso_from_ms(self.now_ms())
    }
}

/// Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `new Date(ms).toISOString()` for finite epoch milliseconds (UTC + 3 ms digits).
pub fn iso_from_ms(ms: f64) -> String {
    if !ms.is_finite() {
        return "Invalid Date".to_string();
    }
    let total_ms = ms.trunc() as i64;
    let days = total_ms.div_euclid(86_400_000);
    let rem = total_ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let hour = rem / 3_600_000;
    let minute = (rem % 3_600_000) / 60_000;
    let second = (rem % 60_000) / 1000;
    let milli = rem % 1000;
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, month, day, hour, minute, second, milli
    )
}

/// Fixed clock (deterministic tests / scripted fixtures).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FixedEngineClock {
    now_ms: TimeMs,
}

impl FixedEngineClock {
    pub fn new(now_ms: TimeMs) -> Self {
        Self { now_ms }
    }
}

impl Clock for FixedEngineClock {
    fn now_ms(&self) -> TimeMs {
        self.now_ms
    }
}

/// Manually advanced clock.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ManualEngineClock {
    now_ms: TimeMs,
}

impl ManualEngineClock {
    pub fn new(now_ms: TimeMs) -> Self {
        Self { now_ms }
    }
    pub fn set(&mut self, now_ms: TimeMs) {
        self.now_ms = now_ms;
    }
    pub fn advance(&mut self, delta_ms: TimeMs) {
        self.now_ms += delta_ms;
    }
}

impl Clock for ManualEngineClock {
    fn now_ms(&self) -> TimeMs {
        self.now_ms
    }
}

// ───────────────────────────── Sleeper ─────────────────────────────

/// Blocking wait seam for the synchronous engine model. The live signal row
/// insert retries once after 150ms (`abstract §5.6`); the pure engine asks the
/// injected sleeper (deterministic tests record the delay and may advance the
/// paired `Clock`; production adapters block the calling thread).
pub trait Sleeper {
    fn sleep_ms(&mut self, ms: TimeMs);
}

/// Default no-op sleeper (virtual mode never calls it; adapters override).
pub struct NoopSleeper;

impl Sleeper for NoopSleeper {
    fn sleep_ms(&mut self, _ms: TimeMs) {}
}

// ───────────────────────────── ID / Rng ─────────────────────────────

/// Deterministic ID generator (replaces `uuidv4`, `Math.random` and
/// `Date.now`-based ids in entities / PortfolioManager).
pub trait IdGenerator {
    fn uuid_v4(&self) -> String;
    fn portfolio_id(&self, next_n: u64, now_ms: TimeMs) -> String;
    fn trade_id(&self, now_ms: TimeMs) -> String;
    fn engine_id(&self, class: &str, now_ms: TimeMs) -> String;

    /// Deterministic replacement for `snapshot_${Date.now()}_${random}`.
    fn snapshot_id(&self, now_ms: TimeMs, seq: u64) -> String {
        format!("{}_{}", self.engine_id("snapshot", now_ms), seq)
    }
}

/// `Math.random().toString(36).substr(2, 9)` replacement for in-memory ids.
pub trait Rng {
    fn next_suffix(&self) -> String;
}

// ───────────────────────────── Logging / Alerts / Events ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

/// Structured logger (`info/warn/error/debug`).
pub trait Logger {
    fn log(&self, level: LogLevel, tag: &str, msg: &str);

    fn info(&self, tag: &str, msg: &str) {
        self.log(LogLevel::Info, tag, msg);
    }
    fn warn(&self, tag: &str, msg: &str) {
        self.log(LogLevel::Warn, tag, msg);
    }
    fn error(&self, tag: &str, msg: &str) {
        self.log(LogLevel::Error, tag, msg);
    }
    fn debug(&self, tag: &str, msg: &str) {
        self.log(LogLevel::Debug, tag, msg);
    }
}

/// Telegram / live alert sink (`_notifyLiveAlert`).
pub trait AlertSink {
    fn send_message(&self, title: &str, message: &str) -> bool;
}

/// `ExperimentEventService.createEvent` sink (traders-live §4.10.4).
pub trait EventSink {
    fn create_event(&self, signal: &Value, experiment_info: &Value) -> Result<(), String>;
}

// ───────────────────────────── DB repositories (service-key semantics) ─────────────────────────────

/// `experiments` table row (raw JSON row; key order preserved).
pub type DbRow = Value;

#[derive(Debug, Clone, PartialEq)]
pub enum RepoError {
    NotFound,
    Db(String),
}

impl std::fmt::Display for RepoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RepoError::NotFound => f.write_str("未找到"),
            RepoError::Db(m) => f.write_str(m),
        }
    }
}

pub type RepoResult<T> = Result<T, RepoError>;

pub trait ExperimentRepo {
    fn load(&self, experiment_id: &str) -> RepoResult<DbRow>;
    /// JS `ExperimentFactory.updateConfig` payload: `{config, updated_at}`.
    fn update_config(
        &self,
        experiment_id: &str,
        config: &Value,
        updated_at: &str,
    ) -> RepoResult<()>;
    fn update_status(&self, experiment_id: &str, patch: &Value) -> RepoResult<()>;
    fn update_stats(&self, experiment_id: &str, stats: &Value) -> RepoResult<()>;
}

pub trait StrategyPackRepo {
    fn find_by_id(&self, id: &str) -> RepoResult<Option<DbRow>>;
}

pub trait SignalRepo {
    fn insert_signal(&self, row: &Value) -> RepoResult<Value>;
    /// `_updateSignalMetadata` SELECT metadata single.
    fn select_metadata(&self, signal_id: &str) -> RepoResult<Value>;
    fn update_metadata(&self, signal_id: &str, metadata: &Value) -> RepoResult<()>;
    fn update_status(&self, signal_id: &str, patch: &Value) -> RepoResult<()>;
    fn select_full(&self, signal_id: &str) -> RepoResult<Option<DbRow>>;
}

pub trait TradeRepo {
    /// `getTrades(expId, {limit:10000})` ordered by `created_at` desc (JS
    /// `getTrades` order; callers such as recovery sort ascending in memory).
    fn get_trades(&self, experiment_id: &str, limit: usize) -> RepoResult<Vec<DbRow>>;
    fn insert_trade(&self, row: &Value) -> RepoResult<String>;
}

pub trait TokenRepo {
    fn save_token(&self, experiment_id: &str, insert_data: &Value) -> RepoResult<bool>;
    fn update_token_status(
        &self,
        experiment_id: &str,
        token_address: &str,
        status: &str,
    ) -> RepoResult<()>;
    fn get_tokens_meta_for_restore(
        &self,
        experiment_id: &str,
        token_addresses: &[String],
    ) -> RepoResult<Vec<DbRow>>;
    /// 代币税率档案（全局表 `token_tax_profiles`，按 token_address 查最新行）。
    /// 默认 None（脚本化 fake / 未注入返回空，不改变既有行为）。
    fn load_token_tax(&self, _token_address: &str) -> RepoResult<Option<DbRow>> {
        Ok(None)
    }
    fn load_token_tax_batch(&self, _token_addresses: &[String]) -> RepoResult<Vec<DbRow>> {
        Ok(Vec::new())
    }
}

pub trait ExecutorRepo {
    fn load(&self, executor_id: &str) -> RepoResult<DbRow>;
}

pub trait ManualTradeRepo {
    fn list_open_requests(&self, experiment_id: &str) -> RepoResult<Vec<DbRow>>;
    fn claim_request(&self, request_id: &str) -> RepoResult<bool>;
    fn update_request(&self, request_id: &str, patch: &Value) -> RepoResult<()>;
    fn token_locks(
        &self,
        experiment_id: &str,
        column: &str,
    ) -> RepoResult<Vec<String>>;
}

/// 代币生命周期分类派生事实（`token_lifecycle_runs` / `token_lifecycle_segments`）。
/// 引擎持久化是旁路：失败只告警，绝不阻断交易（与 JS TokenLifecycleRuntime 同语义）。
pub trait TokenLifecycleRepo {
    /// 取或建 (experiment_id, classifier_version, source) 对应的 run 行，返回 run id。
    fn ensure_lifecycle_run(
        &self,
        experiment_id: &str,
        classifier_version: &str,
        definitions: &Value,
        source: &str,
    ) -> RepoResult<i64>;
    /// 按 (run_id, token_address, start_block) 幂等写入/更新分类段。
    fn upsert_lifecycle_segments(&self, run_id: i64, rows: &[Value]) -> RepoResult<()>;
}

pub trait WssEventRepo {
    fn find_events(&self, token_address: &str, kinds: &[&str], limit: usize) -> RepoResult<Vec<DbRow>>;
}

pub trait SnapshotRepo {
    fn insert_portfolio_snapshot(&self, row: &Value) -> RepoResult<()>;
}

pub trait MarketRegimeRepo {
    fn upsert_market_regime(&self, row: &Value) -> RepoResult<()>;
}

pub trait ObservationRepo {
    /// `strategy_signals where experiment_id=? and signal_type='OBSERVE'`
    /// ordered by created_at asc, range(offset, offset+999).
    fn list_observe_signals(
        &self,
        experiment_id: &str,
        offset: usize,
        limit: usize,
    ) -> RepoResult<Vec<DbRow>>;
}

pub trait FreshWalletProfilesLoader {
    fn load_fresh_wallet_winrates(&self) -> Result<BTreeMap<String, f64>, String>;
}

/// FA roster loader port (JS live `_initializeDataSources` step 3.1): loads
/// smart_bot/sniper DB rosters + the 9 static `config/rosters` files into the
/// engine's shared FA. Roster failures are fail-open (warn, never abort start).
pub trait FaRosterLoader {
    fn load_rosters(&self, roster_dir: &str, ws_config: &Value, experiment_id: Option<&str>);
}

pub trait TpaPreloadRepo {
    fn load_recent_wallet_ticks(&self, since_ms: f64) -> Result<Vec<Value>, String>;
    fn load_token_profiles(&self) -> Result<BTreeMap<String, Value>, String>;
}

// ───────────────────────────── Config / env / roster / fs ─────────────────────────────

pub trait EnvConfig {
    fn get_env(&self, key: &str) -> Option<String>;
}

pub trait BaseConfig {
    fn root(&self) -> &Value;
}

pub trait RosterLoader {
    fn load_json(&self, relative_path: &str) -> Result<Value, String>;
}

pub trait FileSystem {
    fn read_to_string(&self, path: &str) -> Result<String, String>;
    fn write_exclusive(&mut self, path: &str, contents: &str) -> Result<(), FsWriteError>;
    fn remove_file(&mut self, path: &str) -> Result<(), FsWriteError>;
    fn read_to_string_optional(&self, path: &str) -> Result<Option<String>, String>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsWriteError {
    AlreadyExists,
    NotFound,
    Other(String),
}

pub trait ProcessProbe {
    fn is_pid_alive(&self, pid: i64) -> bool;
    /// `null` when cmdline cannot be read.
    fn read_pid_cmdline(&self, pid: i64) -> Option<String>;
}

pub trait LockManager {
    /// Returns `Ok(true)` when acquired, `Ok(false)` on contention.
    fn acquire(&self, experiment_id: &str) -> Result<bool, String>;
    fn release(&self, experiment_id: &str) -> Result<(), String>;
}

// ───────────────────────────── Collector / FA / Strategy / Gates ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct PulledTicks {
    pub rows: Vec<Value>,
    pub anchor_tick_count: u64,
    pub capped: bool,
    pub partial: bool,
}

/// Ordered host-bridge operation produced by the collector host (production
/// `CollectorRuntime` bridge). Drained by `AbstractEngine::pump_collector_host`
/// as part of the ordered [`HostCycleEvent`] stream (interleaved with FA
/// `factorsUpdated` events in collector arrival order) and applied in order:
/// - `TokenPool*` mirror JS shared `this._tokenPool` mutations (collector
///   `_handleTokenCreate` addToken / `_emitTick` updatePrice) because the
///   engine owns `TokenPool` by value;
/// - `TokenCreate` / `BackfillTokenCreate` / `Graduation` / `QuoteSet` mirror
///   the JS collector callbacks (`onTokenCreate` -> eventWriter enqueue +
///   `_handleNewToken`, etc.).
#[derive(Debug, Clone, PartialEq)]
pub enum CollectorHostOp {
    TokenPoolAdd {
        token: String,
        chain: String,
        platform: String,
        data_source: String,
        name: String,
        symbol: String,
        created_at: f64,
        current_price_usd: Option<f64>,
        creator_address: String,
    },
    TokenPoolUpdatePrice {
        token: String,
        chain: String,
        price_usd: f64,
        received_at_ms: f64,
    },
    TokenCreate {
        platform: String,
        info: Value,
    },
    BackfillTokenCreate {
        platform: String,
        info: Value,
    },
    Graduation {
        platform: String,
        info: Value,
    },
    QuoteSet {
        platform: String,
        info: Value,
    },
}

/// One event in the collector host bridge's ordered stream: a host op
/// (`TokenPool` mutation / engine callback) or an FA `factorsUpdated` event,
/// in the exact order the collector produced them. The JS collector reports
/// tick factors and graduation/quote/create callbacks synchronously in arrival
/// order; `AbstractEngine::pump_collector_host` replays this stream in order
/// so a tick that preceded graduation is evaluated before the graduation sell
/// (fixes QA M5 B1: stale tick factors must not re-enter the buy branch after
/// the token was sold/re-marked graduated by a later graduation event).
#[derive(Debug, Clone)]
pub enum HostCycleEvent {
    Op(CollectorHostOp),
    FactorsUpdated(FactorsUpdatedEvent),
}

/// Collector handle (M4 implementation injected).
pub trait Collector {
    fn start(&mut self) -> Result<(), String>;
    fn stop(&mut self) -> Result<(), String>;
    fn pull_token_ticks(&self, token_address: &str) -> Option<PulledTicks>;
    fn get_bnb_usd(&self) -> f64;
    fn get_last_message_at(&self) -> Option<f64>;
    /// `collector.stats.startTime` (set on `start()`); used by the WSS down
    /// guard as the anchor when no message has been received yet (`last || startTime`).
    fn get_start_time(&self) -> Option<f64> {
        None
    }
    /// `collector.getStats()` monitoring payload (optional).
    fn get_stats(&self) -> Option<Value> {
        None
    }
    fn force_reconnect(&mut self) -> Result<(), String>;
    fn platform_label(&self) -> &str;
    /// Host pump tick (production bridge drives `CollectorRuntime::pump`:
    /// transport events -> collector timers -> shared resolver -> writer retry).
    /// Default no-op for injected fakes/tests.
    fn pump(&mut self) {}
    /// Drain ordered host-bridge operations accumulated since the last call.
    /// Default empty for injected fakes/tests. The production bridge exposes
    /// its unified ordered stream via [`Collector::drain_host_events`] instead.
    fn drain_host_ops(&mut self) -> Vec<CollectorHostOp> {
        Vec::new()
    }
    /// Drain the ordered host-bridge event stream (ops interleaved with FA
    /// `factorsUpdated` events) accumulated since the last call. Default wraps
    /// `drain_host_ops()` so injected fakes that only implement the legacy op
    /// drain keep working.
    fn drain_host_events(&mut self) -> Vec<HostCycleEvent> {
        self.drain_host_ops()
            .into_iter()
            .map(HostCycleEvent::Op)
            .collect()
    }
    /// Seed the bridge TokenPool mirror with tokens already known to the
    /// engine (restart-recovered holdings / restored pool entries). Default
    /// no-op for fakes; production bridge adds them to its `known` mirror so
    /// subsequent ticks still emit `TokenPoolUpdatePrice` for those tokens.
    fn seed_known_tokens(&mut self, _tokens: &[(String, String)]) {}
    /// Forget one token from the bridge TokenPool mirror (engine eviction).
    /// Default no-op for fakes.
    fn forget_known_token(&mut self, _token: &str, _chain: &str) {}
}

pub trait SenderResolverHandle {
    fn wait_token_idle(&self, token_address: &str, deadline_ms: f64) -> bool;
    fn stop(&mut self) -> Result<(), String>;
    /// `senderResolver.getStats()` monitoring payload (optional).
    fn stats(&self) -> Option<Value> {
        None
    }
}

pub trait EventWriterHandle {
    fn enqueue(&self, kind: &str, platform: &str, payload: &Value);
    fn stop(&mut self) -> Result<(), String>;
    /// `eventWriter.getStats()` monitoring payload (optional).
    fn stats(&self) -> Option<Value> {
        None
    }
}

// ───────────────────────────── live execution boundary (traders-live owns impl) ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct BuyTokenOptions {
    pub slippage_tolerance: f64,
    pub max_gas_price: f64,
    pub min_out_ratio: f64,
    pub expected_token_out: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct BuyTokenResult {
    pub success: bool,
    pub tx_hash: Option<String>,
    pub actual_amount_out: Option<String>,
    pub gas_used: Option<String>,
    pub gas_price: Option<String>,
    pub protocol: Option<String>,
    pub method: Option<String>,
    pub error: Option<String>,
    pub preflight_reject: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SellTokenOptions {
    Platform {
        slippage_tolerance: f64,
        max_gas_price: f64,
        min_out_ratio: f64,
        expected_native_out: Option<f64>,
    },
    Pcs {
        slippage: f64,
        quote_address: Option<String>,
        quote_token: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct SellTokenResult {
    pub success: bool,
    pub tx_hash: Option<String>,
    pub actual_received: Option<String>,
    pub gas_used: Option<String>,
    pub gas_price: Option<String>,
    pub protocol: Option<String>,
    pub method: Option<String>,
    pub error: Option<String>,
}

/// Engine-call surface of a live trader (behavior authority: traders-live.md §3–§4.7).
pub trait Trader {
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String>;
    fn share_signer_from(&mut self, first: &dyn Trader) -> Result<(), String>;
    fn wallet_address(&self) -> Option<String>;
    fn wallet_private_key(&self) -> Option<String>;
    fn network_rpc_url(&self) -> Option<String>;
    fn get_native_balance(&self) -> Result<String, String>;
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in_wei: &str,
        options: &BuyTokenOptions,
    ) -> Result<BuyTokenResult, String>;
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out_wei: &str,
        options: &SellTokenOptions,
    ) -> Result<SellTokenResult, String>;
    /// LAT-8 nonce prefetch hook (`signer.prefetchPendingNonce()`); production
    /// adapters backed by FastLegacyNonceManager override.
    fn prefetch_pending_nonce(&mut self) {}
    /// `trader.txWaitTimeoutMs = _liveTxWaitTimeoutMs` (L5).
    fn set_tx_wait_timeout_ms(&mut self, _ms: f64) {}
    /// Identity marker for JS `trader === this._pcsTrader` (`_executeSellLive`
    /// options routing). Only the graduated PCS V2 trader returns true.
    fn is_pcs_trader(&self) -> bool {
        false
    }
    /// Adapter downcast seam for `share_signer_from` (production trader adapter
    /// delegates to `ITrader::share_signer_from`); fakes need not implement.
    fn as_any(&self) -> Option<&dyn std::any::Any> {
        None
    }
}

pub trait TraderFactory {
    fn create(&self, kind: &str, rpc_url: Option<&str>) -> Result<Box<dyn Trader>, String>;
    /// Full JS `traderConfig` forward (blockchain/chain/network/gasStrategy/
    /// gasBidMultiplier/gasBidMinGwei/maxTaxBps). Production factories override
    /// to merge it via `traders::config::validate_and_merge_config`; the default
    /// keeps the minimal `create(kind, rpc_url)` seam.
    fn create_with_config(
        &self,
        kind: &str,
        rpc_url: Option<&str>,
        _trader_config: &serde_json::Value,
    ) -> Result<Box<dyn Trader>, String> {
        self.create(kind, rpc_url)
    }
}

pub trait ChainRpc {
    fn erc20_balance_of(&self, token: &str, owner: &str) -> Result<Option<f64>, String>;
    fn native_balance(&self, owner: &str) -> Result<String, String>;
}

pub trait PriceOracle {
    fn bnb_usd(&self) -> Option<f64>;
    fn refresh_bnb_usd_once(&self) -> Option<f64>;
}

pub trait WalletDecryptor {
    fn decrypt(&self, ciphertext: &str) -> Result<String, String>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExternalPriceEvent {
    pub token_address: String,
    pub price_bnb: String,
    pub pair: Option<String>,
    pub quote_token: Option<String>,
    pub platform: Option<String>,
    pub event_ts_ms: Option<f64>,
    pub kind: Option<String>,
    pub tx_hash: Option<String>,
    pub block_number: Option<i64>,
    pub log_index: Option<i64>,
}

/// External watcher arm error carrying the optional JS `err.code`
/// (B4: alert dedupe key is `token -> err.code || 'WATCH_FAILED'`).
#[derive(Debug, Clone, PartialEq)]
pub struct WatchError {
    pub code: Option<String>,
    pub message: String,
}

impl WatchError {
    pub fn message(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
        }
    }
    pub fn with_code(message: impl Into<String>, code: impl Into<String>) -> Self {
        Self {
            code: Some(code.into()),
            message: message.into(),
        }
    }
}

pub trait ExternalMarketWatcher {
    fn start(&mut self) -> Result<(), String>;
    fn stop(&mut self) -> Result<(), String>;
    fn is_watching(&self, token_address: &str) -> bool;
    fn watch(
        &mut self,
        token: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> Result<WatchInfo, String>;
    /// Error-code-carrying variant of `watch` (M4 adapters return their
    /// `WatchError` code; default wraps `watch`).
    fn watch_with_error(
        &mut self,
        token: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> Result<WatchInfo, WatchError> {
        self.watch(token, quote_token, dex_pool, platform)
            .map_err(WatchError::message)
    }
    fn unwatch(&mut self, token_address: &str);
    /// Host pump tick for watcher clients that own a transport/timer pump
    /// (production `WatcherClientHandle::pump(now)` + `on_client_notification`
    /// feeding). Default no-op for injected fakes/tests.
    fn pump(&mut self) {}
    /// Drain engine-facing price events emitted by the watcher since the last
    /// call (production `on_price` queue). Default empty for injected fakes.
    fn drain_price_events(&mut self) -> Vec<ExternalPriceEvent> {
        Vec::new()
    }
}

/// DIV-M4-001: constructs a fresh watcher when the initial construction failed
/// or no watcher was injected. The retry loop calls this before `start()`.
pub trait ExternalMarketFactory {
    fn create(
        &mut self,
        experiment_id: &str,
        external_market_cfg: &Value,
    ) -> Result<Box<dyn ExternalMarketWatcher>, String>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct WatchInfo {
    pub pair: Option<String>,
    pub quote: Option<String>,
    pub platform: Option<String>,
}

// ───────────────────────────── test support ─────────────────────────────

/// Recording logger (tests). Kept here so all crates/tests share one contract.
#[derive(Debug, Default)]
pub struct RecordingLogger {
    entries: std::sync::Mutex<Vec<(LogLevel, String, String)>>,
}

impl RecordingLogger {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn entries(&self) -> Vec<(LogLevel, String, String)> {
        self.entries
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
    pub fn messages(&self) -> Vec<String> {
        self.entries().into_iter().map(|(_, _, m)| m).collect()
    }
    pub fn contains_message(&self, needle: &str) -> bool {
        self.messages().iter().any(|m| m.contains(needle))
    }
}

impl Logger for RecordingLogger {
    fn log(&self, level: LogLevel, tag: &str, msg: &str) {
        if let Ok(mut g) = self.entries.lock() {
            g.push((level, tag.to_string(), msg.to_string()));
        }
    }
}
