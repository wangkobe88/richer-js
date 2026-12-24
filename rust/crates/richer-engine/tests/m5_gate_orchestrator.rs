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
}

impl Default for FakeServices {
    fn default() -> Self {
        Self {
            calls: RefCell::new(Vec::new()),
            prep_ok: true,
            cheat_err: None,
            tpa_err: None,
        }
    }
}

impl GateServices for FakeServices {
    fn prepare_gate_layer(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, opts: &JsVal) -> JsVal {
        self.calls.borrow_mut().push(("prepare".into(), opts.clone()));
        jsv(json!({"ok": self.prep_ok, "pull": {"anchorTickCount": 12}}))
    }
    fn evaluate_factor_pre_buy(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, opts: &JsVal) -> JsVal {
        self.calls.borrow_mut().push(("fp".into(), opts.clone()));
        jsv(json!({"status": "assessed", "pass": true, "version": "FP183"}))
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
            None => Ok(jsv(json!({"status": "assessed", "pass": true}))),
        }
    }
    fn evaluate_factor_bp(&mut self, _prep: &JsVal, _c: &JsVal, opts: &JsVal) -> JsVal {
        self.calls.borrow_mut().push(("bp".into(), opts.clone()));
        jsv(json!({"status": "assessed", "assessment": {"bucket": "neutral"}}))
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
    let keys = out.meta_update.keys();
    assert_eq!(
        keys,
        vec![
            "factorCheck", "actFrontGate", "cheatCheck", "buyPoint", "tpaGate", "gateLayer", "tpaFactors"
        ]
    );
    assert_eq!(out.meta_update.prop("gateLayer").prop("v").as_str(), Some("GL2"));
    assert_eq!(out.meta_update.prop("tpaFactors").prop("tokenScore").js_to_number(), 5.0);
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
    // metaUpdate without tpaFactors key (snapshot None) and without absent sections
    let keys = out.meta_update.keys();
    assert_eq!(keys, vec!["factorCheck", "gateLayer"]);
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
