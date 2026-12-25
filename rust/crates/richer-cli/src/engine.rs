//! Rust-first trading-engine CLI entry (`richer-cli engine` /
//! `richer-cli run-engine` / `richer-cli start-experiment`; legacy JS
//! equivalents: `main.js start-experiment` + `src/run-engine.js`).
//!
//! Startup/lifecycle mirrors `main.js start-experiment` + `src/run-engine.js`:
//! - lock refusal => exit 1 without touching experiment status;
//! - load / mode / approval validation => explicit refusal, status untouched;
//! - initialize or start failure => release lock + startup-failed status patch
//!   (`{status:'failed', stopped_at}`), exit 1;
//! - `--dry-run` => load + pack/Gate0/initialize validation only (no status
//!   writes, no start, no collectors started), exit 0;
//! - `--status` => read-only experiment status JSON;
//! - live mode requires explicit `--approve-live` (and is always refused in
//!   `RICHER_ENGINE_TEST_MODE`); live execution is wired to the production
//!   pure-Rust secp256k1 signer + trader factory (`Secp256k1WalletFactory` /
//!   `ProdTraderFactory`). Real-chain broadcast/receipt has not yet been
//!   validated by a passing live canary (see docs/rust-migration/README.md).
//!
//! Engine logic is built from injected `EnginePorts`; production wiring uses
//! `richer_engine::r#abstract::live::adapters::prod` (safe curl PostgREST, RPC,
//! trader factory, gate services, Telegram/sinks). Non-dry-run wires the real
//! M4 production collector host (`ThreadedWsTransport` / safe-curl JSON-RPC /
//! `CollectorRuntime` + shared FA/TokenPool/callbacks/event writer/resolver)
//! through `richer_engine::abstract::collector_bridge`, plus the production
//! external-market watcher factory; `RealRunLoop` drives
//! `AbstractEngine::pump_host_cycle` each iteration.

use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use richer_core::timer::{normalize_timeout_delay, FiredTimer, TimerHandle, TimerKind};
use richer_core::timer::TimerScheduler;
use richer_engine::r#abstract::collector_bridge::{
    CollectorClockFromEngine, CollectorLoggerFromEngine, EngineClockPort, EngineLoggerPort,
    HostedCollectorConfig, HostedCollectorRuntime, SharedFa,
};
use richer_engine::r#abstract::live::adapters::prod::{
    CurlTelegramHttp, HttpChainRpc, PostgrestStore, ProdAlertSink, ProdEventSink,
    ProdExternalMarketFactory, ProdGateServicesFactory, ProdTraderFactory, RpcPriceOracle,
    SafeCurlTransport, Secp256k1WalletFactory, StdConsole, StdEnvConfig, StdLogger,
    StdThreeArgLogger, SystemEngineClock, SystemIdGenerator, SystemLiveClock, SystemSleeper,
    UnavailableExternalMarketFactory, COLLECTOR_HOST_DB_CONFIG_ERROR,
};
use richer_engine::r#abstract::live::adapters::{ChainRpc, LatencySink, NoopLatencySink, ThreeArgLogger};
use richer_engine::r#abstract::status::build_startup_failed_patch;
use richer_engine::config::merged_ws_config;
use richer_engine::engine::flap::FlapWssTradingEngine;
use richer_engine::engine::fourmeme::FourMemeWssTradingEngine;
use richer_engine::support::crypto::CryptoUtils;
use richer_engine::support::event::ExperimentEventService;
use richer_engine::support::telegram::TelegramNotifier;
use richer_engine::traits::{
    self as eng_traits, EnvConfig, ExperimentRepo as EngineExperimentRepo, TimeMs,
};
use richer_engine::r#abstract::lifecycle::{
    AbstractEngine, EngineError, EngineMode, EnginePorts, EngineStatus, ExperimentInit,
};

use crate::instance_lock::{
    acquire_experiment_lock, lock_denied_message, release_experiment_lock, AcquireResult, LockFs,
    LockProcess,
};
use crate::signal::StopSignal;

pub const ENGINE_USAGE: &str = "\
用法: richer-cli engine -e <实验id> [--dry-run] [--status] [--force] [--approve-live]
                        [--max-runtime-ms <N>] [--base-config <path>] [--env-file <path>]
       richer-cli run-engine -e <实验id> [--dry-run] [--force] [--max-runtime-ms <N>]
       richer-cli start-experiment -e <实验id> [...]
  -e, --experiment-id <id>   实验 id（argv 含 id，满足实例锁 OS cmdline 互操作）
  --dry-run                  只加载 + 策略包/Gate0/初始化校验；不写状态、不 start
  --status                   只读打印实验状态 JSON（不取锁）
  --force                    非 initializing 状态时先置 initializing 再启动
  --approve-live             live 实验显式批准（缺省拒绝，退出码 3）
  --max-runtime-ms <N>       start 后运行 N 毫秒再优雅 stop（0=立即 stop；缺省常驻）
  --base-config <path>       base 配置路径（缺省 config/default.json）
  --env-file <path>          dotenv 路径（缺省 config/.env）";

pub const EXIT_OK: i32 = 0;
pub const EXIT_STARTUP_FAILED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_LIVE_APPROVAL_REQUIRED: i32 = 3;

/// Safety lock: process env `RICHER_ENGINE_TEST_MODE=1|true` refuses live
/// starts. Environment resolution never lets a dotenv file override process
/// env (`StdEnvConfig::with_dotenv_file` is fill-missing only).
pub fn resolve_test_mode(env: &dyn EnvConfig) -> bool {
    matches!(
        env.get_env("RICHER_ENGINE_TEST_MODE").as_deref(),
        Some("1") | Some("true") | Some("TRUE")
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineCliArgs {
    pub experiment_id: String,
    pub dry_run: bool,
    pub status: bool,
    pub force: bool,
    pub approve_live: bool,
    pub virtual_only: bool,
    pub test_mode: bool,
    pub max_runtime_ms: Option<u64>,
    pub base_config_path: Option<String>,
    pub env_file: Option<String>,
}

impl EngineCliArgs {
    pub fn new(experiment_id: impl Into<String>) -> Self {
        Self {
            experiment_id: experiment_id.into(),
            dry_run: false,
            status: false,
            force: false,
            approve_live: false,
            virtual_only: false,
            test_mode: false,
            max_runtime_ms: None,
            base_config_path: None,
            env_file: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedEngineArgs {
    Help,
    Run(EngineCliArgs),
}

fn parse_u64(s: &str) -> Result<u64, String> {
    if s.trim().is_empty() {
        return Err("--max-runtime-ms 非法: 空值".to_string());
    }
    let n = richer_core::jsnum::string_to_number(s);
    if !n.is_finite() || n < 0.0 || n.fract() != 0.0 {
        return Err(format!("--max-runtime-ms 非法: {s}"));
    }
    Ok(n as u64)
}

pub fn parse_engine_args(args: &[String]) -> Result<ParsedEngineArgs, String> {
    parse_engine_args_with(args, false)
}

pub fn parse_engine_args_with(
    args: &[String],
    virtual_only: bool,
) -> Result<ParsedEngineArgs, String> {
    let mut experiment_id: Option<String> = None;
    let mut parsed = EngineCliArgs::new("");
    parsed.virtual_only = virtual_only;
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        match a {
            "-h" | "--help" | "help" => return Ok(ParsedEngineArgs::Help),
            "--dry-run" => {
                parsed.dry_run = true;
                i += 1;
            }
            "--status" => {
                parsed.status = true;
                i += 1;
            }
            "--force" | "-f" => {
                parsed.force = true;
                i += 1;
            }
            "--approve-live" => {
                parsed.approve_live = true;
                i += 1;
            }
            "-e" | "--experiment-id" => {
                let Some(v) = args.get(i + 1) else {
                    return Err(format!("参数 {} 缺少实验 id\n{}", a, ENGINE_USAGE));
                };
                experiment_id = Some(v.clone());
                i += 2;
            }
            "--max-runtime-ms" => {
                let Some(v) = args.get(i + 1) else {
                    return Err(format!("参数 --max-runtime-ms 缺少数值\n{}", ENGINE_USAGE));
                };
                parsed.max_runtime_ms = Some(parse_u64(v)?);
                i += 2;
            }
            "--base-config" => {
                let Some(v) = args.get(i + 1) else {
                    return Err(format!("参数 --base-config 缺少路径\n{}", ENGINE_USAGE));
                };
                parsed.base_config_path = Some(v.clone());
                i += 2;
            }
            "--env-file" => {
                let Some(v) = args.get(i + 1) else {
                    return Err(format!("参数 --env-file 缺少路径\n{}", ENGINE_USAGE));
                };
                parsed.env_file = Some(v.clone());
                i += 2;
            }
            other => {
                if let Some(v) = other.strip_prefix("--experiment-id=") {
                    if v.is_empty() {
                        return Err(format!(
                            "参数 --experiment-id= 缺少实验 id\n{}",
                            ENGINE_USAGE
                        ));
                    }
                    experiment_id = Some(v.to_string());
                    i += 1;
                } else if let Some(v) = other.strip_prefix("-e=") {
                    if v.is_empty() {
                        return Err(format!("参数 -e= 缺少实验 id\n{}", ENGINE_USAGE));
                    }
                    experiment_id = Some(v.to_string());
                    i += 1;
                } else if let Some(v) = other.strip_prefix("--max-runtime-ms=") {
                    parsed.max_runtime_ms = Some(parse_u64(v)?);
                    i += 1;
                } else if let Some(v) = other.strip_prefix("--base-config=") {
                    parsed.base_config_path = Some(v.to_string());
                    i += 1;
                } else if let Some(v) = other.strip_prefix("--env-file=") {
                    parsed.env_file = Some(v.to_string());
                    i += 1;
                } else {
                    return Err(format!("未知参数: {other}\n{ENGINE_USAGE}"));
                }
            }
        }
    }
    match experiment_id {
        Some(id) if !id.is_empty() => {
            parsed.experiment_id = id;
            Ok(ParsedEngineArgs::Run(parsed))
        }
        _ => Err(format!(
            "缺少实验 id（-e / --experiment-id）\n{}",
            ENGINE_USAGE
        )),
    }
}

// ───────────────────────────── output seam ─────────────────────────────

pub trait EngineOutput {
    fn stdout(&self, text: &str);
    fn stderr(&self, text: &str);
}

pub struct StdEngineOutput;

impl EngineOutput for StdEngineOutput {
    fn stdout(&self, text: &str) {
        print!("{text}");
        use std::io::Write;
        let _ = std::io::stdout().flush();
    }
    fn stderr(&self, text: &str) {
        eprint!("{text}");
        use std::io::Write;
        let _ = std::io::stderr().flush();
    }
}

// ───────────────────────────── engine handle ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineKind {
    FourMeme,
    Flap,
}

impl EngineKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EngineKind::FourMeme => "fourmeme",
            EngineKind::Flap => "flap",
        }
    }
    pub fn ws_section(&self) -> &'static str {
        match self {
            EngineKind::FourMeme => "fourmemeWs",
            EngineKind::Flap => "flapWs",
        }
    }
}

/// `_createEngine` engine class selection (main.js): flap-only => Flap,
/// everything else (fourmeme / both / unknown legacy) => FourMeme.
pub fn engine_kind_for_row(row: &Value) -> EngineKind {
    let config = row.get("config");
    let platform = config
        .and_then(|c| c.get("platform"))
        .and_then(|v| v.as_str())
        .unwrap_or("fourmeme");
    if platform == "flap" {
        EngineKind::Flap
    } else {
        EngineKind::FourMeme
    }
}

pub enum EngineHandle {
    FourMeme(FourMemeWssTradingEngine),
    Flap(FlapWssTradingEngine),
}

impl EngineHandle {
    pub fn new(
        kind: EngineKind,
        mode: EngineMode,
        ports: EnginePorts,
        initial_balance: Option<f64>,
    ) -> Self {
        match kind {
            EngineKind::FourMeme => EngineHandle::FourMeme(
                FourMemeWssTradingEngine::new(mode, ports).with_initial_balance(initial_balance),
            ),
            EngineKind::Flap => EngineHandle::Flap(
                FlapWssTradingEngine::new(mode, ports).with_initial_balance(initial_balance),
            ),
        }
    }

    pub fn inner(&self) -> &AbstractEngine {
        match self {
            EngineHandle::FourMeme(e) => &e.inner,
            EngineHandle::Flap(e) => &e.inner,
        }
    }

    pub fn inner_mut(&mut self) -> &mut AbstractEngine {
        match self {
            EngineHandle::FourMeme(e) => &mut e.inner,
            EngineHandle::Flap(e) => &mut e.inner,
        }
    }

    pub fn initialize(&mut self, id: &str) -> Result<(), EngineError> {
        match self {
            EngineHandle::FourMeme(e) => e.initialize(ExperimentInit::Id(id)),
            EngineHandle::Flap(e) => e.initialize(ExperimentInit::Id(id)),
        }
    }

    pub fn start(&mut self) -> Result<(), EngineError> {
        match self {
            EngineHandle::FourMeme(e) => e.start(),
            EngineHandle::Flap(e) => e.start(),
        }
    }

    pub fn stop(&mut self) {
        match self {
            EngineHandle::FourMeme(e) => e.stop(),
            EngineHandle::Flap(e) => e.stop(),
        }
    }

    pub fn status(&self) -> EngineStatus {
        match self {
            EngineHandle::FourMeme(e) => e.get_status(),
            EngineHandle::Flap(e) => e.get_status(),
        }
    }

    pub fn get_stats(&mut self) -> Value {
        match self {
            EngineHandle::FourMeme(e) => e.get_stats(),
            EngineHandle::Flap(e) => e.get_stats(),
        }
    }

    pub fn on_engine_timer(&mut self, fired: &FiredTimer) {
        match self {
            EngineHandle::FourMeme(e) => e.on_engine_timer(fired),
            EngineHandle::Flap(e) => e.on_engine_timer(fired),
        }
    }

    pub fn drain_fa_events(&mut self) {
        match self {
            EngineHandle::FourMeme(e) => e.drain_fa_events(),
            EngineHandle::Flap(e) => e.drain_fa_events(),
        }
    }

    /// Production host pump cycle: collector WS/timers/resolver/eventWriter
    /// pump + host bridge ops + external watcher pump + FA event drain.
    pub fn pump_host(&mut self) {
        match self {
            EngineHandle::FourMeme(e) => e.pump_host(),
            EngineHandle::Flap(e) => e.pump_host(),
        }
    }

    pub fn platforms(&self) -> Vec<String> {
        self.inner().platforms.clone()
    }
}

// ───────────────────────────── injected seams ─────────────────────────────

/// Builds the engine's `EnginePorts` for a loaded experiment row.
pub trait EnginePortsFactory {
    fn build(
        &self,
        experiment_row: &Value,
        mode: EngineMode,
        kind: EngineKind,
    ) -> Result<EnginePorts, String>;
}

/// Drives the engine after `start()` returns (B4: start only registers
/// collectors/intervals and returns immediately). Production loops on the
/// shared real timer scheduler until `--max-runtime-ms` or a graceful stop
/// signal (SIGINT/SIGTERM); tests can drive a fake scheduler synchronously.
pub trait EngineRunLoop {
    fn run(&mut self, engine: &mut EngineHandle, max_runtime_ms: Option<u64>) -> Result<(), String>;

    /// Signal that requested a graceful stop, if observed by this loop.
    /// Default `None` preserves test loops that never stop via a signal.
    fn stop_signal(&self) -> Option<StopSignal> {
        None
    }

    /// Whether a graceful stop is already pending before/without entering
    /// `run()` (e.g. SIGINT/SIGTERM arrived during startup). Default `false`.
    /// `RealRunLoop` overrides this to consult the process signal flag.
    fn stop_requested(&self) -> bool {
        false
    }
}

/// Immediately returns after `start()` (used by tests / dry lifecycle checks).
pub struct ImmediateRunLoop;

impl EngineRunLoop for ImmediateRunLoop {
    fn run(&mut self, _engine: &mut EngineHandle, _max_runtime_ms: Option<u64>) -> Result<(), String> {
        Ok(())
    }
}

// ───────────────────────────── application ─────────────────────────────

pub struct EngineApp<'a> {
    pub repo: &'a dyn EngineExperimentRepo,
    pub lock_fs: &'a dyn LockFs,
    pub lock_process: &'a dyn LockProcess,
    pub clock: &'a dyn eng_traits::Clock,
    pub output: &'a dyn EngineOutput,
    pub ports_factory: &'a dyn EnginePortsFactory,
    pub run_loop: &'a mut dyn EngineRunLoop,
}

fn status_reason(status: &str) -> &'static str {
    match status {
        "running" => "已在运行中",
        "completed" => "已完成",
        "failed" => "启动失败",
        "stopped" => "已停止",
        _ => "状态异常",
    }
}

fn row_str(row: &Value, key: &str) -> String {
    row.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn virtual_initial_balance(row: &Value) -> Option<f64> {
    let v = row
        .get("config")
        .and_then(|c| c.get("virtual"))
        .and_then(|v| v.get("initialBalance"))
        .map(richer_engine::config::to_js_number);
    match v {
        Some(n) if n.is_finite() && n != 0.0 => Some(n),
        _ => Some(100.0),
    }
}

impl<'a> EngineApp<'a> {
    fn iso(&self) -> String {
        self.clock.now_iso()
    }

    fn update_status(&self, id: &str, patch: &Value) -> Result<(), String> {
        self.repo.update_status(id, patch).map_err(|e| e.to_string())
    }

    /// JS `run-engine.js` / `main.js` graceful shutdown log before `stop()`.
    fn log_graceful_stop_start(&self, signal: Option<StopSignal>) {
        match signal {
            Some(sig) => self
                .output
                .stdout(&format!("收到 {}，开始优雅停止…\n", sig.name())),
            None => self.output.stdout("收到停止请求，开始优雅停止…\n"),
        }
    }

    fn log_graceful_stop_done(&self) {
        self.output.stdout("优雅停止完成\n");
    }

    fn run_result_json(
        &self,
        id: &str,
        mode: EngineMode,
        kind: EngineKind,
        final_status: &str,
        stop_signal: Option<StopSignal>,
    ) -> String {
        let mut out = json!({
            "ok": true,
            "experimentId": id,
            "tradingMode": mode.as_str(),
            "engineKind": kind.as_str(),
            "finalStatus": final_status,
        });
        if let Some(sig) = stop_signal {
            // Additive observability field (absent on normal max-runtime /
            // immediate-loop exits so the existing JSON contract is unchanged).
            out["stoppedBySignal"] = json!(sig.name());
        }
        format!("{out}\n")
    }

    fn print_startup_failure(&self, msg: &str) {
        // QA N1-R: malformed private keys are echoed by the ethers-parity
        // error text; redact before writing to stderr (production run-engine
        // stderr is often redirected to a log file). Non-key errors unchanged.
        let safe = richer_engine::r#abstract::live::redact_private_key_echo(msg);
        self.output
            .stderr(&format!("\n❌ 启动失败: {}\n\n", safe));
    }

    fn startup_fail(&self, id: &str, msg: &str, lock_held: bool) -> i32 {
        self.startup_fail_mode(id, msg, lock_held, false)
    }

    /// Startup failure path. `--dry-run` must never write experiment status
    /// (print + release lock + exit 1 only).
    fn startup_fail_mode(&self, id: &str, msg: &str, lock_held: bool, dry_run: bool) -> i32 {
        self.print_startup_failure(msg);
        if lock_held {
            let _ = release_experiment_lock(self.lock_fs, id);
        }
        if !dry_run {
            let patch = build_startup_failed_patch(self.clock);
            if let Err(e) = self.update_status(id, &patch) {
                self.output
                    .stderr(&format!("更新实验状态失败: {}\n", e));
            }
        }
        EXIT_STARTUP_FAILED
    }

    fn run_status(&self, id: &str) -> i32 {
        match self.repo.load(id) {
            Ok(row) => {
                let out = json!({
                    "experimentId": id,
                    "status": row.get("status").cloned().unwrap_or(Value::Null),
                    "tradingMode": row.get("trading_mode").cloned().unwrap_or(Value::Null),
                    "experimentName": row.get("experiment_name").cloned().unwrap_or(Value::Null),
                });
                self.output.stdout(&format!("{out}\n"));
                EXIT_OK
            }
            Err(RepoErr::NotFound) => {
                self.output.stderr(&format!("实验不存在: {id}\n"));
                EXIT_STARTUP_FAILED
            }
            Err(RepoErr::Db(m)) => {
                self.output.stderr(&format!("实验加载失败: {m}\n"));
                EXIT_STARTUP_FAILED
            }
        }
    }

    pub fn run(&mut self, args: &EngineCliArgs) -> i32 {
        let id = args.experiment_id.as_str();
        if args.status {
            return self.run_status(id);
        }
        let acquired_at = self.iso();
        let lock = match acquire_experiment_lock(id, self.lock_fs, self.lock_process, &acquired_at) {
            Ok(v) => v,
            Err(e) => return self.startup_fail_mode(id, &e, false, args.dry_run),
        };
        if let AcquireResult::Denied(denied) = lock {
            self.print_startup_failure(&lock_denied_message(&denied));
            return EXIT_STARTUP_FAILED; // lock refusal never touches experiment status
        }

        let row = match self.repo.load(id) {
            Ok(row) => row,
            Err(RepoErr::NotFound) => {
                return self.startup_fail_mode(id, &format!("实验不存在: {id}"), true, args.dry_run)
            }
            Err(RepoErr::Db(m)) => {
                return self
                    .startup_fail_mode(id, &format!("实验加载失败: {m}"), true, args.dry_run)
            }
        };

        let trading_mode = row_str(&row, "trading_mode");
        let mode = match trading_mode.as_str() {
            "virtual" => EngineMode::Virtual,
            "live" => EngineMode::Live,
            "backtest" => {
                return self.startup_fail_mode(
                    id,
                    &format!("实验 {id} 是 backtest 模式（请使用 richer backtest，而不是 engine）"),
                    true,
                    args.dry_run,
                )
            }
            other => {
                return self.startup_fail_mode(
                    id,
                    &format!("实验 {id} 的 trading_mode 非法: {other:?}（仅支持 virtual / live）"),
                    true,
                    args.dry_run,
                )
            }
        };

        if args.virtual_only && mode == EngineMode::Live {
            // run-engine.js parity: live experiments are refused before any
            // initialize/start and without touching experiment status.
            let msg = format!(
                "live 实验不能用 run-engine 启动（实验 {id}）；请使用 richer-cli engine -e {id} --approve-live（legacy JS：node main.js start-experiment）"
            );
            self.print_startup_failure(&msg);
            let _ = release_experiment_lock(self.lock_fs, id);
            return EXIT_STARTUP_FAILED;
        }

        if mode == EngineMode::Live {
            if args.test_mode {
                self.print_startup_failure(
                    "LIVE_TEST_MODE_REFUSED: 测试模式禁止启动 live 实验（绝不发真实交易）",
                );
                let _ = release_experiment_lock(self.lock_fs, id);
                return EXIT_LIVE_APPROVAL_REQUIRED;
            }
            if !args.approve_live {
                self.print_startup_failure(
                    "LIVE_APPROVAL_REQUIRED: live 模式默认禁止启动；确认钱包/策略/额度后请显式传 --approve-live",
                );
                let _ = release_experiment_lock(self.lock_fs, id);
                return EXIT_LIVE_APPROVAL_REQUIRED;
            }
        }

        let status_now = row_str(&row, "status");
        if status_now != "initializing" {
            if args.force {
                // main.js: ExperimentFactory.updateStatus(id, 'initializing') —
                // payload only `{status}`; failure is non-fatal there too.
                // `--dry-run` never writes status (skip this reset too).
                if !args.dry_run {
                    if let Err(e) = self.update_status(id, &json!({ "status": "initializing" })) {
                        self.output
                            .stderr(&format!("置 initializing 失败（继续启动）: {e}\n"));
                    }
                }
            } else {
                let msg = format!(
                    "实验{}，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。",
                    status_reason(&status_now)
                );
                return self.startup_fail_mode(id, &msg, true, args.dry_run);
            }
        }

        let kind = engine_kind_for_row(&row);
        let ports = match self.ports_factory.build(&row, mode, kind) {
            Ok(p) => p,
            Err(e) => return self.startup_fail_mode(id, &e, true, args.dry_run),
        };
        // run-engine.js does not pass initialBalance (default 100); main.js
        // (`engine` / `start-experiment`) honors config.virtual.initialBalance.
        let initial_balance = if mode == EngineMode::Virtual && !args.virtual_only {
            virtual_initial_balance(&row)
        } else {
            None
        };
        let mut engine = EngineHandle::new(kind, mode, ports, initial_balance);
        if let Err(e) = engine.initialize(id) {
            return self.startup_fail_mode(id, e.message(), true, args.dry_run);
        }

        if args.dry_run {
            let out = json!({
                "ok": true,
                "dryRun": true,
                "initialized": true,
                "experimentId": id,
                "tradingMode": mode.as_str(),
                "engineKind": kind.as_str(),
                "platforms": engine.platforms(),
                "status": engine.status().as_str(),
            });
            self.output.stdout(&format!("{out}\n"));
            let _ = release_experiment_lock(self.lock_fs, id);
            return EXIT_OK;
        }

        // Signal arrived while starting up (lock/load/initialize): mirror
        // run-engine.js (`engine.stop()` -> release lock -> exit 0). The
        // engine has not been started yet (`is_stopped=true`), so stop() is a
        // clean no-op and experiment status is left untouched (never started).
        if self.run_loop.stop_requested() {
            let stop_signal = self.run_loop.stop_signal();
            self.log_graceful_stop_start(stop_signal);
            engine.stop();
            let _ = release_experiment_lock(self.lock_fs, id);
            self.log_graceful_stop_done();
            let out = self.run_result_json(
                id,
                mode,
                kind,
                engine.status().as_str(),
                stop_signal,
            );
            self.output.stdout(&out);
            return EXIT_OK;
        }

        // main.js parity (OQ-M5-14): status is written to running before
        // start(); engine.start() writes running again (started_at overwritten,
        // stopped_at null). run-engine.js does NOT pre-write (start() writes
        // running once). Failure of this pre-write is non-fatal.
        if !args.virtual_only {
            // main.js uses ExperimentFactory.updateStatus('running'):
            // {status, started_at, stopped_at:null} WITHOUT updated_at.
            let running_patch = json!({
                "status": "running",
                "started_at": self.iso(),
                "stopped_at": Value::Null,
            });
            if let Err(e) = self.update_status(id, &running_patch) {
                self.output
                    .stderr(&format!("更新实验状态失败（start 将重试）: {e}\n"));
            }
        }
        if let Err(e) = engine.start() {
            return self.startup_fail(id, e.message(), true);
        }
        let loop_res = self.run_loop.run(&mut engine, args.max_runtime_ms);
        let stop_signal = self.run_loop.stop_signal();
        if stop_signal.is_some() {
            self.log_graceful_stop_start(stop_signal);
        }
        // Red-line stop order (eventWriter -> senderResolver -> collectors,
        // pending cleanup, final snapshot, status=stopped) is owned by
        // `AbstractEngine::stop`; the signal path shares the exact same
        // stop + lock-release sequence as `--max-runtime-ms`.
        engine.stop();
        if stop_signal.is_some() {
            self.log_graceful_stop_done();
        }
        let _ = release_experiment_lock(self.lock_fs, id);
        match loop_res {
            Ok(()) => {
                let out = self.run_result_json(
                    id,
                    mode,
                    kind,
                    engine.status().as_str(),
                    stop_signal,
                );
                self.output.stdout(&out);
                EXIT_OK
            }
            Err(e) => {
                self.output.stderr(&format!("引擎运行循环失败: {e}\n"));
                EXIT_STARTUP_FAILED
            }
        }
    }
}

// Alias to keep the RepoError match syntax readable without importing both
// trait and enum at module scope.
use richer_engine::traits::RepoError as RepoErr;

// ───────────────────────────── production timer / loop ─────────────────────────────

#[derive(Default)]
struct RealTimerState {
    next_handle: TimerHandle,
    timers: Vec<(TimerHandle, f64, String, TimerKind)>,
}

/// Shared production timer scheduler (self-rearming engine intervals are
/// implemented as one-shot timers, so only `set_timeout` is needed). The CLI
/// loop pops due timers and feeds them back via `engine.on_engine_timer`.
#[derive(Clone, Default)]
pub struct SharedRealTimer {
    state: Arc<Mutex<RealTimerState>>,
}

impl SharedRealTimer {
    pub fn new() -> Self {
        Self::default()
    }
    fn now_ms() -> f64 {
        richer_core::Clock::now_ms(&richer_core::SystemClock)
    }
    pub fn pop_due(&self, now_ms: f64) -> Option<FiredTimer> {
        let mut g = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut best: Option<(usize, TimerHandle, f64, String, TimerKind)> = None;
        for (idx, (handle, due, token, kind)) in g.timers.iter().enumerate() {
            if *due <= now_ms {
                let better = match &best {
                    None => true,
                    Some((_, bh, bdue, _, _)) => {
                        *due < *bdue || (*due == *bdue && *handle < *bh)
                    }
                };
                if better {
                    best = Some((idx, *handle, *due, token.clone(), *kind));
                }
            }
        }
        match best {
            Some((idx, handle, due, token, kind)) => {
                g.timers.remove(idx);
                Some(FiredTimer {
                    handle,
                    token,
                    kind,
                    fired_at: if now_ms > due { now_ms } else { due },
                })
            }
            None => None,
        }
    }
}

impl TimerScheduler for SharedRealTimer {
    fn set_timeout(&mut self, delay_ms: TimeMs, token: String, kind: TimerKind) -> TimerHandle {
        let mut g = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.next_handle += 1;
        let handle = g.next_handle;
        let due = match normalize_timeout_delay(delay_ms) {
            Some(d) => Self::now_ms() + d,
            None => f64::INFINITY,
        };
        g.timers.push((handle, due, token, kind));
        handle
    }

    fn clear_timeout(&mut self, handle: TimerHandle) {
        let mut g = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.timers.retain(|(h, _, _, _)| *h != handle);
    }
}

/// Production run loop: fires due engine timers, pumps the collector host +
/// external watcher + ordered FA events via `pump_host`, sleeps. Runs until
/// `max_runtime_ms` elapses (None = run until a graceful stop signal or
/// external termination). SIGINT/SIGTERM are observed through the lock-free
/// `signal` flag at the top of each iteration (worst-case latency
/// `poll_interval_ms`, default 50ms); the handler itself never drives the
/// engine or allocates. A second signal force-exits inside the handler.
///
/// `stop_flag` / `stop_signal` are optional test/embedding hooks: when
/// `stop_flag` is set, the loop stops as if that signal had been received.
pub struct RealRunLoop {
    pub timer: SharedRealTimer,
    pub poll_interval_ms: u64,
    /// Injectable stop flag (tests / embedding); `None` in production (only
    /// process SIGINT/SIGTERM are observed).
    pub stop_flag: Option<Arc<AtomicBool>>,
    /// Signal label reported for `stop_flag`; defaults to `SIGINT` when set
    /// without a label. Ignored when `stop_flag` is `None`.
    pub stop_signal: Option<StopSignal>,
}

impl RealRunLoop {
    pub fn new(timer: SharedRealTimer, poll_interval_ms: u64) -> Self {
        Self {
            timer,
            poll_interval_ms,
            stop_flag: None,
            stop_signal: None,
        }
    }
}

impl EngineRunLoop for RealRunLoop {
    fn run(&mut self, engine: &mut EngineHandle, max_runtime_ms: Option<u64>) -> Result<(), String> {
        if max_runtime_ms == Some(0) {
            return Ok(());
        }
        let start = richer_core::Clock::now_ms(&richer_core::SystemClock);
        loop {
            if self.stop_requested() {
                break;
            }
            let now = richer_core::Clock::now_ms(&richer_core::SystemClock);
            while let Some(fired) = self.timer.pop_due(now) {
                engine.on_engine_timer(&fired);
            }
            engine.pump_host();
            if self.stop_requested() {
                break;
            }
            if let Some(max) = max_runtime_ms {
                if now - start >= max as f64 {
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(self.poll_interval_ms));
        }
        Ok(())
    }

    fn stop_signal(&self) -> Option<StopSignal> {
        let injected = self
            .stop_flag
            .as_ref()
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false);
        if injected {
            Some(self.stop_signal.unwrap_or(StopSignal::SigInt))
        } else {
            crate::signal::current_stop_signal()
        }
    }

    fn stop_requested(&self) -> bool {
        self.stop_signal().is_some()
    }
}

// ───────────────────────────── production wiring ─────────────────────────────

fn resolve_rpc_url(env: &dyn EnvConfig) -> String {
    if let Some(u) = env.get_env("ANKR_HTTP_RPC_URL").filter(|s| !s.is_empty()) {
        return u;
    }
    if let Some(k) = env.get_env("ANKR_API_KEY").filter(|s| !s.is_empty()) {
        return format!("https://rpc.ankr.com/bsc/{k}");
    }
    if let Some(ws) = env.get_env("ANKR_WS_URL").filter(|s| !s.is_empty()) {
        let prefix = "wss://rpc.ankr.com/bsc/ws/";
        if let Some(rest) = ws.strip_prefix(prefix) {
            let rest = rest.strip_suffix('/').unwrap_or(rest);
            if !rest.is_empty() {
                return format!("https://rpc.ankr.com/bsc/{rest}");
            }
        }
    }
    "https://bsc-dataseed1.binance.org/".to_string()
}

/// Production ports factory (safe curl PostgREST + RPC + trader factory + gate
/// services + Telegram/sinks). Non-dry-run builds the real M4 production
/// collector host (`CollectorRuntime` with ThreadedWsTransport / safe-curl RPC /
/// PostgREST DB / shared SenderResolver + WssEventWriter) through
/// `richer_engine::abstract::collector_bridge` (shared FA, ordered host ops for
/// TokenPool + engine callbacks, host pump each loop iteration) and the
/// production external-market watcher factory.
///
/// `GateServices` are built dynamically by the engine after resolving the
/// strategy pack (`gate_services_factory`), so flags come from the real pack
/// `modules` (never build-time all-false defaults); dry-run construction is
/// zero-I/O (`ProdGateServicesFactory { dry_run: true }` uses the no-op DB
/// seam, no collectors built/started).
pub struct ProductionPortsFactory {
    pub store: PostgrestStore,
    pub base_root: Value,
    pub env: StdEnvConfig,
    pub dry_run: bool,
    pub timer: SharedRealTimer,
}

impl EnginePortsFactory for ProductionPortsFactory {
    fn build(
        &self,
        row: &Value,
        mode: EngineMode,
        kind: EngineKind,
    ) -> Result<EnginePorts, String> {
        let experiment_id = row_str(row, "id");
        let config = row
            .get("config")
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        // Dry-run build is side-effect free: no curl spawn / no extra DB GET /
        // no collector connections. GateServices are built dynamically by the
        // engine right after it resolves the strategy pack (see
        // `gate_services_factory` below), so `GateModuleFlags` come from the
        // real pack `modules` (never all-false defaults) and construction stays
        // zero-I/O.
        let ws_merged = merged_ws_config(&self.base_root, kind.ws_section(), Some(&config));

        let fa_cfg_value = json!({
            "fourmemeWs": ws_merged,
            "maintainClassifierTracks": false,
        });
        let fa_cfg = richer_fa::FaConfig::from_json(&fa_cfg_value);
        let shared_state = Arc::new(Mutex::new(richer_fa::SharedFaState::default()));
        let fa = richer_fa::FactorAggregator::new(fa_cfg, shared_state);

        // Shared clock/logger/FA adapters so engine ports and the collector host
        // observe one FA, one clock and one log stream.
        let engine_clock_rc: Rc<dyn eng_traits::Clock> = Rc::new(SystemEngineClock);
        let engine_logger_rc: Rc<dyn eng_traits::Logger> =
            Rc::new(StdLogger { prefix: experiment_id.clone() });
        let collector_clock: Rc<dyn richer_collector::sinks::Clock> =
            Rc::new(CollectorClockFromEngine::new(engine_clock_rc.clone()));
        let collector_logger: Rc<dyn richer_collector::sinks::Logger> =
            Rc::new(CollectorLoggerFromEngine::new(engine_logger_rc.clone()));
        let shared_fa = SharedFa::new(fa, collector_clock.clone(), collector_logger.clone());
        let live_roster_loader = crate::engine_rosters::LiveFaRosterLoader {
            store: self.store.clone(),
            fa: shared_fa.inner_handle(),
            logger: engine_logger_rc.clone(),
        };

        // Production collector host (non-dry-run only). Construction is still
        // zero-I/O: ThreadedWsTransport/CurlRpc/SupabaseDbClient do not open
        // sockets/processes until start/pump. Missing Supabase config fails
        // loud (never silently degrade to UnavailableDb and lose tick/event
        // rows).
        let mut hosted_collectors: Option<HostedCollectorRuntime> = None;
        let mut prod_external_factory: Option<ProdExternalMarketFactory> = None;
        if !self.dry_run {
            let collector_env = self.env.to_collector_env();
            let platform_str = config
                .get("platform")
                .and_then(|v| v.as_str())
                .unwrap_or("fourmeme");
            let platforms = richer_collector::collector::resolve_collector_platforms(platform_str)
                .map_err(|e| format!("COLLECTOR_HOST_PLATFORM_ERROR: {e}"))?;
            let mut full_map = Map::new();
            for p in &platforms {
                let section = merged_ws_config(&self.base_root, p.section_key(), Some(&config));
                full_map.insert(p.section_key().to_string(), section);
            }
            let full_config = Value::Object(full_map);

            let db = richer_collector::adapters::SupabaseDbClient::from_env(&collector_env)
                .map_err(|e| format!("{COLLECTOR_HOST_DB_CONFIG_ERROR}: {e}"))?;
            let shared_db =
                richer_collector::collector_host::SharedDbClient::new(Box::new(db));
            let event_writer = richer_collector::collector_host::EventWriterHandle::new(
                richer_collector::wss_event_writer::WssEventWriter::new(Default::default()),
                shared_db.handle(),
                collector_clock.clone(),
                collector_logger.clone(),
            );
            let sr_cfg = richer_collector::config::SenderResolveConfig::from_json(
                self.base_root.get("senderResolve"),
            );
            let resolver = if sr_cfg.enabled {
                let mut r = richer_collector::sender_resolver::SenderResolver::new(
                    sr_cfg,
                    collector_env.clone(),
                    collector_clock.clone(),
                    collector_logger.clone(),
                    None,
                );
                // Resolver fallback RPCs (block prefetch / single-tx lookup) run
                // on background workers so a slow dataseed call never stalls the
                // collector pump loop (JS awaits asynchronously).
                let queue = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
                r.set_provider_factory(
                    richer_collector::rpc::async_http_provider_factory(queue.clone()),
                );
                r.enable_async_provider_results(queue);
                Some(r)
            } else {
                None
            };
            let db_factory_handle = shared_db.clone();
            let ws_factory = richer_collector::collector_host::production_ws_factory();
            let rpc_factory = richer_collector::collector_host::production_rpc_factory(
                collector_env.clone(),
                full_config.clone(),
            );
            let hosted = HostedCollectorRuntime::build(
                HostedCollectorConfig {
                    platforms,
                    full_config,
                    env: collector_env.clone(),
                    clock: collector_clock.clone(),
                    logger: collector_logger.clone(),
                    sleeper: Rc::new(richer_collector::sinks::ThreadSleeper),
                    ws_factory,
                    rpc_factory,
                    db_factory: Box::new(move |_p| {
                        Some(Box::new(db_factory_handle.handle())
                            as Box<dyn richer_collector::sinks::DbClient>)
                    }),
                    latency_factory: Box::new(|_p| {
                        Box::new(richer_collector::sinks::NoopLatency)
                            as Box<dyn richer_collector::sinks::LatencySink>
                    }),
                    resolver,
                    event_writer: Some(event_writer),
                },
                &shared_fa,
            )
            .map_err(|e| format!("COLLECTOR_HOST_BUILD_ERROR: {e}"))?;
            prod_external_factory = Some(ProdExternalMarketFactory::from_engine_clock(
                collector_env,
                engine_clock_rc.clone(),
                engine_logger_rc.clone(),
            ));
            hosted_collectors = Some(hosted);
        }

        let rpc_url = resolve_rpc_url(&self.env);
        let live_clock: Arc<dyn richer_engine::r#abstract::live::adapters::LiveClock> =
            Arc::new(SystemLiveClock);
        let rpc_arc: Arc<HttpChainRpc<SafeCurlTransport>> = Arc::new(HttpChainRpc::new(
            rpc_url.clone(),
            SafeCurlTransport::new(),
            live_clock.clone(),
        ));
        let adapters_rpc: Arc<dyn ChainRpc> = rpc_arc.clone();
        let latency: Arc<dyn LatencySink> = Arc::new(NoopLatencySink);
        let three_logger: Arc<dyn ThreeArgLogger> = Arc::new(StdThreeArgLogger);
        let trader_factory = ProdTraderFactory::new(
            adapters_rpc.clone(),
            live_clock.clone(),
            three_logger.clone(),
            latency,
            Arc::new(Secp256k1WalletFactory::new()),
        );
        let price_oracle = RpcPriceOracle::new(adapters_rpc);
        let chain_rpc = HttpChainRpc::new(rpc_url, SafeCurlTransport::new(), live_clock.clone());

        let tg_cfg = if mode == EngineMode::Live {
            self.base_root
                .get("telegram")
                .and_then(|t| t.get("liveAlerts"))
                .cloned()
                .filter(|v| v.get("enabled") == Some(&Value::Bool(true)))
        } else {
            None
        };
        let notifier = match tg_cfg {
            Some(cfg) => {
                let mut n = TelegramNotifier::new(
                    &cfg,
                    &self.env,
                    Arc::new(CurlTelegramHttp::new()),
                    live_clock,
                    Arc::new(StdConsole),
                );
                let db: Arc<dyn richer_engine::support::telegram::TelegramDb> =
                    Arc::new(self.store.clone());
                n.set_db_manager(db);
                Some(n)
            }
            None => None,
        };
        let alert_sink = ProdAlertSink {
            logger: three_logger.clone(),
            experiment_id: experiment_id.clone(),
            notifier,
        };
        let event_store: Arc<dyn richer_engine::r#abstract::live::adapters::EventStore> =
            Arc::new(self.store.clone());
        let event_logger: Arc<dyn richer_engine::support::event::EventLogger> =
            Arc::new(StdThreeArgLogger);
        let event_service =
            ExperimentEventService::new(Some(event_store), &self.env, event_logger);
        let event_sink = ProdEventSink {
            service: Arc::new(event_service),
        };

        let mut ports = EnginePorts::new(
            Box::new(EngineClockPort::new(engine_clock_rc.clone())),
            Box::new(SystemIdGenerator::new()),
            Box::new(EngineLoggerPort::new(engine_logger_rc.clone())),
            Box::new(self.timer.clone()),
            Box::new(SystemSleeper),
            shared_fa.engine_fa(),
        );
        ports.strategy_pack_repo = Some(Box::new(self.store.clone()));
        ports.signal_repo = Some(Box::new(self.store.clone()));
        ports.lifecycle_repo = Some(Box::new(self.store.clone()));
        ports.trade_repo = Some(Box::new(self.store.clone()));
        ports.token_repo = Some(Box::new(self.store.clone()));
        ports.experiment_repo = Some(Box::new(self.store.clone()));
        ports.snapshot_repo = Some(Box::new(self.store.clone()));
        ports.market_regime_repo = Some(Box::new(self.store.clone()));
        ports.observation_repo = Some(Box::new(self.store.clone()));
        ports.wss_event_repo = Some(Box::new(self.store.clone()));
        ports.event_sink = Some(Box::new(event_sink));
        ports.alert_sink = Some(Box::new(alert_sink));
        ports.gate_services_factory = Some(Box::new(ProdGateServicesFactory {
            store: self.store.clone(),
            dry_run: self.dry_run,
        }));
        if let Some(hosted) = hosted_collectors {
            ports.collectors = hosted.collectors();
            ports.event_writer = hosted.event_writer_port();
            ports.sender_resolver = hosted.sender_resolver_port();
        }
        ports.external_market_factory = match prod_external_factory {
            Some(f) => Some(Box::new(f)),
            None => Some(Box::new(UnavailableExternalMarketFactory)),
        };
        ports.price_oracle = Some(Box::new(price_oracle));
        ports.chain_rpc = Some(Box::new(chain_rpc));
        ports.fresh_wallet_loader = Some(Box::new(self.store.clone()));
        ports.fa_roster_loader = Some(Box::new(live_roster_loader));
        ports.live_trader_factory = Some(Box::new(trader_factory));
        ports.wallet_decryptor = Some(Box::new(CryptoUtils::from_env(&self.env, None)));
        ports.env = Some(Box::new(self.env.clone()));
        ports.executor_repo = Some(Box::new(self.store.clone()));
        ports.manual_store = Some(Box::new(self.store.clone()));
        // B-LIVE-2: stats interval / stop-exit timer needs a production
        // `StatsProvider` (JS `_calculateAndSaveStats` builds
        // `ExperimentStatsService` on demand; leaving this `None` makes every
        // stats tick log `[ERROR] 计算统计数据失败: 统计服务未注入`).
        ports.stats_provider = Some(Box::new(crate::engine_stats::ProdStatsProvider::new(
            self.store.clone(),
            engine_clock_rc,
        )));
        ports.base_root = self.base_root.clone();
        Ok(ports)
    }
}

fn load_prod_base_config(path: &str) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str::<Value>(&text)
            .map_err(|e| format!("解析 {path} 失败: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(format!("缺少 base 配置文件: {path}"))
        }
        Err(e) => Err(format!("读取 {path} 失败: {e}")),
    }
}

/// Production CLI entry (`richer-cli engine` / `run-engine` / `start-experiment`).
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    run_cli_subcommand_with(args, false)
}

pub fn run_cli_subcommand_with(args: &[String], virtual_only: bool) -> i32 {
    let parsed = match parse_engine_args_with(args, virtual_only) {
        Ok(ParsedEngineArgs::Help) => {
            println!("{ENGINE_USAGE}");
            return EXIT_OK;
        }
        Ok(ParsedEngineArgs::Run(a)) => a,
        Err(e) => {
            eprintln!("{e}");
            return EXIT_USAGE;
        }
    };
    let output = StdEngineOutput;
    let env_path = parsed
        .env_file
        .clone()
        .unwrap_or_else(|| "config/.env".to_string());
    let env = StdEnvConfig::from_process().with_dotenv_file(&env_path);
    let mut parsed = parsed;
    parsed.test_mode = resolve_test_mode(&env);
    if parsed.test_mode && !parsed.status && !parsed.dry_run {
        // Test mode still allows virtual/dry-run; live is refused inside run().
    }
    let base_root = if parsed.status {
        // --status is read-only and never needs the engine base config.
        Value::Object(Map::new())
    } else {
        let base_path = parsed
            .base_config_path
            .clone()
            .unwrap_or_else(|| "config/default.json".to_string());
        match load_prod_base_config(&base_path) {
            Ok(v) => v,
            Err(e) => {
                output.stderr(&format!("\n❌ 启动失败: {e}\n\n"));
                return EXIT_STARTUP_FAILED;
            }
        }
    };
    let store = match PostgrestStore::from_env(&env) {
        Ok(s) => s,
        Err(e) => {
            output.stderr(&format!("\n❌ 启动失败: DB 配置错误: {e}\n\n"));
            return EXIT_STARTUP_FAILED;
        }
    };
    let timer = SharedRealTimer::new();
    let factory = ProductionPortsFactory {
        store: store.clone(),
        base_root,
        env,
        dry_run: parsed.dry_run,
        timer: timer.clone(),
    };
    let mut run_loop = RealRunLoop::new(timer, 50);
    // Signal handlers cover the whole long-running engine path (lock ->
    // initialize -> start -> loop -> stop). dry-run / --status are short and
    // keep default signal behavior (not installed, never block). A handler
    // install failure is a warning: the engine still runs and stops via
    // --max-runtime-ms / normal completion.
    let _signal_guard = if parsed.dry_run || parsed.status {
        None
    } else {
        match crate::signal::install() {
            Ok(guard) => Some(guard),
            Err(e) => {
                output.stderr(&format!(
                    "⚠️ 信号处理注册失败（SIGINT/SIGTERM 优雅退出不可用，仍可运行）: {e}\n"
                ));
                None
            }
        }
    };
    let clock = SystemEngineClock;
    let mut app = EngineApp {
        repo: &store,
        lock_fs: &crate::instance_lock::StdLockFs,
        lock_process: &crate::instance_lock::StdLockProcess,
        clock: &clock,
        output: &output,
        ports_factory: &factory,
        run_loop: &mut run_loop,
    };
    app.run(&parsed)
}

