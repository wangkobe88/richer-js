//! richer-strategy — M1-T1: `ConditionEvaluator` Rust implementation.
//!
//! Semantic spec: `docs/rust-migration/specs/richer-strategy/condition-evaluator.md`
//! JS source: `src/strategies/ConditionEvaluator.js` (frozen baseline `093732b3`).

pub const CRATE_NAME: &str = "richer-strategy";
pub const MIGRATION_STATUS: &str = "M1-T1-implemented";

mod fast;
mod fast_plan;
pub mod ast;
pub mod condition_evaluator;
pub mod error;
pub mod js_value;
pub mod numeric;
pub mod strategy;

pub use ast::{Ast, ComparisonNode};
pub use condition_evaluator::{
    AgeRange, AvailableFactorIds, AvailableFactorIdsOwned, CompiledNode, CompiledOperand,
    ConditionEvaluator, ConditionInput, KnownKeys, KnownKeysOwned, OperandTri, ValidationResult,
};
pub use error::ConditionError;
pub use js_value::{FactorKeySet, FactorObject, FactorResults, JsValue};
pub use strategy::{
    assert_gate0_jev_modules_allowed, assert_point_types_valid, assert_point_types_valid_for,
    assert_sell_point_types_valid, assert_sell_point_types_valid_for, classify_point_type,
    classify_point_type_with, classify_point_type_with_token_type, point_type_token_type_refs, classify_sell_point_type, classify_sell_point_type_with,
    collect_gate0_jev_module_violations, effective_policy_object, fp_arm_blocks_code, parse_point_types_registry,
    fp_arm_policy, gate_usage, gate_usage_opt, resolve_gate_activation, resolve_strategy_pack_strict, sell_point_type_condition_text,
    ConditionState, Gate0JevModuleViolation, GateActivation, GateUsage, PointTypeInfo, PointTypeRuntime,
    SellConditionOverride, SellConditionState,
    SellPointTypeInfo, SellPointTypeRuntime, BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY,
    JEV_V1_MODULE_EXCLUDED_BY_GATE0, EvalOptions, FactorKeySets, JsVal, LogSink, PackResolveDeps,
    PackRow, Strategy, StrategyEngine, StrategyError, ValidationOutcome,
};
