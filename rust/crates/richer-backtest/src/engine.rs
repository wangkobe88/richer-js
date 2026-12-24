//! BacktestEngine M2 entry seam.
//!
//! Landed slices: M2-T1 (config/Gate0), M2-T2 (`data_sources`: token metadata
//! three channels, window trace, graduation loader/sidecars, promise-winner),
//! M2-T3 (`init`: strategy pack + backtest array assembly + load pipeline +
//! BlockClock wiring), M2-T4 (`replay`: main loop skeleton with real stage
//! ordering / registration / graduation consume / snapshots / prune / stop /
//! getStats; T5/T6 paths attach via `replay::LoopHooks`/`ReplaySink`).
//!
//! `run_main_loop` executes the real replay when a `ReplayEngine` is attached
//! (`attach_replay` / `run_replay`). On the legacy M2-T8 CLI skeleton path (no
//! replay attached) it stays fail-loud `UnimplementedMainLoop` (exit 1) until
//! the CLI wires full DB-backed initialization.
//!
//! Shared ownership aligned with M5 r4 (S6/S7/S8): `entry-premise` owner is
//! `richer-strategy`; FA→strategy frame conversion is owned solely by
//! `richer-engine::factor_adapter` (this crate never implements a second
//! adapter); shared abstract modules live in `richer-engine` and are consumed
//! one-way from `richer-backtest`.

use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use richer_strategy::strategy::value::JsVal;

use crate::config::{parse_backtest_config, BacktestConfig, ConfigError};
use crate::determinism::{Clock, IdGenerator};
use crate::engine_load::{load_wss_ticks, EngineLoadConfig, EngineLoadOutcome};
use crate::init::{
    build_backtest_strategy_bundle, run_load_pipeline, BacktestStrategyBundle, LoadPipelineInput,
    LoadPipelineOutcome,
};
use crate::replay::{ReplayEngine, ReplayRunOutcome};
use crate::gate0::{
    check_gate0_config, check_gate0_legs, check_gate0_modules, Gate0Error, Gate0Input,
    Gate0PackInput,
};
use crate::js_json::JsonValue;
use crate::logging::Logger;
use crate::runtime::Sleeper;
use crate::tick_cache::codec::TickCacheError;
use crate::tick_source::TickQueryClient;

pub const BACKTEST_UNIMPLEMENTED_CODE: &str = "BACKTEST_UNIMPLEMENTED";
pub const BACKTEST_UNIMPLEMENTED_EXIT_CODE: i32 = 1;
pub const BACKTEST_UNIMPLEMENTED_MESSAGE: &str =
    "BacktestEngine 主循环未实现（M2-T2..T7/T9 待 M3/M5 就绪；本批仅交付 M2-T1 配置/Gate0/覆盖矩阵与 M2-T8 跑批器/CLI 入口）";

#[derive(Debug, Clone, PartialEq)]
pub enum EngineError {
    Gate0(Gate0Error),
    Config(ConfigError),
    /// Standard strategy-pack resolution/validation error (M3 resolver,
    /// e.g. `resolveModules` unknown module/version or sell-leg debounce).
    StrategyPack(String),
    Load(TickCacheError),
    UnimplementedMainLoop,
}

impl EngineError {
    pub fn code(&self) -> &str {
        match self {
            EngineError::Gate0(e) => &e.code,
            EngineError::Config(_) => "BACKTEST_CONFIG_INVALID",
            EngineError::StrategyPack(_) => "BACKTEST_STRATEGY_PACK_INVALID",
            EngineError::Load(_) => "BACKTEST_LOAD_FAILED",
            EngineError::UnimplementedMainLoop => BACKTEST_UNIMPLEMENTED_CODE,
        }
    }

    /// Startup/initialize failures always exit 1 (spec §1.4 / §5.4.3 B7).
    /// Replay-internal failure is represented by `StartOutcome::ReplayFailed`
    /// (exit 0) on the CLI side, not as an `EngineError`.
    pub fn exit_code(&self) -> i32 {
        match self {
            EngineError::UnimplementedMainLoop => BACKTEST_UNIMPLEMENTED_EXIT_CODE,
            _ => 1,
        }
    }

    pub fn message(&self) -> String {
        match self {
            EngineError::Gate0(e) => e.message.clone(),
            EngineError::Config(e) => e.0.clone(),
            EngineError::StrategyPack(e) => e.clone(),
            EngineError::Load(e) => e.0.clone(),
            EngineError::UnimplementedMainLoop => BACKTEST_UNIMPLEMENTED_MESSAGE.to_string(),
        }
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}
impl std::error::Error for EngineError {}

/// `BacktestEngineOptions` deterministic injection (spec §7.2 A).
#[derive(Clone)]
pub struct BacktestEngineOptions {
    pub clock: Arc<dyn Clock>,
    pub ids: Arc<dyn IdGenerator>,
    pub base_config: Option<JsonValue>,
    pub env_frozen: bool,
    pub cache_dir: PathBuf,
}

pub struct BacktestEngine {
    pub id: String,
    pub options: BacktestEngineOptions,
    config: Mutex<Option<BacktestConfig>>,
    /// Attached M2-T4 replay engine (consumed by `run_main_loop`). `None` on
    /// the legacy M2-T8 CLI skeleton path (fail-loud `UnimplementedMainLoop`).
    replay: RefCell<Option<ReplayEngine>>,
    last_replay_outcome: RefCell<Option<ReplayRunOutcome>>,
}

impl BacktestEngine {
    pub fn new(options: BacktestEngineOptions) -> BacktestEngine {
        let id = match options.clock.now_ms(crate::determinism::ClockSite::EngineIdBootstrap) {
            Ok(ms) => format!("backtest_{}", ms),
            Err(_) => "backtest_0".to_string(),
        };
        BacktestEngine {
            id,
            options,
            config: Mutex::new(None),
            replay: RefCell::new(None),
            last_replay_outcome: RefCell::new(None),
        }
    }

    /// Startup validation order (abstract-engine r5 §3.6.2 / M2 §2.7 B fixed
    /// order): config(E1→E5→E6→E7→E8) → read pack → modules(E2→E2b) →
    /// `resolveModules`/standard pack validation → E3/E4 legs → config parse.
    /// E3/E4 must NOT run before standard validation.
    ///
    /// This legacy seam has no real `PackRow`/experiment id, so pack standard
    /// validation is limited to identifier-free `resolveModules` (unknown
    /// module/version) + pointType baseline check. Callers that have the real
    /// `strategy_library` row / experiment id must use
    /// [`BacktestEngine::validate_startup_with_pack`] so standard error
    /// messages (`[T263] 策略包 <name> v<version>`, `[T202] 实验 <id> ...`,
    /// pointType errors) carry the real identifiers.
    pub fn validate_startup(
        &self,
        experiment_config: &JsonValue,
        pack_definition: Option<&JsVal>,
        platforms: Option<&[String]>,
        has_gang_token_meta: bool,
    ) -> Result<BacktestConfig, EngineError> {
        self.validate_startup_inner(
            experiment_config,
            None,
            None,
            pack_definition,
            platforms,
            has_gang_token_meta,
        )
    }

    /// Same phased startup validation with the real `strategy_library` row and
    /// experiment id (B7): standard resolver errors use the real pack
    /// `name`/`version`/`id` and real experiment id — never fabricated values.
    pub fn validate_startup_with_pack(
        &self,
        experiment_config: &JsonValue,
        experiment_id: &str,
        pack_row: Option<&richer_strategy::PackRow>,
        pack_definition: Option<&JsVal>,
        platforms: Option<&[String]>,
        has_gang_token_meta: bool,
    ) -> Result<BacktestConfig, EngineError> {
        self.validate_startup_inner(
            experiment_config,
            Some(experiment_id),
            pack_row,
            pack_definition,
            platforms,
            has_gang_token_meta,
        )
    }

    fn validate_startup_inner(
        &self,
        experiment_config: &JsonValue,
        experiment_id: Option<&str>,
        pack_row: Option<&richer_strategy::PackRow>,
        pack_definition: Option<&JsVal>,
        platforms: Option<&[String]>,
        has_gang_token_meta: bool,
    ) -> Result<BacktestConfig, EngineError> {
        let cfg_js = crate::gate0::json_value_to_js_val(experiment_config);
        let effective_def = pack_row.map(|r| &r.definition).or(pack_definition);
        let pack = effective_def.map(|d| Gate0PackInput::from_definition(Some(d)));
        let input = Gate0Input {
            experiment_config: &cfg_js,
            pack: pack.as_ref(),
            platforms,
            has_gang_token_meta,
        };
        // ① config-phase Gate 0 (E1→E5→E6→E7→E8)
        check_gate0_config(&input).map_err(EngineError::Gate0)?;
        if let Some(def) = effective_def {
            // ③④ E2 non-v2 modules + E2b unified-v2 completeness (before resolveModules)
            check_gate0_modules(&input).map_err(EngineError::Gate0)?;
            // ⑤⑥ resolveModules / standard pack validation
            validate_pack_standard(&cfg_js, experiment_id, pack_row, def)?;
            // ⑦ E3/E4 leg fields (after standard validation)
            check_gate0_legs(&input).map_err(EngineError::Gate0)?;
        }
        let parsed = parse_backtest_config(
            experiment_config,
            self.options.base_config.as_ref(),
            self.options.env_frozen,
        )
        .map_err(EngineError::Config)?;
        if let Ok(mut guard) = self.config.lock() {
            *guard = Some(parsed.clone());
        }
        Ok(parsed)
    }

    pub fn config(&self) -> Option<BacktestConfig> {
        self.config.lock().ok().and_then(|g| g.clone())
    }

    /// Build the first-batch engine load config from validated startup fields.
    pub fn build_load_config(
        &self,
        cfg: &BacktestConfig,
        addresses: Vec<String>,
        experiment_id: Option<String>,
    ) -> EngineLoadConfig {
        EngineLoadConfig {
            platforms: cfg.platforms.clone(),
            addresses,
            source_experiment_id: cfg.source_experiment_id.clone(),
            tick_cache_scope_key: cfg.tick_cache_scope_key.clone(),
            case_collection_id: cfg.case_collection_id.clone(),
            token_address_filter: cfg.token_address_filter.clone(),
            cache_enabled: cfg.cache_enabled,
            force_refresh_cache: cfg.force_refresh_cache,
            frozen_tick_cache: cfg.frozen_tick_cache,
            config_frozen_tick_cache: cfg.frozen_tick_cache && !cfg.env_frozen,
            env_frozen: cfg.env_frozen,
            strip_sender_address: cfg.strip_sender_address,
            start_time_filter: cfg.start_time_ms,
            end_time_filter: cfg.end_time_ms,
            // Preserve raw JS value ([] -> 0 / "abc" -> NaN): same seam as
            // init::engine_load_config_from_backtest (N1).
            max_tick_rows: Some(cfg.max_tick_rows_raw.clone()),
            experiment_id: experiment_id.or_else(|| cfg.experiment_id.clone()),
        }
    }

    /// Delegate to the first-batch tick loading seam (S4).
    pub fn load_ticks<C: TickQueryClient>(
        &self,
        client: &mut C,
        load_config: &EngineLoadConfig,
        logger: &dyn Logger,
        sleeper: &dyn Sleeper,
        now_ms: f64,
    ) -> Result<EngineLoadOutcome, EngineError> {
        load_wss_ticks(client, load_config, &self.options.cache_dir, logger, sleeper, now_ms)
            .map_err(EngineError::Load)
    }

    /// Attach a fully constructed M2-T4 replay engine (loaded ticks + FA +
    /// hooks + sink) so `run_main_loop` executes the real main loop.
    pub fn attach_replay(&self, replay: ReplayEngine) {
        *self.replay.borrow_mut() = Some(replay);
    }

    /// Attach a replay engine constructed by the caller and execute it.
    pub fn run_replay(&self, replay: ReplayEngine) -> ReplayRunOutcome {
        replay_run_to_outcome(replay, &self.last_replay_outcome)
    }

    /// Main replay loop entry.
    ///
    /// When a replay engine is attached, executes the real M2-T4 main loop
    /// (JS parity: internal replay failures are caught, logged, status=failed
    /// and `Ok(())` is returned; the outcome is observable via
    /// [`BacktestEngine::last_replay_outcome`]). On the legacy M2-T8 CLI
    /// skeleton path (no replay attached) this remains fail-loud
    /// `UnimplementedMainLoop` (exit 1) until the CLI wires full initialization.
    pub fn run_main_loop(&self) -> Result<(), EngineError> {
        let replay = self.replay.borrow_mut().take();
        match replay {
            Some(mut engine) => {
                engine.config.engine_id = Some(self.id.clone());
                let outcome = engine.run();
                *self.last_replay_outcome.borrow_mut() = Some(outcome);
                Ok(())
            }
            None => Err(EngineError::UnimplementedMainLoop),
        }
    }

    /// Outcome of the last `run_main_loop` execution (attached replay only).
    pub fn last_replay_outcome(&self) -> Option<ReplayRunOutcome> {
        self.last_replay_outcome.borrow().clone()
    }

    /// M2-T3: resolve strategy pack + Gate 0 + build strategy engine bundle
    /// (delegates to `richer-engine::abstract::strategy_pack`).
    #[allow(clippy::too_many_arguments)]
    pub fn resolve_strategies(
        &self,
        cfg_js: &JsVal,
        experiment_id: &str,
        resolved_at: &str,
        repo: &dyn richer_engine::traits::StrategyPackRepo,
        resolved_platforms: Option<Vec<String>>,
        token_meta_platforms: &[String],
        signal_gate_real: bool,
        fa_pre_filter: bool,
        fa_extra_keys: Option<&[String]>,
    ) -> Result<BacktestStrategyBundle, EngineError> {
        build_backtest_strategy_bundle(
            cfg_js,
            experiment_id,
            resolved_at,
            repo,
            resolved_platforms,
            token_meta_platforms,
            signal_gate_real,
            fa_pre_filter,
            fa_extra_keys,
        )
    }

    /// M2-T3: run `_runLoadPipeline` (ticks + graduation + TPA preload,
    /// deterministic failure winner, BlockClock annotate/cadence, token tick
    /// index, ensureTicksBlockTime + TPA wallet index).
    pub fn run_pipeline(
        &self,
        input: &mut LoadPipelineInput<'_>,
    ) -> Result<LoadPipelineOutcome, EngineError> {
        run_load_pipeline(input).map_err(EngineError::Load)
    }
}

fn replay_run_to_outcome(
    mut replay: ReplayEngine,
    slot: &RefCell<Option<ReplayRunOutcome>>,
) -> ReplayRunOutcome {
    let outcome = replay.run();
    *slot.borrow_mut() = Some(outcome.clone());
    outcome
}

/// Standard strategy-pack resolution/validation used between Gate 0 modules
/// checks and E3/E4 leg checks (`resolveModules`/`assertModuleKey` + pointType/
/// sell-leg debounce/leg-binding validation).
///
/// `pack_row` MUST be the real `strategy_library` row when available (its
/// `name`/`version`/`id` feed T263/T233/T29X/T202/pointType messages) and
/// `experiment_id` MUST be the caller's real experiment id (T202/pointType
/// messages). When no real row exists this function only performs
/// identifier-free `resolveModules`/pointType baseline checks — it never
/// fabricates pack name/version/experiment id (B7).
pub fn validate_pack_standard(
    cfg_js: &JsVal,
    experiment_id: Option<&str>,
    pack_row: Option<&richer_strategy::PackRow>,
    definition: &JsVal,
) -> Result<(), EngineError> {
    let provider = richer_strategy::strategy::ModuleVersionProvider::baseline();
    let modules = definition.prop("modules");
    // `resolveModules`/`assertModuleKey` (unknown module/version standard error).
    richer_strategy::strategy::resolve_modules(&modules, &provider)
        .map_err(EngineError::StrategyPack)?;
    let point_type_module_on = modules.js_truthy() && modules.prop("pointType").js_truthy();
    if point_type_module_on {
        let fa_keys = richer_strategy::FactorKeySets::baseline().fa;
        richer_strategy::strategy::point_type::assert_point_types_valid(&fa_keys)
            .map_err(EngineError::StrategyPack)?;
    }
    let Some(row) = pack_row else {
        // No real PackRow metadata: do not run resolver with fabricated
        // name/version/experiment id (would contaminate error messages).
        return Ok(());
    };
    let Some(experiment_id) = experiment_id else {
        return Err(EngineError::StrategyPack(
            "validate_pack_standard: 传入真实 PackRow 时必须提供真实 experiment_id（禁止伪造标识）"
                .to_string(),
        ));
    };
    let deps = richer_strategy::PackResolveDeps {
        pack_row: Some(richer_strategy::PackRow {
            id: row.id.clone(),
            name: row.name.clone(),
            version: row.version.clone(),
            definition: row.definition.clone(),
        }),
        pack_error: None,
        module_versions: provider,
        fa_keys: richer_strategy::FactorKeySets::baseline().fa,
        resolved_at: String::new(),
    };
    richer_strategy::resolve_strategy_pack_strict(
        cfg_js,
        &JsVal::String(experiment_id.to_string()),
        &deps,
    )
    .map_err(|e| EngineError::StrategyPack(format!("{}", e)))?;
    Ok(())
}

impl EngineLoadConfig {
    /// Override `max_tick_rows` with the resolved number from BacktestConfig.
    pub fn with_max_tick_rows(mut self, max_tick_rows: f64) -> EngineLoadConfig {
        self.max_tick_rows = Some(crate::js_json::parse_json(
            &richer_core::jsnum::number_to_string(max_tick_rows),
        )
        .unwrap_or(JsonValue::Number(max_tick_rows)));
        self
    }
}
