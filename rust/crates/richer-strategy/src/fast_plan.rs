//! Fast compiled condition plans + allocation-free evaluation paths.
//!
//! Semantics are identical to the reference evaluator (and the JS source);
//! this module only changes representation:
//! - AST operands are classified once at compile time (numeric literal vs
//!   interned string key with precomputed hash vs raw `rightString` constant).
//! - Nodes live in a compact arena (`Vec<PlanNode>`) with `u32` child indices.
//! - Binary evaluation runs a flattened short-circuit bytecode program
//!   (`BoolInstr`) with zero per-eval allocations and no recursion on long
//!   AND/OR chains.
//! - Factor lookups borrow values from `FactorResults` (no JsValue clones,
//!   no allocations on the hot path); errors are boxed so success values stay
//!   small.
//! - Tri-valued filtered mode uses the arena recursively with an
//!   explicit-stack fallback for deep chains (no silent depth limit; OPEN-11).

use std::borrow::Cow;
use std::cmp::Ordering;

use crate::ast::{Ast, ComparisonNode};
use crate::condition_evaluator::KnownKeys;
use crate::error::ConditionError;
use crate::fast::{fast_hash_str, FastHashMap};
use crate::js_value::{
    js_same_value_zero_ref, js_to_primitive, js_to_string, js_utf16_cmp, js_truthy, FactorKeySet,
    FactorResults, JsPrimitive, JsValue,
};
use crate::numeric::js_parse_float;

const REC_DEPTH_LIMIT: u32 = 128;
const EMIT_DEPTH_LIMIT: u32 = 128;

type FastErr = Box<ConditionError>;
type FastResult<T> = Result<T, FastErr>;

// ─────────────────────────────────────────────────────────────────────────────
// Plan representation
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CmpOp {
    Gt,
    Lt,
    Ge,
    Le,
    Eq,
    Ne,
    Unknown,
}

impl CmpOp {
    #[inline]
    fn from_operator(op: &JsValue) -> Self {
        match op.as_string() {
            Some(">") => CmpOp::Gt,
            Some("<") => CmpOp::Lt,
            Some(">=") => CmpOp::Ge,
            Some("<=") => CmpOp::Le,
            Some("==") | Some("=") => CmpOp::Eq,
            Some("!=") => CmpOp::Ne,
            _ => CmpOp::Unknown,
        }
    }

    #[inline]
    fn is_eq(self) -> bool {
        matches!(self, CmpOp::Eq | CmpOp::Ne)
    }
}

#[derive(Clone, Debug)]
pub(crate) enum PlanOperand {
    /// Numeric literal (result of `parseFloat(operand)` at compile time).
    Num(f64),
    /// Factor key that is a JS string; `hash` = `fast_hash_str(key)`.
    Key { id: u32, hash: u64 },
    /// Non-string operand or raw `rightString` constant (no lookup).
    Other { id: u32, raw: bool },
}

#[derive(Clone, Debug)]
pub(crate) enum PlanNode {
    And { left: u32, right: u32 },
    Or { left: u32, right: u32 },
    IsNull { operand: PlanOperand },
    IsNotNull { operand: PlanOperand },
    Cmp {
        left: PlanOperand,
        right: PlanOperand,
        op: CmpOp,
    },
    ConstFalse,
}

/// Flat short-circuit bytecode for binary evaluation (one bool register).
#[derive(Clone, Copy, Debug)]
enum BoolInstr {
    Eval(u32),
    JumpIfFalse(u32),
    JumpIfTrue(u32),
    Halt,
}

#[derive(Debug)]
pub(crate) struct Plan {
    nodes: Vec<PlanNode>,
    strings: Vec<Box<str>>,
    others: Vec<JsValue>,
    root: u32,
    bool_code: Option<Vec<BoolInstr>>,
}

struct Compiler {
    nodes: Vec<PlanNode>,
    strings: Vec<Box<str>>,
    string_ids: FastHashMap<Box<str>, u32>,
    others: Vec<JsValue>,
}

impl Compiler {
    #[inline]
    fn intern(&mut self, s: &str) -> u32 {
        if let Some(&id) = self.string_ids.get(s) {
            return id;
        }
        let id = self.strings.len() as u32;
        let b: Box<str> = s.into();
        self.strings.push(b.clone());
        self.string_ids.insert(b, id);
        id
    }

    fn operand_normal(&mut self, operand: &JsValue) -> PlanOperand {
        let pf = js_parse_float(operand);
        if !pf.is_nan() {
            return PlanOperand::Num(pf);
        }
        match operand {
            JsValue::String(s) => {
                let hash = fast_hash_str(s);
                let id = self.intern(s);
                PlanOperand::Key { id, hash }
            }
            other => {
                let id = self.others.len() as u32;
                self.others.push(other.clone());
                PlanOperand::Other { id, raw: false }
            }
        }
    }

    fn operand_raw(&mut self, operand: &JsValue) -> PlanOperand {
        // Right-hand string literals are constants and bypass parseFloat /
        // factor lookup; store the raw JsValue in the plan pool.
        let id = self.others.len() as u32;
        self.others.push(operand.clone());
        PlanOperand::Other { id, raw: true }
    }

    #[inline]
    fn push(&mut self, node: PlanNode) -> u32 {
        let id = self.nodes.len() as u32;
        self.nodes.push(node);
        id
    }
}

impl Plan {
    /// Compile an AST into the compact arena (iterative post-order; supports
    /// arbitrarily deep left/right chains without recursion).
    pub(crate) fn compile(ast: &Ast) -> Plan {
        enum Frame<'a> {
            Enter(&'a Ast),
            FinishAnd,
            FinishOr,
        }
        let mut c = Compiler {
            nodes: Vec::new(),
            strings: Vec::new(),
            string_ids: FastHashMap::default(),
            others: Vec::new(),
        };
        let mut frames: Vec<Frame<'_>> = vec![Frame::Enter(ast)];
        let mut vals: Vec<u32> = Vec::new();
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
                        let op = c.operand_normal(operand);
                        let id = c.push(PlanNode::IsNull { operand: op });
                        vals.push(id);
                    }
                    Ast::IsNotNull { operand } => {
                        let op = c.operand_normal(operand);
                        let id = c.push(PlanNode::IsNotNull { operand: op });
                        vals.push(id);
                    }
                    Ast::Comparison(cn) => {
                        let left = c.operand_normal(&cn.left);
                        let right = if cn.right_is_string_literal() {
                            c.operand_raw(&cn.right)
                        } else {
                            c.operand_normal(&cn.right)
                        };
                        let op = CmpOp::from_operator(&cn.operator);
                        let id = c.push(PlanNode::Cmp { left, right, op });
                        vals.push(id);
                    }
                    Ast::Invalid(_) => {
                        let id = c.push(PlanNode::ConstFalse);
                        vals.push(id);
                    }
                },
                Frame::FinishAnd => {
                    let right = vals.pop().unwrap_or(0);
                    let left = vals.pop().unwrap_or(0);
                    let id = c.push(PlanNode::And { left, right });
                    vals.push(id);
                }
                Frame::FinishOr => {
                    let right = vals.pop().unwrap_or(0);
                    let left = vals.pop().unwrap_or(0);
                    let id = c.push(PlanNode::Or { left, right });
                    vals.push(id);
                }
            }
        }
        let root = vals.pop().unwrap_or(0);
        let bool_code = compile_bool_code(&c.nodes, root);
        Plan {
            nodes: c.nodes,
            strings: c.strings,
            others: c.others,
            root,
            bool_code,
        }
    }
}

fn flatten_chain(nodes: &[PlanNode], root: u32, is_and: bool, out: &mut Vec<u32>) {
    let mut stack = vec![root];
    while let Some(i) = stack.pop() {
        match &nodes[i as usize] {
            PlanNode::And { left, right } if is_and => {
                stack.push(*right);
                stack.push(*left);
            }
            PlanNode::Or { left, right } if !is_and => {
                stack.push(*right);
                stack.push(*left);
            }
            _ => out.push(i),
        }
    }
}

fn emit_bool_code(
    nodes: &[PlanNode],
    idx: u32,
    depth: u32,
    out: &mut Vec<BoolInstr>,
) -> Result<(), ()> {
    if depth > EMIT_DEPTH_LIMIT {
        return Err(());
    }
    match &nodes[idx as usize] {
        PlanNode::And { .. } => {
            let mut children = Vec::new();
            flatten_chain(nodes, idx, true, &mut children);
            let n = children.len();
            let mut pending = Vec::new();
            for (i, child) in children.iter().enumerate() {
                emit_bool_code(nodes, *child, depth + 1, out)?;
                if i + 1 < n {
                    pending.push(out.len());
                    out.push(BoolInstr::JumpIfFalse(0));
                }
            }
            let end = out.len() as u32;
            for p in pending {
                out[p] = BoolInstr::JumpIfFalse(end);
            }
            Ok(())
        }
        PlanNode::Or { .. } => {
            let mut children = Vec::new();
            flatten_chain(nodes, idx, false, &mut children);
            let n = children.len();
            let mut pending = Vec::new();
            for (i, child) in children.iter().enumerate() {
                emit_bool_code(nodes, *child, depth + 1, out)?;
                if i + 1 < n {
                    pending.push(out.len());
                    out.push(BoolInstr::JumpIfTrue(0));
                }
            }
            let end = out.len() as u32;
            for p in pending {
                out[p] = BoolInstr::JumpIfTrue(end);
            }
            Ok(())
        }
        _ => {
            out.push(BoolInstr::Eval(idx));
            Ok(())
        }
    }
}

fn compile_bool_code(nodes: &[PlanNode], root: u32) -> Option<Vec<BoolInstr>> {
    let mut code = Vec::new();
    if emit_bool_code(nodes, root, 0, &mut code).is_err() {
        return None;
    }
    code.push(BoolInstr::Halt);
    Some(code)
}

// ─────────────────────────────────────────────────────────────────────────────
// Borrowed values and comparison
// ─────────────────────────────────────────────────────────────────────────────

static JS_UNDEFINED: JsValue = JsValue::Undefined;

pub(crate) enum ValRef<'a> {
    Num(f64),
    Ref(&'a JsValue),
    Owned(Box<JsValue>),
}

impl<'a> ValRef<'a> {
    #[inline]
    pub(crate) fn is_nullish(&self) -> bool {
        match self {
            ValRef::Num(_) => false,
            ValRef::Ref(v) => v.is_nullish(),
            ValRef::Owned(v) => v.is_nullish(),
        }
    }

    #[inline]
    pub(crate) fn is_string(&self) -> bool {
        match self {
            ValRef::Num(_) => false,
            ValRef::Ref(v) => v.is_string(),
            ValRef::Owned(v) => v.is_string(),
        }
    }

    fn into_js_value(self) -> JsValue {
        match self {
            ValRef::Num(n) => JsValue::Number(n),
            ValRef::Ref(v) => v.clone(),
            ValRef::Owned(v) => *v,
        }
    }

    fn into_primitive(self) -> JsPrimitive<'a> {
        match self {
            ValRef::Num(n) => JsPrimitive::Number(n),
            ValRef::Ref(v) => js_to_primitive(v),
            ValRef::Owned(v) => match *v {
                JsValue::Number(n) => JsPrimitive::Number(n),
                JsValue::Bool(b) => JsPrimitive::Bool(b),
                JsValue::String(s) => JsPrimitive::Str(Cow::Owned(s)),
                JsValue::Null => JsPrimitive::Null,
                JsValue::Undefined => JsPrimitive::Undefined,
                JsValue::Array(items) => {
                    if items.is_empty() {
                        JsPrimitive::Str(Cow::Borrowed(""))
                    } else {
                        JsPrimitive::Str(Cow::Owned(js_to_string(&JsValue::Array(items))))
                    }
                }
                JsValue::Object(_) => JsPrimitive::Str(Cow::Borrowed("[object Object]")),
                JsValue::Map(_) => JsPrimitive::Str(Cow::Borrowed("[object Map]")),
                JsValue::Set(_) => JsPrimitive::Str(Cow::Borrowed("[object Set]")),
            },
        }
    }
}

#[inline]
fn strict_eq_owned(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Number(x), JsValue::Number(y)) => x == y,
        (JsValue::Bool(x), JsValue::Bool(y)) => x == y,
        (JsValue::String(x), JsValue::String(y)) => x == y,
        _ => false,
    }
}

#[inline]
fn strict_eq_val(a: &ValRef<'_>, b: &ValRef<'_>) -> bool {
    use JsValue as J;
    use ValRef as V;
    match (a, b) {
        (V::Num(x), V::Num(y)) => x == y,
        (V::Num(x), V::Ref(J::Number(y))) | (V::Ref(J::Number(y)), V::Num(x)) => x == y,
        (V::Num(x), V::Owned(y)) | (V::Owned(y), V::Num(x)) => {
            matches!(y.as_ref(), J::Number(n) if n == x)
        }
        (V::Ref(x), V::Ref(y)) => match (x, y) {
            (J::Number(x), J::Number(y)) => x == y,
            (J::Bool(x), J::Bool(y)) => x == y,
            (J::String(x), J::String(y)) => x == y,
            (J::Number(_) | J::Bool(_) | J::String(_), _)
            | (_, J::Number(_) | J::Bool(_) | J::String(_)) => false,
            _ => std::ptr::eq(*x, *y),
        },
        (V::Ref(x), V::Owned(y)) | (V::Owned(y), V::Ref(x)) => strict_eq_owned(y.as_ref(), x),
        (V::Owned(x), V::Owned(y)) => strict_eq_owned(x.as_ref(), y.as_ref()),
        _ => false,
    }
}

#[inline]
fn fast_number(v: &ValRef<'_>) -> Option<f64> {
    match v {
        ValRef::Num(n) => Some(*n),
        ValRef::Ref(JsValue::Number(n)) => Some(*n),
        ValRef::Ref(JsValue::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        ValRef::Owned(v) => match v.as_ref() {
            JsValue::Number(n) => Some(*n),
            JsValue::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        },
        _ => None,
    }
}

#[inline]
fn relational_val<'a, 'b>(left: ValRef<'a>, right: ValRef<'b>, op: CmpOp) -> bool {
    if let (Some(a), Some(b)) = (fast_number(&left), fast_number(&right)) {
        return match op {
            CmpOp::Gt => a > b,
            CmpOp::Lt => a < b,
            CmpOp::Ge => a >= b,
            CmpOp::Le => a <= b,
            _ => false,
        };
    }
    let lp = left.into_primitive();
    let rp = right.into_primitive();
    let ord: Option<Ordering> = match (&lp, &rp) {
        (JsPrimitive::Str(a), JsPrimitive::Str(b)) => Some(js_utf16_cmp(a, b)),
        _ => {
            let a = lp.to_number();
            let b = rp.to_number();
            if a.is_nan() || b.is_nan() {
                None
            } else if a < b {
                Some(Ordering::Less)
            } else if a > b {
                Some(Ordering::Greater)
            } else {
                Some(Ordering::Equal)
            }
        }
    };
    match (op, ord) {
        (CmpOp::Lt, Some(Ordering::Less)) => true,
        (CmpOp::Gt, Some(Ordering::Greater)) => true,
        (CmpOp::Le, Some(Ordering::Less | Ordering::Equal)) => true,
        (CmpOp::Ge, Some(Ordering::Greater | Ordering::Equal)) => true,
        _ => false,
    }
}

#[inline]
pub(crate) fn compare_val_refs<'a, 'b>(
    left: ValRef<'a>,
    right: ValRef<'b>,
    op: CmpOp,
) -> bool {
    if left.is_nullish() || right.is_nullish() {
        return false;
    }
    if !op.is_eq() && (left.is_string() || right.is_string()) {
        return false;
    }
    match op {
        CmpOp::Unknown => false,
        CmpOp::Eq => strict_eq_val(&left, &right),
        CmpOp::Ne => !strict_eq_val(&left, &right),
        _ => relational_val(left, right, op),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Operand resolution
// ─────────────────────────────────────────────────────────────────────────────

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

fn type_error_read_operand(target: &str, operand: &JsValue) -> FastErr {
    let message = match operand {
        JsValue::Array(_) => format!("Cannot read properties of {target}"),
        JsValue::Object(_) => {
            format!("Cannot read properties of {target} (reading '#<Object>')")
        }
        JsValue::Map(_) => format!("Cannot read properties of {target} (reading '#<Map>')"),
        JsValue::Set(_) => format!("Cannot read properties of {target} (reading '#<Set>')"),
        other => format!(
            "Cannot read properties of {target} (reading '{}')",
            js_to_string(other)
        ),
    };
    Box::new(ConditionError::type_error(message))
}

#[cold]
fn type_error_read_str(target: &str, key: &str) -> FastErr {
    Box::new(ConditionError::type_error(format!(
        "Cannot read properties of {target} (reading '{key}')"
    )))
}

#[inline]
fn other_property_val_ref<'a>(
    value: &'a JsValue,
    key: &str,
) -> FastResult<ValRef<'a>> {
    match value {
        JsValue::Array(items) => {
            if key == "length" {
                Ok(ValRef::Num(items.len() as f64))
            } else if let Some(i) = canonical_array_index(key) {
                Ok(match items.get(i) {
                    Some(v) => ValRef::Owned(Box::new(v.clone())),
                    None => ValRef::Ref(&JS_UNDEFINED),
                })
            } else {
                Ok(ValRef::Ref(&JS_UNDEFINED))
            }
        }
        JsValue::String(s) => {
            if key == "length" {
                Ok(ValRef::Num(s.encode_utf16().count() as f64))
            } else if let Some(i) = canonical_array_index(key) {
                let units: Vec<u16> = s.encode_utf16().collect();
                Ok(match units.get(i) {
                    Some(u) => match char::from_u32(*u as u32) {
                        Some(c) => ValRef::Owned(Box::new(JsValue::String(c.to_string()))),
                        None => ValRef::Ref(&JS_UNDEFINED),
                    },
                    None => ValRef::Ref(&JS_UNDEFINED),
                })
            } else {
                Ok(ValRef::Ref(&JS_UNDEFINED))
            }
        }
        _ => Ok(ValRef::Ref(&JS_UNDEFINED)),
    }
}

#[inline]
fn lookup_factor_str<'a>(
    key: &str,
    hash: u64,
    factors: &'a FactorResults,
) -> FastResult<ValRef<'a>> {
    match factors {
        FactorResults::Object(obj) => Ok(match obj.get_str_prehashed(key, hash) {
            Some(v) => ValRef::Ref(v),
            None => ValRef::Ref(&JS_UNDEFINED),
        }),
        FactorResults::Map(entries) => {
            for (k, v) in entries {
                if let JsValue::String(ks) = k {
                    if ks == key {
                        return Ok(ValRef::Ref(v));
                    }
                }
            }
            Ok(ValRef::Ref(&JS_UNDEFINED))
        }
        FactorResults::Null => Err(type_error_read_str("null", key)),
        FactorResults::Undefined => Err(type_error_read_str("undefined", key)),
        FactorResults::Other(v) => other_property_val_ref(v, key),
    }
}

#[inline]
fn lookup_factor_key<'a>(key: &JsValue, factors: &'a FactorResults) -> FastResult<ValRef<'a>> {
    match key {
        JsValue::String(s) => lookup_factor_str(s, fast_hash_str(s), factors),
        other => match factors {
            FactorResults::Object(obj) => Ok(match obj.get_js_key(other) {
                Some(v) => ValRef::Ref(v),
                None => ValRef::Ref(&JS_UNDEFINED),
            }),
            FactorResults::Map(entries) => {
                for (k, v) in entries {
                    if js_same_value_zero_ref(k, other) {
                        return Ok(ValRef::Ref(v));
                    }
                }
                Ok(ValRef::Ref(&JS_UNDEFINED))
            }
            FactorResults::Null => Err(type_error_read_operand("null", other)),
            FactorResults::Undefined => Err(type_error_read_operand("undefined", other)),
            FactorResults::Other(v) => {
                let prop = js_to_string(other);
                other_property_val_ref(v, &prop)
            }
        },
    }
}

/// Fast `_getOperandValue` for direct AST evaluation (no allocation on common
/// string-key / numeric-literal paths).
#[inline]
fn eval_operand_direct<'a>(operand: &JsValue, factors: &'a FactorResults) -> FastResult<ValRef<'a>> {
    match operand {
        JsValue::String(s) => {
            let pf = crate::numeric::js_parse_float_str(s);
            if !pf.is_nan() {
                Ok(ValRef::Num(pf))
            } else {
                lookup_factor_str(s, fast_hash_str(s), factors)
            }
        }
        JsValue::Number(n) => {
            // JS `parseFloat(n)` = parseFloat(String(n)); for non-NaN numbers
            // it round-trips (except -0 -> +0).
            let pf = if n.is_nan() {
                f64::NAN
            } else if *n == 0.0 {
                0.0
            } else {
                *n
            };
            if !pf.is_nan() {
                Ok(ValRef::Num(pf))
            } else {
                lookup_factor_key(operand, factors)
            }
        }
        JsValue::Null | JsValue::Undefined | JsValue::Bool(_) => {
            lookup_factor_key(operand, factors)
        }
        other => {
            let pf = js_parse_float(other);
            if !pf.is_nan() {
                Ok(ValRef::Num(pf))
            } else {
                lookup_factor_key(operand, factors)
            }
        }
    }
}

#[inline]
fn eval_operand_plan<'a>(
    plan: &'a Plan,
    factors: &'a FactorResults,
    op: &PlanOperand,
) -> FastResult<ValRef<'a>> {
    match op {
        PlanOperand::Num(n) => Ok(ValRef::Num(*n)),
        PlanOperand::Key { id, hash } => {
            let key: &str = plan.strings[*id as usize].as_ref();
            lookup_factor_str(key, *hash, factors)
        }
        PlanOperand::Other { id, raw } => {
            let other = &plan.others[*id as usize];
            if *raw {
                Ok(ValRef::Ref(other))
            } else {
                lookup_factor_key(other, factors)
            }
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Direct AST evaluation (no compiled plan needed)
// ─────────────────────────────────────────────────────────────────────────────

#[inline]
fn eval_comparison_direct_fast(
    node: &ComparisonNode,
    factors: &FactorResults,
) -> FastResult<bool> {
    let left = eval_operand_direct(&node.left, factors)?;
    let right = if node.right_is_string_literal() {
        ValRef::Ref(&node.right)
    } else {
        eval_operand_direct(&node.right, factors)?
    };
    Ok(compare_val_refs(
        left,
        right,
        CmpOp::from_operator(&node.operator),
    ))
}

pub(crate) fn eval_comparison_direct(
    node: &ComparisonNode,
    factors: &FactorResults,
) -> Result<bool, ConditionError> {
    eval_comparison_direct_fast(node, factors).map_err(|e| *e)
}

pub(crate) fn eval_ast_bool(node: &Ast, factors: &FactorResults) -> Result<bool, ConditionError> {
    eval_ast_bool_fast(node, factors).map_err(|e| *e)
}

fn eval_ast_bool_fast(node: &Ast, factors: &FactorResults) -> FastResult<bool> {
    eval_ast_bool_rec(node, factors, 0)
}

#[inline]
fn eval_ast_bool_rec(node: &Ast, factors: &FactorResults, depth: u32) -> FastResult<bool> {
    if depth >= REC_DEPTH_LIMIT {
        return eval_ast_bool_iterative(node, factors);
    }
    match node {
        Ast::And { .. } => eval_ast_and_chain(node, factors, depth),
        Ast::Or { .. } => eval_ast_or_chain(node, factors, depth),
        Ast::IsNull { operand } => Ok(eval_operand_direct(operand, factors)?.is_nullish()),
        Ast::IsNotNull { operand } => Ok(!eval_operand_direct(operand, factors)?.is_nullish()),
        Ast::Comparison(c) => eval_comparison_direct_fast(c, factors),
        Ast::Invalid(_) => Ok(false),
    }
}

/// Evaluate a flattened AND chain: left-deep chains are descended iteratively
/// (no recursion overhead when the first clause is false); right operands are
/// stored in a small stack-allocated buffer.
#[inline]
fn eval_ast_and_chain(node: &Ast, factors: &FactorResults, depth: u32) -> FastResult<bool> {
    let mut rights: [std::mem::MaybeUninit<&Ast>; 64] = unsafe { std::mem::MaybeUninit::uninit().assume_init() };
    let mut n_rights = 0usize;
    let mut cur = node;
    while let Ast::And { left, right } = cur {
        if n_rights >= 64 {
            return eval_ast_bool_iterative(node, factors);
        }
        rights[n_rights].write(right.as_ref());
        n_rights += 1;
        cur = left.as_ref();
        if depth >= REC_DEPTH_LIMIT {
            return eval_ast_bool_iterative(node, factors);
        }
    }
    if !eval_ast_bool_rec(cur, factors, depth + 1)? {
        return Ok(false);
    }
    while n_rights > 0 {
        n_rights -= 1;
        let right = unsafe { rights[n_rights].assume_init() };
        if !eval_ast_bool_rec(right, factors, depth + 1)? {
            return Ok(false);
        }
    }
    Ok(true)
}

#[inline]
fn eval_ast_or_chain(node: &Ast, factors: &FactorResults, depth: u32) -> FastResult<bool> {
    let mut rights: [std::mem::MaybeUninit<&Ast>; 64] = unsafe { std::mem::MaybeUninit::uninit().assume_init() };
    let mut n_rights = 0usize;
    let mut cur = node;
    while let Ast::Or { left, right } = cur {
        if n_rights >= 64 {
            return eval_ast_bool_iterative(node, factors);
        }
        rights[n_rights].write(right.as_ref());
        n_rights += 1;
        cur = left.as_ref();
        if depth >= REC_DEPTH_LIMIT {
            return eval_ast_bool_iterative(node, factors);
        }
    }
    if eval_ast_bool_rec(cur, factors, depth + 1)? {
        return Ok(true);
    }
    while n_rights > 0 {
        n_rights -= 1;
        let right = unsafe { rights[n_rights].assume_init() };
        if eval_ast_bool_rec(right, factors, depth + 1)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn eval_ast_bool_iterative(node: &Ast, factors: &FactorResults) -> FastResult<bool> {
    enum Task<'a> {
        Eval(&'a Ast),
        AndAfterLeft(&'a Ast),
        OrAfterLeft(&'a Ast),
    }
    let mut tasks: Vec<Task<'_>> = vec![Task::Eval(node)];
    let mut values: Vec<bool> = Vec::new();
    while let Some(task) = tasks.pop() {
        match task {
            Task::Eval(n) => match n {
                Ast::And { left, right } => {
                    tasks.push(Task::AndAfterLeft(right));
                    tasks.push(Task::Eval(left));
                }
                Ast::Or { left, right } => {
                    tasks.push(Task::OrAfterLeft(right));
                    tasks.push(Task::Eval(left));
                }
                Ast::IsNull { operand } => {
                    values.push(eval_operand_direct(operand, factors)?.is_nullish());
                }
                Ast::IsNotNull { operand } => {
                    values.push(!eval_operand_direct(operand, factors)?.is_nullish());
                }
                Ast::Comparison(c) => values.push(eval_comparison_direct_fast(c, factors)?),
                Ast::Invalid(_) => values.push(false),
            },
            Task::AndAfterLeft(right) => {
                let left = values.pop().unwrap_or(false);
                if !left {
                    values.push(false);
                } else {
                    tasks.push(Task::Eval(right));
                }
            }
            Task::OrAfterLeft(right) => {
                let left = values.pop().unwrap_or(false);
                if left {
                    values.push(true);
                } else {
                    tasks.push(Task::Eval(right));
                }
            }
        }
    }
    Ok(values.pop().unwrap_or(false))
}

// ─────────────────────────────────────────────────────────────────────────────
// Compiled plan evaluation: binary
// ─────────────────────────────────────────────────────────────────────────────

#[inline]
fn eval_plan_leaf(plan: &Plan, factors: &FactorResults, idx: u32) -> FastResult<bool> {
    match unsafe { plan.nodes.get_unchecked(idx as usize) } {
        PlanNode::IsNull { operand } => {
            Ok(eval_operand_plan(plan, factors, operand)?.is_nullish())
        }
        PlanNode::IsNotNull { operand } => {
            Ok(!eval_operand_plan(plan, factors, operand)?.is_nullish())
        }
        PlanNode::Cmp { left, right, op } => {
            let lv = eval_operand_plan(plan, factors, left)?;
            let rv = eval_operand_plan(plan, factors, right)?;
            Ok(compare_val_refs(lv, rv, *op))
        }
        PlanNode::ConstFalse => Ok(false),
        PlanNode::And { .. } | PlanNode::Or { .. } => {
            debug_assert!(false, "non-leaf in bytecode Eval");
            Ok(false)
        }
    }
}

#[inline]
fn eval_bool_code(plan: &Plan, code: &[BoolInstr], factors: &FactorResults) -> FastResult<bool> {
    let mut pc = 0usize;
    let mut result = false;
    loop {
        match unsafe { *code.get_unchecked(pc) } {
            BoolInstr::Eval(idx) => {
                result = eval_plan_leaf(plan, factors, idx)?;
                pc += 1;
            }
            BoolInstr::JumpIfFalse(target) => {
                if !result {
                    pc = target as usize;
                } else {
                    pc += 1;
                }
            }
            BoolInstr::JumpIfTrue(target) => {
                if result {
                    pc = target as usize;
                } else {
                    pc += 1;
                }
            }
            BoolInstr::Halt => return Ok(result),
        }
    }
}

pub(crate) fn eval_plan_bool(plan: &Plan, factors: &FactorResults) -> Result<bool, ConditionError> {
    eval_plan_bool_fast(plan, factors).map_err(|e| *e)
}

#[inline]
fn eval_plan_bool_fast(plan: &Plan, factors: &FactorResults) -> FastResult<bool> {
    match &plan.bool_code {
        Some(code) => eval_bool_code(plan, code, factors),
        None => eval_plan_bool_rec(plan, factors, plan.root, 0),
    }
}

fn eval_plan_bool_rec(
    plan: &Plan,
    factors: &FactorResults,
    idx: u32,
    depth: u32,
) -> FastResult<bool> {
    if depth >= REC_DEPTH_LIMIT {
        return eval_plan_bool_iter(plan, factors, idx);
    }
    match unsafe { plan.nodes.get_unchecked(idx as usize) } {
        PlanNode::And { left, right } => {
            if !eval_plan_bool_rec(plan, factors, *left, depth + 1)? {
                Ok(false)
            } else {
                eval_plan_bool_rec(plan, factors, *right, depth + 1)
            }
        }
        PlanNode::Or { left, right } => {
            if eval_plan_bool_rec(plan, factors, *left, depth + 1)? {
                Ok(true)
            } else {
                eval_plan_bool_rec(plan, factors, *right, depth + 1)
            }
        }
        _ => eval_plan_leaf(plan, factors, idx),
    }
}

fn eval_plan_bool_iter(plan: &Plan, factors: &FactorResults, root: u32) -> FastResult<bool> {
    enum Task {
        Eval(u32),
        AndAfterLeft(u32),
        OrAfterLeft(u32),
    }
    let mut tasks = vec![Task::Eval(root)];
    let mut values: Vec<bool> = Vec::new();
    while let Some(task) = tasks.pop() {
        match task {
            Task::Eval(idx) => match unsafe { plan.nodes.get_unchecked(idx as usize) } {
                PlanNode::And { left, right } => {
                    tasks.push(Task::AndAfterLeft(*right));
                    tasks.push(Task::Eval(*left));
                }
                PlanNode::Or { left, right } => {
                    tasks.push(Task::OrAfterLeft(*right));
                    tasks.push(Task::Eval(*left));
                }
                _ => values.push(eval_plan_leaf(plan, factors, idx)?),
            },
            Task::AndAfterLeft(right) => {
                let left = values.pop().unwrap_or(false);
                if !left {
                    values.push(false);
                } else {
                    tasks.push(Task::Eval(right));
                }
            }
            Task::OrAfterLeft(right) => {
                let left = values.pop().unwrap_or(false);
                if left {
                    values.push(true);
                } else {
                    tasks.push(Task::Eval(right));
                }
            }
        }
    }
    Ok(values.pop().unwrap_or(false))
}

// ─────────────────────────────────────────────────────────────────────────────
// Compiled plan evaluation: tri-valued (knownKeys filter)
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
pub(crate) enum PlanKnown<'a> {
    /// Falsy `knownKeys` (null/undefined/0/false/""): compiled JS closure does
    /// NO filtering; this path is routed to `eval_plan_bool` (`Some(bool)`).
    Off,
    Set(&'a FactorKeySet),
    Values(&'a [JsValue]),
    MapEntries(&'a [(JsValue, JsValue)]),
    Invalid,
}

pub(crate) fn normalize_plan_known(known_keys: KnownKeys<'_>) -> PlanKnown<'_> {
    match known_keys {
        KnownKeys::All => PlanKnown::Off,
        KnownKeys::Set(set) => PlanKnown::Set(set),
        KnownKeys::Raw(v) => {
            if !js_truthy(v) {
                PlanKnown::Off
            } else {
                match v {
                    JsValue::Set(items) => PlanKnown::Values(items),
                    JsValue::Map(entries) => PlanKnown::MapEntries(entries),
                    _ => PlanKnown::Invalid,
                }
            }
        }
    }
}

enum OperandProbe<'a> {
    Unknown,
    Known(ValRef<'a>),
}

#[inline]
fn eval_operand_plan_tri<'a>(
    plan: &'a Plan,
    factors: &'a FactorResults,
    op: &PlanOperand,
    known: PlanKnown<'_>,
) -> FastResult<OperandProbe<'a>> {
    match op {
        PlanOperand::Num(n) => Ok(OperandProbe::Known(ValRef::Num(*n))),
        PlanOperand::Other { id, raw: true } => {
            Ok(OperandProbe::Known(ValRef::Ref(&plan.others[*id as usize])))
        }
        PlanOperand::Key { id, hash } => {
            let key: &str = plan.strings[*id as usize].as_ref();
            match known {
                PlanKnown::Off => Ok(OperandProbe::Known(lookup_factor_str(
                    key, *hash, factors,
                )?)),
                PlanKnown::Invalid => {
                    Err(Box::new(ConditionError::known_keys_has_not_function()))
                }
                PlanKnown::Set(set) => {
                    if !set.contains_str(key) {
                        Ok(OperandProbe::Unknown)
                    } else {
                        Ok(OperandProbe::Known(lookup_factor_str(key, *hash, factors)?))
                    }
                }
                PlanKnown::Values(vals) => {
                    let has = vals
                        .iter()
                        .any(|v| matches!(v, JsValue::String(s) if s.as_str() == key));
                    if !has {
                        Ok(OperandProbe::Unknown)
                    } else {
                        Ok(OperandProbe::Known(lookup_factor_str(key, *hash, factors)?))
                    }
                }
                PlanKnown::MapEntries(entries) => {
                    let has = entries
                        .iter()
                        .any(|(k, _)| matches!(k, JsValue::String(s) if s.as_str() == key));
                    if !has {
                        Ok(OperandProbe::Unknown)
                    } else {
                        Ok(OperandProbe::Known(lookup_factor_str(key, *hash, factors)?))
                    }
                }
            }
        }
        PlanOperand::Other { id, raw: false } => {
            let key = &plan.others[*id as usize];
            match known {
                PlanKnown::Off => Ok(OperandProbe::Known(lookup_factor_key(key, factors)?)),
                PlanKnown::Invalid => {
                    Err(Box::new(ConditionError::known_keys_has_not_function()))
                }
                PlanKnown::Set(set) => {
                    if !set.contains(key) {
                        Ok(OperandProbe::Unknown)
                    } else {
                        Ok(OperandProbe::Known(lookup_factor_key(key, factors)?))
                    }
                }
                PlanKnown::Values(vals) => {
                    let has = vals.iter().any(|v| js_same_value_zero_ref(v, key));
                    if !has {
                        Ok(OperandProbe::Unknown)
                    } else {
                        Ok(OperandProbe::Known(lookup_factor_key(key, factors)?))
                    }
                }
                PlanKnown::MapEntries(entries) => {
                    let has = entries
                        .iter()
                        .any(|(k, _)| js_same_value_zero_ref(k, key));
                    if !has {
                        Ok(OperandProbe::Unknown)
                    } else {
                        Ok(OperandProbe::Known(lookup_factor_key(key, factors)?))
                    }
                }
            }
        }
    }
}

pub(crate) fn eval_plan_tri(
    plan: &Plan,
    factors: &FactorResults,
    known: PlanKnown<'_>,
) -> Result<Option<bool>, ConditionError> {
    eval_plan_tri_fast(plan, factors, known).map_err(|e| *e)
}

#[inline]
fn eval_plan_tri_fast(
    plan: &Plan,
    factors: &FactorResults,
    known: PlanKnown<'_>,
) -> FastResult<Option<bool>> {
    eval_plan_tri_rec(plan, factors, known, plan.root, 0)
}

#[inline]
fn eval_plan_tri_rec(
    plan: &Plan,
    factors: &FactorResults,
    known: PlanKnown<'_>,
    idx: u32,
    depth: u32,
) -> FastResult<Option<bool>> {
    if depth >= REC_DEPTH_LIMIT {
        return eval_plan_tri_iter(plan, factors, known, idx);
    }
    match unsafe { plan.nodes.get_unchecked(idx as usize) } {
        PlanNode::And { left, right } => {
            let lv = eval_plan_tri_rec(plan, factors, known, *left, depth + 1)?;
            if lv == Some(false) {
                return Ok(Some(false));
            }
            let rv = eval_plan_tri_rec(plan, factors, known, *right, depth + 1)?;
            if rv == Some(false) {
                return Ok(Some(false));
            }
            Ok(if lv == Some(true) && rv == Some(true) {
                Some(true)
            } else {
                None
            })
        }
        PlanNode::Or { left, right } => {
            let lv = eval_plan_tri_rec(plan, factors, known, *left, depth + 1)?;
            if lv == Some(true) {
                return Ok(Some(true));
            }
            let rv = eval_plan_tri_rec(plan, factors, known, *right, depth + 1)?;
            if rv == Some(true) {
                return Ok(Some(true));
            }
            Ok(if lv == Some(false) && rv == Some(false) {
                Some(false)
            } else {
                None
            })
        }
        PlanNode::IsNull { operand } => {
            let probe = eval_operand_plan_tri(plan, factors, operand, known)?;
            Ok(match probe {
                OperandProbe::Unknown => None,
                OperandProbe::Known(v) => Some(v.is_nullish()),
            })
        }
        PlanNode::IsNotNull { operand } => {
            let probe = eval_operand_plan_tri(plan, factors, operand, known)?;
            Ok(match probe {
                OperandProbe::Unknown => None,
                OperandProbe::Known(v) => Some(!v.is_nullish()),
            })
        }
        PlanNode::Cmp { left, right, op } => {
            let lp = eval_operand_plan_tri(plan, factors, left, known)?;
            let lv = match lp {
                OperandProbe::Unknown => return Ok(None),
                OperandProbe::Known(v) => v,
            };
            let rp = eval_operand_plan_tri(plan, factors, right, known)?;
            let rv = match rp {
                OperandProbe::Unknown => return Ok(None),
                OperandProbe::Known(v) => v,
            };
            Ok(Some(compare_val_refs(lv, rv, *op)))
        }
        PlanNode::ConstFalse => Ok(Some(false)),
    }
}

fn eval_plan_tri_iter(
    plan: &Plan,
    factors: &FactorResults,
    known: PlanKnown<'_>,
    root: u32,
) -> FastResult<Option<bool>> {
    enum Task {
        Eval(u32),
        AndAfterLeft(u32),
        AndCombine,
        OrAfterLeft(u32),
        OrCombine,
    }
    let mut tasks = vec![Task::Eval(root)];
    let mut values: Vec<Option<bool>> = Vec::new();
    while let Some(task) = tasks.pop() {
        match task {
            Task::Eval(idx) => match unsafe { plan.nodes.get_unchecked(idx as usize) } {
                PlanNode::And { left, right } => {
                    tasks.push(Task::AndAfterLeft(*right));
                    tasks.push(Task::Eval(*left));
                }
                PlanNode::Or { left, right } => {
                    tasks.push(Task::OrAfterLeft(*right));
                    tasks.push(Task::Eval(*left));
                }
                PlanNode::IsNull { operand } => {
                    let probe = eval_operand_plan_tri(plan, factors, operand, known)?;
                    values.push(match probe {
                        OperandProbe::Unknown => None,
                        OperandProbe::Known(v) => Some(v.is_nullish()),
                    });
                }
                PlanNode::IsNotNull { operand } => {
                    let probe = eval_operand_plan_tri(plan, factors, operand, known)?;
                    values.push(match probe {
                        OperandProbe::Unknown => None,
                        OperandProbe::Known(v) => Some(!v.is_nullish()),
                    });
                }
                PlanNode::Cmp { left, right, op } => {
                    let lp = eval_operand_plan_tri(plan, factors, left, known)?;
                    let lv = match lp {
                        OperandProbe::Unknown => {
                            values.push(None);
                            continue;
                        }
                        OperandProbe::Known(v) => v,
                    };
                    let rp = eval_operand_plan_tri(plan, factors, right, known)?;
                    let rv = match rp {
                        OperandProbe::Unknown => {
                            values.push(None);
                            continue;
                        }
                        OperandProbe::Known(v) => v,
                    };
                    values.push(Some(compare_val_refs(lv, rv, *op)));
                }
                PlanNode::ConstFalse => values.push(Some(false)),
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

/// Convert a direct operand value to owned `JsValue` (public API helper).
pub(crate) fn operand_value_direct(
    operand: &JsValue,
    factors: &FactorResults,
) -> Result<JsValue, ConditionError> {
    eval_operand_direct(operand, factors)
        .map(|v| v.into_js_value())
        .map_err(|e| *e)
}

/// Safe bytecode-program invariant smoke test hook (debug/unit use).
#[allow(dead_code)]
pub(crate) fn plan_has_bool_code(plan: &Plan) -> bool {
    plan.bool_code.is_some()
}

// ─────────────────────────────────────────────────────────────────────────────
// Recursive `_evaluateNodeTri` oracle (identity-preserving, falsy knownKeys =
// UNKNOWN quirk) — used by `ConditionEvaluator::evaluate_node_tri`.
// ─────────────────────────────────────────────────────────────────────────────

#[inline]
fn known_gate_str(
    key: &str,
    known: PlanKnown<'_>,
) -> FastResult<bool> {
    match known {
        // `_getOperandTri`: `if (!knownKeys || ...) return {known:false}`
        PlanKnown::Off => Ok(false),
        PlanKnown::Invalid => Err(Box::new(ConditionError::known_keys_has_not_function())),
        PlanKnown::Set(set) => Ok(set.contains_str(key)),
        PlanKnown::Values(vals) => Ok(vals
            .iter()
            .any(|v| matches!(v, JsValue::String(s) if s.as_str() == key))),
        PlanKnown::MapEntries(entries) => Ok(entries
            .iter()
            .any(|(k, _)| matches!(k, JsValue::String(s) if s.as_str() == key))),
    }
}

#[inline]
fn known_gate_key(key: &JsValue, known: PlanKnown<'_>) -> FastResult<bool> {
    match known {
        PlanKnown::Off => Ok(false),
        PlanKnown::Invalid => Err(Box::new(ConditionError::known_keys_has_not_function())),
        PlanKnown::Set(set) => Ok(set.contains(key)),
        PlanKnown::Values(vals) => Ok(vals.iter().any(|v| js_same_value_zero_ref(v, key))),
        PlanKnown::MapEntries(entries) => {
            Ok(entries.iter().any(|(k, _)| js_same_value_zero_ref(k, key)))
        }
    }
}

#[inline]
fn eval_operand_tri_oracle<'a>(
    operand: &JsValue,
    factors: &'a FactorResults,
    known: PlanKnown<'_>,
) -> FastResult<Option<ValRef<'a>>> {
    match operand {
        JsValue::String(s) => {
            let pf = crate::numeric::js_parse_float_str(s);
            if !pf.is_nan() {
                Ok(Some(ValRef::Num(pf)))
            } else if !known_gate_str(s, known)? {
                Ok(None)
            } else {
                Ok(Some(lookup_factor_str(s, fast_hash_str(s), factors)?))
            }
        }
        JsValue::Number(n) => {
            let pf = if n.is_nan() {
                f64::NAN
            } else if *n == 0.0 {
                0.0
            } else {
                *n
            };
            if !pf.is_nan() {
                Ok(Some(ValRef::Num(pf)))
            } else if !known_gate_key(operand, known)? {
                Ok(None)
            } else {
                Ok(Some(lookup_factor_key(operand, factors)?))
            }
        }
        JsValue::Null | JsValue::Undefined | JsValue::Bool(_) => {
            if !known_gate_key(operand, known)? {
                Ok(None)
            } else {
                Ok(Some(lookup_factor_key(operand, factors)?))
            }
        }
        other => {
            let pf = js_parse_float(other);
            if !pf.is_nan() {
                Ok(Some(ValRef::Num(pf)))
            } else if !known_gate_key(operand, known)? {
                Ok(None)
            } else {
                Ok(Some(lookup_factor_key(operand, factors)?))
            }
        }
    }
}

pub(crate) fn eval_ast_node_tri_oracle(
    node: &Ast,
    factors: &FactorResults,
    known_keys: KnownKeys<'_>,
) -> Result<Option<bool>, ConditionError> {
    eval_ast_node_tri_oracle_fast(node, factors, normalize_plan_known(known_keys)).map_err(|e| *e)
}

fn eval_ast_node_tri_oracle_fast(
    node: &Ast,
    factors: &FactorResults,
    known: PlanKnown<'_>,
) -> FastResult<Option<bool>> {
    enum Task<'a> {
        Eval(&'a Ast),
        AndAfterLeft(&'a Ast),
        AndCombine,
        OrAfterLeft(&'a Ast),
        OrCombine,
    }
    let mut tasks: Vec<Task<'_>> = vec![Task::Eval(node)];
    let mut values: Vec<Option<bool>> = Vec::new();
    while let Some(task) = tasks.pop() {
        match task {
            Task::Eval(n) => match n {
                Ast::And { left, right } => {
                    tasks.push(Task::AndAfterLeft(right));
                    tasks.push(Task::Eval(left));
                }
                Ast::Or { left, right } => {
                    tasks.push(Task::OrAfterLeft(right));
                    tasks.push(Task::Eval(left));
                }
                Ast::IsNull { operand } => {
                    let probe = eval_operand_tri_oracle(operand, factors, known)?;
                    values.push(match probe {
                        None => None,
                        Some(v) => Some(v.is_nullish()),
                    });
                }
                Ast::IsNotNull { operand } => {
                    let probe = eval_operand_tri_oracle(operand, factors, known)?;
                    values.push(match probe {
                        None => None,
                        Some(v) => Some(!v.is_nullish()),
                    });
                }
                Ast::Comparison(c) => {
                    let lp = eval_operand_tri_oracle(&c.left, factors, known)?;
                    let lv = match lp {
                        None => {
                            values.push(None);
                            continue;
                        }
                        Some(v) => v,
                    };
                    let rv = if c.right_is_string_literal() {
                        ValRef::Ref(&c.right)
                    } else {
                        match eval_operand_tri_oracle(&c.right, factors, known)? {
                            None => {
                                values.push(None);
                                continue;
                            }
                            Some(v) => v,
                        }
                    };
                    values.push(Some(compare_val_refs(
                        lv,
                        rv,
                        CmpOp::from_operator(&c.operator),
                    )));
                }
                Ast::Invalid(_) => values.push(Some(false)),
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
