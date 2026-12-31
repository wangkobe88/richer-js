//! M1-T2: `StrategyEngine` load / validate / leg assembly + strategy-library validation.
//!
//! Semantic spec: `docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`
//! JS source: `src/strategies/StrategyEngine.js`, `src/web/services/StrategyLibraryService.js`,
//! `src/market-analysis/{point-type-router,sell-point-type-router,module-registry}.js`,
//! `src/trading-engine/core/entry-premise.js`.

pub mod clone_config;
pub mod constants;
pub mod engine;
pub mod error;
pub mod gate0;
pub mod gate_activation;
pub mod leg;
pub mod module_registry;
pub mod normalize;
pub mod pack_derive;
pub mod pack;
pub mod point_type;
pub mod priority;
pub mod sell_debounce_migration;
pub mod sell_point_type;
pub mod token_lifecycle;
pub mod validate;
pub mod value;

pub use constants::{
    FactorKeySets, SELL_DEBOUNCE_KEYS, SELL_PASS_GATE_IDS, SELL_POINT_TYPE_VERSION,
    SIGNAL_GATE_BP_LEVELS, POINT_TYPE_VERSION, get_available_factor_ids,
    get_available_factor_ids_from, fa_baseline_key_set, TAX_FACTOR_KEYS, pre_buy_baseline_key_set,
    gmgn_baseline_key_set, FA_BASELINE_FACTOR_IDS, HARDCODED_AVAILABLE_FACTOR_IDS,
    PRE_BUY_CONDITION_FACTOR_KEYS, GMGN_CONDITION_FACTOR_KEYS,
};
pub use engine::{EvalOptions, LogSink, StrategyEngine};
pub use error::StrategyError;
pub use leg::{
    strategies_to_fixture_json, status_summary_to_json, strategy_status_to_json, Strategy,
    STRATEGY_KEYS, STRATEGY_KEY_COUNT,
};
pub use module_registry::{
    assert_module_key, list_module_versions, module_variants, resolve_modules,
    ModuleVersionProvider, FACTOR_GENERATION_KEY, MODULE_NAMES,
};
pub use normalize::{
    normalize_cards, normalize_sell_debounce, normalize_sell_debounce_by_type,
    normalize_sell_debounce_by_type_with, normalize_sell_kind, normalize_sell_leg_debounce,
    normalize_signal_gate, Cards, NormalizeResult, SellDebounceByType, SellDebounceParams,
    SellDebounceSection, SellKind, SellKindNormalized, SellLegDebounceResult, SignalGate,
};
pub use pack::{
    apply_strategy_resolved_writeback, build_strategy_config_without_pack, resolve_strategy_pack,
    resolve_strategy_pack_strict, resolve_strategy_pack_with_registry, ConfigUpdateOutcome,
    PackResolveDeps, PackRow, ResolvedStrategyPack, WritebackOutcome,
};
pub use gate0::{
    assert_gate0_jev_modules_allowed, collect_gate0_jev_module_violations,
    gate0_jev_module_error_message, has_gate0_jev_module_violation, Gate0JevModuleViolation,
    BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY, GATE0_JEV_MODULES, JEV_V1_MODULE_EXCLUDED_BY_GATE0,
};
pub use gate_activation::{
    fp_allow_contains_regular_arm, fp_arm_blocks_code, fp_arm_policy, fp_engine_args, fp_mode,
    fp_regular_needed, gate_usage, gate_usage_opt, is_known_gate_arm_code, is_regular_arm_code,
    resolve_gate_activation, FpArmPolicy,
    FpEngineArgs, FpMode, GateActivation, GateUsage, CHEAT_RULESET_IDS, INERT_POLICY_ARM_CODES,
    KNOWN_GATE_ARM_SUBCODES, REGULAR_ARM_CODES,
};
pub use point_type::{
    active_lookup, activity_lines_js, assert_leg_point_type_bindings, assert_point_types_valid,
    assert_point_types_valid_for, burst_lines_js, classify_point_type, classify_point_type_with,
    classify_point_type_with_token_type, point_type_token_type_refs,
    condition_constant, condition_refs, derive_early_confirm_condition, early_pullback_hold_refined_condition,
    early_sell_absorption_rebound_condition, effective_point_type_active, epr_absorption_condition,
    high_momentum_cool_turnover_condition, is_premise_fail_leg, late_pit_shakeout_reclaim_condition,
    mm_early_absorption_rebound_condition, mm_early_confirm_condition,
    mm_early_organic_absorption_condition, mm_early_organic_momentum_condition,
    mm_early_sellpoint_block_condition, mm_early_sellpoint_condition,
    mm_early_sellpoint_effective_buy_condition, mm_early_sellpoint_famous_condition,
    mm_early_sellpoint_peakcap_condition, mm_organic_momentum_base_condition,
    mm_regular_pit_condition, non_normal_point_type_ids, normalize_premise, not_burst_condition,
    parse_point_types_registry, point_condition_state, point_type_active_default,
    point_type_condition_text, point_type_ids,
    point_type_refs, ConditionState,
    point_type_runtime, point_types, quiet_hold_low_turnover_condition, resolve_engine_premise,
    resolve_point_type_card_quota, resolve_point_type_override, resolve_premise_leg_ids,
    steady_only_arm_activate_js, steady_trend_climb_condition, steady_trend_climb_policy,
    ACTIVITY_LINES, BURST_LINES, STEADY_ONLY_ARM_ACTIVATE, ActivityLines, BurstLine,
    CompiledPointType, LegPointTypeBinding, NormalizedPremise, PointTypeEntry, PointTypeInfo,
    PointTypeRuntime, PremiseLegIds,
};
pub use priority::sort_permutation_by_priority;
pub use sell_point_type::{
    assert_sell_point_types_valid, assert_sell_point_types_valid_for, classify_sell_point_type,
    classify_sell_point_type_with, effective_policy_object, effective_sell_point_type_active,
    effective_sell_point_type_policy, resolve_sell_point_type_override,
    resolve_sell_point_type_policy_override, sell_condition_state,
    sell_point_type_active_default, sell_point_type_condition_text_checked, sell_point_type_note_str,
    sell_point_type_condition_text, sell_point_type_ids, sell_point_type_refs,
    sell_point_type_runtime, sell_point_types, validate_policy_dims, CompiledSellPointType,
    SellConditionOverride, SellConditionState, SellPointTypeEntry, SellPointTypeInfo,
    SellPointTypeRuntime, SELL_CHEAT_RULESET_IDS,
};
pub use validate::{
    validate_burst_cooldown_section, validate_experiment_point_types, validate_legs,
    validate_legs_value, validate_pack, ValidationOutcome,
};
pub use value::{
    is_js_integer, is_js_integer_value, js_lt, js_lte, js_priority_compare as js_priority_compare_val,
    js_to_string_val, number_to_fixture_json, JsVal, OrderedMap,
};
