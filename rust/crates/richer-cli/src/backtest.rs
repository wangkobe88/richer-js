//! R5 single-task entry (`richer-cli backtest -e <id> --force`), mirroring
//! `main.js start-experiment` startup semantics (tick-cache-writebuffer-stats
//! §5.4.1/§5.4.3, backtest-engine §1.4):
//! - lock refusal => exit 1 without touching experiment status;
//! - load/initialize/startup failure => release lock + status failed + exit 1;
//! - replay internal failure (StartOutcome::ReplayFailed) => ERROR log, status
//!   failed (no stopped_at), exit 0 (JS parity; runner fails on ERROR/no stats);
//! - success completed => status completed, exit 0.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use richer_backtest::config::BacktestConfig;
use richer_backtest::determinism::{
    Clock, ClockSite, IdGenerator, SystemIdGenerator, SystemSiteClock,
};
use richer_backtest::engine::{
    BacktestEngine, BacktestEngineOptions, BACKTEST_UNIMPLEMENTED_CODE,
    BACKTEST_UNIMPLEMENTED_MESSAGE,
};
use richer_backtest::gate0::{check_gate0, json_value_to_js_val, Gate0Input};
use richer_backtest::js_json::JsonValue;
use richer_strategy::PackRow;

use crate::instance_lock::{
    acquire_experiment_lock, lock_denied_message, release_experiment_lock, AcquireResult, LockFs,
    LockProcess,
};
use crate::logger::{FileLogger, LogOutput};
use crate::runner::dispatch::resolve_richer_bin;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BacktestArgs {
    pub experiment_id: String,
    pub force: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedBacktestArgs {
    Help,
    Run(BacktestArgs),
}

pub const BACKTEST_USAGE: &str = "用法: richer-cli backtest -e <实验id> [--force]\n  -e, --experiment-id <id>  实验 id（argv 含 id，满足实例锁 OS cmdline 互操作）\n  --force                   非 initializing 时置 initializing 后启动（不清旧 signals/trades）";

pub fn parse_backtest_args(args: &[String]) -> Result<ParsedBacktestArgs, String> {
    let mut experiment_id: Option<String> = None;
    let mut force = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        match a {
            "-h" | "--help" | "help" => return Ok(ParsedBacktestArgs::Help),
            "--force" => {
                force = true;
                i += 1;
            }
            "-e" | "--experiment-id" => {
                let Some(v) = args.get(i + 1) else {
                    return Err(format!("参数 {} 缺少实验 id\n{}", a, BACKTEST_USAGE));
                };
                experiment_id = Some(v.clone());
                i += 2;
            }
            other => {
                if let Some(v) = other.strip_prefix("--experiment-id=") {
                    if v.is_empty() {
                        return Err(format!(
                            "参数 --experiment-id= 缺少实验 id\n{}",
                            BACKTEST_USAGE
                        ));
                    }
                    experiment_id = Some(v.to_string());
                    i += 1;
                } else if let Some(v) = other.strip_prefix("-e=") {
                    if v.is_empty() {
                        return Err(format!("参数 -e= 缺少实验 id\n{}", BACKTEST_USAGE));
                    }
                    experiment_id = Some(v.to_string());
                    i += 1;
                } else if other == "--experiment" {
                    return Err(
                        "不再支持 --experiment（请使用 -e / --experiment-id）".to_string(),
                    );
                } else {
                    return Err(format!("未知参数: {}\n{}", other, BACKTEST_USAGE));
                }
            }
        }
    }
    match experiment_id {
        Some(id) if !id.is_empty() => Ok(ParsedBacktestArgs::Run(BacktestArgs {
            experiment_id: id,
            force,
        })),
        _ => Err(format!("缺少实验 id（-e / --experiment-id）\n{}", BACKTEST_USAGE)),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExperimentRecord {
    pub id: String,
    pub experiment_name: Option<String>,
    pub status: String,
    pub trading_mode: String,
    pub config: JsonValue,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusUpdate {
    pub status: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub stopped_at: Option<String>,
}

impl StatusUpdate {
    pub fn to_json(&self) -> serde_json::Value {
        let mut m = serde_json::Map::new();
        m.insert("status".into(), serde_json::json!(self.status));
        m.insert("updated_at".into(), serde_json::json!(self.updated_at));
        if let Some(s) = &self.started_at {
            m.insert("started_at".into(), serde_json::json!(s));
        }
        if let Some(s) = &self.stopped_at {
            m.insert("stopped_at".into(), serde_json::json!(s));
        }
        serde_json::Value::Object(m)
    }
}

pub trait ExperimentRepository: Send + Sync {
    fn load_experiment(&self, id: &str) -> Result<Option<ExperimentRecord>, String>;
    fn update_status(&self, id: &str, update: &StatusUpdate) -> Result<(), String>;
    fn load_strategy_pack(&self, strategy_id: &str) -> Result<Option<PackRow>, String>;
}

/// Startup-context injected into the engine (T2/T3 seam).
pub struct EngineInitContext<'a> {
    pub record: &'a ExperimentRecord,
    pub repo: &'a dyn ExperimentRepository,
    pub base_config: Option<&'a JsonValue>,
    pub env_frozen: bool,
    pub clock: &'a dyn Clock,
    pub ids: &'a dyn IdGenerator,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineStartError {
    pub code: String,
    pub message: String,
}

impl EngineStartError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        EngineStartError {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartOutcome {
    Completed,
    /// Replay-internal failure swallowed by the engine: status failed, ERROR
    /// logged, no stats marker, process still exits 0 (JS parity).
    ReplayFailed(String),
}

pub trait BacktestEngineRun: Send + Sync {
    fn initialize(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError>;
    fn start(&self) -> Result<StartOutcome, EngineStartError>;
}

/// M2 skeleton engine: runs T1 Gate 0 + config validation + strategy pack
/// strict resolver, then returns an explicit unimplemented-main-loop error.
pub struct SkeletonEngine {
    pub clock: Arc<dyn Clock>,
    pub ids: Arc<dyn IdGenerator>,
    pub base_config: Option<JsonValue>,
    pub env_frozen: bool,
    pub cache_dir: PathBuf,
    validated: Mutex<Option<BacktestConfig>>,
}

impl SkeletonEngine {
    pub fn new(
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdGenerator>,
        base_config: Option<JsonValue>,
        env_frozen: bool,
        cache_dir: PathBuf,
    ) -> SkeletonEngine {
        SkeletonEngine {
            clock,
            ids,
            base_config,
            env_frozen,
            cache_dir,
            validated: Mutex::new(None),
        }
    }

    pub fn validated_config(&self) -> Option<BacktestConfig> {
        self.validated.lock().ok().and_then(|g| g.clone())
    }
}

impl BacktestEngineRun for SkeletonEngine {
    fn initialize(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError> {
        let cfg_js = json_value_to_js_val(&ctx.record.config);
        // ① config-phase Gate 0 checks (E1 -> E5 -> E6 -> E7 -> E8) precede any
        // strategy pack DB read (r4 fixed order).
        let config_only = Gate0Input::new(&cfg_js, None);
        check_gate0(&config_only)
            .map_err(|e| EngineStartError::new(&e.code, e.message))?;

        let strategy_id = match ctx.record.config.get("strategyId") {
            Some(v) if v.truthy() => Some(v.js_to_string()),
            _ => None,
        };
        let experiment_id_js = richer_strategy::JsVal::String(ctx.record.id.clone());
        let resolved = if let Some(sid) = &strategy_id {
            let row = ctx.repo.load_strategy_pack(sid).map_err(|e| {
                EngineStartError::new(
                    "BACKTEST_STRATEGY_PACK_READ_FAILED",
                    format!("[T202] 策略包解析失败（strategyId={}）: {}", sid, e),
                )
            })?;
            let Some(row) = row else {
                return Err(EngineStartError::new(
                    "BACKTEST_STRATEGY_PACK_INVALID",
                    format!("[T202] 策略包解析失败（strategyId={}）: 未找到", sid),
                ));
            };
            let pack_input = richer_backtest::gate0::Gate0PackInput::from_definition(Some(
                &row.definition,
            ));
            let gate_input = Gate0Input {
                experiment_config: &cfg_js,
                pack: Some(&pack_input),
                platforms: None,
                has_gang_token_meta: false,
            };
            // ② ③ ④: E2 non-v2 + E2b unified-v2 completeness + E3/E4 leg fields.
            check_gate0(&gate_input)
                .map_err(|e| EngineStartError::new(&e.code, e.message))?;
            let resolved_at = self
                .clock
                .now_iso(ClockSite::StrategyResolvedAt)
                .map_err(|e| EngineStartError::new("BACKTEST_CLOCK_ERROR", e.0))?;
            let deps = richer_strategy::PackResolveDeps {
                pack_row: Some(PackRow {
                    id: row.id.clone(),
                    name: row.name.clone(),
                    version: row.version.clone(),
                    definition: row.definition.clone(),
                }),
                pack_error: None,
                module_versions: richer_strategy::strategy::ModuleVersionProvider::baseline(),
                fa_keys: richer_strategy::FactorKeySets::baseline().fa,
                resolved_at,
            };
            let r = richer_strategy::resolve_strategy_pack_strict(&cfg_js, &experiment_id_js, &deps)
                .map_err(|e| EngineStartError::new("BACKTEST_STRATEGY_PACK_INVALID", format!("{}", e)))?;
            Some(r)
        } else {
            // No strategyId: still run the pure resolver so T202 embedded legs /
            // "没有配置交易策略" fail-fast match JS (r4 ⑤–⑧).
            let deps = richer_strategy::PackResolveDeps {
                pack_row: None,
                pack_error: None,
                module_versions: richer_strategy::strategy::ModuleVersionProvider::baseline(),
                fa_keys: richer_strategy::FactorKeySets::baseline().fa,
                resolved_at: String::new(),
            };
            let r = richer_strategy::resolve_strategy_pack_strict(&cfg_js, &experiment_id_js, &deps)
                .map_err(|e| EngineStartError::new("BACKTEST_STRATEGY_PACK_INVALID", format!("{}", e)))?;
            if r.early_return {
                return Err(EngineStartError::new(
                    "BACKTEST_STRATEGY_PACK_INVALID",
                    format!(
                        "实验 {} 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。",
                        ctx.record.id
                    ),
                ));
            }
            Some(r)
        };
        let _ = resolved;

        let validated = parse_config_for_engine(
            &ctx.record.config,
            self.base_config.as_ref(),
            self.env_frozen,
        )
        .map_err(|e| EngineStartError::new("BACKTEST_CONFIG_INVALID", e.0))?;
        let mut cfg = validated;
        cfg.experiment_id = Some(ctx.record.id.clone());
        if let Ok(mut guard) = self.validated.lock() {
            *guard = Some(cfg.clone());
        }
        // First-batch loading seam is exposed by `BacktestEngine::build_load_config`
        // + `BacktestEngine::load_ticks` (needs a DB-backed `TickQueryClient`).
        // Main replay loop (T2–T7/T9) is not implemented in this batch: call the
        // entry and surface its explicit error/exit code.
        let engine = BacktestEngine::new(BacktestEngineOptions {
            clock: self.clock.clone(),
            ids: self.ids.clone(),
            base_config: self.base_config.clone(),
            env_frozen: self.env_frozen,
            cache_dir: self.cache_dir.clone(),
        });
        match engine.run_main_loop() {
            Ok(()) => Err(EngineStartError::new(
                BACKTEST_UNIMPLEMENTED_CODE,
                BACKTEST_UNIMPLEMENTED_MESSAGE,
            )),
            Err(e) => Err(EngineStartError::new(
                e.code(),
                format!("{}（exit={}）", e.message(), e.exit_code()),
            )),
        }
    }

    fn start(&self) -> Result<StartOutcome, EngineStartError> {
        Err(EngineStartError::new(
            BACKTEST_UNIMPLEMENTED_CODE,
            BACKTEST_UNIMPLEMENTED_MESSAGE,
        ))
    }
}

fn parse_config_for_engine(
    config: &JsonValue,
    base: Option<&JsonValue>,
    env_frozen: bool,
) -> Result<BacktestConfig, richer_backtest::config::ConfigError> {
    richer_backtest::config::parse_backtest_config(config, base, env_frozen)
}

pub struct BacktestApp<'a> {
    pub repo: &'a dyn ExperimentRepository,
    pub engine: &'a dyn BacktestEngineRun,
    pub lock_fs: &'a dyn LockFs,
    pub lock_process: &'a dyn LockProcess,
    pub clock: &'a dyn Clock,
    pub logger: &'a FileLogger<'a>,
    pub output: &'a dyn LogOutput,
    pub base_config: Option<JsonValue>,
    pub env_frozen: bool,
}

fn reason_for_status(status: &str) -> &'static str {
    match status {
        "running" => "已在运行中",
        "completed" => "已完成",
        "failed" => "启动失败",
        "stopped" => "已停止",
        _ => "状态异常",
    }
}

impl<'a> BacktestApp<'a> {
    fn print_startup_failure(&self, msg: &str) {
        self.output
            .print_stderr(&format!("\n❌ 启动失败: {}\n\n", msg));
    }

    fn iso(&self, site: ClockSite) -> Result<String, String> {
        self.clock.now_iso(site).map_err(|e| e.0)
    }

    fn update_failed(&self, id: &str) -> Result<(), String> {
        let updated_at = self.iso(ClockSite::ExperimentStatusUpdatedAt)?;
        self.repo.update_status(
            id,
            &StatusUpdate {
                status: "failed".to_string(),
                updated_at,
                started_at: None,
                stopped_at: None, // failed 不写 stopped_at (C6)
            },
        )
    }

    fn startup_fail(&self, id: &str, msg: &str, release_lock: bool) -> i32 {
        self.print_startup_failure(msg);
        if release_lock {
            let _ = release_experiment_lock(self.lock_fs, id);
        }
        let _ = self.update_failed(id);
        1
    }

    pub fn run(&self, args: &BacktestArgs) -> i32 {
        let id = args.experiment_id.as_str();
        let acquired_at = match self.iso(ClockSite::ObservationOnly) {
            Ok(s) => s,
            Err(e) => {
                self.print_startup_failure(&e);
                return 1;
            }
        };
        let lock = match acquire_experiment_lock(id, self.lock_fs, self.lock_process, &acquired_at) {
            Ok(v) => v,
            Err(e) => return self.startup_fail(id, &e, true),
        };
        if let AcquireResult::Denied(denied) = lock {
            self.print_startup_failure(&lock_denied_message(&denied));
            return 1; // lock refusal never touches experiment status
        }

        let record = match self.repo.load_experiment(id) {
            Ok(Some(r)) => r,
            Ok(None) => {
                return self.startup_fail(id, &format!("实验不存在: {}", id), true)
            }
            Err(e) => return self.startup_fail(id, &e, true),
        };
        if record.status != "initializing" {
            if args.force {
                let updated_at = match self.iso(ClockSite::ExperimentStatusUpdatedAt) {
                    Ok(s) => s,
                    Err(e) => return self.startup_fail(id, &e, true),
                };
                let res = self.repo.update_status(
                    id,
                    &StatusUpdate {
                        status: "initializing".to_string(),
                        updated_at,
                        started_at: None,
                        stopped_at: None,
                    },
                );
                if let Err(e) = res {
                    return self.startup_fail(id, &e, true);
                }
            } else {
                let msg = format!(
                    "实验{}，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。",
                    reason_for_status(&record.status)
                );
                return self.startup_fail(id, &msg, true);
            }
        }

        if record.trading_mode != "backtest" {
            let msg = format!(
                "实验 {} 不是 backtest 模式（trading_mode={}）",
                id, record.trading_mode
            );
            return self.startup_fail(id, &msg, true);
        }
        let ctx = EngineInitContext {
            record: &record,
            repo: self.repo,
            base_config: self.base_config.as_ref(),
            env_frozen: self.env_frozen,
            clock: self.clock,
            ids: &NoopIds,
        };
        if let Err(e) = self.engine.initialize(&ctx) {
            return self.startup_fail(id, &e.message, true);
        }

        // running: updated_at and started_at are two independent Date calls.
        let updated_at = match self.iso(ClockSite::ExperimentStatusUpdatedAt) {
            Ok(s) => s,
            Err(e) => return self.startup_fail(id, &e, true),
        };
        let started_at = match self.iso(ClockSite::ExperimentStatusStartedAt) {
            Ok(s) => s,
            Err(e) => return self.startup_fail(id, &e, true),
        };
        if let Err(e) = self.repo.update_status(
            id,
            &StatusUpdate {
                status: "running".to_string(),
                updated_at,
                started_at: Some(started_at),
                stopped_at: None,
            },
        ) {
            return self.startup_fail(id, &e, true);
        }

        match self.engine.start() {
            Ok(StartOutcome::Completed) => {
                let updated_at = match self.iso(ClockSite::ExperimentStatusUpdatedAt) {
                    Ok(s) => s,
                    Err(e) => {
                        self.logger
                            .error(Some(id), "", &format!("更新实验状态失败: {}", e));
                        return 0;
                    }
                };
                let mut final_status_set = false;
                match self.iso(ClockSite::ExperimentStatusStoppedAt) {
                    Ok(stopped_at) => {
                        match self.repo.update_status(
                            id,
                            &StatusUpdate {
                                status: "completed".to_string(),
                                updated_at,
                                started_at: None,
                                stopped_at: Some(stopped_at),
                            },
                        ) {
                            Ok(()) => final_status_set = true,
                            Err(e) => {
                                self.logger
                                    .error(Some(id), "", &format!("更新实验状态失败: {}", e));
                            }
                        }
                    }
                    Err(e) => {
                        self.logger
                            .error(Some(id), "", &format!("更新实验状态失败: {}", e));
                    }
                }
                if final_status_set {
                    self.logger.info(Some(id), "", "实验终态: completed");
                }
                0
            }
            Ok(StartOutcome::ReplayFailed(msg)) => {
                self.logger
                    .error(Some(id), "", &format!("❌ 回放执行失败: {}", msg));
                match self.update_failed(id) {
                    Ok(()) => {
                        self.logger.info(Some(id), "", "实验终态: failed");
                    }
                    Err(e) => {
                        self.logger
                            .error(Some(id), "", &format!("更新实验状态失败: {}", e));
                    }
                }
                0 // JS parity: replay internal failure exits 0; runner judges via ERROR/no stats
            }
            Err(e) => self.startup_fail(id, &e.message, true),
        }
    }
}

struct NoopIds;

impl IdGenerator for NoopIds {
    fn next_id(&self, kind: richer_backtest::determinism::IdKind) -> Result<String, richer_backtest::determinism::ClockError> {
        Ok(format!("{}-unimplemented", kind.name()))
    }
    fn next_u64(&self, _kind: richer_backtest::determinism::IdKind) -> Result<u64, richer_backtest::determinism::ClockError> {
        Ok(0)
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Production wiring
// ─────────────────────────────────────────────────────────────────────────────

/// Production DB repository is not wired in this batch (richer-supabase HTTP
/// transport lands in M6/integration); every call fails loudly with a stable
/// message instead of pretending an experiment was loaded.
pub struct UnavailableRepository;

impl ExperimentRepository for UnavailableRepository {
    fn load_experiment(&self, _id: &str) -> Result<Option<ExperimentRecord>, String> {
        Err(
            "BACKTEST_DB_UNAVAILABLE: 生产 DB 适配未接入（richer-supabase HTTP 传输待 M6/integration-dev）；请通过注入 ExperimentRepository 的集成测试运行"
                .to_string(),
        )
    }
    fn update_status(&self, _id: &str, _update: &StatusUpdate) -> Result<(), String> {
        Err("BACKTEST_DB_UNAVAILABLE: 生产 DB 适配未接入".to_string())
    }
    fn load_strategy_pack(&self, _strategy_id: &str) -> Result<Option<PackRow>, String> {
        Err("BACKTEST_DB_UNAVAILABLE: 生产 DB 适配未接入".to_string())
    }
}

/// Load `config/default.json` (base config) for wsSection shallow merge. Missing
/// file -> `None` (tests / minimal trees); malformed file is a startup error.
pub fn load_base_config_file(path: &str) -> Result<Option<JsonValue>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => match richer_backtest::js_json::parse_json(&text) {
            Ok(v) => Ok(Some(v)),
            Err(e) => Err(format!("解析 {} 失败: {}", path, e)),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取 {} 失败: {}", path, e)),
    }
}

/// Production CLI entry for `richer-cli backtest`.
pub fn run_backtest_cli(args: &[String]) -> i32 {
    let parsed = match parse_backtest_args(args) {
        Ok(ParsedBacktestArgs::Help) => {
            println!("{}", BACKTEST_USAGE);
            return 0;
        }
        Ok(ParsedBacktestArgs::Run(a)) => a,
        Err(e) => {
            eprintln!("{}", e);
            return 1;
        }
    };
    let _ = resolve_richer_bin(None);
    let clock = SystemSiteClock;
    let clock_arc: Arc<dyn Clock> = Arc::new(SystemSiteClock);
    let ids: Arc<dyn IdGenerator> = Arc::new(SystemIdGenerator);
    let log_clock = crate::logger::SystemLogClock;
    let output = crate::logger::StdLogOutput;
    let logger = FileLogger::new("./logs", parsed.experiment_id.clone(), &log_clock, &output);
    let env_frozen = std::env::var("BACKTEST_TICK_CACHE_FROZEN")
        .map(|v| v == "1")
        .unwrap_or(false);
    let base_config = match load_base_config_file("config/default.json") {
        Ok(v) => v,
        Err(e) => {
            eprintln!("\n❌ 启动失败: {}\n", e);
            return 1;
        }
    };
    let engine = SkeletonEngine::new(
        clock_arc,
        ids,
        base_config.clone(),
        env_frozen,
        PathBuf::from("data/tick-cache/backtest"),
    );
    let repo = UnavailableRepository;
    let app = BacktestApp {
        repo: &repo,
        engine: &engine,
        lock_fs: &crate::instance_lock::StdLockFs,
        lock_process: &crate::instance_lock::StdLockProcess,
        clock: &clock,
        logger: &logger,
        output: &output,
        base_config,
        env_frozen,
    };
    app.run(&parsed)
}
