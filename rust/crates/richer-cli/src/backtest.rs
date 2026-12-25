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
    validate_pack_standard, BacktestEngine, BacktestEngineOptions, BACKTEST_UNIMPLEMENTED_CODE,
    BACKTEST_UNIMPLEMENTED_MESSAGE,
};
use richer_backtest::gate0::{
    check_gate0_config, check_gate0_legs, check_gate0_modules, json_value_to_js_val, Gate0Input,
};
use richer_backtest::js_json::JsonValue;
use richer_strategy::PackRow;

use crate::instance_lock::{
    acquire_experiment_lock, lock_denied_message, release_experiment_lock, AcquireResult, LockFs,
    LockProcess,
};
use crate::logger::{FileLogger, LogOutput};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BacktestArgs {
    pub experiment_id: String,
    pub force: bool,
    pub dry_run: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedBacktestArgs {
    Help,
    Run(BacktestArgs),
}

pub const BACKTEST_USAGE: &str = "用法: richer-cli backtest -e <实验id> [--force] [--dry-run]\n  -e, --experiment-id <id>  实验 id（argv 含 id，满足实例锁 OS cmdline 互操作）\n  --force                   非 initializing 时置 initializing 后启动（不清旧 signals/trades）\n  --dry-run                 只加载 + 策略包/Gate0/配置校验；不写状态、不启动回放";

pub fn parse_backtest_args(args: &[String]) -> Result<ParsedBacktestArgs, String> {
    let mut experiment_id: Option<String> = None;
    let mut force = false;
    let mut dry_run = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        match a {
            "-h" | "--help" | "help" => return Ok(ParsedBacktestArgs::Help),
            "--force" => {
                force = true;
                i += 1;
            }
            "--dry-run" => {
                dry_run = true;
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
            dry_run,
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

/// Tri-state field in an `experiments` UPDATE payload: JS update objects
/// distinguish an absent key from an explicit `null` (`running` clears stale
/// `stopped_at` with `stopped_at: null`) from an ISO string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StatusField {
    Omitted,
    Null,
    Value(String),
}

impl StatusField {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            StatusField::Value(s) => Some(s.as_str()),
            _ => None,
        }
    }
    pub fn is_omitted(&self) -> bool {
        matches!(self, StatusField::Omitted)
    }
    pub fn is_null(&self) -> bool {
        matches!(self, StatusField::Null)
    }
}

/// Exact `experiments` UPDATE payload (JS source order: status, updated_at,
/// started_at, stopped_at). Mirrors:
/// - `_updateExperimentStatus('running')`: `{status, updated_at, started_at, stopped_at:null}`
/// - `_updateExperimentStatus('completed'|'stopped')`: `{status, updated_at, stopped_at}`
/// - `_updateExperimentStatus('failed')` (replay internal): `{status, updated_at}` (no stopped_at)
/// - `ExperimentFactory.updateStatus('initializing')`: `{status}` only
/// - `ExperimentFactory.updateStatus('failed')` (main.js startup catch): `{status, stopped_at}`
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusUpdate {
    pub status: String,
    pub updated_at: Option<String>,
    pub started_at: StatusField,
    pub stopped_at: StatusField,
}

impl StatusUpdate {
    /// `ExperimentFactory.updateStatus(id, 'initializing')`: payload only
    /// `{status:'initializing'}` (no updated_at, no Date call).
    pub fn initializing() -> StatusUpdate {
        StatusUpdate {
            status: "initializing".to_string(),
            updated_at: None,
            started_at: StatusField::Omitted,
            stopped_at: StatusField::Omitted,
        }
    }

    /// `_updateExperimentStatus('running')`: updated_at + started_at are two
    /// independent Date calls; `stopped_at: null` explicitly clears stale value.
    pub fn running(updated_at: String, started_at: String) -> StatusUpdate {
        StatusUpdate {
            status: "running".to_string(),
            updated_at: Some(updated_at),
            started_at: StatusField::Value(started_at),
            stopped_at: StatusField::Null,
        }
    }

    /// `ExperimentFactory.updateStatus(id, 'failed')` from main.js startup
    /// catch: `{status:'failed', stopped_at}` (no updated_at; JS calls
    /// `new Date()` twice, the second overwrites stopped_at).
    pub fn startup_failed(stopped_at: String) -> StatusUpdate {
        StatusUpdate {
            status: "failed".to_string(),
            updated_at: None,
            started_at: StatusField::Omitted,
            stopped_at: StatusField::Value(stopped_at),
        }
    }

    /// `_updateExperimentStatus('failed')` replay-internal terminal state:
    /// `{status:'failed', updated_at}` with NO stopped_at (Q-STATUS-FAILED).
    pub fn replay_failed(updated_at: String) -> StatusUpdate {
        StatusUpdate {
            status: "failed".to_string(),
            updated_at: Some(updated_at),
            started_at: StatusField::Omitted,
            stopped_at: StatusField::Omitted,
        }
    }

    /// `_updateExperimentStatus('completed')`: `{status, updated_at, stopped_at}`.
    pub fn completed(updated_at: String, stopped_at: String) -> StatusUpdate {
        StatusUpdate {
            status: "completed".to_string(),
            updated_at: Some(updated_at),
            started_at: StatusField::Omitted,
            stopped_at: StatusField::Value(stopped_at),
        }
    }

    pub fn updated_at(&self) -> Option<&str> {
        self.updated_at.as_deref()
    }
    pub fn started_at(&self) -> Option<&str> {
        self.started_at.as_str()
    }
    pub fn stopped_at(&self) -> Option<&str> {
        self.stopped_at.as_str()
    }
    pub fn has_updated_at(&self) -> bool {
        self.updated_at.is_some()
    }
    pub fn has_stopped_at(&self) -> bool {
        !self.stopped_at.is_omitted()
    }

    pub fn to_json(&self) -> serde_json::Value {
        let mut m = serde_json::Map::new();
        m.insert("status".into(), serde_json::json!(self.status));
        if let Some(u) = &self.updated_at {
            m.insert("updated_at".into(), serde_json::json!(u));
        }
        match &self.started_at {
            StatusField::Omitted => {}
            StatusField::Null => {
                m.insert("started_at".into(), serde_json::Value::Null);
            }
            StatusField::Value(s) => {
                m.insert("started_at".into(), serde_json::json!(s));
            }
        }
        match &self.stopped_at {
            StatusField::Omitted => {}
            StatusField::Null => {
                m.insert("stopped_at".into(), serde_json::Value::Null);
            }
            StatusField::Value(s) => {
                m.insert("stopped_at".into(), serde_json::json!(s));
            }
        }
        serde_json::Value::Object(m)
    }
}

pub trait ExperimentRepository: Send + Sync {
    fn load_experiment(&self, id: &str) -> Result<Option<ExperimentRecord>, String>;
    fn update_status(&self, id: &str, update: &StatusUpdate) -> Result<(), String>;
    fn load_strategy_pack(&self, strategy_id: &str) -> Result<Option<PackRow>, String>;
    /// Best-effort `config.strategyResolved` audit writeback (non-fatal).
    ///
    /// Mirrors JS `ExperimentFactory.updateConfig(expId, merged)`:
    /// `exists()` pre-check first (any error => false => `实验不存在`), then
    /// PATCH `{config, updated_at}` where `updated_at` is `new Date().toISOString()`
    /// read from the injected Clock (`ClockSite::ExperimentConfigUpdatedAt`).
    fn update_config(
        &self,
        _id: &str,
        _config: &serde_json::Value,
        _clock: &dyn Clock,
    ) -> Result<(), String> {
        Ok(())
    }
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

pub trait BacktestEngineRun {
    fn initialize(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError>;
    fn start(&self) -> Result<StartOutcome, EngineStartError>;
    /// Validation-only dry-run (no writes / no start). Default delegates to initialize.
    fn dry_run(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError> {
        self.initialize(ctx)
    }
    /// True when the engine's replay sink already writes terminal status/stats
    /// (`completed`/`failed` + `experiments.stats`) inside `start()`; BacktestApp
    /// then avoids a duplicate write (spec §5.2.5 "不双写").
    fn terminal_status_handled_by_engine(&self) -> bool {
        false
    }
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
        check_gate0_config(&config_only)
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
            // ③④: E2 non-v2 + E2b unified-v2 completeness (before resolveModules).
            check_gate0_modules(&gate_input)
                .map_err(|e| EngineStartError::new(&e.code, e.message))?;
            // ⑤⑥: standard validation (`resolveModules`/`assertModuleKey` +
            // pointType/sell-leg/leg-binding checks) BEFORE E3/E4, using the
            // real strategy_library row + real experiment id (B7) so error
            // messages carry authentic name/version/id. Uses a placeholder
            // resolved_at so an invalid pack consumes no clock.
            validate_pack_standard(&cfg_js, Some(&ctx.record.id), Some(&row), &row.definition)
                .map_err(|e| EngineStartError::new(e.code(), e.message()))?;
            // ⑦: E3/E4 leg fields (after standard validation).
            check_gate0_legs(&gate_input)
                .map_err(|e| EngineStartError::new(&e.code, e.message))?;
            // ⑧: assemble resolved pack with injected resolvedAt clock.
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
    pub logger: &'a dyn richer_backtest::logging::Logger,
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

    /// Replay-internal `_updateExperimentStatus('failed')`: `{status, updated_at}`
    /// and NO stopped_at (Q-STATUS-FAILED).
    fn update_failed(&self, id: &str) -> Result<(), String> {
        let updated_at = self.iso(ClockSite::ExperimentStatusUpdatedAt)?;
        self.repo
            .update_status(id, &StatusUpdate::replay_failed(updated_at))
    }

    /// Startup failure via main.js catch → `ExperimentFactory.updateStatus(id,'failed')`:
    /// payload `{status:'failed', stopped_at}` (no updated_at). JS evaluates
    /// `new Date().toISOString()` twice for stopped_at; the second value wins,
    /// so consume two `ExperimentStatusStoppedAt` clock readings exactly.
    fn update_failed_startup(&self, id: &str) -> Result<(), String> {
        let _first_stopped_at = self.iso(ClockSite::ExperimentStatusStoppedAt)?;
        let stopped_at = self.iso(ClockSite::ExperimentStatusStoppedAt)?;
        self.repo
            .update_status(id, &StatusUpdate::startup_failed(stopped_at))
    }

    fn startup_fail_mode(&self, id: &str, msg: &str, release_lock: bool, dry_run: bool) -> i32 {
        self.print_startup_failure(msg);
        if release_lock {
            let _ = release_experiment_lock(self.lock_fs, id);
        }
        if !dry_run {
            let _ = self.update_failed_startup(id);
        }
        1
    }

    fn startup_fail(&self, id: &str, msg: &str, release_lock: bool) -> i32 {
        self.startup_fail_mode(id, msg, release_lock, false)
    }

    pub fn run(&self, args: &BacktestArgs) -> i32 {
        let id = args.experiment_id.as_str();
        let dry_run = args.dry_run;
        let acquired_at = match self.iso(ClockSite::ObservationOnly) {
            Ok(s) => s,
            Err(e) => {
                self.print_startup_failure(&e);
                return 1;
            }
        };
        let lock = match acquire_experiment_lock(id, self.lock_fs, self.lock_process, &acquired_at) {
            Ok(v) => v,
            Err(e) => return self.startup_fail_mode(id, &e, true, dry_run),
        };
        if let AcquireResult::Denied(denied) = lock {
            self.print_startup_failure(&lock_denied_message(&denied));
            return 1; // lock refusal never touches experiment status
        }

        let record = match self.repo.load_experiment(id) {
            Ok(Some(r)) => r,
            Ok(None) => {
                return self.startup_fail_mode(id, &format!("实验不存在: {}", id), true, dry_run)
            }
            Err(e) => return self.startup_fail_mode(id, &e, true, dry_run),
        };
        if record.status != "initializing" {
            if args.force {
                // JS main.js: `await experimentFactory.updateStatus(id,'initializing')`
                // → payload `{status:'initializing'}` only (no updated_at, no
                // Date call); updateStatus catches its own DB error and returns
                // false and main.js does NOT abort on failure. --dry-run never
                // writes status.
                if !dry_run {
                    let _ = self.repo.update_status(id, &StatusUpdate::initializing());
                }
            } else {
                let msg = format!(
                    "实验{}，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。",
                    reason_for_status(&record.status)
                );
                return self.startup_fail_mode(id, &msg, true, dry_run);
            }
        }

        if record.trading_mode != "backtest" {
            let msg = format!(
                "实验 {} 不是 backtest 模式（trading_mode={}）",
                id, record.trading_mode
            );
            return self.startup_fail_mode(id, &msg, true, dry_run);
        }
        let ctx = EngineInitContext {
            record: &record,
            repo: self.repo,
            base_config: self.base_config.as_ref(),
            env_frozen: self.env_frozen,
            clock: self.clock,
            ids: &NoopIds,
        };
        if dry_run {
            if let Err(e) = self.engine.dry_run(&ctx) {
                return self.startup_fail_mode(id, &e.message, true, true);
            }
            let out = serde_json::json!({
                "ok": true,
                "dryRun": true,
                "initialized": true,
                "experimentId": id,
                "tradingMode": "backtest",
            });
            self.output.print_stdout(&format!("{}\n", out));
            let _ = release_experiment_lock(self.lock_fs, id);
            return 0;
        }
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
        if let Err(e) = self
            .repo
            .update_status(id, &StatusUpdate::running(updated_at, started_at))
        {
            // JS `_updateExperimentStatus` catches its own DB error (log only,
            // never throws) — startup continues with the replay loop.
            self.logger.log(
                richer_backtest::logging::LogLevel::Error,
                Some(id),
                "",
                &format!("更新实验状态失败: {}", e),
            );
        }

        let terminal_handled = self.engine.terminal_status_handled_by_engine();
        match self.engine.start() {
            Ok(StartOutcome::Completed) => {
                if terminal_handled {
                    return 0;
                }
                let updated_at = match self.iso(ClockSite::ExperimentStatusUpdatedAt) {
                    Ok(s) => s,
                    Err(e) => {
                        self.logger.log(
                            richer_backtest::logging::LogLevel::Error,
                            Some(id),
                            "",
                            &format!("更新实验状态失败: {}", e),
                        );
                        return 0;
                    }
                };
                let mut final_status_set = false;
                match self.iso(ClockSite::ExperimentStatusStoppedAt) {
                    Ok(stopped_at) => {
                        match self
                            .repo
                            .update_status(id, &StatusUpdate::completed(updated_at, stopped_at))
                        {
                            Ok(()) => final_status_set = true,
                            Err(e) => {
                                self.logger.log(
                                    richer_backtest::logging::LogLevel::Error,
                                    Some(id),
                                    "",
                                    &format!("更新实验状态失败: {}", e),
                                );
                            }
                        }
                    }
                    Err(e) => {
                        self.logger.log(
                            richer_backtest::logging::LogLevel::Error,
                            Some(id),
                            "",
                            &format!("更新实验状态失败: {}", e),
                        );
                    }
                }
                if final_status_set {
                    self.logger.log(
                        richer_backtest::logging::LogLevel::Info,
                        Some(id),
                        "",
                        "实验终态: completed",
                    );
                }
                0
            }
            Ok(StartOutcome::ReplayFailed(msg)) => {
                if terminal_handled {
                    return 0;
                }
                self.logger.log(
                    richer_backtest::logging::LogLevel::Error,
                    Some(id),
                    "",
                    &format!("❌ 回放执行失败: {}", msg),
                );
                match self.update_failed(id) {
                    Ok(()) => {
                        self.logger.log(
                            richer_backtest::logging::LogLevel::Info,
                            Some(id),
                            "",
                            "实验终态: failed",
                        );
                    }
                    Err(e) => {
                        self.logger.log(
                            richer_backtest::logging::LogLevel::Error,
                            Some(id),
                            "",
                            &format!("更新实验状态失败: {}", e),
                        );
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

/// Production PostgREST repository backed by the shared safe-curl adapter
/// (`richer-engine::r#abstract::live::adapters::prod::PostgrestStore`).
pub struct PostgrestExperimentRepository {
    pub store: richer_engine::r#abstract::live::adapters::prod::PostgrestStore,
}

fn parse_js_json(value: &serde_json::Value) -> Result<JsonValue, String> {
    let text = serde_json::to_string(value).map_err(|e| format!("序列化 JSON 失败: {e}"))?;
    richer_backtest::js_json::parse_json(&text)
}

impl ExperimentRepository for PostgrestExperimentRepository {
    fn load_experiment(&self, id: &str) -> Result<Option<ExperimentRecord>, String> {
        use richer_engine::traits::ExperimentRepo;
        match ExperimentRepo::load(&self.store, id) {
            Ok(row) => {
                let config_v = row.get("config").cloned().unwrap_or(serde_json::Value::Null);
                let config = parse_js_json(&config_v)?;
                Ok(Some(ExperimentRecord {
                    id: id.to_string(),
                    experiment_name: row
                        .get("experiment_name")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    status: row
                        .get("status")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    trading_mode: row
                        .get("trading_mode")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    config,
                }))
            }
            Err(richer_engine::traits::RepoError::NotFound) => Ok(None),
            Err(richer_engine::traits::RepoError::Db(m)) => Err(m),
        }
    }

    fn update_status(&self, id: &str, update: &StatusUpdate) -> Result<(), String> {
        use richer_engine::traits::ExperimentRepo;
        let patch = update.to_json();
        ExperimentRepo::update_status(&self.store, id, &patch).map_err(|e| e.to_string())
    }

    fn update_config(
        &self,
        id: &str,
        config: &serde_json::Value,
        clock: &dyn Clock,
    ) -> Result<(), String> {
        use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
        // JS `ExperimentFactory.exists(id)`: `select('id').eq('id', id).single()`
        // — any query error (including row missing / multiple rows) => false.
        let exists = match self.store.select_single(
            "experiments",
            &SelectSpec::new().columns("id").eq("id", id).limit(1),
        ) {
            Ok(Some(_)) => true,
            _ => false,
        };
        if !exists {
            return Err("实验不存在".to_string());
        }
        // JS `updated_at: new Date().toISOString()` evaluated only after the
        // exists check (missing experiment consumes zero Clock sites).
        let updated_at = clock
            .now_iso(ClockSite::ExperimentConfigUpdatedAt)
            .map_err(|e| e.0)?;
        let patch = serde_json::json!({ "config": config, "updated_at": updated_at });
        self.store
            .update_rows("experiments", &[PgFilter::eq("id", id)], &patch, false)
            .map(|_| ())
            .map_err(|e| e.message)
    }

    fn load_strategy_pack(&self, strategy_id: &str) -> Result<Option<PackRow>, String> {
        use richer_engine::traits::StrategyPackRepo;
        match StrategyPackRepo::find_by_id(&self.store, strategy_id) {
            Ok(Some(row)) => {
                let field = |k: &str| {
                    richer_strategy::JsVal::from_json_value(
                        row.get(k).unwrap_or(&serde_json::Value::Null),
                    )
                };
                Ok(Some(PackRow {
                    id: field("id"),
                    name: field("name"),
                    version: field("version"),
                    definition: field("definition"),
                }))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Fallback repository used only when production DB configuration is absent;
/// every call fails loudly with a stable message.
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
    let clock = SystemSiteClock;
    let clock_arc: Arc<dyn Clock> = Arc::new(SystemSiteClock);
    let ids: Arc<dyn IdGenerator> = Arc::new(SystemIdGenerator);
    let logger_owned = match FileLogger::new_owned(
        "./logs",
        parsed.experiment_id.clone(),
        Arc::new(crate::logger::SystemLogClock),
        Arc::new(crate::logger::StdLogOutput),
    ) {
        Ok(l) => Arc::new(l),
        Err(e) => {
            eprintln!("\n❌ 启动失败: 创建日志目录失败: {}\n", e);
            return 1;
        }
    };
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
    let env = richer_engine::r#abstract::live::adapters::prod::StdEnvConfig::from_process()
        .with_dotenv_file("config/.env");
    let store = match richer_engine::r#abstract::live::adapters::prod::PostgrestStore::from_env_concurrent(&env) {
        Ok(store) => store,
        Err(e) => {
            eprintln!("\n❌ 启动失败: DB 配置错误: {}\n", e);
            return 1;
        }
    };
    let db = richer_backtest::prod::PostgrestBacktestClient::new(store.clone());
    let logger_trait: Arc<dyn richer_backtest::logging::Logger> =
        logger_owned.clone() as Arc<dyn richer_backtest::logging::Logger>;
    let engine = crate::backtest_prod::ProdBacktestEngine::new(
        clock_arc,
        ids,
        base_config.clone(),
        env_frozen,
        PathBuf::from("data/tick-cache/backtest"),
        logger_trait,
        db,
        Arc::new(richer_backtest::runtime::ThreadSleeper),
    );
    let repo = PostgrestExperimentRepository { store };
    let logger_ref: &dyn richer_backtest::logging::Logger = &*logger_owned;
    let output = crate::logger::StdLogOutput;
    let app = BacktestApp {
        repo: &repo,
        engine: &engine,
        lock_fs: &crate::instance_lock::StdLockFs,
        lock_process: &crate::instance_lock::StdLockProcess,
        clock: &clock,
        logger: logger_ref,
        output: &output,
        base_config,
        env_frozen,
    };
    app.run(&parsed)
}
