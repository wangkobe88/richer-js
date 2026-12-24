//! M3 engine wrapper contracts: `_initFactorSellFilter` (O-13), `_factorSellFilterEvaluate`,
//! `_persistFactorSellFilterSignal` metadata ordering, stall trigger context, TPA gate layer.

use indexmap::IndexMap;
use richer_analysis::engine_contract::*;
use richer_analysis::factor_sell_filter::normalize_factor_sell_filter_config;
use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_analysis::sell_side::stall_restart::STALL_RESTART_LEG_KEYS;
use richer_analysis::tpa_gate_layer::*;
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn j(v: Value) -> JsVal {
    decode_fixture(&v).expect("decode_fixture")
}
fn norm(raw: Value) -> JsVal {
    normalize_factor_sell_filter_config(&j(raw)).expect("ok").expect("some")
}

const STALL_COND: &str = "idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL)";

#[test]
fn engine_init_factor_sell_filter_contract() {
    let pol = j(json!(null));
    // null/undefined rawCfg → disabled, no logs.
    let out = engine_init_factor_sell_filter(None, "exp1", &pol).unwrap();
    assert!(out.cfg.is_nullish());
    assert!(out.logs.is_empty());
    let out = engine_init_factor_sell_filter(Some(&j(json!(null))), "exp1", &pol).unwrap();
    assert!(out.cfg.is_nullish());
    // {enabled:false} → normalized null → O-13 TypeError verbatim.
    let err = engine_init_factor_sell_filter(Some(&j(json!({"enabled": false}))), "exp1", &pol).err().unwrap();
    assert_eq!(err.name, "TypeError");
    assert_eq!(err.message, "Cannot read properties of null (reading 'smartHold')");
    // Invalid config → wrapped Error message.
    let err = engine_init_factor_sell_filter(Some(&j(json!({"enabled": true, "nope": 1}))), "exp1", &pol).err().unwrap();
    assert_eq!(err.name, "Error");
    assert_eq!(
        err.message,
        "factorSellFilter 配置非法：factorSellFilter 未知键 \"nope\"（仅支持 enabled/famousHold/smartHold/recoveryHold/machineHold），拒绝启动"
    );
    // Enabled → normalized cfg + single log line.
    let out = engine_init_factor_sell_filter(Some(&j(json!({"enabled": true}))), "exp1", &pol).unwrap();
    assert!(out.cfg.js_truthy());
    assert_eq!(out.logs.len(), 1);
    let line = &out.logs[0];
    assert!(line.starts_with("exp1 SellEval 卖出点位类型 SPT8"), "{}", line);
    assert!(line.contains("过滤门层 SG8"));
    assert!(line.contains("因子卖出过滤门启用"));
    assert!(line.contains("smartHold（聪明钱 180s 内大买"));
    assert!(line.contains("实验级 policy 覆盖") == false);
    // Policy override is echoed in the sell point type line.
    let pol2 = j(json!({"mid_cap": {"activityHold": {}}}));
    let out = engine_init_factor_sell_filter(Some(&j(json!({"enabled": true}))), "exp2", &pol2).unwrap();
    assert!(out.logs[0].contains("实验级 policy 覆盖"));
    assert!(out.logs[0].starts_with("exp2 SellEval "));
    // machineHold explicit true shows in normalized cfg.
    let out = engine_init_factor_sell_filter(Some(&j(json!({"enabled": true, "machineHold": {"enabled": true}}))), "exp3", &pol).unwrap();
    assert!(jval(&out.cfg)["machineHold"]["enabled"].as_bool() == Some(true));
}

#[test]
fn engine_factor_sell_filter_evaluate_contract() {
    let token = j(json!({"token": "0x1234567890abcdef", "symbol": "TKN"}));
    let strategy = j(json!({"id": "sell_1", "name": "famous 卖腿"}));
    let mut log_seen: IndexMap<String, String> = IndexMap::new();
    // Wrapper early return: no cfg + non-detection leg → exactly 3 keys.
    let out = engine_factor_sell_filter_evaluate(
        None, None, None, &token, &strategy, &j(json!({"profitPercent": 200, "sinceLastFamousBigBuySec": 1, "recentFamousSellBnb": 0})), 1000.0, "exp1", &mut log_seen,
    );
    let v = jval(&out.result);
    assert_eq!(v.as_object().unwrap().len(), 3);
    assert_eq!(v["blocked"], json!(false));
    assert_eq!(v["rule"], Value::Null);
    assert_eq!(v["info"], Value::Null);
    assert!(out.logs.is_empty());
    assert!(out.persisted.is_none());

    // Configured: famous hit → blocked, log, persisted; repeated same rule deduped; pass clears.
    let cfg = norm(json!({"enabled": true}));
    let factors = j(json!({"marketCap": 20, "profitPercent": 105, "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0}));
    let mut log_seen: IndexMap<String, String> = IndexMap::new();
    let out = engine_factor_sell_filter_evaluate(
        Some(&cfg), None, None, &token, &strategy, &factors, 1760000000000.0, "exp1", &mut log_seen,
    );
    let v = jval(&out.result);
    assert_eq!(v["blocked"], json!(true));
    assert_eq!(v["rule"], json!("famous_hold"));
    assert!(v["pointType"].is_object());
    assert!(v["gateLayer"].is_object());
    assert_eq!(out.logs.len(), 1);
    assert!(out.logs[0].starts_with("exp1 SellEval 🛡 因子卖出过滤拦截（famous_hold）| TKN 腿=famous 卖腿"));
    let p = out.persisted.as_ref().unwrap();
    assert_eq!(p.rule, JsVal::str("famous_hold"));
    assert!(p.has_gate_layer);
    assert!(p.has_point_type);
    assert_eq!(p.info_key_count, Some(43));
    assert!(log_seen.contains_key("0x1234567890abcdef|sell_1"));

    let out = engine_factor_sell_filter_evaluate(
        Some(&cfg), None, None, &token, &strategy, &factors, 1760000000001.0, "exp1", &mut log_seen,
    );
    assert!(out.logs.is_empty());
    assert!(out.persisted.is_none());
    assert_eq!(jval(&out.result)["blocked"], json!(true));

    let factors_pass = j(json!({"profitPercent": 10, "currentVsLaunchPct": 5}));
    let out = engine_factor_sell_filter_evaluate(
        Some(&cfg), None, None, &token, &strategy, &factors_pass, 1760000000002.0, "exp1", &mut log_seen,
    );
    assert_eq!(jval(&out.result)["blocked"], json!(false));
    assert!(!log_seen.contains_key("0x1234567890abcdef|sell_1"));
    let out = engine_factor_sell_filter_evaluate(
        Some(&cfg), None, None, &token, &strategy, &factors, 1760000000003.0, "exp1", &mut log_seen,
    );
    assert_eq!(out.logs.len(), 1); // logged again after reset

    // Detection leg without cfg: passes through pass gate, weak_zhuang log wording.
    let det_leg = j(json!({"id": "wz", "name": "弱庄检测", "sellKind": "detection", "passGate": "weak_zhuang", "condition": "realHoldDuration >= 60"}));
    let mut log_seen: IndexMap<String, String> = IndexMap::new();
    let out = engine_factor_sell_filter_evaluate(
        None, None, None, &token, &det_leg, &j(json!({"entryWeakZhuangShape": 0, "actTotalBnb30s": 0.1})), 1760000000000.0, "exp1", &mut log_seen,
    );
    let v = jval(&out.result);
    assert_eq!(v.as_object().unwrap().len(), 5);
    assert_eq!(v["blocked"], json!(true));
    assert_eq!(v["rule"], json!("weak_zhuang"));
    assert_eq!(out.logs.len(), 1);
    assert!(out.logs[0].contains("🛡 弱庄检测腿未通过通过门（weak_zhuang）| TKN 腿=弱庄检测"), "{}", out.logs[0]);
    assert_eq!(out.persisted.as_ref().unwrap().rule, JsVal::str("weak_zhuang"));
    assert!(out.persisted.as_ref().unwrap().info_key_count.is_none());
}

#[test]
fn engine_persist_signal_shape_and_stall_context() {
    assert_eq!(STALL_RESTART_LEG_KEYS.len(), 11);
    let stall_leg = j(json!({"id": "sell_0_0", "name": "断流止损", "condition": STALL_COND, "sellKind": null, "passGate": null}));
    let non_stall = j(json!({"id": "sell_4_2", "name": "硬止损", "condition": "profitPercent <= -30"}));
    assert!(is_stall_sell_leg(Some(&stall_leg)));
    assert!(!is_stall_sell_leg(Some(&non_stall)));
    assert!(!is_stall_sell_leg(None));
    // stallTriggerContext: basic 55 → tier null, effective 55; almost tier (>=90 + curVs<=10) → 90; sparse → 120.
    let ctx = stall_trigger_context(Some(&j(json!({"idleSecSinceLastSubstantialTick": 55}))), Some(&stall_leg)).unwrap();
    assert_eq!(ctx.js_json_stringify(), "{\"stalledSec\":55,\"tier\":null,\"effectiveSec\":55}");
    // Empty condition string: JS `!condText` truthy → hasAlmostTier true.
    let empty_leg = j(json!({"condition": ""}));
    let ctx = stall_trigger_context(Some(&j(json!({"idleSecSinceLastSubstantialTick": 60, "currentVsLaunchPct": 5}))), Some(&empty_leg)).unwrap();
    assert_eq!(jval(&ctx)["tier"], json!("almost"));
    assert_eq!(jval(&ctx)["effectiveSec"], json!(90));
    let almost_leg = j(json!({"condition": "idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10"}));
    let ctx = stall_trigger_context(Some(&j(json!({"idleSecSinceLastSubstantialTick": 90, "currentVsLaunchPct": 10}))), Some(&almost_leg)).unwrap();
    assert_eq!(jval(&ctx)["tier"], json!("almost"));
    assert_eq!(jval(&ctx)["effectiveSec"], json!(90));
    let sparse_txt = "idleSecSinceLastSubstantialTick >= 120 AND tradesPerSecSinceLaunch <= 0.05 AND sinceLaunchTrades <= 30 AND tradesNetBuyRatioLongWin >= 75 AND holdersExSybil <= 5";
    let sparse_leg = j(json!({"condition": sparse_txt}));
    let ctx = stall_trigger_context(Some(&j(json!({
        "idleSecSinceLastSubstantialTick": 120,
        "tradesPerSecSinceLaunch": 0.05, "sinceLaunchTrades": 30,
        "tradesNetBuyRatioLongWin": 75, "holdersExSybil": 5
    }))), Some(&sparse_leg)).unwrap();
    assert_eq!(jval(&ctx)["effectiveSec"], json!(120));
    assert!(stall_sparse_shape_holds(Some(&j(json!({"tradesPerSecSinceLaunch": 0.05, "sinceLaunchTrades": 30, "tradesNetBuyRatioLongWin": 75, "holdersExSybil": 5})))));
    assert!(!stall_sparse_shape_holds(Some(&j(json!({"tradesPerSecSinceLaunch": 0.06, "sinceLaunchTrades": 30, "tradesNetBuyRatioLongWin": 75, "holdersExSybil": 5})))));

    // _persistFactorSellFilterSignal shape: metadata key order + reason fields.
    let strategy = j(json!({"id": "sell_1_1", "name": "famous 买腿"}));
    let factors = j(json!({"currentPrice": 0.5, "profitPercent": 105, "sinceLastFamousBigBuySec": 5, "recentFamousSellBnb": 0}));
    let res = j(json!({"rule": "famous_hold", "info": {"profitPercent": 105}, "pointType": {"type": "high_cap"}, "gateLayer": {"v": "SG8"}}));
    let shape = build_blocked_signal_shape(
        &j(json!("exp1")), &j(json!({"token": "0xtok", "symbol": "SYM"})), &strategy, &factors, &res, &j(json!(1760000000000i64)), 0.0,
    );
    assert_eq!(shape.metadata_keys(), vec![
        "execution_status", "execution_reason", "factorSellFilter", "strategyId", "strategyName",
        "price", "currentPrice", "profitPercent", "sellPointType", "sellGateLayer"
    ]);
    assert_eq!(shape.reason, "🛡 因子卖出过滤拦截（famous_hold）");
    let v = shape.metadata_jsval();
    assert_eq!(jval(&v)["execution_reason"], json!("因子卖出过滤拦截（famous_hold）"));
    assert_eq!(jval(&v)["factorSellFilter"], json!({"profitPercent": 105}));
    assert_eq!(v.prop("price"), JsVal::Number(0.5));
    assert_eq!(shape.created_at_iso().unwrap(), "2025-10-09T08:53:20.000Z");

    // Stall leg adds stallClose after profitPercent, before sellPointType/sellGateLayer.
    let strategy2 = j(json!({"id": "sell_0_0", "name": "断流止损", "condition": STALL_COND}));
    let factors2 = j(json!({"currentPrice": 0.4, "profitPercent": -2, "idleSecSinceLastSubstantialTick": 60}));
    let res2 = j(json!({"rule": "stall_quiet_hold", "info": {"idleSecSinceLastSubstantialTick": 60}}));
    let shape = build_blocked_signal_shape(
        &j(json!("exp1")), &j(json!({"token": "0xtok", "symbol": "SYM"})), &strategy2, &factors2, &res2, &j(json!(null)), 1760000000000.0,
    );
    assert_eq!(shape.metadata_keys(), vec![
        "execution_status", "execution_reason", "factorSellFilter", "strategyId", "strategyName",
        "price", "currentPrice", "profitPercent", "stallClose"
    ]);
    let mv = shape.metadata_jsval();
    assert_eq!(jval(&mv)["stallClose"]["effectiveSec"], json!(55));
    // createdAt falls back to injected fallback ms when nowTs non-finite.
    assert_eq!(shape.created_at_iso().unwrap(), "2025-10-09T08:53:20.000Z");
    let proj = shape.to_fixture_projection().unwrap();
    assert_eq!(proj["metadataKeys"], json!([
        "execution_status", "execution_reason", "factorSellFilter", "strategyId", "strategyName",
        "price", "currentPrice", "profitPercent", "stallClose"
    ]));
    assert_eq!(proj["signalType"], json!("SELL"));
    assert_eq!(proj["action"], json!("sell"));
    assert_eq!(proj["executed"], json!(false));
}

#[test]
fn tpa_gate_layer_contract() {
    // Activation: tpaCheck only === "active".
    let act = tpa_gate_activation_value(&j(json!({"tpaCheck": "active"})));
    assert_eq!(act["tpa"], json!("active"));
    assert_eq!(act["fp"], json!("all"));
    for v in [json!("yes"), json!(true), json!("skip"), json!(null)] {
        let act = tpa_gate_activation_value(&j(json!({"tpaCheck": v})));
        assert_eq!(act["tpa"], json!("skip"));
    }
    let act_j = j(json!({"fp": "skip", "fpExempt": [], "fpActiveArms": [], "tpa": "active", "af": "pass", "cheat": "skip", "cheatRuleset": "g23", "bp": "skip"}));
    let prep = j(json!({"ok": true, "pull": {"anchorTickCount": 10, "capped": false, "complete": true}}));
    let tpa_hit = j(json!({
        "status": "assessed", "pass": false, "hit": true, "code": "low_score", "score": 1, "ratio": 5,
        "ratioInfinite": false, "zhuangScore": 0.5, "retailScore": 0.4, "newWalletScore": 0.3, "neutralScore": 0.2,
        "minZR": 0.1, "gapZR": 0.2, "zhuangPct": 10, "newWalletPct": 20, "retailPct": 30, "neutralPct": 40,
        "zhuangHolderCount": 1, "walletHoldingPct": 2, "gmgnUserPct": 5, "gmgnExempt": 0, "holdersAnalyzed": 5,
        "durationMs": 0, "asOfMs": 1760000000000i64, "lines": {"scoreThr": 2, "ratioThr": 0.3},
        "conviction": {"available": true}, "legacyHit": true, "model": "legacy", "zhuangStrength": 1,
        "retailWillingness": 2, "convictionScore": 3, "walletHistory": null
    }));
    let proj = tpa_decide_gate_layer_projection(&JsVal::object_pairs([
        ("activation", act_j.clone()),
        ("prep", prep.clone()),
        ("fp", j(json!({"status": "assessed", "pass": true}))),
        ("af", JsVal::Null),
        ("cheat", JsVal::Null),
        ("bp", JsVal::Null),
        ("tpa", tpa_hit.clone()),
    ]));
    assert_eq!(proj["pass"], json!(false));
    assert_eq!(proj["primary"], json!({"gate": "tpa", "code": "tpa_gate_low_score"}));
    assert_eq!(proj["reason"], json!("TPA 持仓门拒买（score 1）"));
    assert_eq!(proj["statusUpdate"], json!({"message": "TPA 持仓门拒买: low_score", "reason": "tpa_gate_low_score"}));
    assert_eq!(proj["writeBpRow"], json!(false));
    assert_eq!(proj["skipCheat"], json!(false));
    assert_eq!(proj["sections"]["factorCheckStatus"], json!("policy_pass"));
    assert_eq!(proj["sections"]["actFrontGateStatus"], json!("not_reached"));
    assert_eq!(proj["sections"]["cheatCheckStatus"], json!("not_reached"));
    assert_eq!(proj["sections"]["buyPointStatus"], json!("not_reached"));
    assert_eq!(proj["sections"]["tpaGate"]["code"], json!("low_score"));
    assert_eq!(proj["sections"]["tpaGate"].as_object().unwrap().len(), 25);

    // Pass projection: tpa pass true → statuses policy_pass.
    let tpa_pass_val = j(json!({
        "status": "assessed", "pass": true, "hit": false, "code": null, "score": 5, "ratio": 5,
        "ratioInfinite": false, "zhuangScore": 0.5, "retailScore": 0.4, "newWalletScore": 0.3, "neutralScore": 0.2,
        "minZR": 0.1, "gapZR": 0.2, "zhuangPct": 10, "newWalletPct": 20, "retailPct": 30, "neutralPct": 40,
        "zhuangHolderCount": 1, "walletHoldingPct": 2, "gmgnUserPct": 5, "gmgnExempt": 0, "holdersAnalyzed": 5,
        "durationMs": 0, "asOfMs": 1760000000000i64, "lines": {"scoreThr": 2, "ratioThr": 0.3},
        "conviction": {"available": true}, "legacyHit": true, "model": "legacy", "zhuangStrength": 1,
        "retailWillingness": 2, "convictionScore": 3, "walletHistory": null
    }));
    let proj = tpa_decide_gate_layer_projection(&JsVal::object_pairs([
        ("activation", act_j.clone()),
        ("prep", prep.clone()),
        ("fp", j(json!({"status": "assessed", "pass": true}))),
        ("af", JsVal::Null),
        ("cheat", JsVal::Null),
        ("bp", JsVal::Null),
        ("tpa", tpa_pass_val),
    ]));
    assert_eq!(proj["pass"], json!(true));
    assert_eq!(proj["primary"], Value::Null);
    assert_eq!(proj["sections"]["actFrontGateStatus"], json!("policy_pass"));
    assert_eq!(proj["sections"]["cheatCheckStatus"], json!("policy_pass"));
    assert_eq!(proj["sections"]["buyPointStatus"], json!("policy_pass"));

    // skip activation ignores TPA section; rows include tpa row only when active.
    let act_skip = j(json!({"fp": "skip", "fpExempt": [], "fpActiveArms": [], "tpa": "skip", "af": "pass", "cheat": "skip", "cheatRuleset": "g23", "bp": "skip"}));
    let proj_skip = tpa_decide_gate_layer_projection(&JsVal::object_pairs([
        ("activation", act_skip.clone()),
        ("prep", prep.clone()),
        ("fp", j(json!({"status": "assessed", "pass": true}))),
        ("af", JsVal::Null),
        ("cheat", JsVal::Null),
        ("bp", JsVal::Null),
        ("tpa", tpa_hit.clone()),
    ]));
    assert_eq!(proj_skip["pass"], json!(true));
    assert_eq!(proj_skip["sections"]["tpaGate"]["status"], json!("policy_pass"));

    let rows = tpa_gate_layer_rows_value(&JsVal::object_pairs([
        ("fp", JsVal::Null),
        ("activation", act_j.clone()),
        ("tpa", tpa_hit.clone()),
        ("af", JsVal::Null),
        ("cheat", JsVal::Null),
        ("bp", JsVal::Null),
        ("prep", prep.clone()),
    ]));
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["id"], json!("tpa_position"));
    assert_eq!(arr[0]["value"], json!("score 1 / ratio 5 / holders 5"));
    assert_eq!(arr[0]["blocked"], json!(true));
    assert_eq!(arr[0]["code"], json!("low_score"));
    let rows = tpa_gate_layer_rows_value(&JsVal::object_pairs([
        ("fp", JsVal::Null),
        ("activation", act_skip.clone()),
        ("tpa", tpa_hit.clone()),
        ("af", JsVal::Null),
        ("cheat", JsVal::Null),
        ("bp", JsVal::Null),
        ("prep", prep.clone()),
    ]));
    assert_eq!(rows, json!([]));
    let _ = prop;
}
