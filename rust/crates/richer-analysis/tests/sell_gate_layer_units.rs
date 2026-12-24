//! M3 factor-sell-filter / sell-gate-layer pure unit tests (zero DB/network).

use richer_analysis::factor_sell_filter::*;
use richer_analysis::jsutil::{decode_fixture, jval, prop, spike_leg_signature as spike_sig, str_of};
use richer_analysis::sell_gate_layer::*;
use richer_analysis::sell_point_classifier::classify_sell_point_type_core;
use richer_core::fa_pure_monitors::{
    is_mm_downside_exit_leg, is_mm_shape_exempt_buy_type, MM_SHAPE_BROKEN_MIN_SEC,
};
use richer_core::fa_shared_constants::{
    is_entry_small_sell_bundle_exit_condition, is_market_maker_buy_type, ACTIVITY_HOLD_DEFAULTS,
    ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION, MARKET_MAKER_BUY_TYPES, SELL_CAP_LINES,
    SELL_PASS_GATE_IDS, SELL_POINT_TYPE_VERSION, STALL_QUIET_HOLD_DEFAULTS,
};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn j(v: Value) -> JsVal {
    decode_fixture(&v).expect("decode_fixture")
}

fn norm(raw: Value) -> JsVal {
    normalize_factor_sell_filter_config(&j(raw))
        .expect("normalize ok")
        .expect("normalize some")
}

fn obj_len(v: &Value) -> usize {
    v.as_object().map(|m| m.len()).unwrap_or(999)
}

#[test]
fn factor_sell_filter_normalize() {
    assert!(normalize_factor_sell_filter_config(&j(json!(null))).unwrap().is_none());
    assert!(normalize_factor_sell_filter_config(&j(json!({"$jsUndefined": true}))).unwrap().is_none());
    assert!(normalize_factor_sell_filter_config(&j(json!({"enabled": false}))).unwrap().is_none());
    let d = jval(&norm(json!({"enabled": true})));
    assert_eq!(d["famousHold"]["minProfitPct"], json!(50));
    assert_eq!(d["famousHold"]["almostLaunchPct"], json!(10));
    assert_eq!(d["famousHold"]["cheapExitBuyBnb"], json!(0.2));
    assert_eq!(d["famousHold"]["maxSinceBuySec"], json!(180));
    assert_eq!(d["famousHold"]["sellReleaseBnb"], json!(0.4));
    assert_eq!(d["famousHold"]["releaseNoBuySec"], json!(180));
    assert_eq!(d["smartHold"]["enabled"], json!(true));
    assert_eq!(d["smartHold"]["unwoundReleasePct"], json!(20));
    assert_eq!(d["recoveryHold"]["enabled"], json!(true));
    assert_eq!(d["recoveryHold"]["minPeakProfitPct"], json!(80));
    assert_eq!(d["machineHold"]["enabled"], json!(false)); // machineHold omitted → default off
    assert_eq!(d["machineHold"]["minNetBuyBnb"], json!(0.2));

    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": true, "nope": 1}))).unwrap_err();
    assert_eq!(err, "factorSellFilter 未知键 \"nope\"（仅支持 enabled/famousHold/smartHold/recoveryHold/machineHold）");
    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": true, "famousHold": {"arms": []}}))).unwrap_err();
    assert!(err.contains("arms 已退役"), "{}", err);
    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": true, "famousHold": {"sellReleaseBnb": -1}}))).unwrap_err();
    assert_eq!(err, "factorSellFilter.famousHold.sellReleaseBnb 非法值 -1（须有限数 ≥0）");
    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": true, "smartHold": {"unwoundReleasePct": 100.1}}))).unwrap_err();
    assert_eq!(err, "factorSellFilter.smartHold.unwoundReleasePct 非法值 100.1（须 0~100；0=关）");
    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": true, "smartHold": {"nope": 1}, "recoveryHold": {"nope": 1}}))).unwrap_err();
    assert!(err.starts_with("factorSellFilter.smartHold 未知键"), "{}", err); // smart before recovery order
    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": true, "recoveryHold": {"minChg5Pct": -1}}))).unwrap();
    assert!(err.is_some());
    let err = normalize_factor_sell_filter_config(&j(json!({"enabled": "yes"}))).unwrap_err();
    assert_eq!(err, "factorSellFilter.enabled 非法值 \"yes\"（须 bool）");
    let err = normalize_factor_sell_filter_config(&j(json!({}))).unwrap_err();
    assert_eq!(err, "factorSellFilter.enabled 缺失（显式 true 开启；删整段=关）");
    // O-4: negative minNetBuyBnb is accepted.
    let o4 = jval(&norm(json!({"enabled": true, "machineHold": {"minNetBuyBnb": -1}})));
    assert_eq!(o4["machineHold"]["enabled"], json!(true));
    assert_eq!(o4["machineHold"]["minNetBuyBnb"], json!(-1));
    assert_eq!(normalize_factor_sell_filter_config_value(&j(json!({"enabled": false})))["normalized"], Value::Null);
}

#[test]
fn factor_sell_filter_judge() {
    let cfg = norm(json!({"enabled": true}));
    // No famousHold segment → early pass.
    let r = judge_factor_sell_filter(&j(json!(null)), &j(json!({"profitPercent": 500})), None);
    assert!(!r.blocked);
    assert_eq!(r.rule, None);
    assert!(r.info.is_nullish());

    // Governed famous hit → 43-key info; priority famous > smart/machine.
    let factors = j(json!({
        "profitPercent": 105.6, "currentVsLaunchPct": 15,
        "sinceLastFamousBigBuySec": 42, "recentFamousSellBnb": 0.287,
        "sinceLastSmartBigBuySec": 5, "recentSmartSellBnb": 0,
        "machineNetBuy180": 0.5, "chg30Pct": -2
    }));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert!(r.blocked);
    assert_eq!(r.rule, Some("famous_hold"));
    let info = r.to_value();
    assert_eq!(obj_len(&info["info"]), 43);
    assert_eq!(info["info"]["profitPercent"], json!(105.6));
    assert_eq!(info["info"]["minProfitPct"], json!(50));

    // Non-governed → 37-key info, famous not blocking; recovery hit still works.
    let factors = j(json!({"profitPercent": 20, "currentVsLaunchPct": 9}));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert!(!r.blocked);
    assert_eq!(obj_len(&r.to_value()["info"]), 37);
    let factors = j(json!({"profitPercent": 20, "currentVsLaunchPct": 23.5, "peakProfitPct": 97, "chg5Pct": 6.2}));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert!(r.blocked);
    assert_eq!(r.rule, Some("recovery_hold"));
    // Non-governed (pp 20<50, curVs 9<10) recovery still evaluated → recovery_hold 37-key compact info.
    let factors = j(json!({"profitPercent": 20, "currentVsLaunchPct": 9, "peakProfitPct": 97, "chg5Pct": 6.2}));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert!(r.blocked);
    assert_eq!(r.rule, Some("recovery_hold"));
    assert_eq!(obj_len(&r.to_value()["info"]), 37);

    // Governed with recovery hit.
    let factors = j(json!({"profitPercent": 60, "currentVsLaunchPct": 23.5, "peakProfitPct": 97, "chg5Pct": 6.2}));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert_eq!(r.rule, Some("recovery_hold"));

    // Smart hit (famous absent); machine default off passes, enabled hits.
    let factors = j(json!({"profitPercent": 105, "sinceLastSmartBigBuySec": 5, "recentSmartSellBnb": 0}));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert_eq!(r.rule, Some("smart_hold"));
    let factors = j(json!({"profitPercent": 105, "machineNetBuy180": 0.5, "chg30Pct": -2}));
    assert!(!judge_factor_sell_filter(&cfg, &factors, None).blocked);
    let cfg_m = norm(json!({"enabled": true, "machineHold": {"enabled": true}}));
    let r = judge_factor_sell_filter(&cfg_m, &factors, None);
    assert_eq!(r.rule, Some("machine_hold"));

    // Threshold exactness: pp 50 hits, 49.9 passes; recentSell 0.4 passes, 0.39999 hits.
    let r = judge_factor_sell_filter(&cfg, &j(json!({"profitPercent": 50, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0})), None);
    assert!(r.blocked);
    let r = judge_factor_sell_filter(&cfg, &j(json!({"profitPercent": 49.9, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0})), None);
    assert!(!r.blocked);
    let r = judge_factor_sell_filter(&cfg, &j(json!({"profitPercent": 60, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0.4})), None);
    assert!(!r.blocked);
    let r = judge_factor_sell_filter(&cfg, &j(json!({"profitPercent": 60, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0.39999})), None);
    assert!(r.blocked);

    // T257b downtrend leg exempts famous; flex keys do not.
    let leg = j(json!({"condition": "boughtByPointType == 'steady_trend_climb' AND fallLegSec >= 15"}));
    let factors = j(json!({"profitPercent": 105, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0,
                           "fallLegSecAfterEntry": 20, "fallLegDepthPctAfterEntry": 20}));
    let r = judge_factor_sell_filter(&cfg, &factors, Some(&leg));
    assert!(!r.blocked);
    assert_eq!(r.to_value()["info"]["downtrendJurisdiction"], json!(true));
    let r2 = judge_factor_sell_filter(&cfg, &j(json!({"profitPercent": -15, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0, "fallLegSecAfterEntry": 15, "fallLegDepthPctAfterEntry": 15})), None);
    assert!(!r2.blocked);
    assert_eq!(r2.to_value()["info"]["downtrendConfirmedExempt"], json!(true));

    // MM loss broken exempt (gap64 < 75).
    let factors = j(json!({"profitPercent": -0.01, "boughtByPointType": "market_maker_regular_pit", "blockGapLe1Pct64": 60}));
    let r = judge_factor_sell_filter(&cfg, &factors, None);
    assert!(!r.blocked);
    assert_eq!(r.to_value()["info"]["mmLossBrokenExempt"], json!(true));

    // Stall lex leg: recovery suppressed (stallArmJurisdiction), no hit on recovery.
    let leg = j(json!({"condition": "idleSecSinceLastSubstantialTick >= 55"}));
    let factors = j(json!({"profitPercent": 60, "currentVsLaunchPct": 23.5, "peakProfitPct": 97, "chg5Pct": 6.2}));
    let r = judge_factor_sell_filter(&cfg, &factors, Some(&leg));
    assert_eq!(r.to_value()["info"]["stallArmJurisdiction"], json!(true));
    assert_eq!(r.rule, None);
}

#[test]
fn sell_gate_activation() {
    let a = resolve_sell_gate_activation(None);
    assert_eq!(a.famous_hold, "active");
    assert_eq!(a.stall_quiet_hold, "skip");
    assert_eq!(a.activity_hold, "skip");
    let a = resolve_sell_gate_activation(Some(&j(json!({"famousHold": "skip", "recoveryHold": "skip", "nope": "skip"}))));
    assert_eq!(a.famous_hold, "skip");
    assert_eq!(a.smart_hold, "active");
    assert_eq!(a.machine_hold, "active");
    assert_eq!(a.recovery_hold, "skip");
    assert_eq!(a.to_jsval().js_json_stringify(), "{\"famousHold\":\"skip\",\"smartHold\":\"active\",\"machineHold\":\"active\",\"recoveryHold\":\"skip\",\"stallQuietHold\":\"skip\",\"activityHold\":\"skip\"}");
    let a = resolve_sell_gate_activation(Some(&j(json!({"stallQuietHold": {"mode": "filter"}}))));
    assert_eq!(a.stall_quiet_hold, "active");
    let a = resolve_sell_gate_activation(Some(&j(json!({"stallQuietHold": "active", "activityHold": "active"}))));
    assert_eq!(a.stall_quiet_hold, "active");
    assert_eq!(a.activity_hold, "active");
    let a = resolve_sell_gate_activation(Some(&j(json!({"stallQuietHold": "skip"}))));
    assert_eq!(a.stall_quiet_hold, "skip");
}

#[test]
fn sell_gate_arms() {
    let cfg = norm(json!({"enabled": true}));
    // Famous evidence hit.
    let factors = j(json!({"profitPercent": 105, "currentVsLaunchPct": 15, "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors), None, None);
    assert!(arms.famous_hit);
    assert!(!arms.smart_hit);
    assert!(!arms.machine_hit);
    assert_eq!(arms.recovery_exempt, JsVal::Bool(false)); // recovery.exempt tri-state false quirk
    assert!(!arms.stall_leg);
    assert!(!arms.spike_leg);

    // Spike trim exempt requires policy spikeExempt=active + spike leg signature chg5Pct >=.
    let spike_leg = j(json!({"conditionText": "chg5Pct >= 30 AND profitPercent >= 20"}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors), Some(&spike_leg), None);
    assert!(arms.spike_leg);
    assert!(!arms.spike_trim_exempt);
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors), Some(&spike_leg), Some(&j(json!({"spikeExempt": "active"}))));
    assert!(arms.spike_trim_exempt);

    // Dip bounce / entry-small-bundle exit exempts presence arms via leg signature.
    let dip_leg = j(json!({"condition": "boughtByPointType == 'late_pit_shakeout_reclaim' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)"}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors), Some(&dip_leg), None);
    assert!(arms.dip_bounce_exit_leg);
    assert_eq!(arms.famous_exempt, JsVal::str("dip_bounce_exit"));
    let small_leg = j(json!({"condition": ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors), Some(&small_leg), None);
    assert!(arms.entry_small_sell_bundle_exit_leg);
    assert!(!matches!(arms.famous_exempt, JsVal::Undefined));

    // Profit lock tier exemption: low tier any age exempt; high >=15 only <=90s.
    let pl_leg = j(json!({"conditionText": "mcapPeakBnb >= 10 AND drawdownFromHighestSinceLastBuy <= -8"}));
    let factors_low = j(json!({"profitPercent": 105, "marketCap": 10, "mcapPeakBnb": 10, "tokenAgeSec": 500}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors_low), Some(&pl_leg), None);
    assert!(arms.profit_lock_leg);
    assert!(arms.profit_lock_low_tier_exempt || arms.profit_lock_fs_exempt || arms.profit_lock_exempt);
    let factors_high = j(json!({"profitPercent": 105, "marketCap": 20, "mcapPeakBnb": 20, "tokenAgeSec": 200}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors_high), Some(&pl_leg), None);
    assert!(!arms.profit_lock_high_tier_exempt);

    // Weak zhuang detection leg: detected & not hot.
    let det_leg = j(json!({"condition": "realHoldDuration >= 60", "sellKind": "detection", "passGate": "weak_zhuang"}));
    let factors_wz = j(json!({"entryWeakZhuangShape": 1, "actTotalBnb30s": 0.1}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors_wz), Some(&det_leg), None);
    assert!(arms.detection_leg);
    assert!(arms.weak_zhuang_detected);
    assert!(arms.weak_zhuang_not_hot);
    assert!(arms.weak_zhuang_hit);
    let factors_hot = j(json!({"entryWeakZhuangShape": 1, "actTotalBnb30s": 0.19}));
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&factors_hot), Some(&det_leg), None);
    assert!(!arms.weak_zhuang_not_hot);
    assert!(!arms.weak_zhuang_hit);
    // Missing act30 fail-open = not hot.
    let arms = evaluate_sell_gate_arms(Some(&cfg), Some(&j(json!({"entryWeakZhuangShape": 1}))), Some(&det_leg), None);
    assert!(arms.weak_zhuang_not_hot);
    // No cfg → arms defaults without panic.
    let arms = evaluate_sell_gate_arms(None, None, None, None);
    assert!(!arms.famous_hit);
    assert!(!arms.stall_leg);
}

#[test]
fn sell_gate_decide_matrix() {
    let cfg = norm(json!({"enabled": true}));
    assert_eq!(SELL_GATE_CHAIN.len(), 7);
    // Default famous mid: blocked by famous_hold; 7 rows; row ids chain order.
    let factors = j(json!({"profitPercent": 105, "currentVsLaunchPct": 15, "sinceLastFamousBigBuySec": 5, "recentFamousSellRnb": 0, "recentFamousSellBnb": 0}));
    let dec = decide_sell_gate_layer(Some(&cfg), Some(&factors), None, None);
    assert!(!dec.pass);
    assert_eq!(dec.rule, Some("famous_hold"));
    assert_eq!(dec.primary, Some(("famous_hold", "famous_hold")));
    assert_eq!(dec.rows.len(), 7);
    for (i, r) in dec.rows.iter().enumerate() {
        assert_eq!(r.id, SELL_GATE_CHAIN[i]);
    }
    assert!(dec.rows[1].blocked);
    assert_eq!(dec.summary.total, 7);
    assert_eq!(dec.summary.blocked, 1);
    assert!(dec.pass == !dec.rows.iter().any(|r| r.blocked));

    // Policy skip → pass.
    let dec = decide_sell_gate_layer(Some(&cfg), Some(&factors), None, Some(&j(json!({"famousHold": "skip"}))));
    assert!(dec.pass);
    assert_eq!(dec.rule, None);
    assert_eq!(dec.primary, None);

    // Priority famous over smart, smart over machine, machine over recovery.
    let cfg_m = norm(json!({"enabled": true, "machineHold": {"enabled": true}}));
    let factors = j(json!({"profitPercent": 105, "currentVsLaunchPct": 15,
        "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0,
        "sinceLastSmartBigBuySec": 5, "recentSmartSellBnb": 0,
        "machineNetBuy180": 0.5, "chg30Pct": -2,
        "peakProfitPct": 97, "chg5Pct": 6.2}));
    let dec = decide_sell_gate_layer(Some(&cfg_m), Some(&factors), None, None);
    assert_eq!(dec.rule, Some("famous_hold"));
    let factors2 = j(json!({"profitPercent": 105,
        "sinceLastSmartBigBuySec": 5, "recentSmartSellBnb": 0,
        "machineNetBuy180": 0.5, "chg30Pct": -2}));
    let dec = decide_sell_gate_layer(Some(&cfg_m), Some(&factors2), None, None);
    assert_eq!(dec.rule, Some("smart_hold"));
    let factors3 = j(json!({"profitPercent": 105, "machineNetBuy180": 0.5, "chg30Pct": -2}));
    let dec = decide_sell_gate_layer(Some(&cfg_m), Some(&factors3), None, None);
    assert_eq!(dec.rule, Some("machine_hold"));

    // Detection weak_zhuang leg: pass gate semantics.
    let det_leg = j(json!({"condition": "realHoldDuration >= 60", "sellKind": "detection", "passGate": "weak_zhuang"}));
    let dec = decide_sell_gate_layer(Some(&cfg), Some(&j(json!({"entryWeakZhuangShape": 1, "actTotalBnb30s": 0.1}))), Some(&det_leg), None);
    assert!(dec.pass);
    assert_eq!(dec.rows[0].id, "weak_zhuang");
    assert_eq!(dec.rows[0].kind, "pass");
    assert!(dec.rows[0].hit);
    assert!(!dec.rows[0].blocked);
    let dec = decide_sell_gate_layer(Some(&cfg), Some(&j(json!({"entryWeakZhuangShape": 0, "actTotalBnb30s": 0.1}))), Some(&det_leg), None);
    assert!(!dec.pass);
    assert_eq!(dec.rule, Some("weak_zhuang"));
    assert_eq!(dec.rows[0].code, Some("weak_zhuang"));

    // No cfg → pass with zero activation (stall/activity skip etc) in 7 rows.
    let dec = decide_sell_gate_layer(None, Some(&factors), None, None);
    assert!(dec.pass);
    assert_eq!(dec.rows.len(), 7);

    // Policy object dims activate stall_quiet_hold / activity_hold.
    let stall_leg = j(json!({"condition": "idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL)"}));
    let factors_st = j(json!({"marketCap": 7, "entryActTotalBnb30s": 0.3, "drawdownFromHighestSinceLastBuy": -1, "idleSecSinceLastSubstantialTick": 60}));
    let dec = decide_sell_gate_layer(Some(&cfg), Some(&factors_st), Some(&stall_leg), Some(&j(json!({"stallQuietHold": {"mode": "filter"}}))));
    assert_eq!(dec.activation.stall_quiet_hold, "active");
    assert!(!dec.pass);
    assert_eq!(dec.rule, Some("stall_quiet_hold"));
}

#[test]
fn sell_gate_judge_entry() {
    let cfg = norm(json!({"enabled": true}));
    // Early return: null cfg + non-detection leg → 5 keys present, pointType/gateLayer null.
    let r = judge_sell_gate_layer(None, Some(&j(json!({"profitPercent": 105, "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0}))), None, None, None);
    let v = r.to_value();
    assert_eq!(obj_len(&v), 5);
    assert_eq!(v["blocked"], json!(false));
    assert_eq!(v["rule"], Value::Null);
    assert_eq!(v["info"], Value::Null);
    assert_eq!(v["pointType"], Value::Null);
    assert_eq!(v["gateLayer"], Value::Null);

    // Detection leg without cfg still goes through pass gate.
    let det_leg = j(json!({"condition": "realHoldDuration >= 60", "sellKind": "detection", "passGate": "weak_zhuang"}));
    let r = judge_sell_gate_layer(None, Some(&j(json!({"entryWeakZhuangShape": 0, "actTotalBnb30s": 0.1}))), Some(&det_leg), None, None);
    let v = r.to_value();
    assert_eq!(v["blocked"], json!(true));
    assert_eq!(v["rule"], json!("weak_zhuang"));
    assert_eq!(v["pointType"], Value::Null);
    assert!(v["gateLayer"].is_object());

    // With cfg: classified point type (marketCap) + gateLayer section; non-governed 37-key info propagation.
    let factors = j(json!({"marketCap": 20, "profitPercent": 20, "currentVsLaunchPct": 9, "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0}));
    let r = judge_sell_gate_layer(Some(&cfg), Some(&factors), None, None, None);
    let v = r.to_value();
    assert_eq!(obj_len(&v), 5);
    assert_eq!(v["pointType"]["type"], json!("high_cap"));
    assert_eq!(obj_len(&v["info"]), 37);
    assert_eq!(v["gateLayer"]["v"], json!("SG8"));
    assert!(v["gateLayer"]["rows"].as_array().unwrap().len() == 7);
    let sec = build_sell_gate_layer_section_val(&decide_sell_gate_layer(Some(&cfg), Some(&factors), None, None), &r.point_type);
    assert_eq!(jval(&sec), v["gateLayer"]);

    // Policy-by-id override classification: effective policy union (star then own).
    let factors = j(json!({"marketCap": 20}));
    let pt = classify_sell_point_type_core(&factors, &j(json!(null)), &j(json!({"high_cap": {"famousHold": "skip"}, "*": {"recoveryHold": "skip"}})));
    assert_eq!(pt.prop("type"), JsVal::str("high_cap"));
    assert_eq!(prop(&prop(&pt, "policy"), "famousHold"), JsVal::str("skip"));
    assert_eq!(prop(&prop(&pt, "policy"), "recoveryHold"), JsVal::str("skip"));

    // Wrapper-layer early return 3 keys (M5 contract).
    let early = factor_sell_filter_evaluate_early_value(false, &j(json!({"condition": "profitPercent <= -30"})));
    assert_eq!(early, json!({"blocked": false, "rule": null, "info": null}));
    assert_eq!(factor_sell_filter_evaluate_early_value(true, &j(json!(null))), Value::Null);
    assert_eq!(factor_sell_filter_evaluate_early_value(false, &det_leg), Value::Null);
}

#[test]
fn spike_leg_signature() {
    let cases = [
        ("chg5Pct >= 30", true),
        ("chg5Pct>=30", true),
        ("profitPercent > 100 AND chg5Pct >= 20", true),
        ("chg5Pct\t>=\t30", true),
        ("chg5Pct\u{a0}>= 30", true),
        ("chg5Pct\u{3000}>= 30", true),
        ("chg5Pct\u{feff}>= 30", true),
        ("xchg5Pct >= 30", false),
        ("chg5Pct < 30", false),
        ("chg5Pct>30", false),
        ("CHG5PCT >= 30", false),
        ("chg5Pct\u{85} >= 30", false), // U+0085 is not JS \s
        ("é chg5Pct >= 30", true),      // é is non-word in JS ASCII \b
        ("chg5Pct", false),
    ];
    for (s, want) in cases {
        assert_eq!(spike_sig(s), want, "case {:?}", s);
    }
}

#[test]
fn sell_gate_legacy_parity() {
    // Cross-check decide_sell_gate_layer vs judge_factor_sell_filter under legacy governance policy.
    let cfg = norm(json!({"enabled": true, "machineHold": {"enabled": true}}));
    let leg = j(json!(null));
    let mk_policy = |factors: &JsVal| -> JsVal {
        let fh = prop(&cfg, "famousHold");
        let pp = prop(factors, "profitPercent");
        let cur = prop(factors, "currentVsLaunchPct");
        let is_num = |v: &JsVal| matches!(v, JsVal::Number(n) if n.is_finite());
        let governed = (is_num(&pp) && richer_analysis::jsutil::js_gte(&pp, &prop(&fh, "minProfitPct")))
            || (is_num(&cur) && richer_analysis::jsutil::js_gte(&cur, &prop(&fh, "almostLaunchPct")));
        if governed {
            j(json!({"stallQuietHold": "skip", "activityHold": "skip"}))
        } else {
            j(json!({"famousHold": "skip", "smartHold": "skip", "machineHold": "skip", "stallQuietHold": "skip", "activityHold": "skip"}))
        }
    };
    let pps = [-30.0, 0.0, 20.0, 49.9, 50.0, 92.8];
    let curs = [Value::Null, json!(5), json!(9.9), json!(10), json!(40), json!(71)];
    let since = [Value::Null, json!(1), json!(180), json!(180.1)];
    let sells = [Value::Null, json!(0), json!(0.39), json!(0.4)];
    let mut checked = 0usize;
    let mut blocked_n = 0usize;
    for pp in pps {
        for cur in curs.iter() {
            for s in since.iter() {
                for sel in sells.iter() {
                    let mut map = serde_json::Map::new();
                    map.insert("profitPercent".into(), json!(pp));
                    if !cur.is_null() { map.insert("currentVsLaunchPct".into(), cur.clone()); }
                    if !s.is_null() { map.insert("sinceLastFamousBigBuySec".into(), s.clone()); }
                    if !sel.is_null() { map.insert("recentFamousSellBnb".into(), sel.clone()); }
                    let factors = j(Value::Object(map));
                    let l = judge_factor_sell_filter(&cfg, &factors, Some(&leg));
                    let policy = mk_policy(&factors);
                    let n = decide_sell_gate_layer(Some(&cfg), Some(&factors), Some(&leg), Some(&policy));
                    assert_eq!(l.blocked, !n.pass, "pp={} factors={}", pp, factors.js_json_stringify());
                    assert_eq!(l.rule, n.rule);
                    let inv = n.pass == !n.rows.iter().any(|r| r.blocked);
                    assert!(inv);
                    if let Some(rule) = l.rule {
                        assert!(n.rows.iter().any(|r| r.blocked && r.id == rule));
                    }
                    if l.blocked { blocked_n += 1; }
                    checked += 1;
                }
            }
        }
    }
    assert_eq!(checked, 6 * 6 * 4 * 4);
    assert!(blocked_n > 0);
}

#[test]
fn sell_gate_ids_and_shared_consts() {
    assert_eq!(SELL_POINT_TYPE_VERSION, "SPT8");
    assert_eq!(SELL_GATE_LAYER_VERSION, "SG8");
    assert_eq!(SELL_PASS_GATE_IDS, ["weak_zhuang"]);
    assert_eq!(SELL_CAP_LINES.mega_cap_bnb, 40.0);
    assert_eq!(SELL_CAP_LINES.ultra_cap_bnb, 27.0);
    assert_eq!(SELL_CAP_LINES.high_cap_bnb, 13.4);
    assert_eq!(SELL_CAP_LINES.mid_cap_bnb, 8.1);
    assert_eq!(SELL_CAP_LINES.low_cap_bnb, 6.0);
    assert_eq!(STALL_QUIET_HOLD_DEFAULTS.low_act_bnb30s, 0.49);
    assert_eq!(STALL_QUIET_HOLD_DEFAULTS.max_drawdown_pct, 3.0);
    assert_eq!(ACTIVITY_HOLD_DEFAULTS.min_act_bnb30s, 0.49);
    assert_eq!(ACTIVITY_HOLD_DEFAULTS.max_loss_pct, 10.0);
    assert!(is_market_maker_buy_type("market_maker_regular_pit"));
    assert!(MARKET_MAKER_BUY_TYPES.contains(&"market_maker_regular_pit"));
    assert_eq!(MM_SHAPE_BROKEN_MIN_SEC, 3.0);
    assert!(is_mm_shape_exempt_buy_type(Some("market_maker_regular_pit")));
    assert!(is_entry_small_sell_bundle_exit_condition(ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION));
    assert!(!is_mm_downside_exit_leg(None));
    // Single-source identifiers: stall/downtrend signatures + premise fail factor.
    assert_eq!(STALL_SIGNATURE_FACTOR, "idleSecSinceLastSubstantialTick");
    assert_eq!(DOWNTREND_LEG_SIGNATURE_FACTOR, "fallLegSec");
    assert_eq!(richer_analysis::sell_side::premise_fail_exit::PREMISE_FAIL_FACTOR, "entryPremiseFailed");
    // weak_zhuang row line keeps heat line literal.
    let _ = str_of;
}

#[test]
fn judge_sell_gate_layer_policy_only_spike_exempt_b3() {
    // QA B3: 5th positional param policyById must receive the policy override
    // (4th activeById explicitly null). spikeExempt='active' exempts famous/smart/machine
    // with exemption code `spike_trim`; pointType high_cap; blocked=false.
    let cfg = norm(json!({"enabled": true}));
    let factors = j(json!({
        "marketCap": 20,
        "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0,
        "sinceLastSmartBigBuySec": 5, "recentSmartSellBnb": 0,
        "machineNetBuy180": 0.5, "chg30Pct": -2,
        "profitPercent": 105, "currentVsLaunchPct": 15, "chg5Pct": 35
    }));
    let leg = j(json!({"id": "sp", "conditionText": "chg5Pct\u{00a0}>= 30 AND profitPercent >= 20"}));
    let policy = j(json!({"high_cap": {"spikeExempt": "active"}}));
    let r = judge_sell_gate_layer(Some(&cfg), Some(&factors), Some(&leg), Some(&j(json!(null))), Some(&policy));
    assert!(!r.blocked, "spikeExempt active must exempt the gates");
    assert_eq!(r.rule, None);
    let out = r.to_value();
    assert_eq!(out["pointType"]["type"], json!("high_cap"));
    let rows = out["gateLayer"]["rows"].as_array().expect("rows");
    for id in ["famous_hold", "smart_hold", "machine_hold"] {
        let row = rows.iter().find(|x| x["id"] == json!(id)).expect("row present");
        assert_eq!(row["exempt"], json!("spike_trim"), "{}", id);
        assert_eq!(row["hit"], json!(false), "{}", id);
        assert_eq!(row["blocked"], json!(false), "{}", id);
    }
    // Without the policy override (legacy-style call), famous_hold blocks.
    let r2 = judge_sell_gate_layer(Some(&cfg), Some(&factors), Some(&leg), Some(&j(json!(null))), Some(&j(json!(null))));
    assert!(r2.blocked);
    assert_eq!(r2.rule, Some("famous_hold"));
    assert_eq!(r2.to_value()["pointType"]["type"], json!("high_cap"));
}

#[test]
fn judge_sell_gate_layer_typematrix_policy_only_b3r() {
    // QA B3-R: `sgl.typeMatrix` policyById-only cases must bind policyById to the
    // 5th parameter (activeById explicitly null). Anchors match direct JS
    // judgeSellGateLayer(cfg, factors, leg, null, policy).
    let cfg = norm(json!({"enabled": true, "machineHold": {"enabled": true}}));
    let fame = json!({"sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0});
    let mut all_ev = fame.as_object().cloned().unwrap_or_default();
    all_ev.insert("sinceLastSmartBigBuySec".into(), json!(5));
    all_ev.insert("recentSmartSellBnb".into(), json!(0));
    all_ev.insert("machineNetBuy180".into(), json!(0.5));
    all_ev.insert("chg30Pct".into(), json!(-2));
    let all_ev = Value::Object(all_ev);
    let run = |factors: &Value, policy: &Value| {
        let r = judge_sell_gate_layer(
            Some(&cfg),
            Some(&j(factors.clone())),
            Some(&j(json!(null))),
            Some(&j(json!(null))),
            Some(&j(policy.clone())),
        );
        let v = r.to_value();
        (v, r.blocked, r.rule.map(|x| x.to_string()))
    };

    // case 0: high_cap famousHold='skip' + '*' recoveryHold='skip' → no block; famous hit but policy_skip
    let mut f0 = json!({"marketCap": 20});
    f0.as_object_mut().unwrap().extend(fame.as_object().unwrap().clone());
    let (v0, b0, r0) = run(&f0, &json!({"high_cap": {"famousHold": "skip"}, "*": {"recoveryHold": "skip"}}));
    assert_eq!(v0["pointType"]["type"], json!("high_cap"));
    assert!(!b0);
    assert_eq!(r0, None);
    assert_eq!(v0["gateLayer"]["summary"], json!({"total": 7, "activated": 2, "hit": 1, "exempt": 0, "blocked": 0}));
    let rows0 = v0["gateLayer"]["rows"].as_array().expect("rows");
    let famous0 = rows0.iter().find(|r| r["id"] == json!("famous_hold")).unwrap();
    assert_eq!(famous0["hit"], json!(true));
    assert_eq!(famous0["activated"], json!(false));
    assert_eq!(famous0["offBy"], json!(["policy_skip"]));
    let recovery0 = rows0.iter().find(|r| r["id"] == json!("recovery_hold")).unwrap();
    assert_eq!(recovery0["activated"], json!(false));
    assert_eq!(recovery0["offBy"], json!(["policy_skip"]));

    // case 1: '*' famousHold='skip' + high_cap famousHold='active' → active overrides; famous blocks
    let (v1, b1, r1) = run(&f0, &json!({"*": {"famousHold": "skip"}, "high_cap": {"famousHold": "active"}}));
    assert_eq!(v1["pointType"]["type"], json!("high_cap"));
    assert!(b1);
    assert_eq!(r1.as_deref(), Some("famous_hold"));
    assert_eq!(v1["gateLayer"]["summary"]["activated"], json!(4));
    assert_eq!(v1["gateLayer"]["summary"]["blocked"], json!(1));

    // case 2: '*' stallQuietHold extend → stall gate activated (3 gates active)
    let mut f2 = json!({"marketCap": 10});
    f2.as_object_mut().unwrap().extend(all_ev.as_object().unwrap().clone());
    let (v2, b2, r2) = run(&f2, &json!({"*": {"stallQuietHold": {"mode": "extend", "extendIdleSec": 120}}}));
    assert_eq!(v2["pointType"]["type"], json!("mid_cap"));
    assert!(b2);
    assert_eq!(r2.as_deref(), Some("famous_hold"));
    assert_eq!(v2["gateLayer"]["summary"]["activated"], json!(3));
    let rows2 = v2["gateLayer"]["rows"].as_array().unwrap();
    assert_eq!(rows2.iter().find(|r| r["id"] == json!("stall_quiet_hold")).unwrap()["activated"], json!(true));

    // case 3: '*' activityHold override → activity gate activated (3 gates active)
    let (v3, b3, r3) = run(&f2, &json!({"*": {"activityHold": {"minActBnb30s": 0.5, "maxLossPct": 20}}}));
    assert_eq!(v3["pointType"]["type"], json!("mid_cap"));
    assert!(b3);
    assert_eq!(r3.as_deref(), Some("famous_hold"));
    assert_eq!(v3["gateLayer"]["summary"]["activated"], json!(3));
    let rows3 = v3["gateLayer"]["rows"].as_array().unwrap();
    assert_eq!(rows3.iter().find(|r| r["id"] == json!("activity_hold")).unwrap()["activated"], json!(true));

    // case 4 (activeById-only) remains correct: high_cap with market_maker_loss/low_cap/normal override
    let r4 = judge_sell_gate_layer(
        Some(&cfg),
        Some(&j(f0)),
        Some(&j(json!(null))),
        Some(&j(json!({"market_maker_loss": false, "low_cap": true, "normal": true}))),
        Some(&j(json!(null))),
    );
    assert!(r4.blocked);
    assert_eq!(r4.rule, Some("famous_hold"));
    let v4 = r4.to_value();
    assert_eq!(v4["pointType"]["type"], json!("high_cap"));
    assert_eq!(v4["gateLayer"]["summary"]["activated"], json!(4));
}
