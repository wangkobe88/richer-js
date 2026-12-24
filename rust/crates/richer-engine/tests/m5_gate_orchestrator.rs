//! M5 unified v2 gate-layer orchestration seam (§5.3) + signalGate exclusion (§4.2).

use std::cell::RefCell;

use richer_engine::r#abstract::gate_orchestrator::*;
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Value};

fn jsv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

struct FakeKernel {
    activation: JsVal,
    usage: JsVal,
    fp_effective_pass: bool,
    tpa_snapshot: Option<JsVal>,
    decide_result: JsVal,
    decide_calls: RefCell<Vec<(String, String, String, String, String, String, String, String)>>,
    build_section_calls: RefCell<Vec<String>>,
    plan_calls: RefCell<usize>,
}

impl FakeKernel {
    fn all_active() -> Self {
        Self {
            activation: jsv(json!({
                "fp": "active", "fpExempt": ["exemptArm"], "fpActiveArms": ["addArm"],
                "tpa": "active"
            })),
            usage: jsv(json!({"fp": true, "af": true, "cheat": true, "bp": true})),
            fp_effective_pass: true,
            tpa_snapshot: Some(jsv(json!({"tokenScore": 5}))),
            decide_result: jsv(json!({
                "pass": true,
                "reason": null,
                "primary": null,
                "t189SbwBurst": true,
                "sections": {
                    "factorCheck": {"gates": [{"id": "g1", "hit": false, "activated": true, "blocked": false}]},
                    "actFrontGate": {"status": "assessed"},
                    "cheatCheck": {"status": "analyzed", "grade": "healthy"},
                    "buyPoint": {"status": "assessed"},
                    "tpaGate": {"status": "skipped"}
                }
            })),
            decide_calls: RefCell::new(Vec::new()),
            build_section_calls: RefCell::new(Vec::new()),
            plan_calls: RefCell::new(0),
        }
    }
}

impl GateDecisionKernel for FakeKernel {
    fn resolve_activation(&self, _policy: &JsVal) -> JsVal {
        self.activation.clone()
    }
    fn gate_usage(&self, _activation: &JsVal) -> JsVal {
        self.usage.clone()
    }
    fn fp_effective_pass(&self, _activation: &JsVal, _prep: &JsVal, _fp: &JsVal) -> bool {
        self.fp_effective_pass
    }
    fn bp_plan(
        &self,
        _activation: &JsVal,
        _prep: &JsVal,
        _fp: &JsVal,
        _tpa: &JsVal,
        _af: &JsVal,
        _cheat: &JsVal,
    ) -> JsVal {
        *self.plan_calls.borrow_mut() += 1;
        jsv(json!({"stuffingOnly": false, "writeBpRow": true}))
    }
    fn decide(
        &self,
        _activation: &JsVal,
        _prep: &JsVal,
        _fp: &JsVal,
        _tpa: &JsVal,
        _af: &JsVal,
        _cheat: &JsVal,
        _bp: &JsVal,
        pass_levels: &JsVal,
    ) -> Result<JsVal, String> {
        self.decide_calls.borrow_mut().push((
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            pass_levels.js_json_stringify(),
        ));
        Ok(self.decide_result.clone())
    }
    fn build_section(
        &self,
        _activation: &JsVal,
        _prep: &JsVal,
        _rows: &JsVal,
        _primary: &JsVal,
        pass: bool,
        _point_type_info: &JsVal,
    ) -> JsVal {
        self.build_section_calls
            .borrow_mut()
            .push(pass.to_string());
        jsv(json!({"v": "GL2", "pass": pass}))
    }
    fn tpa_factors_snapshot(&self, _tpa: &JsVal) -> Option<JsVal> {
        self.tpa_snapshot.clone()
    }
}

struct FakeServices {
    calls: RefCell<Vec<(String, JsVal)>>,
    prep_ok: bool,
    cheat_err: Option<String>,
    tpa_err: Option<String>,
    fp_err: Option<String>,
    tpa_present: bool,
    meta_calls: RefCell<Vec<JsVal>>,
    fp_response: Option<JsVal>,
    tpa_response: Option<JsVal>,
}

impl Default for FakeServices {
    fn default() -> Self {
        Self {
            calls: RefCell::new(Vec::new()),
            prep_ok: true,
            cheat_err: None,
            tpa_err: None,
            fp_err: None,
            tpa_present: true,
            meta_calls: RefCell::new(Vec::new()),
            fp_response: None,
            tpa_response: None,
        }
    }
}

impl GateServices for FakeServices {
    fn prepare_gate_layer(&mut self, _t: &str, m: &JsVal, _c: &JsVal, opts: &JsVal) -> JsVal {
        self.calls.borrow_mut().push(("prepare".into(), opts.clone()));
        self.meta_calls.borrow_mut().push(m.clone());
        jsv(json!({"ok": self.prep_ok, "pull": {"anchorTickCount": 12}}))
    }
    fn evaluate_factor_pre_buy(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(("fp".into(), opts.clone()));
        if let Some(e) = &self.fp_err {
            return Err(e.clone());
        }
        Ok(self.fp_response.clone().unwrap_or_else(|| jsv(json!({"status": "assessed", "pass": true, "version": "FP183"}))))
    }
    fn evaluate_act_front(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, opts: &JsVal) -> JsVal {
        self.calls.borrow_mut().push(("af".into(), opts.clone()));
        jsv(json!({"status": "assessed", "act": "mid", "sbw": "none"}))
    }
    fn gate_buy_point(&mut self, _t: &str, a1: &JsVal, a2: &JsVal, a3: &JsVal) -> Result<JsVal, String> {
        let mut joined = serde_json::Map::new();
        joined.insert("a1".into(), jsv_val(a1));
        joined.insert("a2".into(), jsv_val(a2));
        joined.insert("a3".into(), jsv_val(a3));
        self.calls
            .borrow_mut()
            .push(("cheat".into(), jsv(Value::Object(joined))));
        match &self.cheat_err {
            Some(e) => Err(e.clone()),
            None => Ok(jsv(json!({"status": "analyzed", "grade": "healthy"}))),
        }
    }
    fn tpa_evaluate(&mut self, input: &JsVal) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(("tpa".into(), input.clone()));
        match &self.tpa_err {
            Some(e) => Err(e.clone()),
            None => Ok(self.tpa_response.clone().unwrap_or_else(|| jsv(json!({"status": "assessed", "pass": true})))),
        }
    }
    fn evaluate_factor_bp(&mut self, _prep: &JsVal, _c: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(("bp".into(), opts.clone()));
        Ok(jsv(json!({"status": "assessed", "assessment": {"bucket": "neutral"}})))
    }
    fn has_tpa_service(&self) -> bool {
        self.tpa_present
    }
}

fn jsv_val(v: &JsVal) -> Value {
    v.to_fixture_json()
}

fn base_token() -> JsVal {
    jsv(json!({"token": "0xtoken", "symbol": "TKN", "name": "Token", "platform": "fourmeme", "createdAt": 1700000000, "creatorAddress": "0xcreator"}))
}

fn base_fa_state() -> JsVal {
    jsv(json!({"totalSupply": 1000000000.0, "platform": "fourmeme"}))
}

fn base_strategy() -> JsVal {
    jsv(json!({"id": "buy_0_1", "signalGate": {"maxTriggers": 2, "bpPassLevels": ["good", "neutral"]}}))
}

fn ctx() -> GateLayerContext {
    let mut c = GateLayerContext::new(jsv(json!({"tpaCheck": "active"})), jsv(json!({"tokenAgeSec": 20})));
    c.fire_price_bnb = Some(0.5);
    c.strategy_name = Some("P1".into());
    c.signal_created_at = Some(1000.0);
    c
}

#[test]
fn full_unified_flow_call_order_options_and_metadata() {
    let mut services = FakeServices::default();
    let kernel = FakeKernel::all_active();
    let mut context = ctx();
    context.anchor_ms = Some(123.0);
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-1"),
        &base_strategy(),
        &context,
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    assert!(out.pass);
    assert!(out.t189_sbw_burst);
    assert_eq!(out.reason, JsVal::Null);
    assert_eq!(out.gate_layer.prop("v").as_str(), Some("GL2"));
    assert_eq!(kernel.build_section_calls.borrow().as_slice(), &["true".to_string()]);

    let calls = services.calls.borrow();
    let names: Vec<&str> = calls.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, vec!["prepare", "fp", "af", "cheat", "tpa", "bp"]);

    // prepare opts anchorMs only
    assert_eq!(calls[0].1.prop("anchorMs").js_to_number(), 123.0);
    // fp opts: armExempt / armAdd / pruneInactiveArms / trendFactors (no armAllow)
    let fp_opts = &calls[1].1;
    assert_eq!(fp_opts.prop("armExempt").as_array().unwrap().len(), 1);
    assert_eq!(fp_opts.prop("armAdd").as_array().unwrap().len(), 1);
    assert_eq!(fp_opts.prop("pruneInactiveArms"), JsVal::Bool(true));
    assert_eq!(fp_opts.prop("trendFactors").prop("tokenAgeSec").js_to_number(), 20.0);
    assert!(fp_opts.prop("armAllow") == JsVal::Undefined);
    assert!(fp_opts.prop("armClass") == JsVal::Undefined);
    // af opts prebuilt = prep
    assert_eq!(calls[2].1.prop("prebuilt").prop("ok"), JsVal::Bool(true));
    // cheat args: {} / {experimentId, signalId} / {}
    let cheat_args = &calls[3].1;
    assert!(cheat_args.prop("a1").is_plain_object() && cheat_args.prop("a1").keys().is_empty());
    assert_eq!(cheat_args.prop("a2").prop("experimentId").as_str(), Some("exp-1"));
    assert_eq!(cheat_args.prop("a2").prop("signalId").as_str(), Some("sig-1"));
    assert!(cheat_args.prop("a3").is_plain_object() && cheat_args.prop("a3").keys().is_empty());
    // tpa input
    let tpa_in = &calls[4].1;
    assert_eq!(tpa_in.prop("tokenAddress").as_str(), Some("0xtoken"));
    assert_eq!(tpa_in.prop("asOfMs").js_to_number(), 123.0);
    // bp opts (non-live: no deferWriteRow)
    let bp_opts = &calls[5].1;
    assert_eq!(bp_opts.prop("stuffingOnly"), JsVal::Bool(false));
    assert_eq!(bp_opts.prop("writeRow"), JsVal::Bool(true));
    assert!(bp_opts.prop("deferWriteRow") == JsVal::Undefined);

    // decide got passLevels from strategy.signalGate.bpPassLevels
    assert!(kernel.decide_calls.borrow()[0].7.contains("good"));

    // metaUpdate: five sections + gateLayer + tpaFactors
    let meta = out.meta_update.as_ref().expect("signal_id present → metaUpdate");
    let keys = meta.keys();
    assert_eq!(
        keys,
        vec![
            "factorCheck", "actFrontGate", "cheatCheck", "buyPoint", "tpaGate", "gateLayer", "tpaFactors"
        ]
    );
    assert_eq!(meta.prop("gateLayer").prop("v").as_str(), Some("GL2"));
    assert_eq!(meta.prop("tpaFactors").prop("tokenScore").js_to_number(), 5.0);
}

#[test]
fn live_adds_defer_write_row() {
    let mut services = FakeServices::default();
    let kernel = FakeKernel::all_active();
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-1"),
        &base_strategy(),
        &ctx(),
        "exp-1",
        true,
        true,
        None,
    )
    .unwrap();
    let calls = services.calls.borrow();
    let bp = calls.iter().find(|(n, _)| n == "bp").unwrap();
    assert_eq!(bp.1.prop("deferWriteRow"), JsVal::Bool(true));
    // no anchorMs key when ctx.anchor_ms None
    let prep = calls.iter().find(|(n, _)| n == "prepare").unwrap();
    assert!(prep.1.prop("anchorMs") == JsVal::Undefined);
}

#[test]
fn usage_pruning_skips_unused_gates_and_lazy_tpa() {
    let mut kernel = FakeKernel::all_active();
    kernel.usage = jsv(json!({"fp": false, "af": false, "cheat": false, "bp": false}));
    kernel.fp_effective_pass = false;
    let mut services = FakeServices::default();
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    let names: Vec<String> = services
        .calls
        .borrow()
        .iter()
        .map(|(n, _)| n.clone())
        .collect();
    assert_eq!(names, vec!["prepare"]);
    assert!(out.pass);
    // tpa active but fp_effective_pass false → never called
    assert_eq!(*kernel.plan_calls.borrow(), 1);
}

#[test]
fn af_flag_off_skips_af_only() {
    let mut kernel = FakeKernel::all_active();
    kernel.usage = jsv(json!({"fp": false, "af": true, "cheat": false, "bp": false}));
    let mut services = FakeServices::default();
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false, // act_front_gate_enabled false
        false,
        None,
    )
    .unwrap();
    let names: Vec<String> = services
        .calls
        .borrow()
        .iter()
        .map(|(n, _)| n.clone())
        .collect();
    assert_eq!(names, vec!["prepare", "tpa"]);
}

#[test]
fn prep_failure_skips_fp_af_bp_but_still_calls_cheat() {
    let mut kernel = FakeKernel::all_active();
    kernel.fp_effective_pass = false;
    let mut services = FakeServices::default();
    services.prep_ok = false;
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    let names: Vec<String> = services
        .calls
        .borrow()
        .iter()
        .map(|(n, _)| n.clone())
        .collect();
    assert_eq!(names, vec!["prepare", "cheat"]);
}

#[test]
fn fp_skip_armed_arm_allow_and_cheat_only_arm_class() {
    // skip + armed → armAllow only
    let mut kernel = FakeKernel::all_active();
    kernel.activation = jsv(json!({"fp": "skip", "fpActiveArms": ["a1"], "fpExempt": ["e1"], "tpa": "skip"}));
    kernel.usage = jsv(json!({"fp": true, "af": false, "cheat": false, "bp": false}));
    let mut services = FakeServices::default();
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap();
    let calls = services.calls.borrow();
    let fp_opts = &calls.iter().find(|(n, _)| n == "fp").unwrap().1;
    assert_eq!(fp_opts.prop("armAllow").as_array().unwrap().len(), 1);
    assert!(fp_opts.prop("armAdd") == JsVal::Undefined);
    assert!(fp_opts.prop("armExempt") == JsVal::Undefined);
    assert_eq!(fp_opts.prop("pruneInactiveArms"), JsVal::Bool(true));

    // cheatOnly + active arms → armClass + armAdd (+ armExempt)
    let mut kernel = FakeKernel::all_active();
    kernel.activation = jsv(json!({"fp": "cheatOnly", "fpActiveArms": ["a1"], "fpExempt": ["e1"], "tpa": "skip"}));
    kernel.usage = jsv(json!({"fp": true, "af": false, "cheat": false, "bp": false}));
    let mut services = FakeServices::default();
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap();
    let calls = services.calls.borrow();
    let fp_opts = &calls.iter().find(|(n, _)| n == "fp").unwrap().1;
    assert_eq!(fp_opts.prop("armClass").as_str(), Some("cheat"));
    assert_eq!(fp_opts.prop("armAdd").as_array().unwrap().len(), 1);
    assert_eq!(fp_opts.prop("armExempt").as_array().unwrap().len(), 1);
    assert!(fp_opts.prop("armAllow") == JsVal::Undefined);
}

#[test]
fn cheat_and_tpa_errors_map_to_fail_objects() {
    let mut kernel = FakeKernel::all_active();
    kernel.usage = jsv(json!({"fp": false, "af": false, "cheat": true, "bp": false}));
    // we want tpa called then error:
    kernel.fp_effective_pass = true;
    kernel.activation = jsv(json!({"fp": "skip", "fpExempt": [], "fpActiveArms": [], "tpa": "active"}));
    let mut services = FakeServices::default();
    services.cheat_err = Some("boom".into());
    services.tpa_err = Some("tpa exploded".into());
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-2"),
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    );
    let calls = services.calls.borrow();
    // tpa error replacement is passed to bp plan (kernel) — verify via decide? Our fake kernel doesn't record inputs,
    // but we can at least verify the calls happened and error strings did not abort.
    let names: Vec<&str> = calls.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, vec!["prepare", "cheat", "tpa"]);
    // cheat error object built and no panic; verify via calling helper directly through a fresh kernel is covered in meta test.
}

#[test]
fn cheat_error_shape_reaches_decide() {
    // Capture inputs via a dedicated kernel.
    struct CaptureKernel {
        cheat: RefCell<String>,
        tpa: RefCell<String>,
    }
    impl GateDecisionKernel for CaptureKernel {
        fn resolve_activation(&self, _p: &JsVal) -> JsVal {
            jsv(json!({"fp": "skip", "fpExempt": [], "fpActiveArms": [], "tpa": "active"}))
        }
        fn gate_usage(&self, _a: &JsVal) -> JsVal {
            jsv(json!({"fp": false, "af": false, "cheat": true, "bp": false}))
        }
        fn fp_effective_pass(&self, _a: &JsVal, _p: &JsVal, _f: &JsVal) -> bool {
            true
        }
        fn bp_plan(
            &self,
            _a: &JsVal,
            _p: &JsVal,
            _f: &JsVal,
            _t: &JsVal,
            _af: &JsVal,
            _c: &JsVal,
        ) -> JsVal {
            jsv(json!({"stuffingOnly": false, "writeBpRow": false}))
        }
        fn decide(
            &self,
            _a: &JsVal,
            _p: &JsVal,
            _f: &JsVal,
            tpa: &JsVal,
            _af: &JsVal,
            cheat: &JsVal,
            _bp: &JsVal,
            _pl: &JsVal,
        ) -> Result<JsVal, String> {
            *self.cheat.borrow_mut() = cheat.js_json_stringify();
            *self.tpa.borrow_mut() = tpa.js_json_stringify();
            Ok(jsv(json!({"pass": false, "reason": "blocked", "primary": {"gate": "cheat"}, "t189SbwBurst": false, "sections": {"factorCheck": {"gates": []}}})))
        }
        fn build_section(&self, _a: &JsVal, _p: &JsVal, _r: &JsVal, _pr: &JsVal, _pass: bool, _i: &JsVal) -> JsVal {
            jsv(json!({"v": "GL2"}))
        }
    }
    let kernel = CaptureKernel {
        cheat: RefCell::new(String::new()),
        tpa: RefCell::new(String::new()),
    };
    let mut services = FakeServices::default();
    services.cheat_err = Some("boom".into());
    services.tpa_err = Some("tpa exploded".into());
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap();
    assert!(!out.pass);
    assert_eq!(out.reason.as_str(), Some("blocked"));
    assert!(kernel.cheat.borrow().contains("factor_error"));
    assert!(kernel.cheat.borrow().contains("\"status\":\"fail\""));
    let tpa = kernel.tpa.borrow();
    assert!(tpa.contains("tpa_service") || tpa.contains("tpa exploded"));
    assert!(tpa.contains("tpa exploded"));
    assert!(tpa.contains("\"lines\":null"));
    // metaUpdate has no signal_id (None) → no metadata payload; tpaFactors None too
    assert!(out.meta_update.is_none());
    assert!(out.status_update.is_none());
    assert!(out.fa_projection.is_none());
}

#[test]
fn decision_failure_propagates_and_anchor_zero_is_null() {
    // anchorMs 0/NaN → treated as null (no anchorMs key)
    for anchor in [Some(0.0), Some(f64::NAN), None] {
        let mut services = FakeServices::default();
        let kernel = FakeKernel::all_active();
        let mut context = ctx();
        context.anchor_ms = anchor;
        let _ = evaluate_gate_layer(
            &mut services,
            &kernel,
            "0xtoken",
            &base_token(),
            &base_fa_state(),
            None,
            &base_strategy(),
            &context,
            "exp-1",
            false,
            false,
            None,
        );
        let calls = services.calls.borrow();
        assert!(calls[0].1.prop("anchorMs") == JsVal::Undefined, "anchor {anchor:?}");
    }

    struct ErrKernel(FakeKernel);
    impl GateDecisionKernel for ErrKernel {
        fn resolve_activation(&self, p: &JsVal) -> JsVal {
            self.0.resolve_activation(p)
        }
        fn gate_usage(&self, a: &JsVal) -> JsVal {
            self.0.gate_usage(a)
        }
        fn fp_effective_pass(&self, a: &JsVal, p: &JsVal, f: &JsVal) -> bool {
            self.0.fp_effective_pass(a, p, f)
        }
        fn bp_plan(&self, a: &JsVal, p: &JsVal, f: &JsVal, t: &JsVal, af: &JsVal, c: &JsVal) -> JsVal {
            self.0.bp_plan(a, p, f, t, af, c)
        }
        fn decide(&self, _a: &JsVal, _p: &JsVal, _f: &JsVal, _t: &JsVal, _af: &JsVal, _c: &JsVal, _b: &JsVal, _l: &JsVal) -> Result<JsVal, String> {
            Err("decide failed".into())
        }
        fn build_section(&self, a: &JsVal, p: &JsVal, r: &JsVal, pr: &JsVal, pass: bool, i: &JsVal) -> JsVal {
            self.0.build_section(a, p, r, pr, pass, i)
        }
    }
    let kernel = ErrKernel(FakeKernel::all_active());
    let mut services = FakeServices::default();
    let err = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap_err();
    assert_eq!(err, "decide failed");
}

#[test]
fn signal_gate_excluded_ids_rules() {
    use std::collections::HashMap;
    let strategies = vec![
        jsv(json!({"id": "legA", "action": "buy", "signalGate": {"maxTriggers": 1, "triggerCooldownSec": 10}})),
        jsv(json!({"id": "legB", "action": "buy", "signalGate": {"maxTriggers": 3, "triggerCooldownSec": 10}})),
        jsv(json!({"id": "legC", "action": "buy"})), // no signalGate → skipped
        jsv(json!({"id": "sellX", "action": "sell", "signalGate": {"maxTriggers": 1}})),
    ];
    // no counts → None (empty map → None)
    let mut counts = HashMap::new();
    counts.insert("t".to_string(), HashMap::new());
    let last: HashMap<String, HashMap<String, f64>> = HashMap::new();
    assert_eq!(signal_gate_excluded_ids(&strategies, &counts, &last, "t", 1000.0), None);
    assert_eq!(signal_gate_excluded_ids(&strategies, &counts, &last, "nope", 1000.0), None);

    // legA exhausted, legB under cap but in cooldown, sellX exhausted also included (not action filtered)
    let mut counts = HashMap::new();
    let mut m = HashMap::new();
    m.insert("legA".to_string(), 1u64);
    m.insert("legB".to_string(), 1u64);
    m.insert("sellX".to_string(), 1u64);
    counts.insert("t".to_string(), m);
    let mut last = HashMap::new();
    let mut lm = HashMap::new();
    lm.insert("legB".to_string(), 5000.0);
    last.insert("t".to_string(), lm);
    let excl = signal_gate_excluded_ids(&strategies, &counts, &last, "t", 14999.0).unwrap();
    assert_eq!(excl, vec!["legA", "legB", "sellX"]);
    // exactly at cooldown boundary (now - last == 10000) → allowed → only exhausted remain
    let excl = signal_gate_excluded_ids(&strategies, &counts, &last, "t", 15000.0).unwrap();
    assert_eq!(excl, vec!["legA", "sellX"]);
    // non-finite now skips cooldown check
    let excl = signal_gate_excluded_ids(&strategies, &counts, &last, "t", f64::NAN).unwrap();
    assert_eq!(excl, vec!["legA", "sellX"]);
    // no exhausted/cooldown → None
    let mut m = HashMap::new();
    m.insert("legB".to_string(), 0u64);
    counts.insert("t".to_string(), m);
    let empty_last: HashMap<String, HashMap<String, f64>> = HashMap::new();
    assert_eq!(signal_gate_excluded_ids(&strategies, &counts, &empty_last, "t", 5000.0), None);
}

#[test]
fn per_tick_excluded_ids_rules() {
    let all_sg = vec![
        jsv(json!({"id": "b1", "action": "buy", "signalGate": {}})),
        jsv(json!({"id": "s1", "action": "sell"})),
    ];
    assert_eq!(signal_gate_per_tick_excluded_ids(&all_sg), Some(Vec::<String>::new()));
    let mixed = vec![
        jsv(json!({"id": "b1", "action": "buy", "signalGate": {}})),
        jsv(json!({"id": "b2", "action": "buy"})),
        jsv(json!({"id": "s1", "action": "sell"})),
    ];
    assert_eq!(signal_gate_per_tick_excluded_ids(&mixed), Some(vec!["b2".to_string()]));
    let none_sg = vec![jsv(json!({"id": "b1", "action": "buy"}))];
    assert_eq!(signal_gate_per_tick_excluded_ids(&none_sg), None);
}

// ───────────────────────────── B2 QA fixes ─────────────────────────────

#[test]
fn b2_fp_opts_include_prebuilt_first_and_exact_key_order() {
    let mut services = FakeServices::default();
    let kernel = FakeKernel::all_active();
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-1"),
        &base_strategy(),
        &ctx(),
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    let calls = services.calls.borrow();
    let fp_opts = &calls.iter().find(|(n, _)| n == "fp").unwrap().1;
    assert_eq!(
        fp_opts.keys(),
        vec![
            "prebuilt",
            "armExempt",
            "armAdd",
            "pruneInactiveArms",
            "trendFactors"
        ]
    );
    // prebuilt is the exact prep object returned by prepare_gate_layer (ok:true)
    assert_eq!(fp_opts.prop("prebuilt").prop("ok"), JsVal::Bool(true));
    assert_eq!(
        fp_opts.prop("prebuilt").prop("pull").prop("anchorTickCount").js_to_number(),
        12.0
    );
}

struct RecordingEffects {
    events: Vec<(String, String)>,
    meta_keys: Vec<Vec<String>>,
    projection: Option<String>,
}

impl GateLayerEffects for RecordingEffects {
    fn queue_signal_metadata_write(&mut self, signal_id: &str, metadata: &JsVal) {
        self.events.push(("meta".into(), signal_id.to_string()));
        self.meta_keys.push(metadata.keys());
    }
    fn update_signal_status_failed(&mut self, signal_id: Option<&str>, _status_update: &JsVal) {
        self.events
            .push(("status".into(), signal_id.unwrap_or("<none>").to_string()));
    }
    fn set_factor_pre_buy_factors(&mut self, token_address: &str, projection: &JsVal) {
        self.events.push(("fa".into(), token_address.to_string()));
        self.projection = Some(projection.js_json_stringify());
    }
}

#[test]
fn b2_status_update_and_fa_projection_surface_and_effects() {
    let mut kernel = FakeKernel::all_active();
    kernel.usage = jsv(json!({"fp": true, "af": false, "cheat": false, "bp": false}));
    kernel.decide_result = jsv(json!({
        "pass": false,
        "reason": "因子门拒买（retail_pvp）",
        "primary": {"gate": "fp", "code": "factor_gate_retail_pvp"},
        "t189SbwBurst": false,
        "statusUpdate": {"message": "因子门拒买: retail_pvp", "reason": "factor_gate_retail_pvp"},
        "faProjection": {"blocked": 1, "reason": "retail_pvp"},
        "sections": {
            "factorCheck": {"status": "assessed", "gates": []},
            "tpaGate": {"status": "not_reached"},
            "actFrontGate": {"status": "not_reached"},
            "cheatCheck": {"status": "not_reached"},
            "buyPoint": {"status": "not_reached"}
        }
    }));
    // Wait: activation tpa active + fp_effective_pass true triggers tpa; keep tpa skip for this test
    kernel.activation = jsv(json!({"fp": "active", "fpExempt": [], "fpActiveArms": [], "tpa": "skip"}));
    kernel.tpa_snapshot = None;
    let mut services = FakeServices::default();
    let mut effects = RecordingEffects { events: Vec::new(), meta_keys: Vec::new(), projection: None };
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-9"),
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        Some(&mut effects),
    )
    .unwrap();
    assert!(!out.pass);
    assert_eq!(out.reason.as_str(), Some("因子门拒买（retail_pvp）"));
    assert!(out.status_update.is_some());
    assert_eq!(
        out.status_update.as_ref().unwrap().prop("reason").as_str(),
        Some("factor_gate_retail_pvp")
    );
    assert!(out.fa_projection.is_some());
    assert_eq!(
        out.fa_projection.as_ref().unwrap().prop("blocked").js_to_number(),
        1.0
    );
    // JS order: metadata queue → status failed → FA projection
    assert_eq!(
        effects.events,
        vec![
            ("meta".to_string(), "sig-9".to_string()),
            ("status".to_string(), "sig-9".to_string()),
            ("fa".to_string(), "0xtoken".to_string()),
        ]
    );
    let proj = effects.projection.unwrap();
    assert!(proj.contains("\"blocked\":1"));
    assert!(proj.contains("retail_pvp"));

    // signalId None: no metadata payload/queue, but statusUpdate/faProjection still surface & fire
    let mut effects = RecordingEffects { events: Vec::new(), meta_keys: Vec::new(), projection: None };
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        Some(&mut effects),
    )
    .unwrap();
    assert!(out.meta_update.is_none());
    assert!(out.status_update.is_some());
    assert!(out.fa_projection.is_some());
    assert_eq!(
        effects.events,
        vec![
            ("status".to_string(), "<none>".to_string()),
            ("fa".to_string(), "0xtoken".to_string()),
        ]
    );
}

#[test]
fn b2_created_at_ms_truthiness_and_meta_truthy_fields() {
    let run = |token_json: serde_json::Value| -> JsVal {
        let mut services = FakeServices::default();
        let kernel = FakeKernel::all_active();
        let _ = evaluate_gate_layer(
            &mut services,
            &kernel,
            "0xtoken",
            &jsv(token_json),
            &base_fa_state(),
            None,
            &base_strategy(),
            &ctx(),
            "exp-1",
            false,
            false,
            None,
        );
        let out = services.meta_calls.borrow()[0].clone();
        out
    };
    let meta = run(json!({"token": "0xtoken", "symbol": "T", "createdAt": 0}));
    assert_eq!(meta.prop("createdAtMs"), JsVal::Null);
    let meta = run(json!({"token": "0xtoken", "symbol": "T", "createdAt": "1700000000"}));
    assert_eq!(meta.prop("createdAtMs").js_to_number(), 1700000000000.0);
    let meta = run(json!({"token": "0xtoken", "symbol": "", "createdAt": 1760000000}));
    assert_eq!(meta.prop("symbol"), JsVal::Null);
    assert_eq!(meta.prop("createdAtMs").js_to_number(), 1760000000000.0);
    // totalSupply nullish → null; 0 → 0 (?? not truthy)
    let meta = run(json!({"token": "0xtoken", "platform": ""}));
    assert_eq!(meta.prop("platform").as_str(), Some("fourmeme"));
    assert_eq!(meta.prop("totalSupply").js_to_number(), 1000000000.0);
}

#[test]
fn b2_tpa_service_absent_emits_fail_shape_without_call() {
    struct Capture {
        tpa_seen: RefCell<String>,
    }
    impl GateDecisionKernel for Capture {
        fn resolve_activation(&self, _p: &JsVal) -> JsVal {
            jsv(json!({"fp": "skip", "fpExempt": [], "fpActiveArms": [], "tpa": "active"}))
        }
        fn gate_usage(&self, _a: &JsVal) -> JsVal {
            jsv(json!({"fp": false, "af": false, "cheat": false, "bp": false}))
        }
        fn fp_effective_pass(&self, _a: &JsVal, _p: &JsVal, _f: &JsVal) -> bool {
            true
        }
        fn bp_plan(&self, _a: &JsVal, _p: &JsVal, _f: &JsVal, _t: &JsVal, _af: &JsVal, _c: &JsVal) -> JsVal {
            jsv(json!({"stuffingOnly": false, "writeBpRow": false}))
        }
        fn decide(&self, _a: &JsVal, _p: &JsVal, _f: &JsVal, tpa: &JsVal, _af: &JsVal, _c: &JsVal, _b: &JsVal, _l: &JsVal) -> Result<JsVal, String> {
            *self.tpa_seen.borrow_mut() = tpa.js_json_stringify();
            Ok(jsv(json!({"pass": true, "reason": null, "primary": null, "t189SbwBurst": false, "sections": {"factorCheck": {"gates": []}}})))
        }
        fn build_section(&self, _a: &JsVal, _p: &JsVal, _r: &JsVal, _pr: &JsVal, _pass: bool, _i: &JsVal) -> JsVal {
            jsv(json!({"v": "GL2"}))
        }
    }
    let kernel = Capture { tpa_seen: RefCell::new(String::new()) };
    let mut services = FakeServices::default();
    services.tpa_present = false;
    let _ = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap();
    assert!(services.calls.borrow().iter().all(|(n, _)| n != "tpa"));
    let seen = kernel.tpa_seen.borrow();
    assert!(seen.contains("tpa_service_absent"));
    assert!(seen.contains("\"lines\":null"));
}

#[test]
fn b2_fp_error_propagates() {
    let mut services = FakeServices::default();
    services.fp_err = Some("factor_prebuy_judge_unavailable".into());
    let kernel = FakeKernel::all_active();
    let err = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        None,
        &base_strategy(),
        &ctx(),
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap_err();
    assert_eq!(err, "factor_prebuy_judge_unavailable");
}

#[test]
fn b2_real_factor_checks_kernel_skip_all_policy_payloads() {
    use richer_engine::r#abstract::gate_orchestrator::FactorChecksGateKernel;
    let kernel = FactorChecksGateKernel;
    let mut services = FakeServices::default();
    let mut context = ctx();
    context.point_type_policy = jsv(json!({
        "factorCheckArms": "skip",
        "tpaCheck": "skip",
        "actFront": "pass",
        "cheatCheck": "skip",
        "buyPoint": "skip"
    }));
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-real"),
        &base_strategy(),
        &context,
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    // usage pruning: only prepare called
    let names: Vec<String> = services.calls.borrow().iter().map(|(n, _)| n.clone()).collect();
    assert_eq!(names, vec!["prepare"]);
    assert!(out.pass);
    assert!(out.status_update.is_none());
    assert!(out.fa_projection.is_none());
    // buildGateLayerSection real output
    assert_eq!(out.gate_layer.prop("v").as_str(), Some("GL2"));
    assert_eq!(out.gate_layer.prop("pass"), JsVal::Bool(true));
    let summary = out.gate_layer.prop("summary");
    assert!(summary.is_plain_object());
    let meta = out.meta_update.as_ref().unwrap();
    assert_eq!(
        meta.keys(),
        vec!["factorCheck", "tpaGate", "actFrontGate", "cheatCheck", "buyPoint", "gateLayer"]
    );
    let fc = meta.prop("factorCheck");
    assert_eq!(fc.prop("status").as_str(), Some("policy_pass"));
    assert_eq!(fc.prop("pass"), JsVal::Bool(true));
    assert!(matches!(fc.prop("gates"), JsVal::Array(_)));
    assert!(meta.prop("tpaGate").is_plain_object());
    assert!(meta.prop("actFrontGate").is_plain_object());
    assert!(meta.prop("cheatCheck").is_plain_object());
    assert!(meta.prop("buyPoint").is_plain_object());
}

#[test]
fn b2_real_factor_checks_kernel_fp_reject_status_projection() {
    use richer_engine::r#abstract::gate_orchestrator::FactorChecksGateKernel;
    let kernel = FactorChecksGateKernel;
    let mut services = FakeServices::default();
    services.fp_response = Some(jsv(json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })));
    let mut context = ctx();
    context.point_type_policy = jsv(json!({
        "buyPoint": "full", "tpaCheck": "skip", "actFront": "pass", "cheatCheck": "skip"
    }));
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-fp"),
        &base_strategy(),
        &context,
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap();
    assert!(!out.pass);
    assert_eq!(out.primary.prop("gate").as_str(), Some("fp"));
    assert_eq!(
        out.primary.prop("code").as_str(),
        Some("factor_gate_retail_pvp")
    );
    assert_eq!(
        out.status_update.as_ref().unwrap().prop("message").as_str(),
        Some("因子门拒买: retail_pvp")
    );
    assert_eq!(
        out.status_update.as_ref().unwrap().prop("reason").as_str(),
        Some("factor_gate_retail_pvp")
    );
    assert_eq!(
        out.fa_projection.as_ref().unwrap().prop("blocked").js_to_number(),
        1.0
    );
    // fp opts had prebuilt; fake returns assessed without re-pull
    let calls = services.calls.borrow();
    let names: Vec<&str> = calls.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, vec!["prepare", "fp", "bp"]);
    assert!(calls[1].1.prop("prebuilt").prop("ok") == JsVal::Bool(true));
    // BP plan on fp reject: writeRow false
    assert_eq!(calls[2].1.prop("writeRow"), JsVal::Bool(false));
    let meta = out.meta_update.as_ref().unwrap();
    assert_eq!(meta.prop("factorCheck").prop("status").as_str(), Some("assessed"));
    assert_eq!(meta.prop("factorCheck").prop("pass"), JsVal::Bool(false));
    assert_eq!(meta.prop("factorCheck").prop("reason").as_str(), Some("retail_pvp"));
}

#[test]
fn b2_real_factor_checks_kernel_tpa_hit_reject() {
    use richer_engine::r#abstract::gate_orchestrator::FactorChecksGateKernel;
    let kernel = FactorChecksGateKernel;
    let mut services = FakeServices::default();
    services.tpa_response = Some(jsv(json!({
        "status": "assessed", "pass": false, "hit": true, "code": "weak_zhuang",
        "score": 5, "ratio": 0.5, "holdersAnalyzed": 5
    })));
    let mut context = ctx();
    context.point_type_policy = jsv(json!({
        "factorCheckArms": "skip", "tpaCheck": "active", "actFront": "pass",
        "cheatCheck": "skip", "buyPoint": "skip"
    }));
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        "0xtoken",
        &base_token(),
        &base_fa_state(),
        Some("sig-tpa"),
        &base_strategy(),
        &context,
        "exp-1",
        false,
        false,
        None,
    )
    .unwrap();
    // TPA lazily evaluated: fp skipped, tpa called; no af/cheat/bp
    let names: Vec<String> = services.calls.borrow().iter().map(|(n, _)| n.clone()).collect();
    assert_eq!(names, vec!["prepare", "tpa"]);
    assert!(!out.pass);
    assert_eq!(out.primary.prop("gate").as_str(), Some("tpa"));
    let meta = out.meta_update.as_ref().unwrap();
    assert_eq!(meta.prop("tpaGate").prop("status").as_str(), Some("assessed"));
    assert_eq!(meta.prop("tpaGate").prop("hit"), JsVal::Bool(true));
    // tpaFactors snapshot present for assessed TPA (real build_tpa_factors_snapshot)
    assert!(meta.prop("tpaFactors").is_plain_object());
}

// ───────────────────────────── B2 real-services integration ─────────────────────────────

struct FixturePull {
    rows: JsVal,
}

impl richer_analysis::buy_point::service::PullTicks for FixturePull {
    fn pull(&mut self, _token: &str, _anchor_ms: Option<f64>) -> Result<JsVal, String> {
        Ok(JsVal::object_pairs([
            ("rows", self.rows.clone()),
            ("anchorTickCount", JsVal::Number(8.0)),
            ("capped", JsVal::Bool(false)),
            ("partial", JsVal::Bool(false)),
        ]))
    }
}

#[test]
fn b2_real_analysis_gate_services_prepare_and_bp_integration() {
    use richer_analysis::buy_point::service::{BuyPointCheckService, ServiceDeps as BpDeps};
    use richer_analysis::cheat_service::{CheatCheckService, ServiceDeps as CheatDeps};
    use richer_engine::r#abstract::gate_orchestrator::{
        AnalysisGateServices, FactorChecksGateKernel, FactorChecksPreBuyJudge,
    };
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../fixtures/analysis/buy-point/service_prepare_gate_layer.json"
    ))
    .unwrap();
    let input = &fixture["fixtures"][0]["ops"][0]["input"];
    let rows = jsv(input["pullSpec"]["rows"].clone());
    let token_addr = "0xABABABABABABABABABABABABABABABABABABABAB";
    let _meta = jsv(json!({
        "symbol": "BP24",
        "name": "Canonical BP24",
        "platform": "flap",
        "createdAtMs": 1795600800000u64,
        "creatorAddress": "0x1241241241241241241241241241241241241241",
        "totalSupply": 1000000000u64
    }));
    let bp_deps = BpDeps {
        pull_ticks: Some(Box::new(FixturePull { rows: rows.clone() })),
        factor_mode: true,
        prebuy_judge: Some(Box::new(FactorChecksPreBuyJudge)),
        arb_bot_wallets: Some(vec![]),
        ..Default::default()
    };
    let bp = BuyPointCheckService::new(
        &jsv(json!({
            "enabled": true,
            "minTicks": 6,
            "factorCheck": {"enabled": true},
            "persist": false,
            "memSource": {"enabled": true, "auditShadow": false}
        })),
        bp_deps,
    );
    let cheat = CheatCheckService::new(
        &jsv(json!({"enabled": true, "persist": false})),
        CheatDeps {
            factor_mode: true,
            factor_judge: Some(Box::new(|| {
                Ok(jsv(json!({"grade": "healthy", "version": "CF1", "config": {}})))
            })),
            ..Default::default()
        },
    )
    .unwrap();
    let mut services = AnalysisGateServices {
        buy_point: bp,
        cheat,
        tpa: None,
    };
    let kernel = FactorChecksGateKernel;
    let token = jsv(json!({
        "token": token_addr,
        "symbol": "BP24",
        "name": "Canonical BP24",
        "platform": "flap",
        "createdAt": 1795600800u64,
        "creatorAddress": "0x1241241241241241241241241241241241241241"
    }));
    let fa_state = jsv(json!({"totalSupply": 1000000000u64, "platform": "flap"}));
    let strategy = jsv(json!({"id": "buy_0_1", "signalGate": {"bpPassLevels": ["good", "neutral"]}}));

    // 1) all gates skipped: real prepare succeeds on fixture rows, policy_pass payload
    let mut c = GateLayerContext::new(
        jsv(json!({
            "factorCheckArms": "skip", "tpaCheck": "skip", "actFront": "pass",
            "cheatCheck": "skip", "buyPoint": "skip"
        })),
        jsv(json!({"tokenAgeSec": 20})),
    );
    c.fire_price_bnb = Some(0.5);
    c.strategy_name = Some("P1".into());
    c.signal_created_at = Some(1795600900000u64 as f64);
    let out = evaluate_gate_layer(
        &mut services,
        &kernel,
        token_addr,
        &token,
        &fa_state,
        Some("sig-1"),
        &strategy,
        &c,
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    assert!(out.pass);
    let meta_out = out.meta_update.as_ref().unwrap();
    assert_eq!(meta_out.prop("factorCheck").prop("status").as_str(), Some("policy_pass"));
    assert!(meta_out.prop("factorCheck").prop("pass").js_truthy());
    assert!(services.buy_point.stats.gate_layer_prepared >= 1);

    // 2) real FP (factor mode) evaluated via FactorChecksPreBuyJudge on the real snapshot
    let mut c2 = GateLayerContext::new(
        jsv(json!({
            "factorCheckArms": "all", "tpaCheck": "skip", "actFront": "pass",
            "cheatCheck": "skip", "buyPoint": "skip"
        })),
        jsv(json!({"tokenAgeSec": 20})),
    );
    c2.fire_price_bnb = Some(0.5);
    c2.strategy_name = Some("P1".into());
    c2.signal_created_at = Some(1795600900000u64 as f64);
    let out2 = evaluate_gate_layer(
        &mut services,
        &kernel,
        token_addr,
        &token,
        &fa_state,
        Some("sig-2"),
        &strategy,
        &c2,
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    let fc = out2.meta_update.as_ref().unwrap().prop("factorCheck");
    assert_eq!(fc.prop("status").as_str(), Some("assessed"));
    assert!(fc.prop("pass").is_plain_object() || matches!(fc.prop("pass"), JsVal::Bool(_)));
    assert!(services.buy_point.stats.factor_noted >= 1);

    // 3) real BP gate evaluated from prebuilt snapshot
    let mut c3 = GateLayerContext::new(
        jsv(json!({
            "factorCheckArms": "skip", "tpaCheck": "skip", "actFront": "pass",
            "cheatCheck": "skip", "buyPoint": "full"
        })),
        jsv(json!({"tokenAgeSec": 20})),
    );
    c3.fire_price_bnb = Some(0.5);
    c3.strategy_name = Some("P1".into());
    c3.signal_created_at = Some(1795600900000u64 as f64);
    let out3 = evaluate_gate_layer(
        &mut services,
        &kernel,
        token_addr,
        &token,
        &fa_state,
        Some("sig-3"),
        &strategy,
        &c3,
        "exp-1",
        true,
        false,
        None,
    )
    .unwrap();
    let bp = out3.meta_update.as_ref().unwrap().prop("buyPoint");
    assert!(bp.is_plain_object());
    assert_ne!(bp.prop("status").as_str(), Some("policy_pass"));
    // metadata has all five sections + gateLayer
    let meta3 = out3.meta_update.as_ref().unwrap();
    assert_eq!(
        meta3.keys(),
        vec!["factorCheck", "tpaGate", "actFrontGate", "cheatCheck", "buyPoint", "gateLayer"]
    );
}
