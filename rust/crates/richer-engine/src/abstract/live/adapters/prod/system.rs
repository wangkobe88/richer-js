//! Production OS/process/env/fs/logger/Telegram/sink adapters.
//!
//! These are the only places that touch the real environment (std::env, OS
//! filesystem, process table, stdout/stderr, `curl` transport). Engine logic
//! receives them through the injected traits.

use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::process::Command;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::r#abstract::live::adapters::prod::curl_http::{RawHttpTransport, SafeCurlTransport};
use crate::r#abstract::live::adapters::{
    ConsoleSink, LiveClock, TelegramHttp, TelegramHttpResponse, ThreeArgLogger,
};
use crate::lock::{
    acquire_experiment_lock, lock_denied_message, release_experiment_lock, AcquireLockResult,
};
use crate::support::event::ExperimentEventService;
use crate::support::telegram::TelegramNotifier;
use crate::traits::{
    AlertSink, Clock, EnvConfig, EventSink, FileSystem, FsWriteError, IdGenerator, LockManager,
    Logger, LogLevel, ProcessProbe, RosterLoader, Sleeper, TimeMs,
};

// ───────────────────────────── clocks / ids / sleeper ─────────────────────────────

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemEngineClock;

impl Clock for SystemEngineClock {
    fn now_ms(&self) -> TimeMs {
        richer_core::Clock::now_ms(&richer_core::SystemClock)
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemLiveClock;

impl LiveClock for SystemLiveClock {
    fn now_ms(&self) -> f64 {
        richer_core::Clock::now_ms(&richer_core::SystemClock)
    }

    fn sleep_ms(&self, ms: f64) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_secs_f64(ms / 1000.0));
        }
    }
}

pub struct SystemSleeper;

impl Sleeper for SystemSleeper {
    fn sleep_ms(&mut self, ms: TimeMs) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_secs_f64(ms / 1000.0));
        }
    }
}

fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// Production ID generator (RFC-4122-shaped v4 strings; deterministic counter
/// + clock + pid mixed, no cryptographic randomness needed for row ids).
#[derive(Debug)]
pub struct SystemIdGenerator {
    counter: Mutex<u64>,
}

impl Default for SystemIdGenerator {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemIdGenerator {
    pub fn new() -> Self {
        Self {
            counter: Mutex::new(0),
        }
    }
    fn next_counter(&self) -> u64 {
        let mut g = match self.counter.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        *g = g.wrapping_add(1);
        *g
    }
}

impl IdGenerator for SystemIdGenerator {
    fn uuid_v4(&self) -> String {
        let c = self.next_counter();
        let now = richer_core::Clock::now_ms(&richer_core::SystemClock) as u64;
        let mut state = now
            ^ ((std::process::id() as u64).rotate_left(17))
            ^ c.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let a = splitmix64(&mut state);
        let b = splitmix64(&mut state);
        let variant = ((b >> 48) & 0x3fff) as u16 | 0x8000;
        format!(
            "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
            (a >> 32) as u32,
            ((a >> 16) & 0xffff) as u16,
            ((a >> 4) & 0x0fff) as u16,
            variant,
            (b & 0xffff_ffff_ffff) as u64
        )
    }

    fn portfolio_id(&self, next_n: u64, now_ms: TimeMs) -> String {
        format!("portfolio_{}_{}", next_n, now_ms as i64)
    }

    fn trade_id(&self, now_ms: TimeMs) -> String {
        let c = self.next_counter();
        format!("trade_{}_{}", now_ms as i64, c)
    }

    fn engine_id(&self, class: &str, now_ms: TimeMs) -> String {
        let c = self.next_counter();
        format!("{}_{}_{}", class, now_ms as i64, c)
    }
}

// ───────────────────────────── env / fs / roster ─────────────────────────────

/// Process env plus an optional dotenv file (`config/.env` in production).
#[derive(Clone)]
pub struct StdEnvConfig {
    vars: BTreeMap<String, String>,
}

impl StdEnvConfig {
    pub fn from_process() -> Self {
        let mut vars = BTreeMap::new();
        for (k, v) in std::env::vars() {
            vars.insert(k, v);
        }
        Self { vars }
    }

    /// Load dotenv variables **without overriding already-present keys**
    /// (Node `dotenv.config()` default semantics). Process env / injected
    /// pairs therefore always win over `.env` (security lock: `RICHER_ENGINE_TEST_MODE`
    /// and `SUPABASE_*`/`ANKR_*` cannot be flipped by an env file).
    pub fn with_dotenv_file(mut self, path: &str) -> Self {
        // Node `dotenv.config()` semantics (dotenv@16.6.1):
        // - `parse()`: shared richer_core implementation (inline `#` truncation,
        //   `export ` prefix, `: ` separator, quoted/multiline values, BOM/CRLF,
        //   escapes, later duplicate keys in the same file win, `__proto__` ignored).
        //   Results feed a `BTreeMap`, so `parse()`'s Vec insertion order vs JS
        //   `Object.keys` integer-key enumeration order is not observable here.
        // - `populate()`: fill-missing (override=false), so process env / injected
        //   pairs always win over `.env` (safety lock: `RICHER_ENGINE_TEST_MODE`
        //   and `SUPABASE_*`/`ANKR_*` cannot be flipped by an env file).
        // - File bytes decoded lossily as UTF-8 (invalid bytes -> U+FFFD) to
        //   match Node `fs.readFileSync(path, 'utf8')` (QA N-d).
        let _ = richer_core::dotenv::load_file_fill_missing(
            std::path::Path::new(path),
            &mut self.vars,
        );
        self
    }

    pub fn from_pairs(pairs: &[(&str, &str)]) -> Self {
        let mut vars = BTreeMap::new();
        for (k, v) in pairs {
            vars.insert((*k).to_string(), (*v).to_string());
        }
        Self { vars }
    }

    /// Collector crate `EnvConfig` mirror (same resolved env incl. dotenv fill).
    pub fn to_collector_env(&self) -> richer_collector::config::EnvConfig {
        richer_collector::config::EnvConfig {
            vars: self.vars.clone(),
        }
    }
}

impl EnvConfig for StdEnvConfig {
    fn get_env(&self, key: &str) -> Option<String> {
        self.vars.get(key).cloned()
    }
}

pub struct StdFileSystem;

impl FileSystem for StdFileSystem {
    fn read_to_string(&self, path: &str) -> Result<String, String> {
        std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))
    }

    fn write_exclusive(&mut self, path: &str, contents: &str) -> Result<(), FsWriteError> {
        match OpenOptions::new().write(true).create_new(true).open(path) {
            Ok(mut f) => f
                .write_all(contents.as_bytes())
                .map_err(|e| FsWriteError::Other(e.to_string())),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                Err(FsWriteError::AlreadyExists)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(FsWriteError::NotFound),
            Err(e) => Err(FsWriteError::Other(e.to_string())),
        }
    }

    fn remove_file(&mut self, path: &str) -> Result<(), FsWriteError> {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(FsWriteError::NotFound),
            Err(e) => Err(FsWriteError::Other(e.to_string())),
        }
    }

    fn read_to_string_optional(&self, path: &str) -> Result<Option<String>, String> {
        match std::fs::read_to_string(path) {
            Ok(s) => Ok(Some(s)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("{path}: {e}")),
        }
    }
}

/// Roster/JSON file loader rooted at a directory (default repo root ".").
pub struct StdRosterLoader {
    pub root: String,
}

impl StdRosterLoader {
    pub fn new(root: impl Into<String>) -> Self {
        Self { root: root.into() }
    }
    fn resolve(&self, relative_path: &str) -> String {
        if relative_path.starts_with('/') || self.root.is_empty() || self.root == "." {
            relative_path.to_string()
        } else {
            format!("{}/{}", self.root.trim_end_matches('/'), relative_path)
        }
    }
}

impl RosterLoader for StdRosterLoader {
    fn load_json(&self, relative_path: &str) -> Result<Value, String> {
        let path = self.resolve(relative_path);
        let text = std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
        serde_json::from_str(&text).map_err(|e| format!("解析 {path} 失败: {e}"))
    }
}

// ───────────────────────────── process probe / lock ─────────────────────────────

pub struct StdProcessProbe;

impl ProcessProbe for StdProcessProbe {
    fn is_pid_alive(&self, pid: i64) -> bool {
        if pid <= 0 || pid > u32::MAX as i64 {
            return false;
        }
        let out = Command::new("kill")
            .args(["-0", &pid.to_string()])
            .output();
        match out {
            Ok(o) if o.status.success() => true,
            Ok(o) => {
                let stderr = String::from_utf8_lossy(&o.stderr).to_lowercase();
                stderr.contains("not permitted") || stderr.contains("operation not permitted")
            }
            Err(_) => false,
        }
    }

    fn read_pid_cmdline(&self, pid: i64) -> Option<String> {
        if pid <= 0 {
            return None;
        }
        let proc_path = format!("/proc/{pid}/cmdline");
        if std::path::Path::new(&proc_path).exists() {
            if let Ok(bytes) = std::fs::read(&proc_path) {
                let joined = String::from_utf8_lossy(&bytes).replace('\0', " ");
                let trimmed = joined.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        let out = Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
}

/// Production `LockManager` backed by `crate::lock` + OS tmpdir/process probe.
pub struct EngineLockManager {
    pub clock: Arc<dyn Clock>,
    pub tmpdir: String,
    pub argv: Vec<String>,
    pub pid: i64,
}

impl EngineLockManager {
    pub fn new(clock: Arc<dyn Clock>) -> Self {
        Self {
            clock,
            tmpdir: std::env::temp_dir().to_string_lossy().to_string(),
            argv: std::env::args().collect(),
            pid: std::process::id() as i64,
        }
    }
}

impl LockManager for EngineLockManager {
    fn acquire(&self, experiment_id: &str) -> Result<bool, String> {
        let cmd = self.argv.join(" ");
        let iso = self.clock.now_iso();
        let mut fs = StdFileSystem;
        let probe = StdProcessProbe;
        match acquire_experiment_lock(experiment_id, &self.tmpdir, self.pid, &cmd, &iso, &mut fs, &probe)? {
            AcquireLockResult::Ok { .. } => Ok(true),
            AcquireLockResult::Denied { .. } => Ok(false),
        }
    }

    fn release(&self, experiment_id: &str) -> Result<(), String> {
        let mut fs = StdFileSystem;
        release_experiment_lock(experiment_id, &self.tmpdir, &mut fs)
    }
}

// ───────────────────────────── logger / console ─────────────────────────────

#[derive(Debug, Default)]
pub struct StdLogger {
    pub prefix: String,
}

impl Logger for StdLogger {
    fn log(&self, level: LogLevel, tag: &str, msg: &str) {
        let lvl = match level {
            LogLevel::Debug => "DEBUG",
            LogLevel::Info => "INFO",
            LogLevel::Warn => "WARN",
            LogLevel::Error => "ERROR",
        };
        let line = format!("[{}][{}] {} {}", self.prefix, lvl, tag, msg);
        if matches!(level, LogLevel::Warn | LogLevel::Error) {
            eprintln!("{line}");
        } else {
            println!("{line}");
        }
    }
}

pub struct StdConsole;

impl ConsoleSink for StdConsole {
    fn log(&self, message: &str) {
        println!("{message}");
    }
    fn warn(&self, message: &str) {
        eprintln!("{message}");
    }
    fn error(&self, message: &str) {
        eprintln!("{message}");
    }
}

/// Three-argument logger used by traders/support services (`(expId, module, msg)`).
pub struct StdThreeArgLogger;

impl ThreeArgLogger for StdThreeArgLogger {
    fn info(&self, experiment_id: &str, module: &str, message: &str) {
        println!("[{}][info] {} {}", experiment_id, module, message);
    }
    fn warn(&self, experiment_id: &str, module: &str, message: &str) {
        eprintln!("[{}][warn] {} {}", experiment_id, module, message);
    }
    fn error(&self, experiment_id: &str, module: &str, message: &str) {
        eprintln!("[{}][error] {} {}", experiment_id, module, message);
    }
}

impl crate::support::event::EventLogger for StdThreeArgLogger {
    fn error(&self, module: &str, message: &str, error: &str) {
        eprintln!("[event][error] {module} {message}: {error}");
    }
}

// ───────────────────────────── Telegram / sinks ─────────────────────────────

pub struct CurlTelegramHttp {
    transport: Mutex<Box<dyn RawHttpTransport>>,
    timeout_ms: u64,
}

impl CurlTelegramHttp {
    pub fn new() -> Self {
        Self::with_transport(Box::new(SafeCurlTransport::new()))
    }
    pub fn with_transport(transport: Box<dyn RawHttpTransport>) -> Self {
        Self {
            transport: Mutex::new(transport),
            timeout_ms: 15_000,
        }
    }
}

impl Default for CurlTelegramHttp {
    fn default() -> Self {
        Self::new()
    }
}

fn status_text(status: u16) -> String {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        _ => "",
    }
    .to_string()
}

impl TelegramHttp for CurlTelegramHttp {
    fn post_json(&self, url: &str, payload: &Value) -> Result<TelegramHttpResponse, String> {
        let req = richer_supabase::HttpRequest {
            method: "POST".to_string(),
            url: url.to_string(),
            headers: vec![(
                "Content-Type".to_string(),
                "application/json".to_string(),
            )],
            body: Some(payload.to_string()),
            timeout_ms: self.timeout_ms,
        };
        let resp = {
            let mut guard = match self.transport.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            guard.request(&req)?
        };
        Ok(TelegramHttpResponse {
            status: resp.status,
            status_text: status_text(resp.status),
            body: String::from_utf8_lossy(&resp.body).to_string(),
        })
    }
}

/// Production `AlertSink`: Telegram push (engine already logged the error line).
pub struct ProdAlertSink {
    pub logger: Arc<dyn ThreeArgLogger>,
    pub experiment_id: String,
    pub notifier: Option<TelegramNotifier>,
}

impl AlertSink for ProdAlertSink {
    fn send_message(&self, title: &str, message: &str) -> bool {
        match &self.notifier {
            None => true,
            Some(n) => {
                let text = format!("⚠️ [{}] {}\n{}", self.experiment_id, title, message);
                match n.send_message(&text) {
                    Ok(_) => true,
                    Err(e) => {
                        self.logger.warn(
                            &self.experiment_id,
                            "LiveAlert",
                            &format!("Telegram 推送失败: {}", e),
                        );
                        false
                    }
                }
            }
        }
    }
}

/// Production `EventSink` backed by `ExperimentEventService` (errors swallowed
/// and logged by the service, never blocking trading).
pub struct ProdEventSink {
    pub service: Arc<ExperimentEventService>,
}

impl EventSink for ProdEventSink {
    fn create_event(&self, signal: &Value, experiment_info: &Value) -> Result<(), String> {
        self.service.create_event(signal, experiment_info);
        Ok(())
    }
}

/// Fail-loud external-market factory placeholder: the M4 watcher core exists
/// with injected `WatcherWsClient`, but no real ANKR WSS transport is available
/// in this offline workspace. DIV-M4-001 degraded retry path handles the error.
pub struct UnavailableExternalMarketFactory;

/// Legacy fail-loud placeholder retained for explicit fallback callers/tests;
/// production `ProductionPortsFactory` now wires the real
/// `ProdExternalMarketFactory` (`build_production_watcher` + host pump).
pub const WSS_TRANSPORT_UNAVAILABLE: &str = "WSS_TRANSPORT_UNAVAILABLE: 引擎侧外盘/采集接线未完成（richer-collector 已提供 ThreadedWsTransport + safe-curl JSON-RPC + prod WatcherClientHandle；但引擎 ExternalMarketWatcher trait 无价格事件泵出口、Collector trait 无宿主 pump/回调桥）；拒绝伪装为已连接采集";

/// Explicit remaining M5 wiring gap: engines' `Collector` trait objects are
/// created by `ProductionPortsFactory`, but `AbstractEngine` owns FA/TokenPool
/// and engine callbacks are only available after engine construction; no
/// collector host pump interval/ownership bridge exists yet. Transports and
/// `richer_collector::collector_host::CollectorRuntime` are implemented and
/// tested; this error prevents pretending collectors are running.
pub const ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE: &str = "ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE: 真实 ANKR WSS/HTTP 传输已实现（richer-collector::ws_transport::ThreadedWsTransport / rpc::CurlRpc / collector_host::CollectorRuntime），但引擎侧尚未接线：ProductionPortsFactory 无法与 AbstractEngine 共享 FA/TokenPool/Callbacks 与主循环 pump（Collector trait 无 pump 出口）；拒绝伪装为已连接采集";

/// Explicit fail-loud error for missing/invalid collector DB configuration in
/// production non-dry-run startup (never silently degrade to `UnavailableDb`:
/// tick/event writes would pile up and token_create rows would be lost).
pub const COLLECTOR_HOST_DB_CONFIG_ERROR: &str = "COLLECTOR_HOST_DB_CONFIG_ERROR: collector 持久化 DB 配置缺失/非法（需 SUPABASE_URL + SUPABASE_SERVICE_KEY；拒绝仅 ANON_KEY，也拒绝以 UnavailableDb 降级启动）";

impl crate::traits::ExternalMarketFactory for UnavailableExternalMarketFactory {
    fn create(
        &mut self,
        _experiment_id: &str,
        _external_market_cfg: &Value,
    ) -> Result<Box<dyn crate::traits::ExternalMarketWatcher>, String> {
        Err(WSS_TRANSPORT_UNAVAILABLE.to_string())
    }
}

/// Lock helper re-export for callers that want the denial message.
pub fn lock_denied_text(result: &AcquireLockResult) -> Option<String> {
    lock_denied_message(result)
}
