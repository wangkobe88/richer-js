//! M2-T3 initialization / load-pipeline orchestration:
//! - strategy pack resolution + Gate 0 (delegated to `richer-engine::abstract::strategy_pack`),
//!   `_buildStrategyConfig`, JS-identical strategy-array assembly, `loadStrategies`,
//!   `_buyTriggerKeys` / `_triggerCheapKeys` / `_sgExcludedIds` / `_cumLossLockPct`,
//!   FA preFilter ranges, TPA-load gate, stall/burst/premise flags.
//! - `_runLoadPipeline` allowed path: groupA = ticks + graduation (+ TPA preload),
//!   deterministic failure winner, BlockClock annotation + cadence check,
//!   per-token tick index, `ensureTicksBlockTime` + TPA wallet index.
//! Zero legacy services (no PreBuy/Narrative/GMGN/AVE/sniper/EarlyParticipant).

use std::path::Path;

use indexmap::IndexMap;
use richer_core::fa_shared_constants::{BurstCooldownConfig, BURST_COOLDOWN_DEFAULTS};
use richer_core::sell_debounce::{max_sell_debounce_ms, summarize_sell_leg_debounce};
use richer_engine::r#abstract::hard_exit::is_stall_sell_leg;
use richer_engine::r#abstract::strategy_pack::{
    assemble_backtest_strategy_array, build_strategy_config, cumulative_loss_lock_pct,
    resolve_strategy_pack_with_gate0_registry, Gate0ConfigInput, PackResolveError,
    ResolvedPackWithMode, UnifiedV2Mode,
};
use richer_engine::traits::StrategyPackRepo;
use richer_fa::prefilter::AgeRange as FaAgeRange;
use richer_fa::{FactorAggregator, FaConfig, SharedFaState};
use richer_strategy::condition_evaluator::{ConditionEvaluator, ConditionInput};
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{
    get_available_factor_ids_from, point_type, Strategy, StrategyEngine,
};
use richer_strategy::FactorKeySet;
use serde_json::Value;

use crate::config::BacktestConfig;
use crate::data_sources::{
    ensure_ticks_block_time, load_graduation_events, GraduationLoadConfig, GraduationTrace,
    SettleScript,
};
use crate::determinism::Clock;
use crate::engine::{EngineError};
use crate::engine_load::{load_wss_ticks, EngineLoadConfig, EngineLoadOutcome, ReplayTick};
use crate::gate0::{json_value_to_js_val, Gate0Input};
use crate::logging::{LogLevel, Logger};
use crate::pure;
use crate::runtime::Sleeper;
use crate::tick_cache::codec::TickCacheError;
use crate::tick_cache::sidecar::{GradEvent, GraduationSource};
use crate::tick_source::TickQueryClient;
use crate::time_iso;

pub const DEFAULT_STALLED_SCAN_AFTER_SEC: f64 = 45.0;

/// Result of strategy-pack resolution + strategy loading (`initialize`).
pub struct BacktestStrategyBundle {
    pub definition: Option<JsVal>,
    pub strategy_resolved: JsVal,
    pub mode: UnifiedV2Mode,
    pub strategy_config: JsVal,
    pub strategy_engine: StrategyEngine,
    pub strategy_count: usize,
    pub buy_trigger_keys: Option<Vec<String>>,
    pub trigger_cheap_keys: Option<Vec<String>>,
    pub sg_excluded_ids: Option<Vec<String>>,
    pub cum_loss_lock_pct: Option<f64>,
    pub pre_filter_ranges: Vec<FaAgeRange>,
    pub pre_filter_applied: bool,
    pub fa_pre_filter: bool,
    pub signal_gate_real: bool,
    pub point_type_module_on: bool,
    pub tpa_load_active: bool,
    pub stalled_sell_leg_scan_enabled: bool,
    pub stalled_scan_after_sec: f64,
    pub burst_cooldown: Option<BurstCooldownConfig>,
    pub max_sell_debounce_ms: f64,
    pub sell_debounce_summary: String,
    pub premise_enabled: bool,
    pub premise_fail_exit_active: bool,
    pub legacy_pre_buy_used: bool,
    // T5/T6 point/sell-point routing + unified v2 modules (effective maps from pack).
    pub point_type_active_by_id: Option<richer_strategy::strategy::OrderedMap>,
    pub point_type_card_quota: Option<richer_strategy::strategy::OrderedMap>,
    pub sell_point_type_active_by_id: richer_strategy::strategy::OrderedMap,
    pub sell_point_type_policy_by_id: Option<richer_strategy::strategy::OrderedMap>,
    pub unified_gate_layer: bool,
    pub pack_cheat_check: bool,
    pub pack_act_front: bool,
    pub pack_buy_point: bool,
    pub pack_factor_check: bool,
    pub pack_point_type: bool,
    pub premise_by_type: Vec<(String, richer_strategy::strategy::NormalizedPremise)>,
    pub premise_leg_ids: richer_strategy::strategy::PremiseLegIds,
}

fn strategy_to_jval(s: &Strategy) -> JsVal {
    JsVal::from_json_value(&s.to_fixture_json())
}

/// Resolve strategy pack + Gate 0 + build strategy engine bundle.
///
/// `cfg_js` is the experiment config JsVal; `experiment_id`/`resolved_at` are
/// the caller's real identifiers (B7). `repo` supplies the strategy library
/// row (`StrategyPackRepo` trait). Gate 0 order follows
/// `resolve_strategy_pack_with_gate0`: config E1→E5→E6→E7→E8 → read pack →
/// M3 helper (E2) → E2b U1/U2/U3 → standard resolve → E3/E4 legs.
#[allow(clippy::too_many_arguments)]
pub fn build_backtest_strategy_bundle(
    cfg_js: &JsVal,
    experiment_id: &str,
    resolved_at: &str,
    repo: &dyn StrategyPackRepo,
    resolved_platforms: Option<Vec<String>>,
    token_meta_platforms: &[String],
    signal_gate_real: bool,
    fa_pre_filter: bool,
    fa_extra_keys: Option<&[String]>,
) -> Result<BacktestStrategyBundle, EngineError> {
    build_backtest_strategy_bundle_with_registry(
        cfg_js,
        experiment_id,
        resolved_at,
        repo,
        resolved_platforms,
        token_meta_platforms,
        signal_gate_real,
        fa_pre_filter,
        fa_extra_keys,
        None,
    )
}

/// Injectable-registry form of `build_backtest_strategy_bundle`
/// (test/experiment parameterization seam; `None` = embedded production registry).
#[allow(clippy::too_many_arguments)]
pub fn build_backtest_strategy_bundle_with_registry(
    cfg_js: &JsVal,
    experiment_id: &str,
    resolved_at: &str,
    repo: &dyn StrategyPackRepo,
    resolved_platforms: Option<Vec<String>>,
    token_meta_platforms: &[String],
    signal_gate_real: bool,
    fa_pre_filter: bool,
    fa_extra_keys: Option<&[String]>,
    point_type_registry: Option<&[richer_strategy::strategy::PointTypeEntry]>,
) -> Result<BacktestStrategyBundle, EngineError> {
    let config_input = Gate0ConfigInput {
        experiment_config: cfg_js,
        resolved_platforms,
        token_meta_platforms,
    };
    let resolved = resolve_strategy_pack_with_gate0_registry(
        cfg_js,
        &JsVal::String(experiment_id.to_string()),
        resolved_at,
        repo,
        &config_input,
        point_type_registry,
    )
    .map_err(|e| pack_error_to_engine(e))?;
    let ResolvedPackWithMode { pack, mode, definition } = resolved;

    let strategy_config = build_strategy_config(&pack).map_err(|e| {
        EngineError::StrategyPack(format!("BACKTEST_STRATEGY_PACK_INVALID: {}", e.message()))
    })?;
    // JS backtest array assembly (shared literal for buy/sell, no stalledScanAfterSec).
    let strategy_array = assemble_backtest_strategy_array(&strategy_config);

    // FA key set for unknown-factor fail-fast: instantiate FA like JS' `new FA({})`
    // (probe-only) and merge any extra caller keys.
    let mut probe_fa = FactorAggregator::new(
        FaConfig {
            maintain_classifier_tracks: false,
            ..FaConfig::default()
        },
        std::sync::Arc::new(std::sync::Mutex::new(SharedFaState::default())),
    );
    let mut fa_keys_vec: Vec<String> = probe_fa.get_factor_keys(0.0).into_iter().collect();
    if let Some(extra) = fa_extra_keys {
        for k in extra {
            if !fa_keys_vec.iter().any(|x| x == k) {
                fa_keys_vec.push(k.clone());
            }
        }
    }
    let fa_keys = FactorKeySet::from_strings(fa_keys_vec);
    let available = get_available_factor_ids_from(&fa_keys);
    // Gate 0 ensures legacy fields are empty; pass empty preBuy/GMGN key sets
    // (never construct PreBuyCheckService/GmgnRiskCheckService).
    let empty_keys = FactorKeySet::new();
    let mut strategy_engine = StrategyEngine::new();
    strategy_engine
        .load_strategies(
            &strategy_array,
            Some(&available),
            Some(&empty_keys),
            Some(&empty_keys),
        )
        .map_err(|e| {
            EngineError::StrategyPack(format!("BACKTEST_STRATEGY_PACK_INVALID: {}", e.message()))
        })?;
    let strategy_count = strategy_engine.strategies().len();

    // `_usesLegacyPreBuy` invariant (must be false after Gate 0 E3/E4).
    let legacy_pre_buy_used = strategy_engine.strategies().iter().any(|s| {
        s.is_buy()
            && (legacy_field_nonempty(&s.pre_buy_check_condition)
                || legacy_field_nonempty(&s.repeat_buy_check_condition))
    });
    if legacy_pre_buy_used {
        return Err(EngineError::StrategyPack(
            "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY: legacy preBuy 腿字段仍在（Gate 0 应已拒启）".to_string(),
        ));
    }

    // `_buyTriggerKeys` (union over loaded buy legs' condition AST keys).
    let mut trigger_keys: Vec<String> = Vec::new();
    for s in strategy_engine.strategies() {
        if !s.is_buy() {
            continue;
        }
        let keys = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(s.condition.as_ref()));
        if let Ok(keys) = keys {
            for k in keys {
                if !trigger_keys.contains(&k) {
                    trigger_keys.push(k);
                }
            }
        }
    }
    let buy_trigger_keys = if trigger_keys.is_empty() {
        None
    } else {
        Some(trigger_keys)
    };
    let trigger_cheap_keys = buy_trigger_keys.as_ref().and_then(|keys| {
        let cheap: Vec<String> = richer_fa::TRIGGER_CHEAP_KEYS
            .iter()
            .filter(|k| keys.iter().any(|x| x == **k))
            .map(|k| (*k).to_string())
            .collect();
        if cheap.is_empty() {
            None
        } else {
            Some(cheap)
        }
    });

    // `_sgExcludedIds`: signalGateReal=false excludes all signalGate legs.
    let sg_excluded_ids = if signal_gate_real {
        None
    } else {
        let ids: Vec<String> = strategy_engine
            .strategies()
            .iter()
            .filter(|s| s.signal_gate.is_some())
            .map(|s| s.id.js_to_string())
            .collect();
        if ids.is_empty() {
            None
        } else {
            Some(ids)
        }
    };

    let cum_loss_lock_pct = cumulative_loss_lock_pct(&strategy_config);

    // FA preFilter (default on): from loaded buy-leg AST, union ranges.
    let mut pre_filter_ranges: Vec<FaAgeRange> = Vec::new();
    if fa_pre_filter {
        for s in strategy_engine.strategies() {
            if !s.is_buy() {
                continue;
            }
            if let Some(ar) =
                ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Ast(
                    s.condition.as_ref(),
                ))
            {
                pre_filter_ranges.push(FaAgeRange::from_number_bounds(
                    ar.min_age_minutes.unwrap_or(f64::NEG_INFINITY),
                    ar.max_age_minutes.unwrap_or(f64::INFINITY),
                ));
            }
        }
    }
    let pre_filter_applied = fa_pre_filter && !pre_filter_ranges.is_empty();

    // Stall sell legs + stalledScanAfterSec (always 45: assembly doesn't pass it).
    let sell_jvals: Vec<JsVal> = strategy_engine
        .strategies()
        .iter()
        .filter(|s| s.is_sell())
        .map(strategy_to_jval)
        .collect();
    let stall_legs: Vec<JsVal> = sell_jvals
        .iter()
        .filter(|l| is_stall_sell_leg(Some(l)))
        .cloned()
        .collect();
    let stalled_sell_leg_scan_enabled = !stall_legs.is_empty();
    let mut stalled_scan_after_sec = DEFAULT_STALLED_SCAN_AFTER_SEC;
    for leg in &stall_legs {
        if let JsVal::Number(n) = leg.prop("stalledScanAfterSec") {
            if n.is_finite() && n > 0.0 {
                stalled_scan_after_sec = n;
                break;
            }
        }
    }

    // Burst cooldown five keys from definition.burstCooldown (truthy incl {}).
    let burst_raw = definition
        .as_ref()
        .map(|d| d.prop("burstCooldown"))
        .unwrap_or(JsVal::Undefined);
    let burst_cooldown = if burst_raw.js_truthy() {
        Some(parse_burst_cooldown(&burst_raw))
    } else {
        None
    };

    // Max sell debounce + summary for log (legs normalized fixture shape).
    let legs_serde: Vec<Value> = strategy_engine
        .strategies()
        .iter()
        .map(|s| s.to_fixture_json())
        .collect();
    let max_sd = max_sell_debounce_ms(Some(&legs_serde))
        .map_err(|e| EngineError::StrategyPack(e.message().to_string()))?;
    let sd_summary = summarize_sell_leg_debounce(Some(&legs_serde))
        .map_err(|e| EngineError::StrategyPack(e.message().to_string()))?;

    // PointType module on + TPA load gate (`_isTpaGateActiveForLoad`).
    let modules = definition
        .as_ref()
        .map(|d| d.prop("modules"))
        .unwrap_or(JsVal::Undefined);
    let point_type_module_on = modules.js_truthy() && modules.prop("pointType").js_truthy();
    let pack_cheat_check = matches!(modules.prop("cheatCheck"), JsVal::String(ref s) if s == "v2");
    let pack_act_front = matches!(modules.prop("actFrontGate"), JsVal::String(ref s) if s == "v2");
    let pack_buy_point = matches!(modules.prop("buyPointCheck"), JsVal::String(ref s) if s == "v2");
    let pack_factor_check = modules.js_truthy() && !modules.prop("factorCheck").is_nullish();
    let has_any_gate = pack_cheat_check || pack_act_front || pack_buy_point;
    let unified_gate_layer = has_any_gate && pack_factor_check;
    let active_by_id: Option<Vec<(String, bool)>> = pack.point_type_active_by_id.as_ref().map(|m| {
        m.entries()
            .iter()
            .map(|(k, v)| (k.clone(), matches!(v, JsVal::Bool(true))))
            .collect()
    });
    let tpa_load_active = pure::is_tpa_gate_active_for_load(
        point_type_module_on,
        active_by_id.as_deref(),
        match point_type_registry {
            Some(r) => r,
            None => point_type::point_types(),
        },
    );

    let strategy_resolved = pack.strategy_resolved.unwrap_or(JsVal::Undefined);
    Ok(BacktestStrategyBundle {
        definition,
        strategy_resolved,
        mode,
        strategy_config,
        strategy_engine,
        strategy_count,
        buy_trigger_keys,
        trigger_cheap_keys,
        sg_excluded_ids,
        cum_loss_lock_pct,
        pre_filter_ranges,
        pre_filter_applied,
        fa_pre_filter,
        signal_gate_real,
        point_type_module_on,
        tpa_load_active,
        stalled_sell_leg_scan_enabled,
        stalled_scan_after_sec,
        burst_cooldown,
        max_sell_debounce_ms: max_sd,
        sell_debounce_summary: sd_summary,
        premise_enabled: pack.premise_enabled,
        premise_fail_exit_active: pack.premise_fail_exit_active,
        legacy_pre_buy_used,
        point_type_active_by_id: pack.point_type_active_by_id.clone(),
        point_type_card_quota: pack.point_type_card_quota.clone(),
        sell_point_type_active_by_id: pack.sell_point_type_active_by_id.clone(),
        sell_point_type_policy_by_id: pack.sell_point_type_policy_by_id.clone(),
        unified_gate_layer,
        pack_cheat_check,
        pack_act_front,
        pack_buy_point,
        pack_factor_check,
        pack_point_type: point_type_module_on,
        premise_by_type: pack.premise_by_type.clone(),
        premise_leg_ids: pack.premise_leg_ids.clone(),
    })
}

fn legacy_field_nonempty(v: &JsVal) -> bool {
    if matches!(v, JsVal::Null | JsVal::Undefined) {
        return false;
    }
    let s = v.js_to_string();
    !richer_strategy::numeric::js_trim(&s).is_empty()
}

fn parse_burst_cooldown(raw: &JsVal) -> BurstCooldownConfig {
    let num = |key: &str, default: f64| -> f64 {
        let v = raw.prop(key);
        let n = v.js_to_number();
        if n.is_finite() {
            n
        } else {
            default
        }
    };
    BurstCooldownConfig {
        check1_sec: num("check1Sec", BURST_COOLDOWN_DEFAULTS.check1_sec),
        check1_min_absorb_bnb: num(
            "check1MinAbsorbBnb",
            BURST_COOLDOWN_DEFAULTS.check1_min_absorb_bnb,
        ),
        check2_confirm_sec: num(
            "check2ConfirmSec",
            BURST_COOLDOWN_DEFAULTS.check2_confirm_sec,
        ),
        check2_sec: num("check2Sec", BURST_COOLDOWN_DEFAULTS.check2_sec),
        check2_min_absorb_bnb: num(
            "check2MinAbsorbBnb",
            BURST_COOLDOWN_DEFAULTS.check2_min_absorb_bnb,
        ),
    }
}

/// Map pack resolution error to `EngineError` preserving Gate 0 code/message.
pub fn pack_error_to_engine(e: PackResolveError) -> EngineError {
    match e.gate0 {
        Some(g) => EngineError::Gate0(crate::gate0::Gate0Error {
            code: g.code,
            message: g.message,
            violations: g
                .violations
                .into_iter()
                .map(|v| crate::gate0::Gate0Violation {
                    kind: match v.kind {
                        richer_engine::r#abstract::strategy_pack::Gate0ViolationKind::LegField => {
                            crate::gate0::Gate0ViolationKind::LegField
                        }
                        richer_engine::r#abstract::strategy_pack::Gate0ViolationKind::Config => {
                            crate::gate0::Gate0ViolationKind::Config
                        }
                        richer_engine::r#abstract::strategy_pack::Gate0ViolationKind::JevModule => {
                            crate::gate0::Gate0ViolationKind::JevModule
                        }
                        richer_engine::r#abstract::strategy_pack::Gate0ViolationKind::UnifiedModule => {
                            crate::gate0::Gate0ViolationKind::UnifiedModule
                        }
                        richer_engine::r#abstract::strategy_pack::Gate0ViolationKind::ServiceEnabled => {
                            crate::gate0::Gate0ViolationKind::ServiceEnabled
                        }
                        richer_engine::r#abstract::strategy_pack::Gate0ViolationKind::Gang => {
                            crate::gate0::Gate0ViolationKind::Gang
                        }
                    },
                    field: v.field,
                    path: v.path,
                    leg_kind: v.leg_kind,
                    leg_index: v.leg_index,
                    leg_id: v.leg_id,
                    module: v.module,
                    key: v.key,
                    value: v.value,
                    message: v.message,
                })
                .collect(),
        }),
        None => EngineError::StrategyPack(format!(
            "BACKTEST_STRATEGY_PACK_INVALID: {}",
            e.message()
        )),
    }
}

// ───────────────────────────── load pipeline ─────────────────────────────

/// TPA preload source (token_profiles read) injection seam.
pub trait TpaProfileSource {
    fn load_token_profiles(&mut self, tokens: &[String]) -> Result<Vec<serde_json::Value>, String>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct TpaPreloadOutcome {
    pub token_count: usize,
    pub cache_count: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TpaWalletIndexOutcome {
    pub tick_count: usize,
    pub log: String,
}

/// TPA gate service injection seam (preload + wallet ticks index).
pub trait TpaGatePort {
    fn preload_token_profiles(
        &mut self,
        tokens: &[String],
        source: &mut dyn TpaProfileSource,
    ) -> Result<TpaPreloadOutcome, String>;
    fn set_wallet_ticks_index(
        &mut self,
        ticks: &[ReplayTick],
        patched_block_time: usize,
    ) -> Result<TpaWalletIndexOutcome, String>;
    fn destroy(&mut self);
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TpaLoadTrace {
    pub preload_calls: Vec<Vec<String>>,
    pub preload_tokens: Option<usize>,
    pub preload_cache: Option<usize>,
    pub wallet_index_ticks: Option<usize>,
    pub block_time_patched: Option<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BlockClockReport {
    pub annotated: usize,
    pub blocks: u64,
    pub clamp_up: u64,
    pub clamp_down: u64,
    pub reanchored: u64,
    pub time_regress: u64,
    pub no_block: u64,
    pub cadence_ok: bool,
    pub cadence_ratio: f64,
    pub block_interval_ms: f64,
    pub override_given: bool,
}

#[derive(Debug, Clone)]
pub struct LoadPipelineOutcome {
    pub ticks: Vec<ReplayTick>,
    pub graduation_events: Vec<GradEvent>,
    pub token_tick_index: Vec<(String, Vec<crate::js_json::JsonValue>)>,
    pub processed_data_points: usize,
    pub block_clock: Option<BlockClockReport>,
    pub tpa: Option<TpaWalletIndexOutcome>,
    pub ensure_block_time_patched: usize,
    pub legacy_pre_buy_used: bool,
}

/// Inputs for `_runLoadPipeline` (allowed path after Gate 0).
pub struct LoadPipelineInput<'a> {
    pub config: &'a BacktestConfig,
    pub addresses: &'a [String],
    pub token_meta_len: usize,
    pub cache_dir: &'a Path,
    pub experiment_id: Option<&'a str>,
    pub logger: &'a dyn Logger,
    pub sleeper: &'a dyn Sleeper,
    pub clock: &'a dyn Clock,
    pub tick_client: &'a mut dyn TickQueryClient,
    pub graduation_source: &'a mut dyn GraduationSource,
    pub tpa_load_active: bool,
    pub tpa_profiles: Option<&'a mut dyn TpaProfileSource>,
    pub tpa_port: Option<&'a mut dyn TpaGatePort>,
    pub settle_script: Option<&'a SettleScript>,
    pub graduation_trace: &'a mut GraduationTrace,
    pub tpa_trace: &'a mut TpaLoadTrace,
}

/// Build `EngineLoadConfig` from parsed `BacktestConfig` + addresses.
pub fn engine_load_config_from_backtest(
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
        max_tick_rows: Some(cfg.max_tick_rows_raw.clone()),
        experiment_id: experiment_id.or_else(|| cfg.experiment_id.clone()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GroupTaskKind {
    Ticks,
    Graduation,
    Tpa,
}

fn task_kind_from_id(id: &str) -> Option<GroupTaskKind> {
    let lower = id.to_lowercase();
    if lower.contains("tick") && !lower.contains("graduation") {
        Some(GroupTaskKind::Ticks)
    } else if lower.contains("grad") {
        Some(GroupTaskKind::Graduation)
    } else if lower.contains("tpa") {
        Some(GroupTaskKind::Tpa)
    } else {
        None
    }
}

/// Run the allowed `_runLoadPipeline`:
/// groupA = ticks + graduation (+ TPA preload when active); deterministic
/// settle order; then log ready, BlockClock annotate + cadence, token tick
/// index, ensureTicksBlockTime + TPA wallet index.
pub fn run_load_pipeline(input: &mut LoadPipelineInput<'_>) -> Result<LoadPipelineOutcome, TickCacheError> {
    let mut order: Vec<GroupTaskKind> = Vec::new();
    let active_kinds: Vec<GroupTaskKind> = {
        let mut v = vec![GroupTaskKind::Ticks, GroupTaskKind::Graduation];
        if input.tpa_load_active {
            v.push(GroupTaskKind::Tpa);
        }
        v
    };
    if let Some(script) = input.settle_script {
        for task_id in script.settle_order("loadPipeline:groupA") {
            if let Some(kind) = task_kind_from_id(&task_id) {
                if active_kinds.contains(&kind) && !order.contains(&kind) {
                    order.push(kind);
                }
            }
        }
    }
    for kind in &active_kinds {
        if !order.contains(kind) {
            order.push(*kind);
        }
    }

    let load_cfg = engine_load_config_from_backtest(
        input.config,
        input.addresses.to_vec(),
        input.experiment_id.map(|s| s.to_string()),
    );
    let mut ticks_res: Option<Result<EngineLoadOutcome, TickCacheError>> = None;
    let mut grad_res: Option<Result<Vec<GradEvent>, TickCacheError>> = None;
    let mut tpa_res: Option<Result<TpaPreloadOutcome, TickCacheError>> = None;
    // JS Promise.all maps all groupA tasks immediately: start every active task
    // even if an earlier one fails; then choose the failure winner by settle order.
    // Launch order follows deterministic settle/input order (script) for logs.
    for kind in &order {
        match kind {
            GroupTaskKind::Ticks => {
                let r = load_wss_ticks(
                    input.tick_client,
                    &load_cfg,
                    input.cache_dir,
                    input.logger,
                    input.sleeper,
                    0.0,
                );
                ticks_res = Some(r);
            }
            GroupTaskKind::Graduation => {
                let cfg = GraduationLoadConfig {
                    addresses: input.addresses,
                    platforms: &input.config.platforms,
                    scope_key: input.config.tick_cache_scope_key.as_deref(),
                    tick_cache_available: input.config.cache_enabled,
                    frozen: input.config.frozen_tick_cache,
                    start_ms: input.config.start_time_ms,
                    end_ms: input.config.end_time_ms,
                    case_collection_id: input.config.case_collection_id.as_deref(),
                    cache_dir: input.cache_dir,
                    experiment_id: input.experiment_id,
                    clock: input.clock,
                    logger: input.logger,
                    sleeper: input.sleeper,
                };
                let r = load_graduation_events(
                    input.graduation_source,
                    &cfg,
                    input.graduation_trace,
                );
                grad_res = Some(r);
            }
            GroupTaskKind::Tpa => {
                let r = (|| -> Result<TpaPreloadOutcome, TickCacheError> {
                    let port = input.tpa_port.as_deref_mut().ok_or_else(|| {
                        TickCacheError("TPA 预载失败: TpaGatePort 未注入".to_string())
                    })?;
                    let profiles = input.tpa_profiles.as_deref_mut().ok_or_else(|| {
                        TickCacheError("TPA 预载失败: TpaProfileSource 未注入".to_string())
                    })?;
                    input.tpa_trace.preload_calls.push(input.addresses.to_vec());
                    let out = port
                        .preload_token_profiles(input.addresses, profiles)
                        .map_err(|e| TickCacheError(format!("TPA 预载失败: {}", e)))?;
                    input.tpa_trace.preload_tokens = Some(out.token_count);
                    input.tpa_trace.preload_cache = Some(out.cache_count);
                    Ok(out)
                })();
                tpa_res = Some(r);
            }
        }
    }
    // Winner selection: first rejection in settle-script order among errored tasks,
    // else first by active order. Unlisted tasks follow in input order.
    let mut winner: Option<TickCacheError> = None;
    for kind in &order {
        let err = match kind {
            GroupTaskKind::Ticks => ticks_res.as_ref().and_then(|r| r.as_ref().err().cloned()),
            GroupTaskKind::Graduation => grad_res.as_ref().and_then(|r| r.as_ref().err().cloned()),
            GroupTaskKind::Tpa => tpa_res.as_ref().and_then(|r| r.as_ref().err().cloned()),
        };
        if let Some(e) = err {
            winner = Some(e);
            break;
        }
    }
    if let Some(e) = winner {
        return Err(e);
    }
    let ticks_out = match ticks_res {
        Some(Ok(o)) => o,
        _ => return Err(TickCacheError("装载管线缺少 ticks 结果".to_string())),
    };
    let pdp = ticks_out.processed_data_points;
    let mut ticks = ticks_out.ticks;
    let grad_events = match grad_res {
        Some(Ok(v)) => v,
        _ => Vec::new(),
    };
    let tpa_preload_out = match tpa_res {
        Some(Ok(v)) => Some(v),
        _ => None,
    };

    input.logger.log(
        LogLevel::Info,
        input.experiment_id,
        "BacktestEngine",
        &format!(
            "📊 回放数据就绪: {} 笔 tick，{} 个代币元数据",
            ticks.len(),
            input.token_meta_len
        ),
    );

    // BlockClock annotate (before per-token index).
    let mut block_report: Option<BlockClockReport> = None;
    if input.config.block_clock {
        let interval_override = input.config.block_interval_ms;
        let mut bc = richer_core::block_clock::BlockClock::new(interval_override)
            .map_err(|e| TickCacheError(e.to_string()))?;
        let mut annotated = 0usize;
        for t in ticks.iter_mut() {
            let vt = if t.block_number.is_finite() {
                bc.time_of(Some(t.block_number), t.timestamp)
            } else {
                bc.time_of(None, t.timestamp)
            };
            t.vt = Some(vt);
            annotated += 1;
        }
        let st = bc.stats().clone();
        let cad = bc.check_cadence();
        input.logger.log(
            LogLevel::Info,
            input.experiment_id,
            "BacktestEngine",
            &format!(
                "⏱ 亚秒块时钟标注完成: {} tick / {} 块（块间隔 {}ms{}；秒边界对齐 {} 次 / 回钳 {} 次 / 块号倒退重锚 {} 次{}{}）",
                annotated,
                st.blocks,
                js_number_display(bc.block_interval_ms()),
                if interval_override.is_none() { "=协议节拍" } else { "=实验级覆盖" },
                st.clamp_up,
                st.clamp_down,
                st.reanchored,
                if st.time_regress > 0 { format!(" / block_time 倒退 {} 次", st.time_regress) } else { String::new() },
                if st.no_block > 0 { format!(" / 缺块号回落整秒 {} 行", st.no_block) } else { String::new() },
            ),
        );
        if !cad.ok {
            input.logger.log(
                LogLevel::Error,
                input.experiment_id,
                "BacktestEngine",
                &format!(
                    "⏱ 亚秒块时钟节拍校验失败：回钳 {} / {} 块 = {:.2}%（> 1%）——块间隔 {}ms 与该窗口的真实出环节拍不符，按块评估的语义可能退化（回钳把相邻块间隔压小）。核对链上出块速度；确需覆盖用 backtest.blockIntervalMs 显式给出",
                    cad.clamp_down,
                    cad.blocks,
                    cad.clamp_down_ratio * 100.0,
                    js_number_display(bc.block_interval_ms())
                ),
            );
        }
        block_report = Some(BlockClockReport {
            annotated,
            blocks: st.blocks,
            clamp_up: st.clamp_up,
            clamp_down: st.clamp_down,
            reanchored: st.reanchored,
            time_regress: st.time_regress,
            no_block: st.no_block,
            cadence_ok: cad.ok,
            cadence_ratio: cad.clamp_down_ratio,
            block_interval_ms: bc.block_interval_ms(),
            override_given: interval_override.is_some(),
        });
    }

    // TPA: ensure block_time BEFORE building the per-token tick index (JS index
    // holds shared tick object references mutated in place by ensureTicksBlockTime,
    // so patched block_time must be visible in out.token_tick_index).
    let mut tpa_outcome: Option<TpaWalletIndexOutcome> = None;
    let mut patched = 0usize;
    if input.tpa_load_active {
        patched = ensure_ticks_block_time(&mut ticks).map_err(TickCacheError)?;
        input.tpa_trace.block_time_patched = Some(patched);
    }

    // Per-token tick index (lowercase address, chain order; skip empty).
    let mut idx_map: IndexMap<String, Vec<crate::js_json::JsonValue>> = IndexMap::new();
    for t in &ticks {
        let lower = t.token_address.to_lowercase();
        if lower.is_empty() {
            continue;
        }
        idx_map.entry(lower).or_default().push(t.to_js_json());
    }
    let token_tick_index: Vec<(String, Vec<crate::js_json::JsonValue>)> = idx_map.into_iter().collect();

    if input.tpa_load_active {
        let port = input.tpa_port.as_deref_mut().ok_or_else(|| {
            TickCacheError("TPA 钱包索引注入失败: TpaGatePort 未注入".to_string())
        })?;
        let out = port
            .set_wallet_ticks_index(&ticks, patched)
            .map_err(|e| TickCacheError(format!("TPA 钱包索引注入失败: {}", e)))?;
        input.logger.log(
            LogLevel::Info,
            input.experiment_id,
            "BacktestEngine",
            &out.log,
        );
        input.tpa_trace.wallet_index_ticks = Some(out.tick_count);
        tpa_outcome = Some(out);
    }
    let _ = tpa_preload_out;
    Ok(LoadPipelineOutcome {
        ticks,
        graduation_events: grad_events,
        token_tick_index,
        processed_data_points: pdp,
        block_clock: block_report,
        tpa: tpa_outcome,
        ensure_block_time_patched: patched,
        legacy_pre_buy_used: false,
    })
}

fn js_number_display(x: f64) -> String {
    crate::js_json::json_number_display(x)
}

/// Apply FA preFilter ranges and log the exact JS message. Returns applied
/// ranges count.
pub fn apply_fa_prefilter(
    fa: &mut dyn FaPreFilterPort,
    bundle: &BacktestStrategyBundle,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> usize {
    if !bundle.fa_pre_filter {
        return 0;
    }
    if !bundle.pre_filter_ranges.is_empty() {
        fa.set_pre_filter(Some(bundle.pre_filter_ranges.clone()));
        let parts: Vec<String> = bundle
            .pre_filter_ranges
            .iter()
            .map(|r| {
                let min = if r.min_age_minutes == f64::NEG_INFINITY {
                    "-∞".to_string()
                } else {
                    js_number_display(r.min_age_minutes)
                };
                let max = if r.max_age_minutes == f64::INFINITY {
                    "∞".to_string()
                } else {
                    js_number_display(r.max_age_minutes)
                };
                format!("age∈[{},{})", min, max)
            })
            .collect();
        logger.log(
            LogLevel::Info,
            experiment_id,
            "preFilter",
            &format!(
                "FA preFilter 已启用（默认开，backtest.faPreFilter=false 可关）：{} 个买腿区间并集 {}",
                parts.len(),
                parts.join(" | ")
            ),
        );
        bundle.pre_filter_ranges.len()
    } else {
        fa.set_pre_filter(None);
        logger.log(
            LogLevel::Info,
            experiment_id,
            "preFilter",
            "FA preFilter 开启但无可提取 age 区间的买腿（OR 结构/无 age 子句）→ 不过滤",
        );
        0
    }
}

pub trait FaPreFilterPort {
    fn set_pre_filter(&mut self, ranges: Option<Vec<FaAgeRange>>);
}

/// Stderr-free conversion helper for config logs (kept here for tests).
pub fn config_js_val(experiment_config: &crate::js_json::JsonValue) -> JsVal {
    json_value_to_js_val(experiment_config)
}

/// Unused placeholder to keep Gate0Input import stable for downstream callers.
pub fn _gate0_input_stub<'a>(
    cfg: &'a JsVal,
    platforms: Option<&'a [String]>,
) -> Gate0Input<'a> {
    Gate0Input {
        experiment_config: cfg,
        pack: None,
        platforms,
        has_gang_token_meta: false,
    }
}

/// `_loadPipeline` timing helper (observation only).
pub fn iso_ms(ms: f64) -> String {
    time_iso::to_iso_string(ms).unwrap_or_else(|_| "Invalid Date".to_string())
}


/// Apply `config.strategyResolved` audit writeback (Q-STRATEGY-RESOLVED):
/// success updates memory config; `success===false` / throw only warns and
/// leaves memory unchanged. `update` returns Ok(()) or Err(message).
pub fn writeback_strategy_resolved(
    cfg_js: &JsVal,
    resolved: &JsVal,
    update_outcome: Result<JsVal, String>,
    logger: &dyn Logger,
    experiment_id: Option<&str>,
) -> richer_strategy::strategy::WritebackOutcome {
    let outcome = match update_outcome {
        Ok(v) => richer_strategy::strategy::ConfigUpdateOutcome::Ok(v),
        Err(e) => richer_strategy::strategy::ConfigUpdateOutcome::Err(e),
    };
    let res = richer_strategy::strategy::apply_strategy_resolved_writeback(cfg_js, resolved, outcome);
    if let Some(w) = &res.warning {
        logger.log(
            LogLevel::Warn,
            experiment_id,
            "BacktestEngine",
            w,
        );
    }
    res
}
