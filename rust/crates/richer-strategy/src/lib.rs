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
    EvalOptions, FactorKeySets, JsVal, LogSink, PackResolveDeps, PackRow, Strategy,
    StrategyEngine, StrategyError, ValidationOutcome,
};
