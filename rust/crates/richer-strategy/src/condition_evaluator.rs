//! Rust implementation of `src/strategies/ConditionEvaluator.js` (M1-T1).
//!
//! Semantics follow the JS source line-by-line; see
//! `docs/rust-migration/specs/richer-strategy/condition-evaluator.md`.
//!
//! Notable JS quirks preserved deliberately:
//! - Parser does not check EOF (trailing garbage ignored).
//! - `AND`/`OR`/`IS`/`NULL` are ASCII case-insensitive with no word boundary.
//! - Three distinct numeric-parse helpers (`parseFloat`, ASCII numeric regex,
//!   `Number()`), never merged.
//! - `_evaluateNodeTri` / `_getOperandTri` treat falsy `knownKeys` (null /
//!   undefined / 0 / false / "") as "operand unknown", while the compiled
//!   `evaluateTri` path treats falsy `knownKeys` as "no known-set filter".
//!   Both behaviors come straight from the JS source and are reproduced.
//! - `evaluateWithScore` swallows leaf comparison errors and never short-circuits
//!   OR (it counts satisfied ratio across COMPARISON leaves only).

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::hash_map::Entry;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};

use serde::{Deserialize, Serialize, Serializer};

use crate::ast::{Ast, ComparisonNode};
use crate::error::ConditionError;
use crate::fast::{fast_hash_str, FastHashMap, StringCache};
use crate::fast_plan::{
    eval_ast_bool, eval_ast_node_tri_oracle, eval_comparison_direct, eval_plan_bool,
    eval_plan_tri, normalize_plan_known, operand_value_direct, Plan, PlanKnown,
};
use crate::js_value::{
    js_is_numeric_literal, js_relational, js_same_value_zero_ref, js_strict_eq, js_to_number,
    js_to_string, js_truthy, FactorKeySet, FactorResults, JsValue,
};
use crate::numeric::{is_js_whitespace, js_parse_float, js_trim};

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ─────────────────────────────────────────────────────────────────────────────
// Public argument / result types
// ─────────────────────────────────────────────────────────────────────────────

/// Condition input: raw string (parsed with cache) or an already-parsed AST.
///
/// Mirrors `StrategyEngine` passing `strategy.condition` (AST) directly.
#[derive(Debug, Clone, Copy)]
pub enum ConditionInput<'a> {
    Str(&'a str),
    Ast(&'a Ast),
}

impl<'a> From<&'a str> for ConditionInput<'a> {
    fn from(s: &'a str) -> Self {
        ConditionInput::Str(s)
    }
}

impl<'a> From<&'a Ast> for ConditionInput<'a> {
    fn from(a: &'a Ast) -> Self {
        ConditionInput::Ast(a)
    }
}

impl<'a> From<&'a Arc<Ast>> for ConditionInput<'a> {
    fn from(a: &'a Arc<Ast>) -> Self {
        ConditionInput::Ast(a.as_ref())
    }
}

/// `knownKeys` argument for `evaluateTri` / `evaluateNodeTri`.
///
/// - `All` corresponds to JS `null` / `undefined` (or any falsy JS value after
///   normalization inside `Raw`).
/// - `Set` — a JS `Set` (SameValueZero, raw value kinds).
/// - `Raw` — any other JS value (used to reproduce non-Set TypeError T3, Map
///   `.has`, or falsy values).
#[derive(Debug, Clone, Copy)]
pub enum KnownKeys<'a> {
    All,
    Set(&'a FactorKeySet),
    Raw(&'a JsValue),
}

impl KnownKeys<'_> {
    pub fn all() -> Self {
        KnownKeys::All
    }
}

/// Owned helper for decoding a fixture `knownKeys` input.
#[derive(Debug, Clone)]
pub enum KnownKeysOwned {
    All,
    Set(FactorKeySet),
    Raw(JsValue),
}

impl KnownKeysOwned {
    pub fn from_fixture_json(value: Option<&serde_json::Value>) -> Result<Self, String> {
        let Some(raw) = value else {
            return Ok(KnownKeysOwned::All);
        };
        if raw.is_null() {
            return Ok(KnownKeysOwned::All);
        }
        let decoded = JsValue::from_fixture_json(raw)?;
        match decoded {
            JsValue::Null | JsValue::Undefined => Ok(KnownKeysOwned::All),
            JsValue::Set(items) => Ok(KnownKeysOwned::Set(FactorKeySet::from_values(items))),
            other => Ok(KnownKeysOwned::Raw(other)),
        }
    }

    pub fn as_known(&self) -> KnownKeys<'_> {
        match self {
            KnownKeysOwned::All => KnownKeys::All,
            KnownKeysOwned::Set(s) => KnownKeys::Set(s),
            KnownKeysOwned::Raw(v) => KnownKeys::Raw(v),
        }
    }
}

/// `availableFactorIds` argument for `validateCondition`.
///
/// JS default parameter (`new Set()`) corresponds to `Empty`; explicit `null`
/// and other non-Set values reproduce TypeError T4/T5 when `.has` is reached.
#[derive(Debug, Clone, Copy)]
pub enum AvailableFactorIds<'a> {
    /// JS omitted / `undefined` -> default `new Set()`.
    Empty,
    Set(&'a FactorKeySet),
    /// Explicit JS `null` -> `TypeError: Cannot read properties of null (reading 'has')`.
    Null,
    /// Any other JS value (array / number / string / object / Map / Set).
    Other(&'a JsValue),
}

impl AvailableFactorIds<'_> {
    pub fn has(&self, key: &JsValue) -> Result<bool, ConditionError> {
        match self {
            AvailableFactorIds::Empty => Ok(false),
            AvailableFactorIds::Set(set) => Ok(set.contains(key)),
            AvailableFactorIds::Null => Err(ConditionError::available_factor_ids_null()),
            AvailableFactorIds::Other(v) => match v {
                // JS default parameter applies when the argument is `undefined`.
                JsValue::Undefined => Ok(false),
                JsValue::Set(items) => {
                    Ok(items.iter().any(|item| js_same_value_zero_ref(item, key)))
                }
                JsValue::Map(entries) => Ok(entries
                    .iter()
                    .any(|(k, _)| js_same_value_zero_ref(k, key))),
                _ => Err(ConditionError::available_factor_ids_has_not_function()),
            },
        }
    }
}

/// Owned helper for decoding a fixture `availableFactorIds` input.
#[derive(Debug, Clone)]
pub enum AvailableFactorIdsOwned {
    Default,
    Set(FactorKeySet),
    Null,
    Other(JsValue),
}

impl AvailableFactorIdsOwned {
    pub fn from_fixture_json(value: Option<&serde_json::Value>) -> Result<Self, String> {
        let Some(raw) = value else {
            return Ok(AvailableFactorIdsOwned::Default);
        };
        if raw.is_null() {
            return Ok(AvailableFactorIdsOwned::Null);
        }
        let decoded = JsValue::from_fixture_json(raw)?;
        match decoded {
            JsValue::Undefined => Ok(AvailableFactorIdsOwned::Default),
            JsValue::Set(items) => Ok(AvailableFactorIdsOwned::Set(FactorKeySet::from_values(
                items,
            ))),
            other => Ok(AvailableFactorIdsOwned::Other(other)),
        }
    }

    pub fn as_available(&self) -> AvailableFactorIds<'_> {
        match self {
            AvailableFactorIdsOwned::Default => AvailableFactorIds::Empty,
            AvailableFactorIdsOwned::Set(s) => AvailableFactorIds::Set(s),
            AvailableFactorIdsOwned::Null => AvailableFactorIds::Null,
            AvailableFactorIdsOwned::Other(v) => AvailableFactorIds::Other(v),
        }
    }
}

/// `{ valid, errors }` matching `validateCondition`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<String>,
}

/// `{ minAgeMinutes?, maxAgeMinutes? }` — `Option<AgeRange>` corresponds to JS
/// `null` vs `{}` distinction (OPEN-14).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AgeRange {
    pub min_age_minutes: Option<f64>,
    pub max_age_minutes: Option<f64>,
}

impl AgeRange {
    pub fn new(min_age_minutes: Option<f64>, max_age_minutes: Option<f64>) -> Self {
        Self {
            min_age_minutes,
            max_age_minutes,
        }
    }

    /// Fixture JSON: omit absent keys (`None`), encode `-0` as `$jsNumber`.
    pub fn to_json_value(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        if let Some(v) = self.min_age_minutes {
            map.insert(
                "minAgeMinutes".into(),
                JsValue::Number(v).to_fixture_json(),
            );
        }
        if let Some(v) = self.max_age_minutes {
            map.insert(
                "maxAgeMinutes".into(),
                JsValue::Number(v).to_fixture_json(),
            );
        }
        serde_json::Value::Object(map)
    }
}

impl Serialize for AgeRange {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        self.to_json_value().serialize(serializer)
    }
}

/// Result of `_getOperandTri` / compiled operand eval: `{ known, value }`.
/// When `known == false`, `value` is `JsValue::Undefined` (as in JS).
#[derive(Debug, Clone, PartialEq)]
pub struct OperandTri {
    pub known: bool,
    pub value: JsValue,
}

impl OperandTri {
    pub fn known(value: JsValue) -> Self {
        Self {
            known: true,
            value,
        }
    }

    pub fn unknown() -> Self {
        Self {
            known: false,
            value: JsValue::Undefined,
        }
    }
}

/// Compiled tri-valued operand (`_compileTriOperand`).
#[derive(Debug, Clone, PartialEq)]
pub enum CompiledOperand {
    /// Literal captured at compile time: numeric literal (`parseFloat`) or a
    /// `rightString === true` raw constant.
    Const(JsValue),
    /// Factor key: original operand value preserved (for knownKeys/Map lookups).
    Factor(JsValue),
}

impl CompiledOperand {
    pub fn from_operand(operand: &JsValue) -> Self {
        let pf = js_parse_float(operand);
        if !pf.is_nan() {
            CompiledOperand::Const(JsValue::Number(pf))
        } else {
            CompiledOperand::Factor(operand.clone())
        }
    }

    pub fn eval(
        &self,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<OperandTri, ConditionError> {
        match self {
            CompiledOperand::Const(v) => Ok(OperandTri::known(v.clone())),
            CompiledOperand::Factor(key) => {
                let normalized = normalize_known(known_keys);
                match normalized {
                    // Compiled JS closure: `if (knownKeys && !knownKeys.has(operand))`
                    // -> falsy knownKeys means NO filter (direct lookup).
                    NormalizedKnown::Falsy => {
                        let value = lookup_factor_owned(key, factors)?;
                        Ok(OperandTri::known(value))
                    }
                    NormalizedKnown::Invalid => {
                        Err(ConditionError::known_keys_has_not_function())
                    }
                    other => {
                        if !other.has(key)? {
                            return Ok(OperandTri::unknown());
                        }
                        let value = lookup_factor_owned(key, factors)?;
                        Ok(OperandTri::known(value))
                    }
                }
            }
        }
    }
}

/// Compiled tri-valued node tree (`_compileTriNode`).
#[derive(Debug, Clone, PartialEq)]
pub enum CompiledNode {
    And(Box<CompiledNode>, Box<CompiledNode>),
    Or(Box<CompiledNode>, Box<CompiledNode>),
    IsNull(CompiledOperand),
    IsNotNull(CompiledOperand),
    Comparison {
        left: CompiledOperand,
        right: CompiledOperand,
        operator: JsValue,
    },
    ConstantFalse,
}

impl CompiledNode {
    /// Iterative evaluation (no recursion limit / stack overflow on deep chains).
    pub fn eval(
        &self,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        enum Task<'a> {
            Eval(&'a CompiledNode),
            AndAfterLeft(&'a CompiledNode),
            AndCombine,
            OrAfterLeft(&'a CompiledNode),
            OrCombine,
        }
        let mut tasks: Vec<Task<'_>> = vec![Task::Eval(self)];
        let mut values: Vec<Option<bool>> = Vec::new();
        while let Some(task) = tasks.pop() {
            match task {
                Task::Eval(node) => match node {
                    CompiledNode::And(left, right) => {
                        tasks.push(Task::AndAfterLeft(right));
                        tasks.push(Task::Eval(left));
                    }
                    CompiledNode::Or(left, right) => {
                        tasks.push(Task::OrAfterLeft(right));
                        tasks.push(Task::Eval(left));
                    }
                    CompiledNode::IsNull(op) => {
                        let v = op.eval(factors, known_keys)?;
                        values.push(if v.known {
                            Some(v.value.is_nullish())
                        } else {
                            None
                        });
                    }
                    CompiledNode::IsNotNull(op) => {
                        let v = op.eval(factors, known_keys)?;
                        values.push(if v.known {
                            Some(!v.value.is_nullish())
                        } else {
                            None
                        });
                    }
                    CompiledNode::Comparison {
                        left,
                        right,
                        operator,
                    } => {
                        let lv = left.eval(factors, known_keys)?;
                        if !lv.known {
                            values.push(None);
                        } else {
                            let rv = right.eval(factors, known_keys)?;
                            if !rv.known {
                                values.push(None);
                            } else {
                                values.push(Some(compare_values(&lv.value, &rv.value, operator)));
                            }
                        }
                    }
                    CompiledNode::ConstantFalse => values.push(Some(false)),
                },
                Task::AndAfterLeft(right) => {
                    let lv = match values.last() {
                        Some(v) => *v,
                        None => Some(false),
                    };
                    if lv == Some(false) {
                        values.pop();
                        values.push(Some(false));
                    } else {
                        tasks.push(Task::AndCombine);
                        tasks.push(Task::Eval(right));
                    }
                }
                Task::AndCombine => {
                    let rv = values.pop().unwrap_or(Some(false));
                    let lv = values.pop().unwrap_or(Some(false));
                    let res = if rv == Some(false) {
                        Some(false)
                    } else if lv == Some(true) && rv == Some(true) {
                        Some(true)
                    } else {
                        None
                    };
                    values.push(res);
                }
                Task::OrAfterLeft(right) => {
                    let lv = match values.last() {
                        Some(v) => *v,
                        None => Some(false),
                    };
                    if lv == Some(true) {
                        values.pop();
                        values.push(Some(true));
                    } else {
                        tasks.push(Task::OrCombine);
                        tasks.push(Task::Eval(right));
                    }
                }
                Task::OrCombine => {
                    let rv = values.pop().unwrap_or(Some(false));
                    let lv = values.pop().unwrap_or(Some(false));
                    let res = if rv == Some(true) {
                        Some(true)
                    } else if lv == Some(false) && rv == Some(false) {
                        Some(false)
                    } else {
                        None
                    };
                    values.push(res);
                }
            }
        }
        Ok(values.pop().unwrap_or(Some(false)))
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Evaluator
// ─────────────────────────────────────────────────────────────────────────────

static NEXT_EVAL_ID: AtomicU64 = AtomicU64::new(1);

const TLS_SLOTS: usize = 4;

struct TlsPlanEntry {
    evaluator_id: u64,
    generation: u64,
    key: Box<str>,
    plan: Arc<Plan>,
}

struct TlsPlanCache {
    entries: [Option<TlsPlanEntry>; TLS_SLOTS],
    next: usize,
}

thread_local! {
    static PLAN_TLS: RefCell<TlsPlanCache> = RefCell::new(TlsPlanCache {
        entries: [None, None, None, None],
        next: 0,
    });
}

/// Evaluate via a per-thread plan cache (exact string key comparison, so it
/// cannot false-hit; invalidated by evaluator id + `clear_cache` generation).
fn tls_eval_bool(
    evaluator_id: u64,
    generation: u64,
    key: &str,
    factors: &FactorResults,
) -> Option<Result<bool, ConditionError>> {
    PLAN_TLS.with(|cell| {
        let cache = cell.borrow();
        for entry in cache.entries.iter().flatten() {
            if entry.evaluator_id == evaluator_id
                && entry.generation == generation
                && entry.key.as_ref() == key
            {
                return Some(eval_plan_bool(&entry.plan, factors));
            }
        }
        None
    })
}

fn tls_eval_tri(
    evaluator_id: u64,
    generation: u64,
    key: &str,
    factors: &FactorResults,
    norm: PlanKnown<'_>,
) -> Option<Result<Option<bool>, ConditionError>> {
    PLAN_TLS.with(|cell| {
        let cache = cell.borrow();
        for entry in cache.entries.iter().flatten() {
            if entry.evaluator_id == evaluator_id
                && entry.generation == generation
                && entry.key.as_ref() == key
            {
                return Some(if matches!(norm, PlanKnown::Off) {
                    eval_plan_bool(&entry.plan, factors).map(Some)
                } else {
                    eval_plan_tri(&entry.plan, factors, norm)
                });
            }
        }
        None
    })
}

fn tls_store_plan(evaluator_id: u64, generation: u64, key: &str, plan: &Arc<Plan>) {
    PLAN_TLS.with(|cell| {
        let mut cache = cell.borrow_mut();
        for entry in cache.entries.iter().flatten() {
            if entry.evaluator_id == evaluator_id
                && entry.generation == generation
                && entry.key.as_ref() == key
            {
                return;
            }
        }
        let idx = cache.next;
        cache.next = (idx + 1) % TLS_SLOTS;
        cache.entries[idx] = Some(TlsPlanEntry {
            evaluator_id,
            generation,
            key: key.into(),
            plan: plan.clone(),
        });
    });
}

struct CacheEntry {
    ast: Arc<Ast>,
    plan: Arc<Plan>,
}

struct PlanCacheEntry {
    weak: Weak<Ast>,
    plan: Arc<Plan>,
}

/// JS `ConditionEvaluator` instance (parse cache + compiled plan cache).
pub struct ConditionEvaluator {
    id: u64,
    generation: AtomicU64,
    tri_has_plans: AtomicBool,
    cache: Mutex<StringCache<CacheEntry>>,
    tri_compiled: Mutex<FastHashMap<usize, PlanCacheEntry>>,
}

impl Default for ConditionEvaluator {
    fn default() -> Self {
        Self::new()
    }
}

impl ConditionEvaluator {
    pub fn new() -> Self {
        Self {
            id: NEXT_EVAL_ID.fetch_add(1, AtomicOrdering::Relaxed),
            generation: AtomicU64::new(0),
            tri_has_plans: AtomicBool::new(false),
            cache: Mutex::new(StringCache::new()),
            tri_compiled: Mutex::new(FastHashMap::default()),
        }
    }

    // ── Parsing ──────────────────────────────────────────────────────────

    /// `parseCondition(condition)` for a string input.
    ///
    /// Empty string -> `条件表达式必须是字符串` (JS `!condition`). Whitespace-only
    /// strings pass the entry check and fail with `期望操作数`. Cache key is
    /// the JS-trimmed string; hits return the same `Arc` (identity).
    pub fn parse_condition(&self, condition: &str) -> Result<Arc<Ast>, ConditionError> {
        if condition.is_empty() {
            return Err(ConditionError::expected_string());
        }
        let trimmed = js_trim(condition);
        let hash = fast_hash_str(trimmed);
        let mut cache = lock(&self.cache);
        if let Some(entry) = cache.get_prehashed(trimmed, hash) {
            return Ok(entry.ast.clone());
        }
        let ast = Arc::new(parse_expression(trimmed)?);
        let plan = Arc::new(Plan::compile(&ast));
        cache.insert(
            trimmed.to_string(),
            hash,
            CacheEntry {
                ast: ast.clone(),
                plan,
            },
        );
        drop(cache);
        Ok(ast)
    }

    /// JS `parseCondition(value)` with arbitrary JS value input (falsy or
    /// non-string -> `条件表达式必须是字符串`).
    pub fn parse_condition_js(&self, condition: &JsValue) -> Result<Arc<Ast>, ConditionError> {
        match condition {
            JsValue::String(s) if !s.is_empty() => self.parse_condition(s),
            _ => Err(ConditionError::expected_string()),
        }
    }

    /// JS `_parseCondition(input)` — no entry check, no trim, no cache.
    pub fn parse_condition_inner(&self, input: &str) -> Result<Ast, ConditionError> {
        parse_expression(input)
    }

    /// `clearCache()`: clears parse cache only (`_triCompiled` is untouched).
    pub fn clear_cache(&self) {
        lock(&self.cache).clear();
        self.generation.fetch_add(1, AtomicOrdering::Release);
    }

    // ── validateCondition ────────────────────────────────────────────────

    /// Typed main path: `validateCondition(ast, availableFactorIds)`.
    pub fn validate_condition(
        &self,
        ast: &Ast,
        available_factor_ids: &FactorKeySet,
    ) -> ValidationResult {
        let mut errors = Vec::new();
        let has = |key: &JsValue| -> Result<bool, std::convert::Infallible> {
            Ok(available_factor_ids.contains(key))
        };
        match self.validate_impl(ast, &has, &mut errors) {
            Ok(()) => {}
            Err(infallible) => match infallible {},
        }
        ValidationResult {
            valid: errors.is_empty(),
            errors,
        }
    }

    /// Full JS-compatible path (supports explicit `null` T4, non-Set T5, default).
    pub fn validate_condition_with(
        &self,
        ast: &Ast,
        available_factor_ids: AvailableFactorIds<'_>,
    ) -> Result<ValidationResult, ConditionError> {
        let mut errors = Vec::new();
        let has = |key: &JsValue| -> Result<bool, ConditionError> {
            available_factor_ids.has(key)
        };
        self.validate_impl(ast, &has, &mut errors)?;
        Ok(ValidationResult {
            valid: errors.is_empty(),
            errors,
        })
    }

    /// JS `validateCondition(ast, availableFactorIds)` where `ast` may be any
    /// raw JS value (strings / primitives / non-AST objects are ignored and
    /// yield `{valid:true}` as in JS — OPEN-8, jsOnly).
    pub fn validate_condition_js_value(
        &self,
        ast: &JsValue,
        available_factor_ids: AvailableFactorIds<'_>,
    ) -> Result<ValidationResult, ConditionError> {
        let converted = Ast::from_js_value(ast);
        self.validate_condition_with(&converted, available_factor_ids)
    }

    fn validate_impl<E>(
        &self,
        ast: &Ast,
        has: &dyn Fn(&JsValue) -> Result<bool, E>,
        errors: &mut Vec<String>,
    ) -> Result<(), E> {
        let mut stack: Vec<&Ast> = vec![ast];
        while let Some(node) = stack.pop() {
            match node {
                Ast::And { left, right } | Ast::Or { left, right } => {
                    stack.push(right);
                    stack.push(left);
                }
                Ast::IsNull { operand } | Ast::IsNotNull { operand } => {
                    if !has(operand)? {
                        errors.push(ConditionError::unknown_factor(&js_to_string(operand)));
                    }
                }
                Ast::Comparison(c) => {
                    let left_is_number = !js_parse_float(&c.left).is_nan();
                    let right_is_number = !js_parse_float(&c.right).is_nan();
                    if !left_is_number && !has(&c.left)? {
                        errors.push(ConditionError::unknown_factor(&js_to_string(&c.left)));
                    }
                    if !c.right_is_string_literal()
                        && !right_is_number
                        && !has(&c.right)?
                    {
                        errors.push(ConditionError::unknown_factor(&js_to_string(&c.right)));
                    }
                }
                Ast::Invalid(_) => {}
            }
        }
        Ok(())
    }

    // ── Binary evaluation ────────────────────────────────────────────────

    /// `evaluate(condition, factorResults)`.
    pub fn evaluate(
        &self,
        condition: ConditionInput<'_>,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        match condition {
            ConditionInput::Str(s) => self.evaluate_str(s, factors),
            ConditionInput::Ast(ast) => self.evaluate_ast(ast, factors),
        }
    }

    /// String-only convenience path (uses parse cache + compiled plan).
    pub fn evaluate_str(
        &self,
        condition: &str,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        if condition.is_empty() {
            return Err(ConditionError::expected_string());
        }
        let trimmed = js_trim(condition);
        let generation = self.generation.load(AtomicOrdering::Acquire);
        if let Some(res) = tls_eval_bool(self.id, generation, trimmed, factors) {
            return res;
        }
        let hash = fast_hash_str(trimmed);
        let mut cache = lock(&self.cache);
        if let Some(entry) = cache.get_prehashed(trimmed, hash) {
            let plan = entry.plan.clone();
            drop(cache);
            tls_store_plan(self.id, generation, trimmed, &plan);
            return eval_plan_bool(&plan, factors);
        }
        let ast = Arc::new(parse_expression(trimmed)?);
        let plan = Arc::new(Plan::compile(&ast));
        cache.insert(
            trimmed.to_string(),
            hash,
            CacheEntry {
                ast,
                plan: plan.clone(),
            },
        );
        drop(cache);
        tls_store_plan(self.id, generation, trimmed, &plan);
        eval_plan_bool(&plan, factors)
    }

    /// AST-only convenience path.
    pub fn evaluate_ast(
        &self,
        ast: &Ast,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        // Safe cache hit: a live Arc at this address proved by strong_count>0
        // means this `&Ast` is that same allocation (plan cache is populated
        // by `evaluate_tri_arc`). Skipped entirely until a plan exists.
        if self.tri_has_plans.load(AtomicOrdering::Relaxed) {
            let key = ast as *const Ast as usize;
            let cache = lock(&self.tri_compiled);
            if let Some(entry) = cache.get(&key) {
                if entry.weak.strong_count() > 0 {
                    return eval_plan_bool(&entry.plan, factors);
                }
            }
        }
        eval_ast_bool(ast, factors)
    }

    /// Arc AST path: compile-on-miss compact plan cache + `eval_plan_bool`.
    /// Semantically identical to `evaluate_ast` (the reference evaluator) but
    /// reuses the same plan cache as `evaluate_tri_arc` so repeated frame
    /// evaluations (e.g. every held tick's sell strategies) never fall back to
    /// the recursive reference interpreter.
    pub fn evaluate_ast_arc(
        &self,
        ast: &Arc<Ast>,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        let key = Arc::as_ptr(ast) as usize;
        let mut cache = lock(&self.tri_compiled);
        if cache.len() > 4096 {
            cache.retain(|_, e| e.weak.strong_count() > 0);
        }
        let entry = match cache.entry(key) {
            Entry::Occupied(mut occ) => {
                if occ.get().weak.strong_count() == 0 {
                    let plan = Arc::new(Plan::compile(ast.as_ref()));
                    occ.insert(PlanCacheEntry {
                        weak: Arc::downgrade(ast),
                        plan,
                    });
                }
                occ.into_mut()
            }
            Entry::Vacant(vac) => {
                let plan = Arc::new(Plan::compile(ast.as_ref()));
                vac.insert(PlanCacheEntry {
                    weak: Arc::downgrade(ast),
                    plan,
                })
            }
        };
        self.tri_has_plans.store(true, AtomicOrdering::Relaxed);
        eval_plan_bool(&entry.plan, factors)
    }

    /// Raw JS value input (string parsed; non-string treated as AST node).
    pub fn evaluate_js(
        &self,
        condition: &JsValue,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        match condition {
            JsValue::String(s) => self.evaluate_str(s, factors),
            other => {
                let ast = Ast::from_js_value(other);
                eval_ast_bool(&ast, factors)
            }
        }
    }

    /// `_evaluateNode(node, factorResults)` — public because
    /// `PreBuyCheckService._evaluateKnownFalseTerm` calls it directly.
    ///
    /// Preserves JS short-circuiting (left `false` for AND / left `true` for
    /// OR must not evaluate right, which is observable when factorResults is
    /// null and right would throw TypeError).
    pub fn evaluate_node(
        &self,
        node: &Ast,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        self.evaluate_ast(node, factors)
    }

    /// `_evaluateComparison(node, factorResults)`.
    pub fn evaluate_comparison(
        &self,
        node: &ComparisonNode,
        factors: &FactorResults,
    ) -> Result<bool, ConditionError> {
        eval_comparison_direct(node, factors)
    }

    /// `_getOperandValue(operand, factorResults)`.
    pub fn get_operand_value(
        &self,
        operand: &JsValue,
        factors: &FactorResults,
    ) -> Result<JsValue, ConditionError> {
        operand_value_direct(operand, factors)
    }

    // ── Tri-valued evaluation ────────────────────────────────────────────

    /// `evaluateTri(condition, factorResults, knownKeys)`.
    ///
    /// `ConditionInput::Ast` uses the safe Arc-identity plan cache when the
    /// AST was registered, else compiles a plan for this call.
    pub fn evaluate_tri(
        &self,
        condition: ConditionInput<'_>,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        match condition {
            ConditionInput::Str(s) => self.evaluate_tri_str(s, factors, known_keys),
            ConditionInput::Ast(ast) => self.evaluate_tri_ast_borrowed(ast, factors, known_keys),
        }
    }

    fn evaluate_tri_ast_borrowed(
        &self,
        ast: &Ast,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        let norm = normalize_plan_known(known_keys);
        if matches!(norm, PlanKnown::Off) {
            // Compiled JS closure with falsy knownKeys = no filter = binary eval.
            return self.evaluate_ast(ast, factors).map(Some);
        }
        if self.tri_has_plans.load(AtomicOrdering::Relaxed) {
            let key = ast as *const Ast as usize;
            let cache = lock(&self.tri_compiled);
            if let Some(entry) = cache.get(&key) {
                if entry.weak.strong_count() > 0 {
                    return eval_plan_tri(&entry.plan, factors, norm);
                }
            }
        }
        let plan = Plan::compile(ast);
        eval_plan_tri(&plan, factors, norm)
    }

    /// String input path (parse cache -> compiled plan).
    pub fn evaluate_tri_str(
        &self,
        condition: &str,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        if condition.is_empty() {
            return Err(ConditionError::expected_string());
        }
        let trimmed = js_trim(condition);
        let norm = normalize_plan_known(known_keys);
        let generation = self.generation.load(AtomicOrdering::Acquire);
        if let Some(res) = tls_eval_tri(self.id, generation, trimmed, factors, norm) {
            return res;
        }
        let hash = fast_hash_str(trimmed);
        let mut cache = lock(&self.cache);
        if let Some(entry) = cache.get_prehashed(trimmed, hash) {
            let plan = entry.plan.clone();
            drop(cache);
            tls_store_plan(self.id, generation, trimmed, &plan);
            return if matches!(norm, PlanKnown::Off) {
                eval_plan_bool(&plan, factors).map(Some)
            } else {
                eval_plan_tri(&plan, factors, norm)
            };
        }
        let ast = Arc::new(parse_expression(trimmed)?);
        let plan = Arc::new(Plan::compile(&ast));
        cache.insert(
            trimmed.to_string(),
            hash,
            CacheEntry {
                ast,
                plan: plan.clone(),
            },
        );
        drop(cache);
        tls_store_plan(self.id, generation, trimmed, &plan);
        if matches!(norm, PlanKnown::Off) {
            eval_plan_bool(&plan, factors).map(Some)
        } else {
            eval_plan_tri(&plan, factors, norm)
        }
    }

    /// Arc AST path — hits the WeakMap-equivalent compiled plan cache
    /// (keyed by `Arc` identity with `Weak` liveness check).
    pub fn evaluate_tri_arc(
        &self,
        ast: &Arc<Ast>,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        let norm = normalize_plan_known(known_keys);
        let key = Arc::as_ptr(ast) as usize;
        let mut cache = lock(&self.tri_compiled);
        if cache.len() > 4096 {
            cache.retain(|_, e| e.weak.strong_count() > 0);
        }
        let entry = match cache.entry(key) {
            Entry::Occupied(mut occ) => {
                if occ.get().weak.strong_count() == 0 {
                    let plan = Arc::new(Plan::compile(ast.as_ref()));
                    occ.insert(PlanCacheEntry {
                        weak: Arc::downgrade(ast),
                        plan,
                    });
                }
                occ.into_mut()
            }
            Entry::Vacant(vac) => {
                let plan = Arc::new(Plan::compile(ast.as_ref()));
                vac.insert(PlanCacheEntry {
                    weak: Arc::downgrade(ast),
                    plan,
                })
            }
        };
        self.tri_has_plans.store(true, AtomicOrdering::Relaxed);
        if matches!(norm, PlanKnown::Off) {
            eval_plan_bool(&entry.plan, factors).map(Some)
        } else {
            eval_plan_tri(&entry.plan, factors, norm)
        }
    }

    /// Raw JS value condition input (string parsed; other values treated as AST).
    pub fn evaluate_tri_js(
        &self,
        condition: &JsValue,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        match condition {
            JsValue::String(s) => self.evaluate_tri_str(s, factors, known_keys),
            other => {
                let ast = Ast::from_js_value(other);
                self.evaluate_tri_ast_borrowed(&ast, factors, known_keys)
            }
        }
    }

    /// Recursive-oracle equivalent `_evaluateNodeTri(node, factors, knownKeys)`.
    ///
    /// NOTE: faithfully reproduces the JS source asymmetry: falsy `knownKeys`
    /// (null/undefined/0/false/"") makes every non-literal operand UNKNOWN
    /// (`{ known: false }`), whereas compiled `evaluateTri` treats falsy
    /// `knownKeys` as "no filter". See `_getOperandTri`.
    pub fn evaluate_node_tri(
        &self,
        node: &Ast,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<Option<bool>, ConditionError> {
        eval_ast_node_tri_oracle(node, factors, known_keys)
    }

    /// `_getOperandTri(operand, factorResults, knownKeys)`.
    pub fn get_operand_tri(
        &self,
        operand: &JsValue,
        factors: &FactorResults,
        known_keys: KnownKeys<'_>,
    ) -> Result<OperandTri, ConditionError> {
        let pf = js_parse_float(operand);
        if !pf.is_nan() {
            return Ok(OperandTri::known(JsValue::Number(pf)));
        }
        let normalized = normalize_known(known_keys);
        match normalized {
            // JS `if (!knownKeys || !knownKeys.has(operand)) return {known:false}`
            NormalizedKnown::Falsy => return Ok(OperandTri::unknown()),
            NormalizedKnown::Invalid => {
                return Err(ConditionError::known_keys_has_not_function());
            }
            other => {
                if !other.has(operand)? {
                    return Ok(OperandTri::unknown());
                }
            }
        }
        let value = lookup_factor_owned(operand, factors)?;
        Ok(OperandTri::known(value))
    }

    /// `_compileTriOperand(operand)`.
    pub fn compile_tri_operand(&self, operand: &JsValue) -> CompiledOperand {
        CompiledOperand::from_operand(operand)
    }

    /// `_compileTriNode(node)` (iterative post-order compile).
    pub fn compile_tri_node(&self, node: &Ast) -> CompiledNode {
        enum Frame<'a> {
            Enter(&'a Ast),
            FinishAnd,
            FinishOr,
        }
        let mut frames: Vec<Frame<'_>> = vec![Frame::Enter(node)];
        let mut values: Vec<CompiledNode> = Vec::new();
        while let Some(frame) = frames.pop() {
            match frame {
                Frame::Enter(n) => match n {
                    Ast::And { left, right } => {
                        frames.push(Frame::FinishAnd);
                        frames.push(Frame::Enter(right));
                        frames.push(Frame::Enter(left));
                    }
                    Ast::Or { left, right } => {
                        frames.push(Frame::FinishOr);
                        frames.push(Frame::Enter(right));
                        frames.push(Frame::Enter(left));
                    }
                    Ast::IsNull { operand } => {
                        values.push(CompiledNode::IsNull(self.compile_tri_operand(operand)));
                    }
                    Ast::IsNotNull { operand } => {
                        values.push(CompiledNode::IsNotNull(
                            self.compile_tri_operand(operand),
                        ));
                    }
                    Ast::Comparison(c) => {
                        let left = self.compile_tri_operand(&c.left);
                        let right = if c.right_is_string_literal() {
                            CompiledOperand::Const(c.right.clone())
                        } else {
                            self.compile_tri_operand(&c.right)
                        };
                        values.push(CompiledNode::Comparison {
                            left,
                            right,
                            operator: c.operator.clone(),
                        });
                    }
                    Ast::Invalid(_) => values.push(CompiledNode::ConstantFalse),
                },
                Frame::FinishAnd => {
                    let right = values.pop().unwrap_or(CompiledNode::ConstantFalse);
                    let left = values.pop().unwrap_or(CompiledNode::ConstantFalse);
                    values.push(CompiledNode::And(Box::new(left), Box::new(right)));
                }
                Frame::FinishOr => {
                    let right = values.pop().unwrap_or(CompiledNode::ConstantFalse);
                    let left = values.pop().unwrap_or(CompiledNode::ConstantFalse);
                    values.push(CompiledNode::Or(Box::new(left), Box::new(right)));
                }
            }
        }
        values.pop().unwrap_or(CompiledNode::ConstantFalse)
    }

    // ── evaluateWithScore ────────────────────────────────────────────────

    /// `evaluateWithScore(condition, factorResults)` — string-only input.
    pub fn evaluate_with_score(
        &self,
        condition: &str,
        factors: &FactorResults,
    ) -> Result<f64, ConditionError> {
        let ast = self.parse_condition(condition)?;
        let leaves = self.extract_leaf_conditions(&ast);
        if leaves.is_empty() {
            return Ok(0.0);
        }
        let mut satisfied = 0usize;
        for leaf in &leaves {
            // JS try/catch around `_evaluateComparison`: errors count as unmet.
            if let Ok(true) = self.evaluate_comparison(leaf, factors) {
                satisfied += 1;
            }
        }
        Ok((satisfied as f64 / leaves.len() as f64) * 100.0)
    }

    /// Raw JS value input: only non-empty strings accepted (OST6).
    pub fn evaluate_with_score_js(
        &self,
        condition: &JsValue,
        factors: &FactorResults,
    ) -> Result<f64, ConditionError> {
        match condition {
            JsValue::String(s) => self.evaluate_with_score(s, factors),
            _ => Err(ConditionError::expected_string()),
        }
    }

    /// `_extractLeafConditions(node)` — DFS left-to-right, COMPARISON only
    /// (IS NULL / IS NOT NULL excluded).
    pub fn extract_leaf_conditions<'a>(&self, node: &'a Ast) -> Vec<&'a ComparisonNode> {
        let mut out = Vec::new();
        let mut stack: Vec<&Ast> = vec![node];
        while let Some(n) = stack.pop() {
            match n {
                Ast::And { left, right } | Ast::Or { left, right } => {
                    stack.push(right);
                    stack.push(left);
                }
                Ast::Comparison(c) => out.push(c),
                _ => {}
            }
        }
        out
    }

    // ── Static helpers: collectFactorKeys ────────────────────────────────

    /// `ConditionEvaluator.collectFactorKeys(condition)`.
    pub fn collect_factor_keys(
        condition: ConditionInput<'_>,
    ) -> Result<BTreeSet<String>, ConditionError> {
        match condition {
            ConditionInput::Str(s) => {
                // JS creates a fresh ConditionEvaluator for string parsing.
                let evaluator = ConditionEvaluator::new();
                let ast = evaluator.parse_condition(s)?;
                Ok(Self::collect_from_ast(&ast))
            }
            ConditionInput::Ast(ast) => Ok(Self::collect_from_ast(ast)),
        }
    }

    /// Raw JS value input (string parsed; non-string treated as AST; falsy or
    /// missing `.type` returns empty set).
    pub fn collect_factor_keys_js_value(
        condition: &JsValue,
    ) -> Result<BTreeSet<String>, ConditionError> {
        match condition {
            JsValue::String(s) => {
                let evaluator = ConditionEvaluator::new();
                let ast = evaluator.parse_condition(s)?;
                Ok(Self::collect_from_ast(&ast))
            }
            other => {
                let ast = Ast::from_js_value(other);
                Ok(Self::collect_from_ast(&ast))
            }
        }
    }

    fn collect_from_ast(ast: &Ast) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        let mut stack: Vec<&Ast> = vec![ast];
        while let Some(node) = stack.pop() {
            match node {
                Ast::And { left, right } | Ast::Or { left, right } => {
                    stack.push(right);
                    stack.push(left);
                }
                Ast::IsNull { operand } | Ast::IsNotNull { operand } => {
                    if !operand.is_nullish() {
                        out.insert(js_to_string(operand));
                    }
                }
                Ast::Comparison(c) => {
                    if !c.left.is_nullish() {
                        out.insert(js_to_string(&c.left));
                    }
                    if !c.right_is_string_literal()
                        && !c.right.is_nullish()
                        && !js_is_numeric_literal(&c.right)
                    {
                        out.insert(js_to_string(&c.right));
                    }
                }
                Ast::Invalid(_) => {}
            }
        }
        out
    }

    // ── Static helpers: extractBuyRangeFromCondition / _walkBuyRange ─────

    /// `ConditionEvaluator.extractBuyRangeFromCondition(condition)`.
    pub fn extract_buy_range_from_condition(condition: ConditionInput<'_>) -> Option<AgeRange> {
        match condition {
            ConditionInput::Str(s) => {
                if s.is_empty() {
                    return None;
                }
                let evaluator = ConditionEvaluator::new();
                match evaluator.parse_condition(s) {
                    Ok(ast) => Self::walk_buy_range(&ast),
                    Err(_) => None, // syntax errors fail-open (no filtering)
                }
            }
            ConditionInput::Ast(ast) => Self::walk_buy_range(ast),
        }
    }

    /// Raw JS value input (covers falsy / non-string values from JS).
    pub fn extract_buy_range_from_js_value(condition: &JsValue) -> Option<AgeRange> {
        if !js_truthy(condition) {
            return None;
        }
        match condition {
            JsValue::String(s) => {
                let evaluator = ConditionEvaluator::new();
                evaluator
                    .parse_condition(s)
                    .ok()
                    .and_then(|ast| Self::walk_buy_range(&ast))
            }
            JsValue::Object(map) => {
                let type_truthy = map
                    .get("type")
                    .map(js_truthy)
                    .unwrap_or(false);
                if !type_truthy {
                    return None;
                }
                let ast = Ast::from_js_value(condition);
                Self::walk_buy_range(&ast)
            }
            _ => None,
        }
    }

    /// `ConditionEvaluator._walkBuyRange(node)`.
    pub fn walk_buy_range(node: &Ast) -> Option<AgeRange> {
        enum Frame<'a> {
            Enter(&'a Ast),
            AndDone,
            OrDone,
        }
        let mut frames: Vec<Frame<'_>> = vec![Frame::Enter(node)];
        let mut values: Vec<Option<AgeRange>> = Vec::new();
        while let Some(frame) = frames.pop() {
            match frame {
                Frame::Enter(n) => match n {
                    Ast::And { left, right } => {
                        frames.push(Frame::AndDone);
                        frames.push(Frame::Enter(right));
                        frames.push(Frame::Enter(left));
                    }
                    Ast::Or { left, right } => {
                        frames.push(Frame::OrDone);
                        frames.push(Frame::Enter(right));
                        frames.push(Frame::Enter(left));
                    }
                    Ast::Comparison(c) => values.push(comparison_age_range(c)),
                    _ => values.push(None),
                },
                Frame::AndDone => {
                    let r = values.pop().unwrap_or(None);
                    let l = values.pop().unwrap_or(None);
                    values.push(and_merge_ranges(l, r));
                }
                Frame::OrDone => {
                    let r = values.pop().unwrap_or(None);
                    let l = values.pop().unwrap_or(None);
                    values.push(or_merge_ranges(l, r));
                }
            }
        }
        values.pop().unwrap_or(None)
    }

    /// `_walkBuyRange` for raw JS values.
    pub fn walk_buy_range_js(node: &JsValue) -> Option<AgeRange> {
        let ast = Ast::from_js_value(node);
        Self::walk_buy_range(&ast)
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal evaluation helpers
// ─────────────────────────────────────────────────────────────────────────────

enum NormalizedKnown<'a> {
    Falsy,
    Set(&'a FactorKeySet),
    Values(&'a [JsValue]),
    MapEntries(&'a [(JsValue, JsValue)]),
    Invalid,
}

impl NormalizedKnown<'_> {
    fn has(&self, key: &JsValue) -> Result<bool, ConditionError> {
        match self {
            NormalizedKnown::Falsy => Ok(false),
            NormalizedKnown::Set(set) => Ok(set.contains(key)),
            NormalizedKnown::Values(items) => {
                Ok(items.iter().any(|item| js_same_value_zero_ref(item, key)))
            }
            NormalizedKnown::MapEntries(entries) => Ok(entries
                .iter()
                .any(|(k, _)| js_same_value_zero_ref(k, key))),
            NormalizedKnown::Invalid => Err(ConditionError::known_keys_has_not_function()),
        }
    }
}

fn normalize_known(known_keys: KnownKeys<'_>) -> NormalizedKnown<'_> {
    match known_keys {
        KnownKeys::All => NormalizedKnown::Falsy,
        KnownKeys::Set(set) => NormalizedKnown::Set(set),
        KnownKeys::Raw(v) => {
            if !js_truthy(v) {
                NormalizedKnown::Falsy
            } else {
                match v {
                    JsValue::Set(items) => NormalizedKnown::Values(items),
                    JsValue::Map(entries) => NormalizedKnown::MapEntries(entries),
                    _ => NormalizedKnown::Invalid,
                }
            }
        }
    }
}

fn type_error_read(target: &str, operand: &JsValue) -> ConditionError {
    // V8 (Node 23.4.0) message shapes (spec §1.5.1 T1/T2):
    // - arrays: no `(reading '...')` segment
    // - objects: `#<Object>`, maps: `#<Map>`, sets: `#<Set>`
    // - primitives: ToPropertyKey string
    let reading = match operand {
        JsValue::Array(_) => None,
        JsValue::Object(_) => Some("#<Object>".to_string()),
        JsValue::Map(_) => Some("#<Map>".to_string()),
        JsValue::Set(_) => Some("#<Set>".to_string()),
        other => Some(js_to_string(other)),
    };
    let message = match reading {
        Some(key) => format!("Cannot read properties of {target} (reading '{key}')"),
        None => format!("Cannot read properties of {target}"),
    };
    ConditionError::type_error(message)
}

fn canonical_array_index(key: &str) -> Option<usize> {
    if key == "0" {
        return Some(0);
    }
    let bytes = key.as_bytes();
    if bytes.is_empty() || bytes[0] < b'1' || bytes[0] > b'9' {
        return None;
    }
    if !bytes.iter().all(|b| b.is_ascii_digit()) || key.len() > 10 {
        return None;
    }
    let idx: u64 = key.parse().ok()?;
    if idx >= 4_294_967_295 {
        return None;
    }
    Some(idx as usize)
}

fn other_property_lookup(value: &JsValue, key: &str) -> JsValue {
    match value {
        JsValue::Array(items) => {
            if key == "length" {
                return JsValue::Number(items.len() as f64);
            }
            match canonical_array_index(key) {
                Some(i) => items.get(i).cloned().unwrap_or(JsValue::Undefined),
                None => JsValue::Undefined,
            }
        }
        JsValue::String(s) => {
            if key == "length" {
                return JsValue::Number(s.encode_utf16().count() as f64);
            }
            match canonical_array_index(key) {
                Some(i) => {
                    let units: Vec<u16> = s.encode_utf16().collect();
                    match units.get(i) {
                        Some(u) => match char::from_u32(*u as u32) {
                            Some(c) => JsValue::String(c.to_string()),
                            None => JsValue::Undefined,
                        },
                        None => JsValue::Undefined,
                    }
                }
                None => JsValue::Undefined,
            }
        }
        _ => JsValue::Undefined,
    }
}

fn lookup_factor_cow<'a>(
    key: &JsValue,
    factors: &'a FactorResults,
) -> Result<Cow<'a, JsValue>, ConditionError> {
    match factors {
        FactorResults::Map(entries) => {
            if let Some((_, value)) = entries
                .iter()
                .find(|(k, _)| js_same_value_zero_ref(k, key))
            {
                Ok(Cow::Borrowed(value))
            } else {
                Ok(Cow::Owned(JsValue::Undefined))
            }
        }
        FactorResults::Object(obj) => match obj.get_js_key(key) {
            Some(value) => Ok(Cow::Borrowed(value)),
            None => Ok(Cow::Owned(JsValue::Undefined)),
        },
        FactorResults::Null => Err(type_error_read("null", key)),
        FactorResults::Undefined => Err(type_error_read("undefined", key)),
        FactorResults::Other(value) => {
            let prop = js_to_string(key);
            Ok(Cow::Owned(other_property_lookup(value, &prop)))
        }
    }
}

fn lookup_factor_owned(key: &JsValue, factors: &FactorResults) -> Result<JsValue, ConditionError> {
    Ok(lookup_factor_cow(key, factors)?.into_owned())
}

fn compare_values(left: &JsValue, right: &JsValue, operator: &JsValue) -> bool {
    if left.is_nullish() || right.is_nullish() {
        return false;
    }
    let op = operator.as_string();
    let is_eq_op = matches!(op, Some("==") | Some("=") | Some("!="));
    if !is_eq_op && (left.is_string() || right.is_string()) {
        return false;
    }
    match op {
        Some(rel @ (">" | "<" | ">=" | "<=")) => js_relational(left, right, rel),
        Some("==") | Some("=") => js_strict_eq(left, right),
        Some("!=") => !js_strict_eq(left, right),
        _ => false,
    }
}

fn js_math_min(a: f64, b: f64) -> f64 {
    if a == 0.0 && b == 0.0 {
        if a.is_sign_negative() || b.is_sign_negative() {
            -0.0
        } else {
            0.0
        }
    } else if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

fn js_math_max(a: f64, b: f64) -> f64 {
    if a == 0.0 && b == 0.0 {
        if a.is_sign_positive() || b.is_sign_positive() {
            0.0
        } else {
            -0.0
        }
    } else if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

fn and_merge_ranges(l: Option<AgeRange>, r: Option<AgeRange>) -> Option<AgeRange> {
    match (l, r) {
        (None, None) => None,
        (Some(x), None) => Some(x),
        (None, Some(y)) => Some(y),
        (Some(a), Some(b)) => {
            let min = match (a.min_age_minutes, b.min_age_minutes) {
                (None, None) => None,
                (Some(x), None) => Some(x),
                (None, Some(y)) => Some(y),
                (Some(x), Some(y)) => Some(js_math_max(x, y)),
            };
            let max = match (a.max_age_minutes, b.max_age_minutes) {
                (None, None) => None,
                (Some(x), None) => Some(x),
                (None, Some(y)) => Some(y),
                (Some(x), Some(y)) => Some(js_math_min(x, y)),
            };
            Some(AgeRange {
                min_age_minutes: min,
                max_age_minutes: max,
            })
        }
    }
}

fn or_merge_ranges(l: Option<AgeRange>, r: Option<AgeRange>) -> Option<AgeRange> {
    match (l, r) {
        (None, _) | (_, None) => None,
        (Some(a), Some(b)) => {
            let lo = js_math_min(
                a.min_age_minutes.unwrap_or(f64::NEG_INFINITY),
                b.min_age_minutes.unwrap_or(f64::NEG_INFINITY),
            );
            let hi = js_math_max(
                a.max_age_minutes.unwrap_or(f64::INFINITY),
                b.max_age_minutes.unwrap_or(f64::INFINITY),
            );
            Some(AgeRange {
                min_age_minutes: if lo.is_finite() { Some(lo) } else { None },
                max_age_minutes: if hi.is_finite() { Some(hi) } else { None },
            })
        }
    }
}

fn comparison_age_range(c: &ComparisonNode) -> Option<AgeRange> {
    let num = js_to_number(&c.right);
    if !num.is_finite() {
        return None;
    }
    let left = c.left.as_string();
    let op = c.operator.as_string();
    if left == Some("age") {
        return match op {
            Some("<") | Some("<=") => Some(AgeRange::new(None, Some(num))),
            Some(">") | Some(">=") => Some(AgeRange::new(Some(num), None)),
            _ => None,
        };
    }
    if left == Some("tokenAgeSec") {
        let minutes = num / 60.0;
        return match op {
            Some("<") | Some("<=") => Some(AgeRange::new(None, Some(minutes))),
            Some(">") | Some(">=") => Some(AgeRange::new(Some(minutes), None)),
            _ => None,
        };
    }
    None
}

// ─────────────────────────────────────────────────────────────────────────────
// Parser (recursive descent, exact JS error messages and priority)
// ─────────────────────────────────────────────────────────────────────────────

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.'
}

fn is_right_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-'
}

fn parse_expression(input: &str) -> Result<Ast, ConditionError> {
    let chars: Vec<char> = input.chars().collect();
    let mut parser = ParserImpl {
        input: &chars,
        pos: 0,
    };
    parser.parse_or()
}

struct ParserImpl<'a> {
    input: &'a [char],
    pos: usize,
}

impl<'a> ParserImpl<'a> {
    fn len(&self) -> usize {
        self.input.len()
    }

    fn skip_whitespace(&mut self) {
        while self.pos < self.len() && is_js_whitespace(self.input[self.pos]) {
            self.pos += 1;
        }
    }

    fn starts_with_ci(&self, lit: &str) -> bool {
        let lit_chars: Vec<char> = lit.chars().collect();
        if self.pos + lit_chars.len() > self.len() {
            return false;
        }
        self.input[self.pos..self.pos + lit_chars.len()]
            .iter()
            .zip(lit_chars.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
    }

    fn parse_or(&mut self) -> Result<Ast, ConditionError> {
        let mut left = self.parse_and()?;
        while self.pos < self.len() {
            self.skip_whitespace();
            if self.starts_with_ci("OR") {
                self.pos += 2;
                self.skip_whitespace();
                let right = self.parse_and()?;
                left = Ast::Or {
                    left: Box::new(left),
                    right: Box::new(right),
                };
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<Ast, ConditionError> {
        let mut left = self.parse_primary()?;
        while self.pos < self.len() {
            self.skip_whitespace();
            if self.starts_with_ci("AND") {
                self.pos += 3;
                self.skip_whitespace();
                let right = self.parse_primary()?;
                left = Ast::And {
                    left: Box::new(left),
                    right: Box::new(right),
                };
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_primary(&mut self) -> Result<Ast, ConditionError> {
        self.skip_whitespace();
        if self.pos < self.len() && self.input[self.pos] == '(' {
            self.pos += 1;
            let expr = self.parse_or()?;
            self.skip_whitespace();
            if self.pos < self.len() && self.input[self.pos] == ')' {
                self.pos += 1;
                return Ok(expr);
            }
            return Err(ConditionError::unmatched_paren());
        }
        self.parse_comparison()
    }

    fn parse_comparison(&mut self) -> Result<Ast, ConditionError> {
        self.skip_whitespace();
        let start = self.pos;
        while self.pos < self.len() && is_ident_char(self.input[self.pos]) {
            self.pos += 1;
        }
        let left_operand: String = self.input[start..self.pos].iter().collect();
        let left_operand = js_trim(&left_operand).to_string();
        if left_operand.is_empty() {
            return Err(ConditionError::expected_operand());
        }

        self.skip_whitespace();

        if self.starts_with_ci("IS NOT") {
            self.pos += 6;
            self.skip_whitespace();
            if self.starts_with_ci("NULL") {
                self.pos += 4;
                return Ok(Ast::IsNotNull {
                    operand: JsValue::String(left_operand),
                });
            }
            return Err(ConditionError::expected_is_not_null());
        }
        if self.starts_with_ci("IS") {
            self.pos += 2;
            self.skip_whitespace();
            if self.starts_with_ci("NULL") {
                self.pos += 4;
                return Ok(Ast::IsNull {
                    operand: JsValue::String(left_operand),
                });
            }
            return Err(ConditionError::expected_is_null());
        }

        let mut operator: Option<&'static str> = None;
        if self.pos + 2 <= self.len() {
            let two: String = self.input[self.pos..self.pos + 2].iter().collect();
            operator = match two.as_str() {
                ">=" => Some(">="),
                "<=" => Some("<="),
                "==" => Some("=="),
                "!=" => Some("!="),
                _ => None,
            };
            if operator.is_some() {
                self.pos += 2;
            }
        }
        if operator.is_none() && self.pos < self.len() {
            operator = match self.input[self.pos] {
                '>' => Some(">"),
                '<' => Some("<"),
                '=' => Some("="),
                _ => None,
            };
            if operator.is_some() {
                self.pos += 1;
            }
        }
        let op = match operator {
            Some(o) => o,
            None => return Err(ConditionError::expected_operator()),
        };

        self.skip_whitespace();

        if self.pos < self.len()
            && (self.input[self.pos] == '\'' || self.input[self.pos] == '"')
        {
            let quote = self.input[self.pos];
            let close = self.input[self.pos + 1..]
                .iter()
                .position(|&c| c == quote)
                .map(|rel| self.pos + 1 + rel);
            let Some(close) = close else {
                return Err(ConditionError::unclosed_string_literal());
            };
            let str_value: String = self.input[self.pos + 1..close].iter().collect();
            self.pos = close + 1;
            return Ok(Ast::Comparison(ComparisonNode {
                operator: JsValue::String(op.to_string()),
                left: JsValue::String(left_operand),
                right: JsValue::String(str_value),
                right_string: Some(JsValue::Bool(true)),
            }));
        }

        let right_start = self.pos;
        while self.pos < self.len() && is_right_char(self.input[self.pos]) {
            self.pos += 1;
        }
        let right_operand: String = self.input[right_start..self.pos].iter().collect();
        let right_operand = js_trim(&right_operand).to_string();
        if right_operand.is_empty() {
            return Err(ConditionError::expected_right_operand());
        }

        Ok(Ast::Comparison(ComparisonNode {
            operator: JsValue::String(op.to_string()),
            left: JsValue::String(left_operand),
            right: JsValue::String(right_operand),
            right_string: None,
        }))
    }
}
