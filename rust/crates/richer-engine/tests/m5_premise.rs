//! M5 buy-premise glue (§4.4): overdue strict >, observe verdicts, arm spec,
//! leg yields, confirm-type lookup, confirm condition resolution.

use richer_engine::r#abstract::premise::*;
use richer_fa::types::{EntryPremise, PremiseArg};
use richer_strategy::JsValue;
use richer_strategy::strategy::{NormalizedPremise, PremiseLegIds};
use richer_strategy::js_value::FactorResults;
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::PointTypeInfo;

fn premise(confirmed: bool, checking: bool, failed: bool, confirm_gate: bool) -> EntryPremise {
    EntryPremise {
        confirm_type_id: "market_maker_regular_pit".into(),
        since_ms: 1000.0,
        timeout_ms: 3000.0,
        confirm_gate,
        confirm_condition: None,
        failed,
        confirmed,
        confirmed_at_ms: None,
        checking,
    }
}

#[test]
fn premise_overdue_strict_greater_boundary() {
    let p = premise(false, false, false, true);
    assert!(!premise_overdue(Some(&p), 4000.0));
    assert!(premise_overdue(Some(&p), 4001.0));
    // confirmed never overdue; non-finite now never overdue; None false
    let pc = premise(true, false, false, true);
    assert!(!premise_overdue(Some(&pc), 999999.0));
    assert!(!premise_overdue(Some(&p), f64::NAN));
    assert!(!premise_overdue(Some(&p), f64::INFINITY));
    assert!(!premise_overdue(None, 999999.0));
}

#[test]
fn observe_verdict_branches() {
    // no premise / confirmed / checking → None
    assert_eq!(
        premise_observe_verdict(None, true, true, 5000.0),
        PremiseObserveVerdict::None
    );
    assert_eq!(
        premise_observe_verdict(Some(&premise(true, false, false, true)), true, true, 5000.0),
        PremiseObserveVerdict::None
    );
    assert_eq!(
        premise_observe_verdict(Some(&premise(false, true, false, true)), true, true, 5000.0),
        PremiseObserveVerdict::None
    );
    // failed → Due even before timeout
    assert_eq!(
        premise_observe_verdict(Some(&premise(false, false, true, true)), true, true, 1100.0),
        PremiseObserveVerdict::Due
    );
    // holds + confirmGate true + unified → Holds (async confirm gate)
    assert_eq!(
        premise_observe_verdict(Some(&premise(false, false, false, true)), true, true, 1100.0),
        PremiseObserveVerdict::Holds
    );
    // holds + confirmGate true + !unified → Confirmed directly
    assert_eq!(
        premise_observe_verdict(Some(&premise(false, false, false, true)), true, false, 1100.0),
        PremiseObserveVerdict::Confirmed
    );
    // holds + confirmGate false → Confirmed directly (T354 current mm_early_confirm)
    assert_eq!(
        premise_observe_verdict(Some(&premise(false, false, false, false)), true, true, 1100.0),
        PremiseObserveVerdict::Confirmed
    );
    // !holds: wait until strict overdue, then due
    let p = premise(false, false, false, false);
    assert_eq!(
        premise_observe_verdict(Some(&p), false, true, 4000.0),
        PremiseObserveVerdict::Wait
    );
    assert_eq!(
        premise_observe_verdict(Some(&p), false, true, 4001.0),
        PremiseObserveVerdict::Due
    );
}

#[test]
fn arm_spec_type_lookup_and_leg_yields() {
    let mm_regular = NormalizedPremise {
        confirm_type_id: "market_maker_regular_pit".into(),
        timeout_ms: 3000.0,
        confirm_gate: false,
        confirm_condition: None,
    };
    let by_type = vec![("mm_early_confirm".to_string(), mm_regular)];

    let spec = premise_arm_spec(&by_type, Some("mm_early_confirm"), 5000.0).unwrap();
    assert_eq!(spec.confirm_type_id, "market_maker_regular_pit");
    assert_eq!(spec.since_ms, 5000.0);
    assert_eq!(spec.timeout_ms, 3000.0);
    assert!(!spec.confirm_gate);
    assert!(spec.confirm_condition.is_none());
    assert!(premise_arm_spec(&by_type, Some("market_maker_regular_pit"), 5000.0).is_none());
    assert!(premise_arm_spec(&by_type, None, 5000.0).is_none());

    assert_eq!(
        premise_type_of_confirm(&by_type, "market_maker_regular_pit"),
        Some("mm_early_confirm".to_string())
    );
    assert_eq!(premise_type_of_confirm(&by_type, "other_type"), None);

    let runtime: PremiseLegIds = PremiseLegIds {
        premise_leg_ids: vec!["buy_0_1".into()],
        leg_type_by_leg_id: vec![("buy_0_1".into(), "mm_early_confirm".into())],
        confirm_leg_ids_by_type: vec![(
            "mm_early_confirm".into(),
            vec!["buy_1_2".into(), "buy_2_3".into()],
        )],
    };
    assert!(premise_leg_is_premise_leg(&runtime, "buy_0_1"));
    assert!(!premise_leg_is_premise_leg(&runtime, "buy_1_2"));
    // no confirm fired → None
    assert_eq!(
        premise_leg_yields("buy_0_1", &runtime, &|_| 0),
        None
    );
    // second confirm leg fired → yields it
    let fired: Vec<&str> = vec!["buy_2_3"];
    assert_eq!(
        premise_leg_yields("buy_0_1", &runtime, &|id| fired.contains(&id) as u64),
        Some("buy_2_3".to_string())
    );
    // non-premise leg → None even if confirm fired
    assert_eq!(
        premise_leg_yields("buy_9_9", &runtime, &|_| 5),
        None
    );
}

#[test]
fn confirm_condition_override_and_registry_fallback() {
    assert_eq!(
        premise_confirm_condition("any", Some("x > 1")),
        Some("x > 1".to_string())
    );
    // empty override falls back to registry condition
    let fallback = premise_confirm_condition("market_maker_regular_pit", Some(""));
    assert!(fallback.is_some());
    assert!(fallback.unwrap().contains("tradesPerSecSinceLaunch"));
    assert_eq!(premise_confirm_condition("unknown_type_xyz", None), None);

    assert_eq!(
        premise_confirm_gate_outcome(true),
        PremiseConfirmGateOutcome::Confirmed
    );
    assert_eq!(
        premise_confirm_gate_outcome(false),
        PremiseConfirmGateOutcome::Failed
    );
    assert!(PREMISE_CONFIRMED_LOG.contains("前提已确认"));
    assert!(PREMISE_CONFIRMED_GATE_LOG.contains("确认帧补门通过"));
    assert!(PREMISE_FAIL_EXIT_LOG.contains("premiseFailExit"));
}


// ───────────────────────────── B7 QA fixes ─────────────────────────────

use std::cell::RefCell;

struct FakePremiseState {
    premise: Option<EntryPremise>,
    mark_checking_result: bool,
    revert_calls: Vec<String>,
    confirmed_writes: Vec<Option<f64>>,
    failed_writes: usize,
    released: usize,
}
impl FakePremiseState {
    fn new(premise: Option<EntryPremise>) -> Self {
        Self {
            premise,
            mark_checking_result: true,
            revert_calls: Vec::new(),
            confirmed_writes: Vec::new(),
            failed_writes: 0,
            released: 0,
        }
    }
}
impl PremiseState for FakePremiseState {
    fn get_entry_premise(&self, _token: &str) -> Option<EntryPremise> {
        self.premise.clone()
    }
    fn set_entry_premise(&mut self, _token: &str, arg: PremiseArg) -> bool {
        match arg {
            PremiseArg::Clear => {
                self.premise = None;
                true
            }
            PremiseArg::Set(input) => {
                self.premise = Some(EntryPremise {
                    confirm_type_id: input.confirm_type_id.unwrap_or_default(),
                    since_ms: input.since_ms.unwrap_or(0.0),
                    timeout_ms: input.timeout_ms.unwrap_or(0.0),
                    confirm_gate: !matches!(input.confirm_gate, Some(false)),
                    confirm_condition: input.confirm_condition,
                    failed: false,
                    confirmed: false,
                    confirmed_at_ms: None,
                    checking: false,
                });
                true
            }
        }
    }
    fn mark_entry_premise_checking(&mut self, _token: &str) -> bool {
        if !self.mark_checking_result {
            return false;
        }
        if let Some(p) = self.premise.as_mut() {
            if p.confirmed || p.checking {
                return false;
            }
            p.checking = true;
            true
        } else {
            false
        }
    }
    fn release_entry_premise_checking(&mut self, _token: &str) {
        self.released += 1;
        if let Some(p) = self.premise.as_mut() {
            p.checking = false;
        }
    }
    fn confirm_entry_premise(&mut self, _token: &str, at_ms: Option<f64>) -> bool {
        if let Some(p) = self.premise.as_mut() {
            p.confirmed = true;
            p.confirmed_at_ms = at_ms;
            self.confirmed_writes.push(at_ms);
            true
        } else {
            false
        }
    }
    fn mark_entry_premise_failed(&mut self, _token: &str) -> bool {
        if let Some(p) = self.premise.as_mut() {
            p.failed = true;
            self.failed_writes += 1;
            true
        } else {
            false
        }
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.revert_calls.push(token.to_string());
        true
    }
}

fn base_premise() -> EntryPremise {
    EntryPremise {
        confirm_type_id: "market_maker_regular_pit".into(),
        since_ms: 1000.0,
        timeout_ms: 3000.0,
        confirm_gate: true,
        confirm_condition: None,
        failed: false,
        confirmed: false,
        confirmed_at_ms: None,
        checking: false,
    }
}

#[test]
fn b7_arm_at_fill_and_stateful_observe() {
    let mm_regular = NormalizedPremise {
        confirm_type_id: "market_maker_regular_pit".into(),
        timeout_ms: 3000.0,
        confirm_gate: false,
        confirm_condition: Some("x > 1".into()),
    };
    let by_type = vec![("mm_early_confirm".to_string(), mm_regular)];
    // disabled → false, no state writes
    let mut state = FakePremiseState::new(None);
    assert!(!premise_arm_at_fill(false, &by_type, Some("mm_early_confirm"), 5000.0, &mut state, "0xa"));
    assert!(state.premise.is_none());
    // enabled with premise type → sets state
    assert!(premise_arm_at_fill(true, &by_type, Some("mm_early_confirm"), 5000.0, &mut state, "0xa"));
    let p = state.premise.clone().unwrap();
    assert_eq!(p.confirm_type_id, "market_maker_regular_pit");
    assert_eq!(p.since_ms, 5000.0);
    assert_eq!(p.timeout_ms, 3000.0);
    assert!(!p.confirm_gate);
    assert_eq!(p.confirm_condition.as_deref(), Some("x > 1"));
    // enabled with non-premise type → clears premise
    assert!(!premise_arm_at_fill(true, &by_type, Some("other_type"), 5000.0, &mut state, "0xa"));
    assert!(state.premise.is_none());

    // observe: enabled false → None, no writes
    let mut state = FakePremiseState::new(Some(base_premise()));
    assert_eq!(premise_observe(false, &mut state, "0xa", true, true, 2000.0), PremiseObserveVerdict::None);
    assert!(!state.premise.as_ref().unwrap().checking);
    // holds + confirmGate + unified → Holds and sets checking
    assert_eq!(premise_observe(true, &mut state, "0xa", true, true, 2000.0), PremiseObserveVerdict::Holds);
    assert!(state.premise.as_ref().unwrap().checking);
    // markEntryPremiseChecking false → None (not Holds)
    let mut state2 = FakePremiseState::new(Some(base_premise()));
    state2.mark_checking_result = false;
    assert_eq!(premise_observe(true, &mut state2, "0xa", true, true, 2000.0), PremiseObserveVerdict::None);
    // holds + !unified → Confirmed write (with now_ms)
    assert_eq!(premise_observe(true, &mut state2, "0xa", true, false, 2000.0), PremiseObserveVerdict::Confirmed);
    assert_eq!(state2.confirmed_writes, vec![Some(2000.0)]);
    assert!(state2.premise.as_ref().unwrap().confirmed);
    // failed → Due; overdue → Due/Wait; None premise → None
    let mut state3 = FakePremiseState::new(Some(base_premise()));
    assert_eq!(premise_observe(true, &mut state3, "0xa", false, true, 4000.0), PremiseObserveVerdict::Wait);
    assert_eq!(premise_observe(true, &mut state3, "0xa", false, true, 4001.0), PremiseObserveVerdict::Due);
    let mut state4 = FakePremiseState::new(None);
    assert_eq!(premise_observe(true, &mut state4, "0xa", true, true, 2000.0), PremiseObserveVerdict::None);
}

fn regular_confirm_leg_strategy() -> PremiseLegIds {
    PremiseLegIds {
        premise_leg_ids: vec!["buy_0_1".into()],
        leg_type_by_leg_id: vec![("buy_0_1".into(), "mm_early_confirm".into())],
        confirm_leg_ids_by_type: vec![(
            "mm_early_confirm".into(),
            vec!["buy_1_2".into(), "buy_2_3".into()],
        )],
    }
}

#[test]
fn b7_confirm_gate_orchestration_policy_strip_pass_fail_error_and_release() {
    let by_type = vec![(
        "mm_early_confirm".to_string(),
        NormalizedPremise {
            confirm_type_id: "market_maker_regular_pit".into(),
            timeout_ms: 3000.0,
            confirm_gate: true,
            confirm_condition: None,
        },
    )];
    let runtime = regular_confirm_leg_strategy();
    let strategies = vec![
        ("buy_2_3".to_string(), JsVal::String("gate-val".into())),
        ("buy_1_2".to_string(), JsVal::Bool(false)),
    ];
    let factors = FactorResults::from_object_pairs([("x", JsValue::Number(2.0))]);
    let classify_with = |policy: JsVal| -> PointTypeInfo {
        PointTypeInfo {
            type_id: "market_maker_early_confirm".into(),
            label: "早买确认".into(),
            policy,
            version: "PT280",
            snapshot: vec![],
        }
    };
    // pass: stripping skip arms from policy, confirm leg strategy picks first strategy in engine order within set (buy_2_3)
    let policy = JsVal::object_pairs([
        (
            "factorCheckArmActivate",
            JsVal::array(vec![JsVal::String("mm_tail_quiet".into()), JsVal::String("other_arm".into())]),
        ),
        ("buyPoint", JsVal::String("full".into())),
    ]);
    let pt = classify_with(policy.clone());
    let mut state = FakePremiseState::new(Some(base_premise()));
    state.premise.as_mut().unwrap().checking = true;
    let captured: RefCell<Option<PremiseConfirmGateCall>> = RefCell::new(None);
    let mut gate_eval = |call: &PremiseConfirmGateCall| -> Result<bool, String> {
        *captured.borrow_mut() = Some(call.clone());
        Ok(true)
    };
    let out = premise_confirm_gate(
        true,
        &mut state,
        "0xa",
        &factors,
        0.5,
        2000.0,
        None,
        &by_type,
        &runtime,
        &strategies,
        &|_| Some(pt.clone()),
        &mut gate_eval,
    );
    assert_eq!(out, PremiseConfirmGateOutcome::Confirmed);
    assert!(state.premise.as_ref().unwrap().confirmed);
    assert_eq!(state.premise.as_ref().unwrap().confirmed_at_ms, Some(2000.0));
    assert_eq!(state.released, 1);
    assert!(!state.premise.as_ref().unwrap().checking);
    let call = captured.borrow().clone().unwrap();
    assert_eq!(call.token_address, "0xa");
    assert_eq!(call.fire_price_bnb, 0.5);
    assert_eq!(call.strategy_name, "前提确认补门");
    assert_eq!(call.signal_created_at, 2000.0);
    let arm_activate = call.point_type_policy.prop("factorCheckArmActivate");
    match arm_activate {
        JsVal::Array(items) => {
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].js_to_string(), "other_arm");
        }
        other => panic!("expected array, got {:?}", other),
    }
    assert_eq!(call.point_type_info.prop("type").as_str(), Some("market_maker_early_confirm"));
    assert_eq!(
        call.confirm_leg_strategy.prop("id").as_str(),
        Some("buy_2_3")
    );
    assert_eq!(
        call.confirm_leg_strategy.prop("signalGate").as_str(),
        Some("gate-val")
    );

    // fail: mark failed + due
    let mut state = FakePremiseState::new(Some(base_premise()));
    state.premise.as_mut().unwrap().checking = true;
    let mut gate_fail = |_: &PremiseConfirmGateCall| -> Result<bool, String> { Ok(false) };
    let out = premise_confirm_gate(
        true, &mut state, "0xa", &factors, 0.0, 2000.0, None, &by_type, &runtime, &strategies,
        &|_| None, &mut gate_fail,
    );
    assert_eq!(out, PremiseConfirmGateOutcome::Failed);
    assert!(state.premise.as_ref().unwrap().failed);
    assert_eq!(state.failed_writes, 1);
    assert_eq!(state.released, 1);

    // error: no failed write; release still called; confirm leg strategy empty obj shape
    let mut state = FakePremiseState::new(Some(base_premise()));
    state.premise.as_mut().unwrap().checking = true;
    let captured2: RefCell<Option<PremiseConfirmGateCall>> = RefCell::new(None);
    let mut gate_err = |call: &PremiseConfirmGateCall| -> Result<bool, String> {
        *captured2.borrow_mut() = Some(call.clone());
        Err("boom".into())
    };
    let out = premise_confirm_gate(
        true, &mut state, "0xa", &factors, 0.0, 2000.0, None, &by_type, &runtime, &strategies,
        &|_| None, &mut gate_err,
    );
    assert_eq!(out, PremiseConfirmGateOutcome::Error);
    assert!(!state.premise.as_ref().unwrap().failed);
    assert_eq!(state.released, 1);
    let call = captured2.borrow().clone().unwrap();
    assert_eq!(call.point_type_policy, JsVal::Null);
    assert_eq!(call.point_type_info.prop("type").as_str(), Some("market_maker_regular_pit"));
    assert_eq!(call.point_type_info.prop("version"), JsVal::Null);

    // none when not enabled / confirmed / not checking / missing
    let mut state = FakePremiseState::new(Some(base_premise()));
    let mut never = |_: &PremiseConfirmGateCall| -> Result<bool, String> { panic!("must not evaluate") };
    assert_eq!(premise_confirm_gate(false, &mut state, "0xa", &factors, 0.0, 2000.0, None, &by_type, &runtime, &strategies, &|_| None, &mut never), PremiseConfirmGateOutcome::None);
    assert_eq!(premise_confirm_gate(true, &mut state, "0xa", &factors, 0.0, 2000.0, None, &by_type, &runtime, &strategies, &|_| None, &mut never), PremiseConfirmGateOutcome::None); // checking=false

    // confirm leg strategy: no match → {signalGate:null}
    let s = premise_confirm_leg_strategy(None, &runtime, &strategies);
    assert_eq!(s.keys(), vec!["signalGate"]);
    assert_eq!(s.prop("signalGate"), JsVal::Null);
    // signalGate falsy → null
    let s = premise_confirm_leg_strategy(Some("mm_early_confirm"), &runtime, &[("buy_2_3".into(), JsVal::Bool(false))]);
    assert_eq!(s.prop("id").as_str(), Some("buy_2_3"));
    assert_eq!(s.prop("signalGate"), JsVal::Null);
}

#[test]
fn b7_evaluator_and_scan_exit() {
    let ev = PremiseEvaluator::with_registry(&[(
        "market_maker_regular_pit".to_string(),
        "actTotalBnb >= 2.5".to_string(),
    )]);
    let f_hold = FactorResults::from_object_pairs([("actTotalBnb", JsValue::Number(3.0))]);
    let f_no = FactorResults::from_object_pairs([("actTotalBnb", JsValue::Number(1.0))]);
    assert!(ev.holds("market_maker_regular_pit", Some(&f_hold), None));
    assert!(!ev.holds("market_maker_regular_pit", Some(&f_no), None));
    assert!(!ev.holds("unknown", Some(&f_hold), None));
    // override condition wins (non-empty), empty override falls back
    assert!(ev.holds("market_maker_regular_pit", Some(&f_no), Some("actTotalBnb >= 0.5")));
    assert!(!ev.holds("market_maker_regular_pit", Some(&f_no), Some("")));
    // null/undefined factors → false; evaluation error → false
    assert!(!ev.holds("market_maker_regular_pit", None, None));
    assert!(!ev.holds("market_maker_regular_pit", Some(&FactorResults::Null), None));
    let ev_bad = PremiseEvaluator::with_registry(&[("t".into(), "!!!bad syntax".into())]);
    assert!(!ev_bad.holds("t", Some(&f_hold), None));

    // scan exit orchestration
    let by_type = vec![(
        "mm_early_confirm".to_string(),
        NormalizedPremise {
            confirm_type_id: "market_maker_regular_pit".into(),
            timeout_ms: 3000.0,
            confirm_gate: true,
            confirm_condition: None,
        },
    )];
    let runtime = regular_confirm_leg_strategy();
    let evaluator = PremiseEvaluator::with_registry(&[(
        "market_maker_regular_pit".to_string(),
        "actTotalBnb >= 2.5".to_string(),
    )]);
    let holdings = vec![PremiseScanHolding {
        token_address: "0xa".into(),
        bought: true,
        busy: false,
    }];
    // due path: condition false and overdue → sell path evaluated with same factors
    let mut state = FakePremiseState::new(Some(EntryPremise {
        since_ms: 1000.0,
        timeout_ms: 3000.0,
        ..base_premise()
    }));
    let mut sell_calls: Vec<(String, f64, bool)> = Vec::new();
    let mut build = |_t: &str, _now: f64| -> Option<FactorResults> {
        Some(FactorResults::from_object_pairs([("actTotalBnb", JsValue::Number(1.0))]))
    };
    let actions = premise_scan_exit(
        true,
        true,
        &mut state,
        &evaluator,
        true,
        &holdings,
        4001.0,
        &by_type,
        &runtime,
        &[],
        &mut build,
        &|_| 0.0,
        None,
        &|_| None,
        &mut |_: &PremiseConfirmGateCall| Ok(true),
        &mut |t: &str, _f: &FactorResults, _now: f64| sell_calls.push((t.to_string(), _now, false)),
    );
    assert!(matches!(actions[0], PremiseScanAction::Verdict(PremiseObserveVerdict::Due)));
    assert_eq!(sell_calls.len(), 1);
    assert_eq!(sell_calls[0].0, "0xa");
    assert_eq!(sell_calls[0].1, 4001.0);

    // holds → confirm gate fails → refresh factors + evaluate sell path with f2
    let mut state = FakePremiseState::new(Some(base_premise()));
    let build_count = std::cell::Cell::new(0u32);
    let mut build2 = |_t: &str, _now: f64| -> Option<FactorResults> {
        build_count.set(build_count.get() + 1);
        Some(FactorResults::from_object_pairs([("actTotalBnb", JsValue::Number(3.0))]))
    };
    let mut sell2: Vec<(&'static str, bool)> = Vec::new();
    let mut gate_fail = |_: &PremiseConfirmGateCall| -> Result<bool, String> { Ok(false) };
    let actions = premise_scan_exit(
        true,
        true,
        &mut state,
        &evaluator,
        true,
        &holdings,
        1500.0,
        &by_type,
        &runtime,
        &[],
        &mut build2,
        &|_| 0.0,
        None,
        &|_| None,
        &mut gate_fail,
        &mut |_t: &str, _f: &FactorResults, _now: f64| sell2.push(("sold", true)),
    );
    assert_eq!(build_count.get(), 2); // factor build + refresh
    assert!(matches!(actions[0], PremiseScanAction::Verdict(PremiseObserveVerdict::Holds)));
    assert!(matches!(actions[1], PremiseScanAction::ConfirmGate(PremiseConfirmGateOutcome::Failed)));
    assert!(matches!(actions[2], PremiseScanAction::SellEvaluated { refreshed_factors: true, .. }));
    assert_eq!(sell2.len(), 1);
    // disabled / fail_exit_active false → no actions
    let mut state = FakePremiseState::new(Some(base_premise()));
    let actions = premise_scan_exit(
        false, true, &mut state, &evaluator, true, &holdings, 1500.0, &by_type, &runtime, &[],
        &mut build2, &|_| 0.0, None, &|_| None, &mut gate_fail, &mut |_, _, _| {},
    );
    assert!(actions.is_empty());
    let actions = premise_scan_exit(
        true, false, &mut state, &evaluator, true, &holdings, 1500.0, &by_type, &runtime, &[],
        &mut build2, &|_| 0.0, None, &|_| None, &mut gate_fail, &mut |_, _, _| {},
    );
    assert!(actions.is_empty());
}

#[test]
fn b7_revert_round_throttle_unanchor_and_fail_leg() {
    // throttle unanchor only for premise legs
    let mut throttle = richer_core::buy_signal_throttle::BuySignalThrottle::new(None, None, None);
    let _ = throttle.admit("0xa", 1000.0, Some(0.0));
    assert!(!throttle.admit("0xa", 1500.0, Some(1.0)).ok);
    let runtime = regular_confirm_leg_strategy();
    assert!(!premise_throttle_unanchor(true, &runtime, "buy_9_9", "0xa", 1500.0, &mut throttle));
    assert!(premise_throttle_unanchor(true, &runtime, "buy_0_1", "0xa", 1500.0, &mut throttle));
    assert!(throttle.admit("0xa", 1510.0, Some(2.0)).ok);
    assert!(!premise_throttle_unanchor(false, &runtime, "buy_0_1", "0xa", 1600.0, &mut throttle));

    // revert premise round: removeLastCompletedPair + revertEntryAnchors
    let mut pool = richer_engine::token_pool::TokenPool::new(Default::default());
    pool.add_token(&serde_json::json!({"token": "0xa", "chain": "bsc"}), &FixedClock(100.0));
    pool.add_completed_pair(
        "0xa",
        Some("bsc"),
        richer_engine::token_pool::CompletedPair {
            buy_time: Some(500.0),
            sell_time: Some(1000.0),
            return_rate: Some(-0.1),
            pnl: Some(-1.0),
        },
    );
    let mut state = FakePremiseState::new(None);
    // outside 5min window → false and no revert
    assert!(!revert_premise_round(true, &mut pool, &mut state, "0xa", Some("bsc"), 1000.0 + 300001.0));
    assert!(state.revert_calls.is_empty());
    assert!(revert_premise_round(true, &mut pool, &mut state, "0xa", Some("bsc"), 1000.0 + 1000.0));
    assert_eq!(state.revert_calls, vec!["0xa".to_string()]);
    assert!(pool.get_completed_pairs("0xa", Some("bsc")).is_empty());
    // disabled → false
    assert!(!revert_premise_round(false, &mut pool, &mut state, "0xa", Some("bsc"), 1000.0));

    // isPremiseFailLeg
    assert!(is_premise_fail_leg(Some("entryPremiseFailed == 1"), None));
    assert!(is_premise_fail_leg(Some(""), Some("x AND entryPremiseFailed == 1")));
    assert!(!is_premise_fail_leg(Some("profitPercent > 100"), None));
    assert!(!is_premise_fail_leg(None, None));
}

struct FixedClock(f64);
impl richer_engine::traits::Clock for FixedClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}
