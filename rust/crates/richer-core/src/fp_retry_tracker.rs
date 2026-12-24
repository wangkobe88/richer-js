//! `core/FpRetryTracker.js` — T203 FP reject in-gate retry state machine.
//!
//! All times injected (`now_ms`); no wall clock. JS quirks preserved:
//! `register` uses `Number(budget)` coercion + integer/positive checks, `signalId
//! == null` rejects, `reason || null` keeps non-string truthy values, `if (pass)`
//! is truthy (not strict `=== true`), attempts are returned as shallow array copies.

use crate::error::{RicherError, RicherResult};
use crate::js::{self, JsNum};
use crate::ordered::OrderedMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FpAttempt {
    pub n: u64,
    pub verdict: String,
    pub reason: Option<Value>,
    pub at: JsNum,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FpPending {
    pub leg_id: Value,
    pub signal_id: Value,
    pub budget: JsNum,
    pub remaining: JsNum,
    pub attempts: Vec<FpAttempt>,
    pub registered_at: JsNum,
    pub last_eval_at: JsNum,
    pub strategy_name: Value,
    pub skips: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum FpTickCheck {
    Eval,
    Expired {
        budget: JsNum,
        attempts: Vec<FpAttempt>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FpRecordResult {
    pub pass: bool,
    pub exhausted: bool,
    pub remaining: JsNum,
    pub attempts: Vec<FpAttempt>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FpRegisterInput {
    pub leg_id: Option<Value>,
    /// `None` = missing/undefined; `Some(Value::Null)` = explicit null (both reject).
    pub signal_id: Option<Value>,
    pub budget: Value,
    pub now_ms: JsNum,
    pub strategy_name: Option<Value>,
}

impl FpRegisterInput {
    pub fn new(
        leg_id: Option<Value>,
        signal_id: Option<Value>,
        budget: Value,
        now_ms: f64,
    ) -> Self {
        Self {
            leg_id,
            signal_id,
            budget,
            now_ms: JsNum::Number(now_ms),
            strategy_name: None,
        }
    }

    pub fn from_value(payload: &Value) -> Self {
        let get = |k: &str| js::js_get_prop(payload, k).cloned();
        let opt = |k: &str| -> Option<Value> {
            match get(k) {
                None => None,
                Some(v) if js::is_js_undefined(&v) => None,
                Some(v) => Some(v),
            }
        };
        let budget = opt("budget").unwrap_or_else(js::js_undefined_encoded);
        let now_ms = match get("nowMs") {
            None => JsNum::Undefined,
            Some(v) if js::is_js_undefined(&v) => JsNum::Undefined,
            Some(v) => JsNum::from_value(&v),
        };
        Self {
            leg_id: opt("legId"),
            signal_id: opt("signalId"),
            budget,
            now_ms,
            strategy_name: opt("strategyName"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct FpRetryTracker {
    pub spacing_ms: f64,
    pub horizon_ms: f64,
    spacing_ms_raw: JsNum,
    horizon_ms_raw: JsNum,
    pendings: OrderedMap<FpPending>,
}

impl Default for FpRetryTracker {
    fn default() -> Self {
        Self::new(200.0, 30000.0)
    }
}

impl FpRetryTracker {
    /// Constructor stores values verbatim (no validation, matching JS).
    pub fn new(spacing_ms: f64, horizon_ms: f64) -> Self {
        Self {
            spacing_ms,
            horizon_ms,
            spacing_ms_raw: JsNum::Number(spacing_ms),
            horizon_ms_raw: JsNum::Number(horizon_ms),
            pendings: OrderedMap::new(),
        }
    }

    /// Raw stored constructor values (JS keeps arbitrary values verbatim;
    /// arithmetic coerces via `ToNumber`).
    pub fn spacing_ms_value(&self) -> &JsNum {
        &self.spacing_ms_raw
    }

    pub fn horizon_ms_value(&self) -> &JsNum {
        &self.horizon_ms_raw
    }

    /// JS-shaped constructor `new FpRetryTracker({ spacingMs = 200, horizonMs = 30000 } = {})`.
    ///
    /// Missing/`undefined` opts -> default `{}`; `null` opts throws Node 23.4
    /// TypeError (`Cannot read properties of null (reading 'spacingMs')`);
    /// other primitives/arrays box and yield undefined properties -> defaults.
    pub fn from_opts_value(opts: Option<&Value>) -> RicherResult<Self> {
        if let Some(Value::Null) = opts {
            return Err(RicherError::JsTypeError(
                "Cannot read properties of null (reading 'spacingMs')".to_string(),
            ));
        }
        let get = |k: &str| -> Option<&Value> {
            opts.filter(|o| matches!(o, Value::Object(_)))
                .and_then(|o| js::js_get_prop(o, k))
        };
        let spacing_raw = match get("spacingMs") {
            None => JsNum::Number(200.0),
            Some(v) if js::is_js_undefined(v) => JsNum::Number(200.0),
            Some(v) => JsNum::from_value(v),
        };
        let horizon_raw = match get("horizonMs") {
            None => JsNum::Number(30000.0),
            Some(v) if js::is_js_undefined(v) => JsNum::Number(30000.0),
            Some(v) => JsNum::from_value(v),
        };
        let spacing = spacing_raw.to_number();
        let horizon = horizon_raw.to_number();
        Ok(Self {
            spacing_ms: spacing,
            horizon_ms: horizon,
            spacing_ms_raw: spacing_raw,
            horizon_ms_raw: horizon_raw,
            pendings: OrderedMap::new(),
        })
    }

    pub fn size(&self) -> usize {
        self.pendings.len()
    }

    /// Register a pending retry. `None` = no-op (does not touch existing pending).
    pub fn register(&mut self, token: &str, input: FpRegisterInput) -> Option<FpPending> {
        let n = js::js_number_parse(&input.budget);
        let is_integer = n.is_finite() && n.fract() == 0.0;
        if !is_integer || n <= 0.0 {
            return None;
        }
        let signal_id = match &input.signal_id {
            None => return None,
            Some(v) if js::is_js_nullish(v) => return None,
            Some(v) => v.clone(),
        };
        let leg_id = match input.leg_id {
            None => js::js_undefined_encoded(),
            Some(v) if js::is_js_undefined(&v) => js::js_undefined_encoded(),
            Some(v) => js::js_normalize_encoded_value(&v),
        };
        let signal_id = js::js_normalize_encoded_value(&signal_id);
        let strategy_name = match input.strategy_name {
            None => Value::Null,
            Some(v) if js::is_js_undefined(&v) => Value::Null,
            Some(v) => js::js_normalize_encoded_value(&v),
        };
        let p = FpPending {
            leg_id,
            signal_id,
            budget: JsNum::Number(n),
            remaining: JsNum::Number(n),
            attempts: Vec::new(),
            registered_at: input.now_ms.clone(),
            last_eval_at: input.now_ms,
            strategy_name,
            skips: 0,
        };
        self.pendings.insert(token.to_string(), p.clone());
        Some(p)
    }

    pub fn pending_of(&self, token: &str) -> Option<FpPending> {
        self.pendings.get(token).cloned()
    }

    pub fn note_skip(&mut self, token: &str) {
        if let Some(p) = self.pendings.get_mut(token) {
            p.skips += 1;
        }
    }

    /// Pure read tick check: expired (strict `>`) has priority over eval (`>=`).
    pub fn tick_check(&self, token: &str, now_ms: f64) -> Option<FpTickCheck> {
        let p = self.pendings.get(token)?;
        if now_ms - p.registered_at.to_number() > self.horizon_ms {
            return Some(FpTickCheck::Expired {
                budget: p.budget.clone(),
                attempts: p.attempts.clone(),
            });
        }
        if now_ms - p.last_eval_at.to_number() >= self.spacing_ms {
            return Some(FpTickCheck::Eval);
        }
        None
    }

    /// Record a retry evaluation result. `pass` is truthy-checked (Q8).
    pub fn record_result(
        &mut self,
        token: &str,
        pass: &Value,
        reason: &Value,
        now_ms: f64,
    ) -> Option<FpRecordResult> {
        let pass_truthy = js::js_is_truthy(pass);
        let pos = self.pendings.position(token)?;
        let reason_val = if js::js_is_truthy(reason) {
            Some(js::js_normalize_encoded_value(reason))
        } else {
            None
        };
        let attempts_clone;
        let remaining_val;
        let exhausted;
        {
            let p = self.pendings.entry_mut(pos);
            p.attempts.push(FpAttempt {
                n: (p.attempts.len() + 1) as u64,
                verdict: if pass_truthy { "pass" } else { "reject" }.to_string(),
                reason: reason_val,
                at: JsNum::Number(now_ms),
            });
            p.last_eval_at = JsNum::Number(now_ms);
            if pass_truthy {
                attempts_clone = p.attempts.clone();
                remaining_val = 0.0;
                exhausted = false;
            } else {
                let rem = p.remaining.to_number() - 1.0;
                p.remaining = JsNum::Number(rem);
                attempts_clone = p.attempts.clone();
                if rem <= 0.0 {
                    remaining_val = 0.0;
                    exhausted = true;
                } else {
                    remaining_val = rem;
                    exhausted = false;
                }
            }
        }
        if pass_truthy || exhausted {
            self.pendings.remove(token);
        }
        Some(FpRecordResult {
            pass: pass_truthy,
            exhausted,
            remaining: JsNum::Number(remaining_val),
            attempts: attempts_clone,
        })
    }

    /// Convenience typed reason wrapper (strings only); retains JS semantics via Value.
    pub fn record_result_bool(
        &mut self,
        token: &str,
        pass: bool,
        reason: Option<&str>,
        now_ms: f64,
    ) -> Option<FpRecordResult> {
        let pass_v = Value::Bool(pass);
        let reason_v = match reason {
            Some(s) => Value::String(s.to_string()),
            None => Value::Null,
        };
        self.record_result(token, &pass_v, &reason_v, now_ms)
    }

    pub fn clear(&mut self, token: &str) {
        self.pendings.remove(token);
    }

    pub fn clear_all(&mut self) {
        self.pendings.clear();
    }

    /// Pending tokens in Map insertion order (harness snapshot helper).
    pub fn pending_tokens(&self) -> Vec<String> {
        self.pendings.iter().map(|(k, _)| k.clone()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T0: f64 = 1_700_000_000_000.0;

    fn input(sig: Option<Value>, budget: Value, now: f64) -> FpRegisterInput {
        FpRegisterInput::new(Some(json!("L")), sig, budget, now)
    }

    #[test]
    fn fpr_defaults_and_register_noop() {
        let tk = FpRetryTracker::default();
        assert_eq!(tk.spacing_ms, 200.0);
        assert_eq!(tk.horizon_ms, 30000.0);
        let tk2 = FpRetryTracker::from_opts_value(Some(&json!({"spacingMs": 2000}))).unwrap();
        assert_eq!(tk2.spacing_ms, 2000.0);
        assert_eq!(tk2.horizon_ms, 30000.0);
        let tk3 = FpRetryTracker::new(1.0, 2.0);
        assert_eq!((tk3.spacing_ms, tk3.horizon_ms), (1.0, 2.0));

        let mut tk = FpRetryTracker::default();
        for bad in [json!(0), json!(-1), json!(1.5), json!(f64::INFINITY), json!(null), json!("x")] {
            assert!(tk.register("t", input(Some(json!("s1")), bad, T0)).is_none());
        }
        assert!(tk.register("t", input(None, json!(2), T0)).is_none());
        assert!(tk.register("t", input(Some(json!(null)), json!(2), T0)).is_none());
        assert!(tk.register("t", FpRegisterInput::from_value(&json!({"legId":"L","budget":2,"nowMs":T0}))).is_none());
        // budget coercion quirks: '2' -> 2, true -> 1; null/'' -> 0 no-op; array [2] -> 2
        let p = tk.register("t", input(Some(json!(0)), json!("2"), T0)).unwrap();
        assert_eq!(p.budget, JsNum::Number(2.0));
        assert_eq!(p.signal_id, json!(0));
        let tk_b = FpRetryTracker::default();
        assert_eq!(tk_b.clone().register("t", input(Some(json!("")), json!(true), T0)).unwrap().budget, JsNum::Number(1.0));
        assert!(tk_b.clone().register("t2", input(Some(json!(false)), json!(null), T0)).is_none());
        assert!(tk_b.clone().register("t2", input(Some(json!(false)), json!(""), T0)).is_none());
        assert!(tk_b.clone().register("t2", input(Some(json!(false)), json!([2]), T0)).is_some());
        // no-op does not overwrite existing pending
        let mut tk4 = FpRetryTracker::default();
        tk4.register("t", input(Some(json!("s1")), json!(2), T0));
        assert!(tk4.register("t", input(Some(json!("s2")), json!(0), T0)).is_none());
        assert_eq!(tk4.pending_of("t").unwrap().signal_id, json!("s1"));
        assert_eq!(tk4.pending_of("t").unwrap().remaining, JsNum::Number(2.0));
        // signalId 0/''/false are non-null legal
        let mut tk5 = FpRetryTracker::default();
        assert!(tk5.register("a", input(Some(json!("")), json!(1), T0)).is_some());
        assert!(tk5.register("b", input(Some(json!(false)), json!(1), T0)).is_some());
        assert!(tk5.register("c", input(Some(json!(0)), json!(1), T0)).is_some());
        // from_value missing budget -> undefined -> non-integer no-op; strategyName defaults null
        let mut tk6 = FpRetryTracker::default();
        let p6 = tk6
            .register(
                "t",
                FpRegisterInput::from_value(&json!({"legId": "L", "signalId": "s", "budget": 2, "nowMs": 1000})),
            )
            .unwrap();
        assert_eq!(p6.strategy_name, json!(null));
        assert_eq!(p6.leg_id, json!("L"));
    }

    #[test]
    fn fpr_spacing_eval_and_record_results() {
        let mut tk = FpRetryTracker::default();
        tk.register("t", input(Some(json!("s1")), json!(2), T0));
        assert_eq!(tk.pending_of("t").unwrap().remaining, JsNum::Number(2.0));
        assert!(tk.tick_check("t", T0 + 100.0).is_none());
        assert_eq!(tk.tick_check("t", T0 + 200.0), Some(FpTickCheck::Eval));
        let r = tk.record_result("t", &json!(false), &json!("launch_fail_dead"), T0 + 200.0).unwrap();
        assert!(!r.pass && r.remaining == JsNum::Number(1.0) && !r.exhausted && r.attempts.len() == 1);
        assert_eq!(r.attempts[0].reason, Some(json!("launch_fail_dead")));
        assert_eq!(r.attempts[0].verdict, "reject");
        assert_eq!(r.attempts[0].n, 1);
        assert_eq!(r.attempts[0].at, JsNum::Number(T0 + 200.0));
        assert!(tk.tick_check("t", T0 + 399.0).is_none());
        assert_eq!(tk.tick_check("t", T0 + 400.0), Some(FpTickCheck::Eval));
        // overwrite pending with new signal
        tk.register("t", input(Some(json!("s2")), json!(1), T0 + 3500.0));
        let p = tk.pending_of("t").unwrap();
        assert_eq!(p.signal_id, json!("s2"));
        assert_eq!(p.remaining, JsNum::Number(1.0));
        let r2 = tk.record_result("t", &json!(false), &json!("tail_no_buyer_pressure"), T0 + 6000.0).unwrap();
        assert!(!r2.pass && r2.exhausted);
        assert!(tk.pending_of("t").is_none());
        // pass clears pending
        tk.register("u", input(Some(json!("s3")), json!(2), T0));
        let r3 = tk.record_result("u", &json!(true), &json!(null), T0 + 2100.0).unwrap();
        assert!(r3.pass);
        assert!(tk.pending_of("u").is_none());
        assert!(tk.tick_check("u", T0 + 9999.0).is_none());
        // record_result no pending -> null
        assert!(tk.record_result("none", &json!(false), &json!("x"), T0).is_none());
        // attempts returned copy: later record does not change earlier array
        let mut tk2 = FpRetryTracker::default();
        tk2.register("t", input(Some(json!("s")), json!(3), 0.0));
        let a = tk2.record_result("t", &json!(false), &json!("r1"), 100.0).unwrap();
        assert_eq!(a.attempts.len(), 1);
        let b = tk2.record_result("t", &json!(false), &json!("r2"), 200.0).unwrap();
        assert_eq!(a.attempts.len(), 1);
        assert_eq!(b.attempts.len(), 2);
        assert_eq!(b.attempts[1].n, 2);
        assert_eq!(tk2.pending_of("t").unwrap().last_eval_at, JsNum::Number(200.0));
        // repeated tickCheck does not mutate lastEvalAt
        tk2.register("z", input(Some(json!("s")), json!(2), 0.0));
        let _ = tk2.tick_check("z", 200.0);
        let _ = tk2.tick_check("z", 200.0);
        assert_eq!(tk2.pending_of("z").unwrap().last_eval_at, JsNum::Number(0.0));
    }

    #[test]
    fn fpr_horizon_expired_precedence() {
        let mut tk = FpRetryTracker::default();
        tk.register("v", input(Some(json!("s4")), json!(3), T0));
        // exact horizon 30000 -> not expired; spacing reached -> eval
        assert_eq!(tk.tick_check("v", T0 + 30000.0), Some(FpTickCheck::Eval));
        // 30001 -> expired with budget/attempts copy, pending retained
        let st = tk.tick_check("v", T0 + 30001.0).unwrap();
        match st {
            FpTickCheck::Expired { budget, attempts } => {
                assert_eq!(budget, JsNum::Number(3.0));
                assert!(attempts.is_empty());
            }
            _ => panic!("expected expired"),
        }
        assert!(tk.pending_of("v").is_some());
        // expired priority over eval even when spacing reached
        let mut tk2 = FpRetryTracker::default();
        tk2.register("v", input(Some(json!("s")), json!(2), 0.0));
        tk2.record_result("v", &json!(false), &json!("r"), 200.0);
        assert!(matches!(tk2.tick_check("v", 30001.0), Some(FpTickCheck::Expired { .. })));
        // spacing boundary == spacing -> eval; diff 1 -> null
        let mut tk3 = FpRetryTracker::new(200.0, 30000.0);
        tk3.register("s", input(Some(json!("s")), json!(2), 0.0));
        assert!(tk3.tick_check("s", 199.0).is_none());
        assert_eq!(tk3.tick_check("s", 200.0), Some(FpTickCheck::Eval));
        // JSON shapes
        assert_eq!(serde_json::to_value(FpTickCheck::Eval).unwrap(), json!({"kind": "eval"}));
        let exp = serde_json::to_value(FpTickCheck::Expired { budget: JsNum::Number(3.0), attempts: vec![] }).unwrap();
        assert_eq!(exp, json!({"kind": "expired", "budget": 3, "attempts": []}));
    }

    #[test]
    fn fpr_overwrite_and_clear() {
        let mut tk = FpRetryTracker::default();
        tk.register("t", input(Some(json!("s1")), json!(2), T0));
        tk.record_result("t", &json!(false), &json!("r"), T0 + 200.0);
        let old = tk.pending_of("t").unwrap();
        assert_eq!(old.attempts.len(), 1);
        // new register overwrites even with attempts
        let newp = tk.register("t", input(Some(json!("s2")), json!(1), T0 + 400.0)).unwrap();
        assert_eq!(newp.attempts.len(), 0);
        assert_eq!(newp.signal_id, json!("s2"));
        assert_eq!(tk.pending_of("t").unwrap().signal_id, json!("s2"));
        // clear token / clearAll
        tk.register("u", input(Some(json!("s3")), json!(1), T0));
        assert_eq!(tk.size(), 2);
        tk.clear("t");
        assert!(tk.pending_of("t").is_none());
        assert!(tk.pending_of("u").is_some());
        tk.clear_all();
        assert_eq!(tk.size(), 0);
        assert!(tk.pending_of("u").is_none());
    }

    #[test]
    fn fpr_note_skip_observational() {
        let mut tk = FpRetryTracker::default();
        tk.note_skip("missing");
        tk.register("t", input(Some(json!("s1")), json!(2), T0));
        tk.note_skip("t");
        tk.note_skip("t");
        let p = tk.pending_of("t").unwrap();
        assert_eq!(p.skips, 2);
        assert_eq!(p.remaining, JsNum::Number(2.0));
        assert_eq!(p.last_eval_at, JsNum::Number(T0));
        assert_eq!(tk.tick_check("t", T0 + 200.0), Some(FpTickCheck::Eval));
        let r = tk.record_result("t", &json!(false), &json!("r"), T0 + 200.0).unwrap();
        assert_eq!(r.remaining, JsNum::Number(1.0));
        assert_eq!(tk.pending_of("t").unwrap().skips, 2); // recordResult doesn't reset skips
    }

    #[test]
    fn fpr_case_b6ee_replay() {
        const T: fn(f64) -> f64 = |sec| T0 + sec * 1000.0;
        let tick_sec = [0.8, 1.8, 1.9, 31.8];
        let t7n_at = |ts: f64| -> u32 {
            if ts < T(0.8) { 1 } else if ts < T(1.8) { 2 } else { 3 }
        };
        let mut old = FpRetryTracker::new(2000.0, 30000.0);
        old.register("b6ee", input(Some(json!("s0")), json!(1), T0));
        let old_eval_n = tick_sec
            .iter()
            .filter(|s| matches!(old.tick_check("b6ee", T(**s)), Some(FpTickCheck::Eval)))
            .count();
        assert_eq!(old_eval_n, 0);
        assert!(matches!(old.tick_check("b6ee", T(31.8)), Some(FpTickCheck::Expired { .. })));

        let mut tk = FpRetryTracker::default();
        tk.register("b6ee", input(Some(json!("sig1")), json!(2), T0));
        assert_eq!(tk.tick_check("b6ee", T(0.8)), Some(FpTickCheck::Eval));
        let pass0 = t7n_at(T(0.8)) > 2;
        let r0 = tk.record_result("b6ee", &json!(pass0), &json!("launch_fail_dead"), T(0.8)).unwrap();
        assert!(!r0.pass && !r0.exhausted && r0.remaining == JsNum::Number(1.0));
        assert_eq!(tk.tick_check("b6ee", T(1.8)), Some(FpTickCheck::Eval));
        let pass1 = t7n_at(T(1.8)) > 2;
        let r1 = tk.record_result("b6ee", &json!(pass1), &json!(null), T(1.8)).unwrap();
        assert!(r1.pass && r1.attempts.len() == 2);
        assert!(tk.pending_of("b6ee").is_none());
        // budget 1 fails at +0.8s
        let mut tk1 = FpRetryTracker::default();
        tk1.register("b6ee", input(Some(json!("sig1")), json!(1), T0));
        let _ = tk1.tick_check("b6ee", T(0.8));
        let r1b = tk1.record_result("b6ee", &json!(false), &json!("launch_fail_dead"), T(0.8)).unwrap();
        assert!(r1b.exhausted);
        assert!(tk1.pending_of("b6ee").is_none());
        assert!(tk1.tick_check("b6ee", T(1.8)).is_none());
    }

    #[test]
    fn fpr_budget_coercion_and_truthy_pass() {
        assert_eq!(js::js_number_parse(&json!("2")), 2.0);
        let mut tk = FpRetryTracker::default();
        let p = tk.register("t", input(Some(json!("s")), json!("2"), 0.0)).unwrap();
        assert_eq!(p.budget, JsNum::Number(2.0));
        // truthy non-boolean pass: 1 and "x" take the pass path with verdict pass / pass:true
        let r = tk.record_result("t", &json!(1), &json!("ok"), 10.0).unwrap();
        assert!(r.pass);
        assert_eq!(r.attempts[0].verdict, "pass");
        assert_eq!(r.attempts[0].reason, Some(json!("ok")));
        assert!(tk.pending_of("t").is_none());
        let mut tk2 = FpRetryTracker::default();
        tk2.register("t", input(Some(json!("s")), json!(2), 0.0));
        let r2 = tk2.record_result("t", &json!("x"), &json!(""), 10.0).unwrap();
        assert!(r2.pass);
        assert_eq!(r2.attempts[0].verdict, "pass");
        assert_eq!(r2.attempts[0].reason, None);
        // falsy pass values reject
        for falsy in [json!(false), json!(0), json!(""), json!(null), json!({"$jsNumber": "NaN"})] {
            let mut t = FpRetryTracker::default();
            t.register("t", input(Some(json!("s")), json!(1), 0.0));
            let rr = t.record_result("t", &falsy, &json!(null), 1.0).unwrap();
            assert!(!rr.pass);
            assert_eq!(rr.attempts[0].verdict, "reject");
        }
    }

    #[test]
    fn fpr_reason_falsy_and_nonscalar() {
        let mut tk = FpRetryTracker::default();
        tk.register("t", input(Some(json!("s")), json!(10), 0.0));
        for (i, falsy) in [
            json!(""),
            json!(0),
            json!(false),
            json!(null),
            json!({"$jsUndefined": true}),
            json!({"$jsNumber": "NaN"}),
        ]
        .into_iter()
        .enumerate()
        {
            let r = tk.record_result("t", &json!(false), &falsy, i as f64).unwrap();
            // reason serializes as null for all falsy values
            let v = serde_json::to_value(&r.attempts[0]).unwrap();
            assert_eq!(v["reason"], json!(null), "falsy case {i}");
        }
        // truthy non-string values kept as-is (Q8 quirk)
        let mut tk2 = FpRetryTracker::default();
        tk2.register("t", input(Some(json!("s")), json!(5), 0.0));
        let r = tk2.record_result("t", &json!(false), &json!(1), 1.0).unwrap();
        assert_eq!(r.attempts[0].reason, Some(json!(1)));
        let r = tk2.record_result("t", &json!(false), &json!({"a": 1}), 2.0).unwrap();
        assert_eq!(r.attempts[1].reason, Some(json!({"a": 1})));
        let r = tk2.record_result("t", &json!(false), &json!("x"), 3.0).unwrap();
        assert_eq!(r.attempts[2].reason, Some(json!("x")));
        // recordResult does not include skips in result
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v.as_object().unwrap().len(), 4);
        assert_eq!(v["remaining"], json!(2));
    }
    #[test]
    fn fpr_ctor_value_adapter_null_undefined() {
        // `= {}` default: missing / undefined -> defaults
        let u = json!({"$jsUndefined": true});
        for opts in [None, Some(&u)] {
            let tk = FpRetryTracker::from_opts_value(opts).unwrap();
            assert_eq!(tk.spacing_ms, 200.0);
            assert_eq!(tk.horizon_ms, 30000.0);
        }
        // null opts -> TypeError reading 'spacingMs' (Node 23.4 verbatim)
        let err = FpRetryTracker::from_opts_value(Some(&json!(null))).unwrap_err();
        assert_eq!(err.js_name(), "TypeError");
        assert_eq!(
            err.to_string(),
            "Cannot read properties of null (reading 'spacingMs')"
        );
        // primitive/array opts box with undefined properties -> defaults
        for v in [json!(5), json!("x"), json!(true), json!([])] {
            let tk = FpRetryTracker::from_opts_value(Some(&v)).unwrap();
            assert_eq!(tk.spacing_ms, 200.0);
            assert_eq!(tk.horizon_ms, 30000.0);
        }
    }
}
