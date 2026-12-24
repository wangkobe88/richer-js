//! M1-T2: `StrategyEngine` load / validate / leg assembly + strategy-library validation.
//!
//! Semantic spec: `docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`
//! JS source: `src/strategies/StrategyEngine.js`, `src/web/services/StrategyLibraryService.js`,
//! `src/market-analysis/{point-type-router,sell-point-type-router,module-registry}.js`,
//! `src/trading-engine/core/entry-premise.js`.

pub mod constants;
pub mod engine;
pub mod error;
pub mod leg;
pub mod module_registry;
pub mod normalize;
pub mod pack;
pub mod point_type;
pub mod priority;
pub mod sell_point_type;
pub mod validate;
pub mod value;

pub use constants::{
    FactorKeySets, SELL_DEBOUNCE_KEYS, SELL_PASS_GATE_IDS, SELL_POINT_TYPE_VERSION,
    SIGNAL_GATE_BP_LEVELS, POINT_TYPE_VERSION, get_available_factor_ids,
    get_available_factor_ids_from, fa_baseline_key_set, pre_buy_baseline_key_set,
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
    ConfigUpdateOutcome, PackResolveDeps, PackRow, ResolvedStrategyPack, WritebackOutcome,
};
pub use point_type::{
    active_lookup, assert_leg_point_type_bindings, assert_point_types_valid,
    effective_point_type_active, is_premise_fail_leg, non_normal_point_type_ids, normalize_premise,
    point_type_ids, point_types, resolve_engine_premise, resolve_point_type_card_quota,
    resolve_point_type_override, resolve_premise_leg_ids, LegPointTypeBinding,
    NormalizedPremise, PointTypeEntry, PremiseLegIds,
};
pub use priority::sort_permutation_by_priority;
pub use sell_point_type::{
    effective_sell_point_type_active, effective_sell_point_type_policy,
    resolve_sell_point_type_override, resolve_sell_point_type_policy_override,
    sell_point_type_ids, sell_point_types, validate_policy_dims,
};
pub use validate::{
    validate_burst_cooldown_section, validate_experiment_point_types, validate_legs,
    validate_legs_value, validate_pack, ValidationOutcome,
};
pub use value::{
    is_js_integer, is_js_integer_value, js_lt, js_lte, js_priority_compare as js_priority_compare_val,
    js_to_string_val, number_to_fixture_json, JsVal, OrderedMap,
};
