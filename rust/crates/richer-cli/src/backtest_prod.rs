//! Production `BacktestEngine` assembly for `richer-cli backtest`.
//!
//! Reads the experiment / strategy pack through the injected repository,
//! resolves Gate 0 + strategy pack, loads token metadata (source experiment /
//! window / Case set), runs the M2 load pipeline (ticks/TickCache/graduation/
//! TPA), constructs `RichFa` + `BacktestRuntime` + `ReplayEngine`, and runs
//! the real replay via `richer_backtest::engine::BacktestEngine`.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use richer_backtest::backtest_runtime::{BacktestRuntime, RuntimeInit};
use richer_backtest::config::{parse_backtest_config, BacktestConfig};
use richer_backtest::data_sources::{
    apply_token_address_filter, load_token_metadata_from_case_set,
    load_token_metadata_from_source_experiment, load_token_metadata_from_window,
    validate_case_collection, GraduationTrace, TokenMetaMap, WindowMetaConfig,
};
use richer_backtest::determinism::{Clock, ClockSite, IdGenerator};
use richer_backtest::engine::{BacktestEngine, BacktestEngineOptions, EngineError};
use richer_backtest::gate0::{check_gate0_config, json_value_to_js_val, Gate0Input};
use richer_backtest::init::{
    apply_fa_prefilter, build_backtest_strategy_bundle, run_load_pipeline, writeback_strategy_resolved,
    LoadPipelineInput, TpaGatePort, TpaLoadTrace, TpaProfileSource,
};
use richer_backtest::js_json::JsonValue;
use richer_backtest::logging::{LogLevel, Logger};
use richer_backtest::prod::{PostgrestBacktestClient, ProdReplaySink, RuntimeTpaPort};
use richer_backtest::replay::{LoopHooks, ReplayConfig, ReplayEngine};
use richer_backtest::runtime::Sleeper;
use richer_backtest::tick_cache::codec::TickCacheError;
use richer_backtest::tick_cache::sidecar::WindowCreateTrace;
use richer_strategy::strategy::value::JsVal;
use richer_engine::traits::{RepoError, RepoResult, StrategyPackRepo};
use serde_json::Value;

use crate::backtest::{
    BacktestEngineRun, EngineInitContext, EngineStartError, ExperimentRepository, StartOutcome,
};

struct NoopHooks;
impl LoopHooks for NoopHooks {}

struct RepoPackAdapter<'a> {
    repo: &'a dyn ExperimentRepository,
}

fn jsval_to_serde(v: &JsVal) -> Value {
    serde_json::from_str(&v.js_json_stringify()).unwrap_or(Value::Null)
}

impl StrategyPackRepo for RepoPackAdapter<'_> {
    fn find_by_id(&self, id: &str) -> RepoResult<Option<Value>> {
        match self.repo.load_strategy_pack(id) {
            Ok(Some(row)) => {
                let mut m = serde_json::Map::new();
                m.insert("id".into(), jsval_to_serde(&row.id));
                m.insert("name".into(), jsval_to_serde(&row.name));
                m.insert("version".into(), jsval_to_serde(&row.version));
                m.insert("definition".into(), jsval_to_serde(&row.definition));
                Ok(Some(Value::Object(m)))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(RepoError::Db(e)),
        }
    }
}

fn engine_err(e: EngineError) -> EngineStartError {
    EngineStartError::new(e.code(), e.message())
}

fn load_err(e: TickCacheError) -> EngineStartError {
    EngineStartError::new("BACKTEST_LOAD_FAILED", e.0)
}

fn config_err(e: richer_backtest::config::ConfigError) -> EngineStartError {
    EngineStartError::new("BACKTEST_CONFIG_INVALID", e.0)
}

fn set_resolved_at(resolved: &JsVal, iso: &str) -> JsVal {
    match resolved {
        JsVal::Object(entries) => {
            let mut next = entries.as_ref().clone();
            if let Some(slot) = next.iter_mut().find(|(k, _)| k == "resolvedAt") {
                slot.1 = JsVal::String(iso.to_string());
            } else {
                next.push(("resolvedAt".to_string(), JsVal::String(iso.to_string())));
            }
            JsVal::object_from(next)
        }
        other => other.clone(),
    }
}

fn raw_signal_gate_real(cfg: &JsonValue) -> bool {
    matches!(
        cfg.get("backtest")
            .and_then(|b| b.get("signalGateReal")),
        Some(JsonValue::Bool(true))
    )
}

fn raw_fa_pre_filter(cfg: &JsonValue) -> bool {
    !matches!(
        cfg.get("backtest").and_then(|b| b.get("faPreFilter")),
        Some(JsonValue::Bool(false))
    )
}

/// Production engine: validates, loads and runs via injected repository + store.
pub struct ProdBacktestEngine {
    pub clock: Arc<dyn Clock>,
    pub ids: Arc<dyn IdGenerator>,
    pub base_config: Option<JsonValue>,
    pub env_frozen: bool,
    pub cache_dir: PathBuf,
    pub logger: Arc<dyn Logger>,
    pub db: PostgrestBacktestClient,
    pub sleeper: Arc<dyn Sleeper>,
    prepared: Mutex<Option<BacktestEngine>>,
}

impl ProdBacktestEngine {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdGenerator>,
        base_config: Option<JsonValue>,
        env_frozen: bool,
        cache_dir: PathBuf,
        logger: Arc<dyn Logger>,
        db: PostgrestBacktestClient,
        sleeper: Arc<dyn Sleeper>,
    ) -> Self {
        Self {
            clock,
            ids,
            base_config,
            env_frozen,
            cache_dir,
            logger,
            db,
            sleeper,
            prepared: Mutex::new(None),
        }
    }

    fn validate_and_resolve(
        &self,
        ctx: &EngineInitContext,
        consume_resolved_at: bool,
    ) -> Result<(BacktestConfig, JsVal, richer_backtest::init::BacktestStrategyBundle), EngineStartError>
    {
        let cfg_js = json_value_to_js_val(&ctx.record.config);

        // ① config-phase Gate 0 (E1 gang on config.platform / resolved config
        // platforms, E5/E6/E7/E8) before reading the strategy pack.
        let config_only = Gate0Input::new(&cfg_js, None);
        check_gate0_config(&config_only)
            .map_err(|e| EngineStartError::new(&e.code, e.message))?;

        let repo_adapter = RepoPackAdapter { repo: ctx.repo };
        let resolved_platforms: Option<Vec<String>> = None;
        let token_meta_platforms: Vec<String> = Vec::new();
        let mut bundle = build_backtest_strategy_bundle(
            &cfg_js,
            &ctx.record.id,
            "",
            &repo_adapter,
            resolved_platforms,
            &token_meta_platforms,
            raw_signal_gate_real(&ctx.record.config),
            raw_fa_pre_filter(&ctx.record.config),
            None,
        )
        .map_err(engine_err)?;

        let resolved_at = if consume_resolved_at {
            self.clock
                .now_iso(ClockSite::StrategyResolvedAt)
                .map_err(|e| EngineStartError::new("BACKTEST_CLOCK_ERROR", e.0))?
        } else {
            String::new()
        };
        if consume_resolved_at {
            bundle.strategy_resolved = set_resolved_at(&bundle.strategy_resolved, &resolved_at);
        }

        let mut cfg = parse_backtest_config(
            &ctx.record.config,
            self.base_config.as_ref(),
            self.env_frozen,
        )
        .map_err(config_err)?;
        cfg.experiment_id = Some(ctx.record.id.clone());
        Ok((cfg, cfg_js, bundle))
    }

    fn log_pack_anchors(
        &self,
        exp_id: &str,
        bundle: &richer_backtest::init::BacktestStrategyBundle,
    ) {
        let sr = jsval_to_serde(&bundle.strategy_resolved);
        let name = sr.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let version = sr
            .get("version")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .unwrap_or_else(|| "0".to_string());
        let def = bundle
            .definition
            .as_ref()
            .map(jsval_to_serde)
            .unwrap_or(Value::Null);
        let buy_n = def
            .get("buyLegs")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let sell_n = def
            .get("sellLegs")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let modules_txt = sr
            .get("modules")
            .and_then(|v| v.as_object())
            .map(|m| {
                m.iter()
                    .map(|(k, v)| {
                        format!(
                            "{}:{}",
                            k,
                            match v {
                                Value::String(s) => s.clone(),
                                other => other.to_string(),
                            }
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default();
        let modules_txt = if modules_txt.is_empty() {
            "无（四门全关）".to_string()
        } else {
            modules_txt
        };
        self.logger.log(
            LogLevel::Info,
            Some(exp_id),
            "BacktestEngine",
            &format!(
                "📦 策略包解析 | {} v{} | 买{}/{} 腿 | burstCooldown={} | modules={}",
                name,
                version,
                buy_n,
                sell_n,
                if bundle.burst_cooldown.is_some() { "on" } else { "off" },
                modules_txt
            ),
        );
        if bundle.point_type_module_on {
            self.logger.log(
                LogLevel::Info,
                Some(exp_id),
                "BacktestEngine",
                &format!(
                    "🧭 pointType 模块启用 | {}",
                    richer_strategy::strategy::constants::POINT_TYPE_VERSION
                ),
            );
        }
    }

    fn writeback_config(
        &self,
        ctx: &EngineInitContext,
        cfg_js: &JsVal,
        resolved: &JsVal,
    ) {
        let ok = writeback_strategy_resolved(
            cfg_js,
            resolved,
            Ok(JsVal::Bool(true)),
            &*self.logger,
            Some(&ctx.record.id),
        );
        let merged = ok.updated_config.unwrap_or(ok.merged_config);
        let merged_serde = jsval_to_serde(&merged);
        if let Err(e) = ctx.repo.update_config(&ctx.record.id, &merged_serde) {
            let failed = JsVal::object_from(vec![
                ("success".to_string(), JsVal::Bool(false)),
                ("error".to_string(), JsVal::String(e)),
            ]);
            let _ = writeback_strategy_resolved(
                cfg_js,
                resolved,
                Ok(failed),
                &*self.logger,
                Some(&ctx.record.id),
            );
        }
    }
}

impl BacktestEngineRun for ProdBacktestEngine {
    fn initialize(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError> {
        let (mut cfg, cfg_js, bundle) = self.validate_and_resolve(ctx, true)?;
        self.log_pack_anchors(&ctx.record.id, &bundle);
        self.writeback_config(ctx, &cfg_js, &bundle.strategy_resolved);

        if !cfg.retired_sell_debounce_keys.is_empty() {
            self.logger.log(
                LogLevel::Warn,
                Some(&ctx.record.id),
                "BacktestEngine",
                &format!(
                    "实验 ws 段携带已退役的卖腿去抖键（忽略，不生效）: {}",
                    cfg.retired_sell_debounce_keys.join(", ")
                ),
            );
        }
        if cfg.dust_tick_gate {
            self.logger.log(
                LogLevel::Info,
                Some(&ctx.record.id),
                "BacktestEngine",
                &format!(
                    "🧹 回测尘 tick 门已启用（缺省；backtest.dustTickGate=false 可关）：bnb_amount < {} 的 tick 不进因子（与实时 collector 同判式），其余路径照常",
                    crate::backtest_prod::js_number_display(cfg.min_tick_bnb)
                ),
            );
        }

        // Token metadata universe (three channels).
        let mut meta_client = self.db.clone();
        let mut token_meta: TokenMetaMap;
        let mut channel_platforms: Vec<String> = cfg.platforms.clone();
        if let Some(src) = cfg.source_experiment_id.clone() {
            match ctx.repo.load_experiment(&src) {
                Ok(Some(_)) => {}
                Ok(None) => {
                    return Err(EngineStartError::new(
                        "BACKTEST_LOAD_FAILED",
                        format!("源实验不存在: {}", src),
                    ))
                }
                Err(e) => {
                    return Err(EngineStartError::new(
                        "BACKTEST_LOAD_FAILED",
                        format!("实验加载失败: {}", e),
                    ))
                }
            }
            token_meta = load_token_metadata_from_source_experiment(
                &mut meta_client,
                &src,
                cfg.ignore_launch_price_bnb,
            )
            .map_err(load_err)?;
        } else if let Some(case_id) = cfg.case_collection_id.clone() {
            let validation = validate_case_collection(
                &mut meta_client,
                &case_id,
                cfg.allow_partial_case_sync,
                &*self.logger,
                Some(&ctx.record.id),
            )
            .map_err(load_err)?;
            channel_platforms = validation.platforms.clone();
            cfg.set_case_platforms(validation.platforms.clone());
            token_meta = load_token_metadata_from_case_set(
                &mut meta_client,
                &case_id,
                &validation.name,
                cfg.ignore_launch_price_bnb,
                &*self.logger,
                Some(&ctx.record.id),
            )
            .map_err(load_err)?;
        } else {
            let start = cfg.start_time_ms.unwrap_or(f64::NAN);
            let end = cfg.end_time_ms.unwrap_or(f64::NAN);
            let scope = cfg.tick_cache_scope_key.clone().unwrap_or_default();
            let mut trace = WindowCreateTrace::default();
            let meta_cfg = WindowMetaConfig {
                platforms: &cfg.platforms,
                scope_key: &scope,
                start_ms: start,
                end_ms: end,
                cache_dir: &self.cache_dir,
                can_use_sidecar: cfg.cache_enabled && cfg.tick_cache_scope_key.is_some(),
                frozen: cfg.frozen_tick_cache,
                experiment_id: Some(&ctx.record.id),
                clock: &*self.clock,
                logger: &*self.logger,
                sleeper: &*self.sleeper,
                completion_order: None,
            };
            token_meta =
                load_token_metadata_from_window(&mut meta_client, &meta_cfg, &mut trace)
                    .map_err(load_err)?;
        }
        apply_token_address_filter(
            &mut token_meta,
            cfg.token_address_filter.as_deref(),
            &*self.logger,
            Some(&ctx.record.id),
        );

        // E1 gang recheck including Case member platform union + loaded token meta
        // platforms (before any service construction / tick load / DB write).
        let meta_platforms: Vec<String> = token_meta
            .entries()
            .iter()
            .filter_map(|(_, m)| {
                m.get("platform")
                    .filter(|v| v.truthy())
                    .map(|v| v.js_to_string())
            })
            .collect();
        let has_gang_meta = meta_platforms.iter().any(|p| p == "gang");
        let gate_recheck = Gate0Input {
            experiment_config: &cfg_js,
            pack: None,
            platforms: Some(channel_platforms.as_slice()),
            has_gang_token_meta: has_gang_meta,
        };
        check_gate0_config(&gate_recheck)
            .map_err(|e| EngineStartError::new(&e.code, e.message))?;

        let addresses = token_meta.keys();

        // Runtime (U1/U3/FP retry/premise/TPA) — constructed before load
        // pipeline so the TPA port can feed the runtime's own TpaGateService.
        let init = RuntimeInit::from_backtest(&cfg, &bundle).map_err(|e| {
            EngineStartError::new("BACKTEST_INIT_FAILED", format!("回测运行时构造失败: {}", e))
        })?;
        let mut runtime = BacktestRuntime::new(init, self.clock.clone(), self.ids.clone())
            .map_err(|e| {
                EngineStartError::new("BACKTEST_INIT_FAILED", format!("回测运行时构造失败: {}", e))
            })?;

        let tpa_load_active = bundle.tpa_load_active;
        let mut tick_client = self.db.clone();
        let mut grad_client = self.db.clone();
        let mut profiles_source = self.db.clone();
        let mut grad_trace = GraduationTrace::default();
        let mut tpa_trace = TpaLoadTrace::default();
        let pipeline = {
            let mut port = RuntimeTpaPort {
                runtime: &mut runtime,
            };
            let mut input = LoadPipelineInput {
                config: &cfg,
                addresses: &addresses,
                token_meta_len: token_meta.len(),
                cache_dir: &self.cache_dir,
                experiment_id: Some(&ctx.record.id),
                logger: &*self.logger,
                sleeper: &*self.sleeper,
                clock: &*self.clock,
                tick_client: &mut tick_client,
                graduation_source: &mut grad_client,
                tpa_load_active,
                tpa_profiles: if tpa_load_active {
                    Some(&mut profiles_source as &mut dyn TpaProfileSource)
                } else {
                    None
                },
                tpa_port: if tpa_load_active {
                    Some(&mut port as &mut dyn TpaGatePort)
                } else {
                    None
                },
                settle_script: None,
                graduation_trace: &mut grad_trace,
                tpa_trace: &mut tpa_trace,
            };
            run_load_pipeline(&mut input).map_err(load_err)?
        };

        let mut fa = richer_backtest::replay::RichFa::from_backtest(&cfg, &cfg.ws_config);
        let _ = apply_fa_prefilter(&mut fa, &bundle, &*self.logger, Some(&ctx.record.id));

        let mut replay_cfg = ReplayConfig::from_backtest(&cfg, &bundle);
        replay_cfg.processed_data_points = pipeline.processed_data_points as u64;
        replay_cfg.graduation_trace_token_meta_key_order = Some(addresses.clone());
        let sink = ProdReplaySink::new(
            &ctx.record.id,
            self.clock.clone(),
            self.logger.clone(),
            self.db.clone(),
            cfg.write_buffer_enabled,
            self.sleeper.clone(),
        );
        let mut replay = ReplayEngine::new(
            replay_cfg,
            self.clock.clone(),
            self.logger.clone(),
            pipeline.ticks,
            token_meta,
            pipeline.graduation_events,
            Box::new(fa),
            Box::new(NoopHooks),
            Box::new(sink),
        )
        .map_err(|e| EngineStartError::new("BACKTEST_INIT_FAILED", e))?;
        replay.set_runtime(Box::new(runtime));

        let engine = BacktestEngine::new(BacktestEngineOptions {
            clock: self.clock.clone(),
            ids: self.ids.clone(),
            base_config: self.base_config.clone(),
            env_frozen: self.env_frozen,
            cache_dir: self.cache_dir.clone(),
        });
        engine.attach_replay(replay);
        let mut guard = match self.prepared.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        *guard = Some(engine);
        Ok(())
    }

    fn dry_run(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError> {
        // Validation-only: strategy pack/Gate 0 + config parse; zero DB writes,
        // zero metadata/tick reads, zero start.
        let _ = self.validate_and_resolve(ctx, false)?;
        Ok(())
    }

    fn start(&self) -> Result<StartOutcome, EngineStartError> {
        let engine = {
            let mut guard = match self.prepared.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            guard.take()
        };
        let Some(engine) = engine else {
            return Err(EngineStartError::new(
                "BACKTEST_INIT_FAILED",
                "引擎尚未 initialize（无可运行的回放状态）",
            ));
        };
        engine.run_main_loop().map_err(engine_err)?;
        match engine.last_replay_outcome() {
            Some(outcome) if outcome.completed => Ok(StartOutcome::Completed),
            Some(outcome) => Ok(StartOutcome::ReplayFailed(
                outcome.error.unwrap_or_else(|| "回放失败".to_string()),
            )),
            None => Err(EngineStartError::new(
                "BACKTEST_INIT_FAILED",
                "回放未产出结果",
            )),
        }
    }

    fn terminal_status_handled_by_engine(&self) -> bool {
        true
    }
}

pub fn js_number_display(x: f64) -> String {
    richer_core::jsnum::number_to_string(x)
}
