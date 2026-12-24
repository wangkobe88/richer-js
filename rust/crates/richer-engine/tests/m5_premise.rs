//! M5 buy-premise glue (§4.4): overdue strict >, observe verdicts, arm spec,
//! leg yields, confirm-type lookup, confirm condition resolution.

use richer_engine::r#abstract::premise::*;
use richer_fa::types::EntryPremise;
use richer_strategy::strategy::NormalizedPremise;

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

    let runtime = PremiseLegRuntime {
        premise_leg_ids: vec!["buy_0_1".into()],
        leg_type_by_leg_id: vec![("buy_0_1".into(), "mm_early_confirm".into())],
        confirm_leg_ids_by_type: vec![(
            "mm_early_confirm".into(),
            vec!["buy_1_2".into(), "buy_2_3".into()],
        )],
    };
    assert!(runtime.is_premise_leg("buy_0_1"));
    assert!(!runtime.is_premise_leg("buy_1_2"));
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
