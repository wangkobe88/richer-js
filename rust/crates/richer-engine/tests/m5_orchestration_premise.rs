//! M5 buy-premise confirmation orchestration
//! (abstract-engine-mechanisms.md §4.4).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::buy_path::ResumeOpts;
use richer_engine::r#abstract::premise::{
    PremiseConfirmGateOutcome, PremiseObserveVerdict,
};
use richer_fa::types::EntryPremise;
use serde_json::{json, Value};

fn premise_pack() -> Value {
    json!({
        "id": "pack-premise",
        "name": "premise",
        "version": 1,
        "definition": {
            "buyLegs": [
                {"priority": 1, "cards": 4, "condition": "tokenAgeSec >= 3", "pointType": "mm_early_confirm", "signalGate": {"maxTriggers": 5, "bpPassLevels": ["good", "neutral"], "triggerCooldownSec": 0.5}},
                {"priority": 2, "cards": 4, "condition": "tokenAgeSec >= 3", "pointType": "market_maker_regular_pit", "signalGate": {"maxTriggers": 5, "bpPassLevels": ["good", "neutral"], "triggerCooldownSec": 0.5}}
            ],
            "sellLegs": [
                {"priority": 1, "cards": "all", "bypassDebounce": true, "condition": "entryPremiseFailed == 1"},
                default_sell_leg()
            ],
            "modules": {
                "cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2",
                "factorCheck": "v1", "pointType": "v1"
            }
        }
    })
}

fn started_premise_world() -> World {
    let mut w = World::virtual_default();
    w.init(premise_pack(), json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    w
}

fn premise(confirm_gate: bool, condition: Option<&str>, now: f64, timeout: f64) -> EntryPremise {
    EntryPremise {
        confirm_type_id: "market_maker_regular_pit".into(),
        since_ms: now,
        timeout_ms: timeout,
        confirm_gate,
        confirm_condition: condition.map(|s| s.to_string()),
        failed: false,
        confirmed: false,
        confirmed_at_ms: None,
        checking: false,
    }
}

#[test]
fn premise_pack_resolves_enabled_by_type_and_leg_ids() {
    let w = started_premise_world();
    assert!(w.engine.premise_enabled);
    assert!(w.engine.premise_fail_exit_active);
    assert_eq!(w.engine.premise_by_type.len(), 1);
    let (tid, p) = &w.engine.premise_by_type[0];
    assert_eq!(tid, "mm_early_confirm");
    assert_eq!(p.confirm_type_id, "market_maker_regular_pit");
    assert!(!p.confirm_gate);
    assert_eq!(p.timeout_ms, 3000.0);
    // premise leg bound + confirm leg list derived from market_maker_regular_pit binding
    assert_eq!(w.engine.premise_leg_ids.premise_leg_ids.len(), 1);
    let confirm_ids = w
        .engine
        .premise_leg_ids
        .confirm_leg_ids_by_type
        .iter()
        .find(|(k, _)| k == "mm_early_confirm")
        .map(|(_, v)| v.clone())
        .unwrap_or_default();
    assert_eq!(confirm_ids.len(), 1, "confirm leg ids: {confirm_ids:?}");
}

#[test]
fn premise_arm_at_fill_and_clear() {
    let mut w = started_premise_world();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    assert!(w.engine.premise_arm_at_fill_for("0xaaa", Some("mm_early_confirm"), 1000.0));
    let p = w.fa.borrow().premises.get("0xaaa").cloned().unwrap();
    assert_eq!(p.confirm_type_id, "market_maker_regular_pit");
    assert_eq!(p.since_ms, 1000.0);
    assert_eq!(p.timeout_ms, 3000.0);
    assert!(!p.confirm_gate);
    assert!(w.logger.contains("早买待确认 | 前提=market_maker_regular_pit 时限=3s"));
    // unknown / none point type clears existing premise
    assert!(!w.engine.premise_arm_at_fill_for("0xaaa", None, 2000.0));
    assert!(!w.fa.borrow().premises.contains_key("0xaaa"));
    assert!(w.engine.premise_arm_at_fill_for("0xaaa", Some("mm_early_confirm"), 1000.0));
    assert!(!w.engine.premise_arm_at_fill_for("0xaaa", Some("unknown"), 2000.0));
    assert!(!w.fa.borrow().premises.contains_key("0xaaa"));
}

#[test]
fn premise_observe_direct_confirm_wait_due_and_strict_overdue() {
    let mut w = started_premise_world();
    let now = w.clock.now();
    w.fa.premise(
        "0xaaa",
        premise(false, Some("tokenAgeSec >= 3"), now, 1000.0),
    );
    // holds → confirm_gate false → direct Confirmed with log
    let f_hold = jsv(json!({"tokenAgeSec": 10.0}));
    let v = w.engine.premise_observe_for("0xaaa", &f_hold, now + 500.0);
    assert_eq!(v, PremiseObserveVerdict::Confirmed);
    assert!(w.fa.borrow().premises.get("0xaaa").unwrap().confirmed);
    assert!(w.logger.contains("前提已确认"));
    // confirmed premise observe → None
    assert_eq!(
        w.engine.premise_observe_for("0xaaa", &f_hold, now + 500.0),
        PremiseObserveVerdict::None
    );
    // not holds: boundary now == since+timeout → Wait; +1ms → Due
    w.fa.premise(
        "0xbbb",
        premise(false, Some("tokenAgeSec >= 99"), now, 1000.0),
    );
    let f_low = jsv(json!({"tokenAgeSec": 1.0}));
    assert_eq!(
        w.engine.premise_observe_for("0xbbb", &f_low, now + 1000.0),
        PremiseObserveVerdict::Wait
    );
    assert_eq!(
        w.engine.premise_observe_for("0xbbb", &f_low, now + 1000.1),
        PremiseObserveVerdict::Due
    );
    // failed premise always Due even before timeout
    let mut failed = premise(false, Some("tokenAgeSec >= 99"), now, 1000.0);
    failed.failed = true;
    w.fa.premise("0xccc", failed);
    assert_eq!(
        w.engine.premise_observe_for("0xccc", &f_low, now + 10.0),
        PremiseObserveVerdict::Due
    );
    // checking premise → None (locked)
    let mut checking = premise(true, Some("tokenAgeSec >= 3"), now, 1000.0);
    checking.checking = true;
    w.fa.premise("0xddd", checking);
    assert_eq!(
        w.engine.premise_observe_for("0xddd", &f_hold, now + 10.0),
        PremiseObserveVerdict::None
    );
    // holds + confirm_gate true + unified → Holds and sets checking
    w.fa.premise(
        "0xeee",
        premise(true, Some("tokenAgeSec >= 3"), now, 1000.0),
    );
    let v = w.engine.premise_observe_for("0xeee", &f_hold, now + 10.0);
    assert_eq!(v, PremiseObserveVerdict::Holds);
    assert!(w.fa.borrow().premises.get("0xeee").unwrap().checking);
}

#[test]
fn premise_confirm_gate_pass_fail_none_and_error() {
    let mut w = started_premise_world();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let now = w.clock.now();
    // not checking → None
    w.fa.premise("0xaaa", premise(true, Some("tokenAgeSec >= 3"), now, 3000.0));
    let f = jsv(json!({"tokenAgeSec": 10.0, "currentPrice": 2.0}));
    assert_eq!(
        w.engine.premise_confirm_gate_for("0xaaa", &f, now),
        PremiseConfirmGateOutcome::None
    );
    // checking + gate pass → Confirmed
    w.fa.borrow_mut().premises.get_mut("0xaaa").unwrap().checking = true;
    let out = w.engine.premise_confirm_gate_for("0xaaa", &f, now);
    assert_eq!(out, PremiseConfirmGateOutcome::Confirmed);
    let p = w.fa.borrow().premises.get("0xaaa").cloned().unwrap();
    assert!(p.confirmed);
    assert!(!p.checking);
    assert!(w.logger.contains("前提已确认（确认帧补门通过）"));
    assert!(w.gate.0.borrow().calls.iter().any(|c| c == "prepare"));

    // gate fail (fp reject) → Failed + markEntryPremiseFailed
    let mut w2 = started_premise_world();
    w2.seed_token("0xbbb", "BBB", "monitoring", None, None);
    w2.fa.premise("0xbbb", premise(true, Some("tokenAgeSec >= 3"), now, 3000.0));
    w2.fa.borrow_mut().premises.get_mut("0xbbb").unwrap().checking = true;
    w2.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let out = w2.engine.premise_confirm_gate_for("0xbbb", &f, now);
    assert_eq!(out, PremiseConfirmGateOutcome::Failed);
    let p = w2.fa.borrow().premises.get("0xbbb").cloned().unwrap();
    assert!(p.failed);
    assert!(!p.confirmed);
    assert!(!p.checking);
    assert!(w2.logger.contains("前提不成立 → 置前提失效交因子卖腿离场（premiseFailExit）"));

    // gate error (services absent) → Error, checking released, not failed
    let mut w3 = started_premise_world();
    w3.seed_token("0xccc", "CCC", "monitoring", None, None);
    w3.engine.ports.gate_services = None;
    w3.fa.premise("0xccc", premise(true, Some("tokenAgeSec >= 3"), now, 3000.0));
    w3.fa.borrow_mut().premises.get_mut("0xccc").unwrap().checking = true;
    let out = w3.engine.premise_confirm_gate_for("0xccc", &f, now);
    assert_eq!(out, PremiseConfirmGateOutcome::Error);
    let p = w3.fa.borrow().premises.get("0xccc").cloned().unwrap();
    assert!(!p.failed && !p.confirmed && !p.checking);
    assert!(w3.logger.contains("前提确认补门评估异常（按未确认处理：时限到了照常离场）"));
}

#[test]
fn premise_scan_overdue_sells_via_premise_fail_leg() {
    let mut w = started_premise_world();
    let now = w.clock.now();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    // premise overdue, confirm condition not held, not failed flag
    w.fa.premise(
        "0xaaa",
        premise(false, Some("tokenAgeSec >= 99"), now - 10_000.0, 1000.0),
    );
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("entryPremiseFailed", FactorValueLike::Num(0.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.scan_premise_exit(now);
    // verdict That scan: observe (holds false, overdue → Due) → evaluate_sell_path with factors
    // sell leg premiseFailExit requires entryPremiseFailed == 1; fake factors has 0 → no trigger.
    // But observe sets Due; evaluate_sell_path doesn't set failed. So premise remains; update map to 1
    // to represent FA emitting failed factor once failed:
    assert!(w.engine.get_holding("0xaaa").is_some());
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("entryPremiseFailed", FactorValueLike::Num(1.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.scan_premise_exit(now);
    // observe sees failed? premise.failed false and verdict Due (overdue) → evaluate sell path with
    // factors from FA (entryPremiseFailed=1) → premiseFailExit triggers and sells.
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.logger.contains("前提失效交因子卖腿离场") || w.logger.contains("触发卖出策略"));
}

#[test]
fn premise_scan_holds_confirm_gate_fail_then_sells() {
    let mut w = started_premise_world();
    let now = w.clock.now();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.premise(
        "0xaaa",
        premise(true, Some("tokenAgeSec >= 3"), now - 100.0, 3000.0),
    );
    // holds true; gate fails → mark failed → rebuild factors (entryPremiseFailed 1) → sell
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("entryPremiseFailed", FactorValueLike::Num(1.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.scan_premise_exit(now);
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.fa.borrow().premises.get("0xaaa").map(|p| p.failed).unwrap_or(false));
    assert!(w.logger.contains("前提不成立"));
}

#[test]
fn premise_tick_path_confirms_and_rebuilds_factors() {
    let mut w = started_premise_world();
    let now = w.clock.now();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.premise(
        "0xaaa",
        premise(false, Some("tokenAgeSec >= 3"), now - 10.0, 3000.0),
    );
    // FA map after confirm has profitPercent 30 → triggers default sell leg
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    // tick factors profit 5 (below sell trigger), tokenAgeSec 10 → premise holds → confirmed → rebuild
    let tick_factors = jsv(json!({
        "profitPercent": 5.0, "currentPrice": 2.1, "tokenAgeSec": 10.0
    }));
    w.engine.on_factors_updated("0xaaa", &tick_factors, None);
    assert!(w.logger.contains("前提已确认"));
    assert!(w.fa.borrow().premises.get("0xaaa").unwrap().confirmed);
    assert!(w.engine.get_holding("0xaaa").is_none(), "rebuilt factors should trigger sell");
}

#[test]
fn premise_tick_path_holds_runs_confirm_gate_and_returns() {
    let mut w = started_premise_world();
    let now = w.clock.now();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.premise(
        "0xaaa",
        premise(true, Some("tokenAgeSec >= 3"), now - 10.0, 3000.0),
    );
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    let tick_factors = jsv(json!({
        "profitPercent": 30.0, "currentPrice": 2.6, "tokenAgeSec": 10.0
    }));
    w.engine.on_factors_updated("0xaaa", &tick_factors, None);
    // gate passed → confirmed; tick path returns (no sell on the confirm tick even though profit 30)
    assert!(w.fa.borrow().premises.get("0xaaa").unwrap().confirmed);
    assert!(w.engine.get_holding("0xaaa").is_some());
    assert!(w.gate.0.borrow().calls.iter().any(|c| c == "prepare"));
}

#[test]
fn premise_leg_yields_before_t110_and_trigger() {
    let mut w = started_premise_world();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let premise_leg = w.engine.premise_leg_ids.premise_leg_ids[0].clone();
    let confirm_leg = w
        .engine
        .premise_leg_ids
        .confirm_leg_ids_by_type
        .iter()
        .find(|(k, _)| k == "mm_early_confirm")
        .and_then(|(_, v)| v.first().cloned())
        .unwrap();
    w.engine.sg_record_trigger("0xaaa", &confirm_leg, w.clock.now());
    let factors = jsv(json!({
        "tokenAgeSec": 10.0, "currentPrice": 2.0, "currentPriceBnb": 0.0033, "tradeCount": 7.0
    }));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    assert_eq!(
        out.reason,
        Some(format!(
            "前提腿让位: 确认腿 {confirm_leg} 已对该票发过信号"
        ))
    );
    assert!(w.signals.0.borrow().rows.is_empty());
    assert_eq!(w.engine.sg_trigger_count("0xaaa", &premise_leg), 0);
    assert_eq!(w.engine.buy_signal_throttle.size(), 0);
}

#[test]
fn premise_yield_unaligns_anchor_after_admit_for_premise_leg() {
    let mut w = started_premise_world();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    // give premise leg a high priority? current order premise leg first. Force T110 admit then
    // unanchor: call evaluate on premise leg with confirm count 0 and failing gate.
    let factors = jsv(json!({
        "tokenAgeSec": 10.0, "currentPrice": 2.0, "currentPriceBnb": 0.0033, "tradeCount": 7.0
    }));
    // gate rejects FP to avoid buy; throttle should be unanchored but fireCount stays 1
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    // throttle fireCount = 1, but lastFireAt unanchored to -Infinity so immediate re-admit passes
    let admit = w
        .engine
        .buy_signal_throttle
        .admit("0xaaa", w.clock.now(), Some(7.0));
    assert!(admit.ok, "premise leg throttle unanchor should allow re-admit: {admit:?}");
    assert_eq!(admit.fire_count, Some(2));
}

#[test]
fn premise_fail_leg_reverts_round_and_anchors_on_success() {
    let mut w = started_premise_world();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(5.0)),
            ("currentPrice", FactorValueLike::Num(2.1)),
        ],
    );
    let leg = jsv(json!({
        "id": "premiseFail", "name": "前提失效", "cards": "all", "bypassDebounce": true,
        "action": "sell", "sellPercentage": 1,
        "conditionText": "entryPremiseFailed == 1"
    }));
    let token = w.engine.get_token("0xaaa").unwrap().clone();
    let f = jsv(json!({"profitPercent": 5.0, "currentPrice": 2.1}));
    let out = w.engine.emit_sell_signal(&token, &leg, &f, None, None, None);
    assert!(out.success, "{out:?}");
    assert_eq!(w.engine.token_pool.get_completed_pairs("0xaaa", Some("bsc")).len(), 0);
    assert!(w.fa.borrow().reverted_anchors.contains(&"0xaaa".to_string()));

    // failure to revert: pre-existing completed pair + new sell adds a second pair → length!=1 → warn
    let mut w2 = started_premise_world();
    w2.seed_holding("0xbbb", "BBB", 1.0, 2.0);
    w2.engine.token_pool.add_completed_pair(
        "0xbbb",
        Some("bsc"),
        richer_engine::token_pool::CompletedPair {
            buy_time: Some(w2.clock.now() - 1000.0),
            sell_time: Some(w2.clock.now()),
            return_rate: Some(5.0),
            pnl: Some(0.01),
        },
    );
    let token2 = w2.engine.get_token("0xbbb").unwrap().clone();
    let out2 = w2.engine.emit_sell_signal(&token2, &leg, &f, None, None, None);
    assert!(out2.success);
    assert_eq!(w2.engine.token_pool.get_completed_pairs("0xbbb", Some("bsc")).len(), 2);
    assert!(!w2.fa.borrow().reverted_anchors.contains(&"0xbbb".to_string()));
    assert!(w2.logger.contains("前提离场后撤回"));
}
