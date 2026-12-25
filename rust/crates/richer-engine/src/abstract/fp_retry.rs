//! FP retry engine glue (`FpRetryTracker` M1 core + Abstract L1795-1972;
//! abstract-engine-mechanisms.md §4.3).
//!
//! The tracker state machine lives in `richer_core::fp_retry_tracker`; this
//! module owns signal metadata writes, the T203d leg condition gate, the
//! re-evaluation through the unified gate layer and the resume payload.

use richer_core::fp_retry_tracker::{FpPending, FpRegisterInput, FpTickCheck};
use richer_core::js::JsNum;
use richer_strategy::js_value::FactorResults;
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{classify_point_type, PointTypeInfo};
use serde_json::{Map, Value};

use crate::r#abstract::gate_orchestrator::{GateLayerContext, GateLayerOutcome};
use crate::r#abstract::lifecycle::{jsval_to_json, AbstractEngine};
use crate::r#abstract::sell_path::strategy_jsval;

/// Resume payload for `_evaluateBuyPath({resume})`.
#[derive(Debug, Clone)]
pub struct FpRetryResume {
    pub strategy: JsVal,
    pub strategy_id: String,
    pub signal_id: String,
    pub gate_layer: Option<GateLayerOutcome>,
    pub signal_registered_at: Option<f64>,
}

#[derive(Debug, Clone)]
pub enum FpRetryTickResult {
    NotHandled,
    Handled,
    Resume(FpRetryResume),
}

fn jsnum_json(n: &JsNum) -> Value {
    n.to_json_value()
}

fn attempts_json(attempts: &[richer_core::fp_retry_tracker::FpAttempt]) -> Value {
    serde_json::to_value(attempts).unwrap_or(Value::Array(Vec::new()))
}

fn signal_id_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => n
            .as_f64()
            .map(richer_core::js::js_number_to_string),
        _ => None,
    }
}

impl AbstractEngine {
    /// `_fpRetryOnReject(tokenAddress, strategy, signalId, {…})` (§4.3).
    pub fn fp_retry_on_reject(
        &mut self,
        token_address: &str,
        strategy: &JsVal,
        signal_id: Option<&str>,
        fire_price_bnb: Option<f64>,
        signal_created_at: Option<f64>,
        strategy_name: &str,
    ) {
        let sg = strategy.prop("signalGate");
        let budget_raw = sg.prop("fpRetry");
        let budget_num = budget_raw.js_to_number();
        let signal_id = match signal_id {
            Some(s) if !s.is_empty() => s,
            _ => return,
        };
        if !(budget_num > 0.0) {
            return;
        }
        let now_ms = self.now_ms();
        let input = FpRegisterInput {
            leg_id: match strategy.prop("id") {
                JsVal::Undefined => None,
                v => Some(jsval_to_json(&v)),
            },
            signal_id: Some(Value::String(signal_id.to_string())),
            budget: jsval_to_json(&budget_raw),
            now_ms: JsNum::Number(now_ms),
            strategy_name: Some(Value::String(strategy_name.to_string())),
        };
        let pending = match self.fp_retry.register(token_address, input) {
            Some(p) => p,
            None => return,
        };
        let _ = pending;
        let tag = self.exp_tag();
        let msg = format!(
            "FpRetry 登记 | {} leg={} signal={} budget={}",
            token_address,
            strategy.prop("id").js_to_string(),
            signal_id,
            budget_num
        );
        self.log_info(&tag, &msg);
        let mut fp = Map::new();
        fp.insert("budget".into(), serde_json::json!(budget_num));
        fp.insert(
            "firePriceBnb".into(),
            fire_price_bnb
                .map(|v| serde_json::json!(v))
                .unwrap_or(Value::Null),
        );
        fp.insert(
            "signalCreatedAt".into(),
            signal_created_at
                .map(|v| serde_json::json!(v))
                .unwrap_or(Value::Null),
        );
        fp.insert("attempts".into(), Value::Array(Vec::new()));
        let mut meta = Map::new();
        meta.insert("fpRetry".into(), Value::Object(fp));
        self.update_signal_metadata(signal_id, &Value::Object(meta), None);
    }

    fn fp_retry_metadata_update(&mut self, signal_id: &str, fp_meta: Value) {
        let mut meta = Map::new();
        meta.insert("fpRetry".into(), fp_meta);
        self.update_signal_metadata(signal_id, &Value::Object(meta), None);
    }

    /// `_fpRetryTick(tokenAddress, factors, nowMs)` (§4.3).
    ///
    /// Returns `NotHandled` when no pending / spacing not reached / reentry;
    /// `Handled` when the tick was consumed (expired/skip/reject); `Resume` when
    /// the re-evaluation passed and `_evaluateBuyPath({resume})` must continue.
    pub fn fp_retry_tick(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        now_ms: f64,
    ) -> FpRetryTickResult {
        let st = match self.fp_retry.tick_check(token_address, now_ms) {
            Some(s) => s,
            None => return FpRetryTickResult::NotHandled,
        };
        let pending = match self.fp_retry.pending_of(token_address) {
            Some(p) => p,
            None => return FpRetryTickResult::NotHandled,
        };
        if self.fp_retry_inflight.contains(token_address) {
            return FpRetryTickResult::NotHandled;
        }
        self.fp_retry_inflight.insert(token_address.to_string());
        let res = self.fp_retry_tick_inner(token_address, factors, now_ms, st, &pending);
        self.fp_retry_inflight.shift_remove(token_address);
        res
    }

    fn fp_retry_tick_inner(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        now_ms: f64,
        st: FpTickCheck,
        pending: &FpPending,
    ) -> FpRetryTickResult {
        let tag = self.exp_tag();
        let signal_id = match signal_id_str(&pending.signal_id) {
            Some(s) => s,
            None => {
                self.fp_retry.clear(token_address);
                return FpRetryTickResult::Handled;
            }
        };
        // 1. expired
        if let FpTickCheck::Expired { budget, attempts } = st {
            self.fp_retry.clear(token_address);
            let mut fp = Map::new();
            fp.insert("budget".into(), jsnum_json(&budget));
            fp.insert("attempts".into(), attempts_json(&attempts));
            if pending.skips > 0 {
                fp.insert("skipped".into(), Value::from(pending.skips));
            }
            fp.insert("expired".into(), Value::Bool(true));
            self.fp_retry_metadata_update(&signal_id, Value::Object(fp));
            return FpRetryTickResult::Handled;
        }
        // 2. strategy lookup (buy + signalGate + legId match)
        let leg_id_want = match &pending.leg_id {
            Value::String(s) => Some(s.clone()),
            _ => None,
        };
        let strategy = match self.strategy_engine.strategies().iter().find(|s| {
            s.is_buy()
                && s.signal_gate.is_some()
                && match (&s.id, &leg_id_want) {
                    (JsVal::String(id), Some(want)) => id == want,
                    _ => false,
                }
        }) {
            Some(s) => s.clone(),
            None => {
                self.fp_retry.clear(token_address);
                return FpRetryTickResult::Handled;
            }
        };
        // 3. T203d leg condition gate (AST direct)
        let factor_results = FactorResults::from_js_value(&factors.to_js_value());
        let passes = if strategy.condition_text.trim().is_empty() {
            true
        } else {
            match self
                .strategy_engine
                .evaluator()
                .evaluate_ast(strategy.condition.as_ref(), &factor_results)
            {
                Ok(b) => b,
                Err(e) => {
                    let msg = format!("FP Retry 条件复评异常: {}", e.message());
                    self.log_warn(&tag, &msg);
                    false
                }
            }
        };
        if !passes {
            self.fp_retry.note_skip(token_address);
            let msg = format!(
                "[FP Retry] 条件已翻假，跳过本次重评（不烧预算）| {token_address}"
            );
            self.log_debug(&tag, &msg);
            return FpRetryTickResult::Handled;
        }
        // 4. re-evaluate unified gate layer (real time: no anchorMs)
        if !self.unified_gate_layer {
            self.log_error(&tag, "FP Retry 需要 unified v2 门层（当前包模式不支持）");
            return FpRetryTickResult::Handled;
        }
        let pt_info = self.classify_point_type_engine_at(factors, token_address);
        let policy = match &pt_info {
            Some(info) => info.policy.clone(),
            None => JsVal::Null,
        };
        let pt_info_js = match &pt_info {
            Some(info) => info.to_js_val(),
            None => JsVal::Null,
        };
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return FpRetryTickResult::Handled,
        };
        let fa_state = self.fa_state_jsval(token_address);
        let leg_js = strategy_jsval(&strategy);
        let fire_price_bnb = match factors.prop("currentPriceBnb") {
            JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
            JsVal::Number(n) if n.is_finite() => Some(n),
            _ => Some(0.0),
        };
        let p_name = match &pending.strategy_name {
            Value::String(s) => s.clone(),
            _ => String::new(),
        };
        let ctx = GateLayerContext {
            anchor_ms: None,
            fire_price_bnb,
            strategy_name: Some(p_name),
            signal_created_at: Some(now_ms),
            point_type_policy: policy,
            fire_factors: factors.clone(),
            point_type_info: pt_info_js,
        };
        let gl = match self.evaluate_gate_layer(
            token_address,
            &token,
            &fa_state,
            Some(&signal_id),
            &leg_js,
            factors,
            &ctx,
        ) {
            Ok(gl) => gl,
            Err(e) => {
                let msg = format!("FP Retry 门层重评异常: {e}");
                self.log_warn(&tag, &msg);
                return FpRetryTickResult::Handled;
            }
        };
        // 5. record result
        let primary_gate_fp = matches!(gl.primary.prop("gate"), JsVal::String(ref s) if s == "fp");
        let fp_pass = !primary_gate_fp;
        let fp_reason: Option<String> = if fp_pass {
            None
        } else {
            let reason = gl.sections.prop("factorCheck").prop("reason");
            let reason_str = match reason {
                JsVal::String(s) => s,
                JsVal::Undefined | JsVal::Null => "null".to_string(),
                other => other.js_to_string(),
            };
            Some(format!("因子门拒买（{}）", reason_str))
        };
        let pass_val = Value::Bool(fp_pass);
        let reason_val = match &fp_reason {
            Some(r) => Value::String(r.clone()),
            None => Value::Null,
        };
        let rec = match self
            .fp_retry
            .record_result(token_address, &pass_val, &reason_val, now_ms)
        {
            Some(r) => r,
            None => return FpRetryTickResult::Handled,
        };
        let mut fp = Map::new();
        fp.insert("budget".into(), jsnum_json(&pending.budget));
        fp.insert("attempts".into(), attempts_json(&rec.attempts));
        if pending.skips > 0 {
            fp.insert("skipped".into(), Value::from(pending.skips));
        }
        if rec.exhausted {
            fp.insert("exhausted".into(), Value::Bool(true));
        }
        self.fp_retry_metadata_update(&signal_id, Value::Object(fp));
        if rec.pass {
            let msg = format!(
                "FpRetry 重评通过 → 续跑 | {} leg={} signal={}",
                token_address,
                strategy.id.js_to_string(),
                signal_id
            );
            self.log_info(&tag, &msg);
            let registered_at = pending.registered_at.to_number();
            let strategy_id = strategy.id.js_to_string();
            return FpRetryTickResult::Resume(FpRetryResume {
                strategy: leg_js,
                strategy_id,
                signal_id,
                gate_layer: Some(gl),
                signal_registered_at: if registered_at.is_finite() {
                    Some(registered_at)
                } else {
                    None
                },
            });
        }
        let remaining = rec.remaining.to_number();
        let msg = if rec.exhausted {
            format!(
                "FpRetry 重评仍拒（预算耗尽→终态）| {} leg={}",
                token_address,
                strategy.id.js_to_string()
            )
        } else {
            format!(
                "FpRetry 重评仍拒（剩 {} 次）| {} leg={}",
                remaining,
                token_address,
                strategy.id.js_to_string()
            )
        };
        self.log_info(&tag, &msg);
        FpRetryTickResult::Handled
    }

    pub fn classify_point_type_engine(&self, factors: &JsVal) -> Option<PointTypeInfo> {
        let resolved = self.strategy_resolved.as_ref()?;
        let modules = resolved.prop("modules");
        if !modules.prop("pointType").js_truthy() {
            return None;
        }
        let fr = FactorResults::from_js_value(&factors.to_js_value());
        classify_point_type(&fr, self.point_types.point_type_active_by_id.as_ref())
    }

    /// 点位分类（读取当前区块生命周期类别作为 `tokenType` 上下文；未启用生命周期=同旧行为）。
    pub fn classify_point_type_engine_at(
        &self,
        factors: &JsVal,
        token: &str,
    ) -> Option<PointTypeInfo> {
        let resolved = self.strategy_resolved.as_ref()?;
        let modules = resolved.prop("modules");
        if !modules.prop("pointType").js_truthy() {
            return None;
        }
        let fr = FactorResults::from_js_value(&factors.to_js_value());
        let tt = self
            .token_lifecycle_tracker
            .get(token)
            .map(|s| s.token_type.as_str());
        richer_strategy::strategy::classify_point_type_with_token_type(
            &fr,
            self.point_types.point_type_active_by_id.as_ref(),
            richer_strategy::strategy::point_type::point_type_runtime(),
            tt,
        )
    }
}
