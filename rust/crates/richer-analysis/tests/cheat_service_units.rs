//! Unit tests for `cheat_service` (config/exemptions/v2 gate & AF/hooks/pull/FA projection).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use richer_analysis::cheat_grade::levels_from_observation;
use richer_analysis::cheat_result_mapper::build_observation;
use richer_analysis::cheat_service::pull::*;
use richer_analysis::cheat_service::types::*;
use richer_analysis::cheat_service::{
    act_front_gate_evaluate, act_front_route, apply_activity_exempt, cheat_burst_for_bp,
    cheat_gate_factor_evaluate, exempt_denied_reason, is_activity_exempt, is_cheat_burst_exempt,
    is_cheat_exempt_eligible, is_stall_burst_exempt,
    ActFrontGateService, CheatCheckService, CheatFactorGateService, EngineHookSink,
};
use richer_analysis::factor_checks::responders::judge_cheat_factor_default;

#[path = "support/cheat_fa_projection_reference.rs"]
mod cheat_fa_projection_reference;
use cheat_fa_projection_reference::*;
use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_core::launch_price::FOURMEME_LAUNCH_PRICE_BNB;
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn d(v: Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_from(entries.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn keys(v: &JsVal) -> Vec<String> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

fn base_deps() -> ServiceDeps {
    let mut deps = ServiceDeps::default();
    deps.now = Some(Box::new(|| 1000.0));
    deps
}

fn make_svc(config: Value, factor_mode: bool) -> CheatCheckService {
    let mut deps = base_deps();
    deps.factor_mode = factor_mode;
    CheatCheckService::new(&d(config), deps).unwrap()
}

fn answers_default() -> JsVal {
    let ph = ["none", "weak", "moderate", "strong"];
    let cp = |b: &str, domain: &[&str], p: f64| -> JsVal {
        let rest = (1.0 - p) / ((domain.len() - 1).max(1) as f64);
        let mut es: Vec<(String, JsVal)> = Vec::new();
        for x in domain {
            es.push(((*x).to_string(), JsVal::Number(if *x == b { p } else { rest })));
        }
        obj(vec![("probabilities", JsVal::object_from(es))])
    };
    obj(vec![
        ("equal_amount_split", cp("none", &ph, 0.6)),
        ("coordinated_sell_back", cp("none", &ph, 0.6)),
        ("sell_dispersion", cp("none", &ph, 0.6)),
        ("stall_burst_wave", cp("none", &["none", "burst"], 0.72)),
        ("amount_tiering", cp("none", &ph, 0.6)),
        ("same_block_buy_wave", cp("none", &ph, 0.6)),
        ("insider_supply_sell", cp("none", &ph, 0.6)),
        ("slow_grind_pump", cp("none", &ph, 0.6)),
        ("wash_pair", cp("none", &ph, 0.6)),
        ("activity_level", cp("high", &["low", "mid", "high", "ultra"], 0.8)),
    ])
}

#[test]
fn service_config_defaults_normalization_and_failfast() {
    let cfg = CheatCheckService::new(&d(json!({})), base_deps()).unwrap().cfg;
    assert!(!cfg.enabled);
    assert_eq!(cfg.timeout_ms, 30000.0);
    assert_eq!(cfg.settle_delay_ms, 4000.0);
    assert_eq!(cfg.min_ticks, 6.0);
    assert_eq!(cfg.fail_cooldown_ms, 10000.0);
    assert_eq!(cfg.pull_limit, 3000.0);
    assert_eq!(cfg.head_limit, 300.0);
    assert_eq!(cfg.gate_await_ms, 15000.0);
    assert_eq!(cfg.settle_flush_ms, 600.0);
    assert_eq!(cfg.activity_exempt_levels, vec!["high"]);
    assert!(!cfg.gate_act_stage_cold);
    assert!(!cfg.always_recheck);
    assert!(cfg.audit_shadow);
    assert!(cfg.persist);
    assert!(!cfg.factor_mode);

    let cfg = CheatCheckService::new(
        &d(json!({
            "enabled": true, "timeoutMs": 1, "settleDelayMs": 0, "minTicks": 1,
            "failCooldownMs": 0, "pullLimit": 10, "headLimit": 10,
            "gate": {"awaitMs": 1, "actStageColdExempt": true, "alwaysRecheck": true,
                     "activityExemptLevels": ["high", "ultra"]},
            "settleFlushMs": 0, "memSource": {"auditShadow": false}, "persist": false
        })),
        base_deps(),
    )
    .unwrap()
    .cfg;
    assert!(cfg.enabled);
    assert_eq!((cfg.timeout_ms, cfg.settle_delay_ms, cfg.min_ticks), (1.0, 0.0, 1.0));
    assert_eq!((cfg.pull_limit, cfg.head_limit, cfg.gate_await_ms), (10.0, 10.0, 1.0));
    assert_eq!(cfg.activity_exempt_levels, vec!["high", "ultra"]);
    assert!(cfg.gate_act_stage_cold && cfg.always_recheck);
    assert!(!cfg.audit_shadow && !cfg.persist);

    // invalid values fall back; strings are not numbers
    let cfg = CheatCheckService::new(
        &d(json!({
            "timeoutMs": 0, "settleDelayMs": -1, "minTicks": 0, "failCooldownMs": -1,
            "pullLimit": 9, "headLimit": 9, "gate": {"awaitMs": 0}, "settleFlushMs": -1
        })),
        base_deps(),
    )
    .unwrap()
    .cfg;
    assert_eq!(cfg.timeout_ms, 30000.0);
    assert_eq!(cfg.settle_delay_ms, 4000.0);
    assert_eq!(cfg.min_ticks, 6.0);
    assert_eq!(cfg.pull_limit, 3000.0);
    assert_eq!(cfg.head_limit, 300.0);
    assert_eq!(cfg.gate_await_ms, 15000.0);
    assert_eq!(cfg.settle_flush_ms, 600.0);
    let cfg = CheatCheckService::new(
        &d(json!({"timeoutMs": "100", "minTicks": "7", "pullLimit": "50"})),
        base_deps(),
    )
    .unwrap()
    .cfg;
    assert_eq!((cfg.timeout_ms, cfg.min_ticks, cfg.pull_limit), (30000.0, 6.0, 3000.0));
    // truthy quirks: auditShadow 0 keeps true; persist 0 keeps true; strings not `=== true`
    let c0 = CheatCheckService::new(
        &d(json!({"memSource": {"auditShadow": 0}, "persist": 0, "gate": {"actStageColdExempt": "true"}})),
        base_deps(),
    )
    .unwrap()
    .cfg;
    assert!(c0.audit_shadow && c0.persist && !c0.gate_act_stage_cold);
    let c1 = CheatCheckService::new(&d(json!({"gate": {}})), base_deps()).unwrap().cfg;
    assert_eq!(c1.activity_exempt_levels, vec!["high"]);
    let c2 = CheatCheckService::new(&d(json!({"gate": {"activityExemptLevels": null}})), base_deps()).unwrap().cfg;
    assert_eq!(c2.activity_exempt_levels, vec!["high"]);
    let c3 = CheatCheckService::new(&d(json!({"gate": {"activityExemptLevels": []}})), base_deps()).unwrap().cfg;
    assert!(c3.activity_exempt_levels.is_empty());

    // parseActivityExemptLevels fail-fast exact messages
    let e = parse_activity_exempt_levels(&JsVal::str("high")).unwrap_err();
    assert_eq!(e.name, "Error");
    assert_eq!(e.message, "cheatCheck.gate.activityExemptLevels 须为数组（合法域 low/mid/high/ultra），got string");
    let e = parse_activity_exempt_levels(&d(json!([1]))).unwrap_err();
    assert_eq!(e.message, "cheatCheck.gate.activityExemptLevels 非法档位 '1'（合法域 low/mid/high/ultra；显式 []=关豁免）");
    let e = parse_activity_exempt_levels(&d(json!(["high", null]))).unwrap_err();
    assert_eq!(e.message, "cheatCheck.gate.activityExemptLevels 非法档位 'null'（合法域 low/mid/high/ultra；显式 []=关豁免）");
    let e = parse_activity_exempt_levels(&JsVal::Number(1.0)).unwrap_err();
    assert_eq!(e.message, "cheatCheck.gate.activityExemptLevels 须为数组（合法域 low/mid/high/ultra），got number");
    assert_eq!(
        parse_activity_exempt_levels(&d(json!(["high", "high", "ultra"]))).unwrap(),
        vec!["high", "ultra"]
    );
    // Constructor fail-fast even in factorMode:true
    let mut deps = base_deps();
    deps.factor_mode = true;
    let e = CheatCheckService::new(
        &d(json!({"enabled": true, "gate": {"activityExemptLevels": ["high", null]}})),
        deps,
    )
    .err()
    .unwrap();
    assert_eq!(
        e.message,
        "cheatCheck.gate.activityExemptLevels 非法档位 'null'（合法域 low/mid/high/ultra；显式 []=关豁免）"
    );
    let mut deps = base_deps();
    deps.factor_mode = true;
    let svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    assert_eq!(svc.version_js().js_to_string(), "CF1");
    assert_eq!(svc.version_key_str(), "CF1");
    assert_eq!(svc.factor_mode(), true);
    let svc = CheatCheckService::new(&d(json!({"enabled": true})), base_deps()).unwrap();
    assert!(matches!(svc.version_js(), JsVal::Null));
    assert_eq!(svc.version_key_str(), "null");
    assert_eq!(svc.factor_mode(), false);
    // B5: factor_model is a re-export of the factor-checks owner (same symbol/value).
    assert_eq!(
        richer_analysis::cheat_service::factor_model("CF1"),
        richer_analysis::factor_checks::responders::factor_model("CF1")
    );
    assert_eq!(richer_analysis::cheat_service::factor_model("CF1"), "factor@CF1");
}

#[test]
fn service_exemption_matrix_and_cd410_dual_path() {
    let levels = vec!["high".to_string()];
    // isActivityExempt
    assert!(is_activity_exempt(&levels, &JsVal::str("high")));
    assert!(!is_activity_exempt(&levels, &JsVal::str("ultra")));
    assert!(!is_activity_exempt(&levels, &JsVal::Null));
    assert!(!is_activity_exempt(&levels, &JsVal::str("")));
    assert!(!is_activity_exempt(&levels, &JsVal::Number(1.0)));
    assert!(!is_activity_exempt(&[], &JsVal::str("high")));

    // isStallBurstExempt: sbw strict 1 + CD398 net flow hard legs
    assert!(!is_stall_burst_exempt(&JsVal::Null, &JsVal::object()));
    assert!(!is_stall_burst_exempt(&d(json!({"stallBurstWave": 0})), &JsVal::object()));
    assert!(!is_stall_burst_exempt(&d(json!({"stallBurstWave": true})), &JsVal::object()));
    assert!(is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &JsVal::object()));
    assert!(is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveNetBnb": 0}))));
    assert!(is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveNetBnb": null}))));
    assert!(!is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveNetBnb": -0.1}))));
    assert!(!is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveWalletNetBnb": -0.1}))));
    // string negative is not typeof number -> doesn't reject; NaN comparison false -> exempt
    assert!(is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveNetBnb": "-0.1"}))));
    assert!(is_stall_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveNetBnb": {"$jsNumber": "NaN"}}))));

    // exemptDeniedReason order + boundaries
    assert_eq!(exempt_denied_reason(&JsVal::Null, &JsVal::object()), None);
    assert_eq!(exempt_denied_reason(&d(json!({"washPair": 3})), &JsVal::object()), Some("wash_pair"));
    assert_eq!(exempt_denied_reason(&d(json!({"washPair": 2})), &JsVal::object()), None);
    assert_eq!(exempt_denied_reason(&d(json!({"washPair": 3})), &d(json!({"nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.01}))), Some("wash_pair"));
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({"nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.04}))), Some("dump_no_absorption"));
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({"nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.05}))), None);
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({"nearDumpQualBlocks": 0, "nearDumpMinAbsorbBnb": 0.01}))), None);
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({
        "nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.29, "nearDumpWorstSellers": 8, "nearDumpWorstSellBnb": 1
    }))), Some("dump_low_absorption"));
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({
        "nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.3, "nearDumpWorstSellers": 8, "nearDumpWorstSellBnb": 1
    }))), None);
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({
        "nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.29, "nearDumpWorstSellers": 7, "nearDumpWorstSellBnb": 1
    }))), None);
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({
        "nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.29, "nearDumpWorstSellers": 8, "nearDumpWorstSellBnb": 0
    }))), None);
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({
        "nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.04, "nearDumpWorstSellers": 8, "nearDumpWorstSellBnb": 1
    }))), Some("dump_no_absorption"));
    // burst_exit_sell_pressure reads CD407 flow cluster keys + sbw=1 scope
    let burst_anchors = d(json!({"burstWaveSegSellPct": 30, "burstWaveSegSellBnb": 0.3}));
    assert_eq!(exempt_denied_reason(&d(json!({"stallBurstWave": 1})), &burst_anchors), Some("burst_exit_sell_pressure"));
    assert_eq!(exempt_denied_reason(&d(json!({"stallBurstWave": 0})), &burst_anchors), None);
    assert_eq!(exempt_denied_reason(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveSegSellPct": 29.9, "burstWaveSegSellBnb": 0.3}))), None);
    assert_eq!(exempt_denied_reason(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveSegSellPct": 30, "burstWaveSegSellBnb": 0.2999}))), None);
    // burst_bundled_wave: >=7 max or adj (not sbw-scoped)
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({"burstWaveBundleMaxWallets": 7}))), Some("burst_bundled_wave"));
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({"burstWaveBundleAdjPairSum": 7}))), Some("burst_bundled_wave"));
    assert_eq!(exempt_denied_reason(&JsVal::object(), &d(json!({"burstWaveBundleMaxWallets": 6, "burstWaveBundleAdjPairSum": 6}))), None);
    // priority: wash > dump > ratio > burst sell > bundle
    assert_eq!(exempt_denied_reason(
        &d(json!({"washPair": 3, "stallBurstWave": 1})),
        &d(json!({"nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.04, "burstWaveSegSellPct": 30, "burstWaveSegSellBnb": 0.3, "burstWaveBundleMaxWallets": 7}))
    ), Some("wash_pair"));
    assert_eq!(exempt_denied_reason(
        &d(json!({"stallBurstWave": 1})),
        &d(json!({"nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.29, "nearDumpWorstSellers": 8, "nearDumpWorstSellBnb": 1, "burstWaveSegSellPct": 30, "burstWaveSegSellBnb": 0.3}))
    ), Some("dump_low_absorption"));
    assert_eq!(exempt_denied_reason(
        &d(json!({"stallBurstWave": 1})),
        &d(json!({"burstWaveSegSellPct": 30, "burstWaveSegSellBnb": 0.3, "burstWaveBundleMaxWallets": 7}))
    ), Some("burst_exit_sell_pressure"));

    // isCheatBurstExempt / isCheatExemptEligible
    assert!(is_cheat_burst_exempt(&d(json!({"stallBurstWave": 1})), &JsVal::object()));
    assert!(!is_cheat_burst_exempt(&d(json!({"stallBurstWave": 1, "washPair": 3})), &JsVal::object()));
    assert!(!is_cheat_burst_exempt(&d(json!({"stallBurstWave": 1})), &d(json!({"burstWaveNetBnb": -0.1}))));
    let elig = |bucket: &str, lv: Value, an: Value| {
        is_cheat_exempt_eligible(&levels, &JsVal::str(bucket), &d(lv), &d(an))
    };
    assert!(!elig("low", json!({"stallBurstWave": 0}), json!({})));
    assert!(elig("low", json!({"stallBurstWave": 1}), json!({})));
    assert!(!elig("mid", json!({"stallBurstWave": 0}), json!({})));
    assert!(elig("mid", json!({"stallBurstWave": 1}), json!({})));
    assert!(elig("high", json!({"stallBurstWave": 0}), json!({})));
    assert!(elig("high", json!({"stallBurstWave": 1}), json!({})));
    assert!(!elig("ultra", json!({"stallBurstWave": 0}), json!({})));
    assert!(elig("ultra", json!({"stallBurstWave": 1}), json!({})));
    assert!(!elig("ultra", json!({"stallBurstWave": 1, "washPair": 3}), json!({})));
    assert!(!elig("mid", json!({"stallBurstWave": 1}), json!({"burstWaveNetBnb": -1})));
    assert!(!elig("high", json!({"stallBurstWave": 0, "washPair": 3}), json!({})));

    // applyActivityExempt matrix
    let mut stats = CheatStats::default();
    let apply = |stats: &mut CheatStats, res: Value| apply_activity_exempt(stats, &levels, &d(res));
    let r = apply(&mut stats, json!({"grade": "cheat", "buckets": {"activityLevel": "high"}, "levels": {}, "anchors": {}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "activity_high");
    assert_eq!(prop(&prop(&r, "exempt"), "originalGrade").js_to_string(), "cheat");
    assert_eq!(stats.activity_exemptions, 1);
    let r = apply(&mut stats, json!({"grade": "cheat", "buckets": {"activityLevel": "ultra"}, "levels": {}, "anchors": {}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "cheat");
    assert!(matches!(prop(&r, "exemptDenied"), JsVal::Undefined));
    let r = apply(&mut stats, json!({"grade": "cheat", "buckets": {"activityLevel": "ultra"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstWaveNetBnb": 0}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "stall_burst");
    assert_eq!(stats.stall_burst_exemptions, 1);
    let r = apply(&mut stats, json!({"grade": "cheat", "buckets": {"activityLevel": "high"}, "levels": {"washPair": 3}, "anchors": {}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "cheat");
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "wash_pair");
    assert_eq!(stats.exempt_denied, 1);
    let r = apply(&mut stats, json!({"grade": "cheat", "buckets": {"activityLevel": "high"}, "levels": {"stallBurstWave": 1}, "anchors": {}}));
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "activity_high");
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {}, "anchors": {}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&prop(&r, "exempt"), "originalGrade").js_to_string(), "unhealthy");
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {}, "anchors": {"nearDumpQualBlocks": 1, "nearDumpMinAbsorbBnb": 0.04}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "unhealthy");
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "dump_no_absorption");
    assert_eq!(stats.dump_absorb_denied, 1);
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "low"}, "levels": {"stallBurstWave": 1}, "anchors": {}}));
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "stall_burst");
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "mid"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstWaveNetBnb": -0.1}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "unhealthy");
    assert!(matches!(prop(&r, "exemptDenied"), JsVal::Undefined));
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstWaveSegSellPct": 30, "burstWaveSegSellBnb": 0.3}}));
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "burst_exit_sell_pressure");
    assert_eq!(stats.burst_sell_denied, 1);
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "mid"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstWaveBundleMaxWallets": 7}}));
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "burst_bundled_wave");
    assert_eq!(stats.burst_bundle_denied, 1);
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "mid"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstWaveBundleAdjPairSum": 7}}));
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "burst_bundled_wave");
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "mid"}, "levels": {"stallBurstWave": 1}, "anchors": {"nearDumpQualBlocks": 1, "nearDumpWorstSellers": 8, "nearDumpMinAbsorbBnb": 0.29, "nearDumpWorstSellBnb": 1}}));
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "dump_low_absorption");
    assert_eq!(stats.dump_ratio_denied, 1);
    // sell_driven float boundary: 0.3/0.1 = 2.9999999999999996 < 3 -> exempt; 0.3001 -> denied
    let base = json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {}, "anchors": {"burstPreSegBnbPerMin": 0.03, "burstPreSegTicksPerMin": 1, "burstExitSegBuyBnb": 0.1, "burstExitSegSellBnb": 0.3}});
    let r = apply(&mut stats, base);
    assert_eq!(prop(&r, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "activity_high");
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {}, "anchors": {"burstPreSegBnbPerMin": 0.03, "burstPreSegTicksPerMin": 1, "burstExitSegBuyBnb": 0.1, "burstExitSegSellBnb": 0.3001}}));
    assert_eq!(prop(&r, "grade").js_to_string(), "unhealthy");
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "sell_driven_activity");
    assert_eq!(stats.sell_driven_denied, 1);
    // sell_driven also applies when both actHit and stallBurst; does not fire for pure stallBurst
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstPreSegBnbPerMin": 0.4, "burstPreSegTicksPerMin": 5, "burstExitSegBuyBnb": 0.1, "burstExitSegSellBnb": 0.31}}));
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "sell_driven_activity");
    let r = apply(&mut stats, json!({"grade": "unhealthy", "buckets": {"activityLevel": "low"}, "levels": {"stallBurstWave": 1}, "anchors": {"burstPreSegBnbPerMin": 0.4, "burstPreSegTicksPerMin": 5, "burstExitSegBuyBnb": 0.1, "burstExitSegSellBnb": 0.31}}));
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "stall_burst");
    // ultra_cheat with explicit ['high','ultra']
    let mut stats2 = CheatStats::default();
    let lv_hu = vec!["high".to_string(), "ultra".to_string()];
    let r = apply_activity_exempt(&mut stats2, &lv_hu, &d(json!({"grade": "cheat", "buckets": {"activityLevel": "ultra"}, "levels": {}, "anchors": {}})));
    assert_eq!(prop(&r, "grade").js_to_string(), "cheat");
    assert_eq!(prop(&r, "exemptDenied").js_to_string(), "ultra_cheat");
    assert_eq!(stats2.ultra_cheat_denied, 1);
    let r = apply_activity_exempt(&mut stats2, &lv_hu, &d(json!({"grade": "cheat", "buckets": {"activityLevel": "ultra"}, "levels": {"stallBurstWave": 1}, "anchors": {}})));
    assert_eq!(prop(&r, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&prop(&r, "exempt"), "code").js_to_string(), "activity_ultra");
    // activityExemptLevels [] -> no transform
    let mut stats3 = CheatStats::default();
    let r = apply_activity_exempt(&mut stats3, &[], &d(json!({"grade": "unhealthy", "buckets": {"activityLevel": "high"}, "levels": {}, "anchors": {}})));
    assert_eq!(prop(&r, "grade").js_to_string(), "unhealthy");
    assert_eq!(stats3.activity_exemptions, 0);
    // nullish res returns as-is
    let r = apply_activity_exempt(&mut stats3, &levels, &JsVal::Null);
    assert!(matches!(r, JsVal::Null));

    // CD410 dual path: service 57-key anchors lack burstPreSeg* -> reachable only with full 90 anchors
    let answers = answers_default();
    let derived_anchors = d(json!({
        "burstPreSegBnbPerMin": 0.03, "burstPreSegTicksPerMin": 1,
        "burstExitSegBuyBnb": 0.1, "burstExitSegSellBnb": 0.4,
        "burstExitSegSellPct": 80
    }));
    let obs90 = build_observation(&answers, &derived_anchors).unwrap();
    let lv = levels_from_observation(&obs90, &JsVal::object());
    let an57 = prop(&lv, "anchors");
    let an90 = prop(&obs90, "anchors");
    assert!(!keys(&an57).iter().any(|k| k == "burstPreSegBnbPerMin"));
    assert!(!keys(&an57).iter().any(|k| k == "burstPreSegTicksPerMin"));
    assert!(keys(&an90).iter().any(|k| k == "burstPreSegBnbPerMin"));
    let res57 = obj(vec![
        ("status", JsVal::str("analyzed")),
        ("grade", JsVal::str("unhealthy")),
        ("reasons", JsVal::array(vec![])),
        ("buckets", d(json!({"activityLevel": "high"}))),
        ("levels", prop(&lv, "levels")),
        ("anchors", an57),
    ]);
    let res90 = obj(vec![
        ("status", JsVal::str("analyzed")),
        ("grade", JsVal::str("unhealthy")),
        ("reasons", JsVal::array(vec![])),
        ("buckets", d(json!({"activityLevel": "high"}))),
        ("levels", prop(&lv, "levels")),
        ("anchors", an90),
    ]);
    let mut st = CheatStats::default();
    let out57 = apply_activity_exempt(&mut st, &levels, &res57);
    assert_eq!(prop(&out57, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&prop(&out57, "exempt"), "code").js_to_string(), "activity_high");
    let mut st = CheatStats::default();
    let out90 = apply_activity_exempt(&mut st, &levels, &res90);
    assert_eq!(prop(&out90, "grade").js_to_string(), "unhealthy");
    assert_eq!(prop(&out90, "exemptDenied").js_to_string(), "sell_driven_activity");
}

#[test]
fn service_act_front_route_priority_and_truthiness() {
    let b = |x: bool| JsVal::Bool(x);
    assert_eq!(act_front_route(&JsVal::str("low"), &b(false), &JsVal::str("none"), &b(false), &b(false)), "reject_low");
    assert_eq!(act_front_route(&JsVal::str("low"), &b(true), &JsVal::str("none"), &b(false), &b(false)), "burst_exempt");
    assert_eq!(act_front_route(&JsVal::str("low"), &b(false), &JsVal::str("none"), &b(true), &b(true)), "restart_exempt");
    assert_eq!(act_front_route(&JsVal::str("low"), &b(false), &JsVal::str("none"), &b(true), &b(false)), "mid_full");
    assert_eq!(act_front_route(&JsVal::str("ultra"), &b(false), &JsVal::str("none"), &b(true), &b(true)), "reject_ultra");
    assert_eq!(act_front_route(&JsVal::str("ultra"), &b(true), &JsVal::str("none"), &b(false), &b(false)), "burst_exempt");
    assert_eq!(act_front_route(&JsVal::str("high"), &b(false), &JsVal::str("strong"), &b(false), &b(false)), "reject_wash");
    assert_eq!(act_front_route(&JsVal::str("high"), &b(false), &JsVal::str("moderate"), &b(false), &b(false)), "high_skip");
    assert_eq!(act_front_route(&JsVal::str("mid"), &b(true), &JsVal::str("strong"), &b(true), &b(true)), "mid_full");
    assert_eq!(act_front_route(&JsVal::str("LOW"), &b(true), &JsVal::str("strong"), &b(true), &b(true)), "mid_full");
    assert_eq!(act_front_route(&JsVal::Null, &JsVal::str("strong"), &JsVal::str("strong"), &b(false), &b(false)), "mid_full");
    // JS truthiness for non-bool args (fixture act.routeBatch semantics)
    assert_eq!(act_front_route(&JsVal::str("low"), &JsVal::str("0"), &JsVal::str("none"), &JsVal::Undefined, &JsVal::Undefined), "burst_exempt");
    assert_eq!(act_front_route(&JsVal::str("low"), &JsVal::Bool(false), &JsVal::str("none"), &JsVal::str("0"), &JsVal::str("0")), "restart_exempt");
    assert_eq!(act_front_route(&JsVal::str("low"), &JsVal::Bool(false), &JsVal::str("none"), &JsVal::array(vec![]), &JsVal::object()), "restart_exempt");
}

#[test]
fn service_v2_factor_gate_zero_state_and_fail_open() {
    let mut svc = make_svc(json!({"enabled": true}), true);
    let r = svc.gate_buy_point(
        &JsVal::str("0xABC"),
        &JsVal::object(),
        &JsVal::object(),
        &d(json!({"ruleset": "g23NoE", "awaitMs": 1, "forceRecheck": true})),
    );
    assert_eq!(keys(&r), vec!["status", "grade", "reasons", "levels", "buckets", "anchors", "model"]);
    assert_eq!(prop(&r, "status").js_to_string(), "analyzed");
    assert_eq!(prop(&r, "grade").js_to_string(), "healthy");
    assert!(matches!(prop(&r, "reasons"), JsVal::Array(a) if a.is_empty()));
    assert_eq!(prop(&r, "model").js_to_string(), "factor@CF1");
    assert_eq!(keys(&prop(&r, "levels")).len(), 10);
    assert!(keys(&prop(&r, "levels")).iter().all(|k| matches!(prop(&prop(&r, "levels"), k), JsVal::Null)));
    assert_eq!(keys(&prop(&r, "anchors")).len(), 57);
    assert!(keys(&prop(&r, "anchors")).iter().all(|k| matches!(prop(&prop(&r, "anchors"), k), JsVal::Null)));
    assert_eq!(svc.stats.gate_noted, 1);
    assert_eq!(svc.stats.factor_judged, 1);
    assert_eq!(svc.stats.gate_graded, 1);
    assert_eq!(svc.stats.factor_errors, 0);
    assert_eq!(svc.stats.always_rechecks, 0);
    assert!(svc.last_grade.is_empty() && svc.bootstrapped.is_empty() && svc.inflight.is_empty() && svc.gate_blocked.is_empty());
    // second call stateless again
    let r2 = svc.gate_buy_point(&JsVal::str("0xabc"), &JsVal::object(), &JsVal::object(), &JsVal::object());
    assert_eq!(prop(&r2, "grade").js_to_string(), "healthy");
    assert_eq!(svc.stats.factor_judged, 2);
    assert_eq!(svc.stats.gate_graded, 2);

    // invalid tokens
    for tok in [JsVal::str(""), JsVal::Null, JsVal::Undefined] {
        let r = svc.gate_buy_point(&tok, &JsVal::object(), &JsVal::object(), &JsVal::object());
        assert_eq!(prop(&r, "status").js_to_string(), "invalid_token");
    }
    assert_eq!(svc.stats.gate_noted, 2);
    // disabled (factorMode still enabled false -> disabled)
    let mut off = make_svc(json!({}), true);
    let r = off.gate_buy_point(&JsVal::str("0xabc"), &JsVal::object(), &JsVal::object(), &JsVal::object());
    assert_eq!(prop(&r, "status").js_to_string(), "disabled");
    assert_eq!(off.stats.gate_noted, 0);
    // judge throw -> fail_open factor_error + warn log
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.factor_judge = Some(Box::new(|| Err("boom".to_string())));
    let logs: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let logs2 = logs.clone();
    deps.logger = Some(Box::new(move |l, m| logs2.borrow_mut().push((l.to_string(), m.to_string()))));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let r = svc.gate_buy_point(&JsVal::str("0xE"), &JsVal::object(), &JsVal::object(), &JsVal::object());
    assert_eq!(prop(&r, "status").js_to_string(), "fail");
    assert_eq!(prop(&r, "reason").js_to_string(), "factor_error");
    assert_eq!(svc.stats.factor_errors, 1);
    assert_eq!(svc.stats.factor_judged, 0);
    assert!(logs.borrow().iter().any(|(l, m)| l == "warn" && m.contains("因子代作弊门判定异常（fail-open 放行） | boom")));
    // default judge helper direct shape
    let judged = judge_cheat_factor_default().unwrap();
    assert_eq!(prop(&judged, "model").js_to_string(), "factor@CF1");
}

#[test]
fn service_act_front_prebuilt_and_chain_paths() {
    // Prebuilt minTicks gate (cheat service own threshold)
    let mut svc = make_svc(json!({"enabled": true, "minTicks": 100}), true);
    let r = svc.evaluate_act_front(
        &JsVal::str("0x23f1"),
        &JsVal::object(),
        &JsVal::object(),
        &d(json!({"prebuilt": {"ok": true, "pull": {"anchorTickCount": 66}, "snapshot": {"cheatDerived": {"spanSec": 1}}}})),
    );
    assert_eq!(prop(&r, "status").js_to_string(), "insufficient_ticks");
    assert_eq!(prop(&r, "anchorTickCount").js_to_number(), 66.0);
    assert_eq!(svc.stats.skipped_insufficient_ticks, 1);
    assert_eq!(svc.stats.act_front_routed.fail_open, 1);
    assert_eq!(svc.stats.act_front_noted, 1);
    assert_eq!(svc.stats.act_front_factor_judged, 1);

    // no_cheat_derived
    let mut svc = make_svc(json!({"enabled": true}), true);
    let r = svc.evaluate_act_front(
        &JsVal::str("0xnd"),
        &JsVal::object(),
        &JsVal::object(),
        &d(json!({"prebuilt": {"ok": true, "pull": {"anchorTickCount": 10}, "snapshot": {}}})),
    );
    assert_eq!(prop(&r, "status").js_to_string(), "fail");
    assert_eq!(prop(&r, "reason").js_to_string(), "no_cheat_derived");
    assert_eq!(svc.stats.act_front_routed.fail_open, 1);

    // Stub full judge: low/none -> reject_low with arm/trace/stallRestart
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.act_front_judge_full = Some(Box::new(|_s: &JsVal| {
        Ok(d(json!({
            "act": "low", "sbw": "none", "wash": null, "arm": "near_dead",
            "trace": {"spanSec": 1}, "model": "factor@AF3"
        })))
    }));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({
        "ok": true, "pull": {"anchorTickCount": 12},
        "snapshot": {"cheatDerived": {"athVsLaunchPct": 50, "burstLastGapSec": null}}
    })));
    assert_eq!(keys(&r), vec!["status", "act", "sbw", "wash", "path", "version", "model", "arm", "trace", "stallRestart"]);
    assert_eq!(prop(&r, "path").js_to_string(), "reject_low");
    assert_eq!(prop(&r, "version").js_to_string(), "AF3");
    assert_eq!(prop(&prop(&r, "stallRestart"), "hit").js_to_string(), "false");
    assert_eq!(svc.stats.act_front_routed.reject_low, 1);

    // stageCold gate: 79.9 cold -> mid_full + stageCold keys; 80 -> reject_low; missing ath -> null/reject
    for (ath, cold, path) in [
        (json!(79.9), true, "mid_full"),
        (json!(80.0), false, "reject_low"),
        (Value::Null, false, "reject_low"),
    ] {
        let mut deps = base_deps();
        deps.factor_mode = true;
        deps.act_front_judge_full = Some(Box::new(|_s: &JsVal| {
            Ok(d(json!({"act": "low", "sbw": "none", "wash": null, "arm": "x", "trace": {}, "model": "factor@AF3"})))
        }));
        let mut svc = CheatCheckService::new(
            &d(json!({"enabled": true, "gate": {"actStageColdExempt": true}})),
            deps,
        )
        .unwrap();
        let r = svc.act_front_factor_from_prebuilt(&d(json!({
            "ok": true, "pull": {"anchorTickCount": 12},
            "snapshot": {"cheatDerived": {"athVsLaunchPct": ath}}
        })));
        assert_eq!(prop(&r, "path").js_to_string(), path, "ath {:?}", ath);
        assert_eq!(prop(&r, "stageCold"), JsVal::Bool(cold), "ath {:?}", ath);
        if ath.is_null() {
            assert!(matches!(prop(&r, "athVsLaunchPct"), JsVal::Null));
        } else {
            assert_eq!(prop(&r, "athVsLaunchPct").js_to_number(), ath.as_f64().unwrap());
        }
    }

    // Judge full throw -> fail reason + warn + fail_open
    let logs: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let logs2 = logs.clone();
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.act_front_judge_full = Some(Box::new(|_s: &JsVal| Err("judge boom".to_string())));
    deps.logger = Some(Box::new(move |l, m| logs2.borrow_mut().push((l.to_string(), m.to_string()))));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({
        "ok": true, "pull": {"anchorTickCount": 12},
        "snapshot": {"cheatDerived": {"athVsLaunchPct": 50}}
    })));
    assert_eq!(prop(&r, "status").js_to_string(), "fail");
    assert_eq!(prop(&r, "reason").js_to_string(), "judge boom");
    assert_eq!(svc.stats.errors, 1);
    assert_eq!(svc.stats.act_front_routed.fail_open, 1);
    assert!(logs.borrow().iter().any(|(l, m)| l == "warn" && m == " CheatCheck AF 因子链（统一门层）异常 | judge boom"));

    // Missing arm/trace -> explicit nulls
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.act_front_judge_full = Some(Box::new(|_s: &JsVal| {
        Ok(d(json!({"act": "mid", "sbw": "none", "wash": null, "model": "factor@AF3"})))
    }));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({
        "ok": true, "pull": {"anchorTickCount": 12},
        "snapshot": {"cheatDerived": {"athVsLaunchPct": 50}}
    })));
    assert_eq!(prop(&r, "path").js_to_string(), "mid_full");
    assert!(matches!(prop(&r, "arm"), JsVal::Null));
    assert!(matches!(prop(&r, "trace"), JsVal::Null));

    // Chain path (four-key judge, no arm/trace) + cooldown + pull throws
    struct RowsPull(Rc<RefCell<Vec<(String, Option<f64>)>>>);
    impl PullTicksSource for RowsPull {
        fn pull_ticks(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
            self.0.borrow_mut().push((token.to_string(), anchor_ms));
            let rows: Vec<Value> = (0..9).map(|i| json!({
                "block_time": format!("2026-10-30T00:00:{:02}.000Z", i),
                "block_number": 100 + i, "log_index": 0,
                "trade_type": if i % 3 == 2 { "sell" } else { "buy" },
                "bnb_amount": 0.1, "price_bnb": 1e-9, "price_outlier": false,
                "trader_address": format!("0xflow{}", i), "sender_address": format!("0xflow{}", i),
                "token_amount": 1000, "quote_token": null,
            })).collect();
            Ok(obj(vec![
                ("rows", d(Value::Array(rows))),
                ("anchorTickCount", JsVal::Number(9.0)),
                ("capped", JsVal::Bool(false)),
            ]))
        }
    }
    let args: Rc<RefCell<Vec<(String, Option<f64>)>>> = Rc::new(RefCell::new(Vec::new()));
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.pull_ticks = Some(Box::new(RowsPull(args.clone())));
    deps.act_front_judge = Some(Box::new(|_s: &JsVal| {
        Ok(d(json!({"act": "high", "sbw": "none", "wash": null, "model": "factor@AF3"})))
    }));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true, "settleDelayMs": 0})), deps).unwrap();
    let meta = d(json!({"symbol": "FLOW", "name": "Flow", "platform": "flap", "createdAtMs": 1793318400000i64, "totalSupply": 1e9, "creatorAddress": null}));
    let r = svc.evaluate_act_front(
        &JsVal::str("0xTOK"),
        &meta,
        &JsVal::object(),
        &d(json!({"anchorMs": 1793313562000.0})),
    );
    assert_eq!(prop(&r, "status").js_to_string(), "assessed");
    assert_eq!(prop(&r, "path").js_to_string(), "high_skip");
    assert_eq!(keys(&r), vec!["status", "act", "sbw", "wash", "path", "version", "model"]);
    assert_eq!(args.borrow().len(), 1);
    assert_eq!(args.borrow()[0].0, "0xtok");
    assert_eq!(args.borrow()[0].1, Some(1793313562000.0));

    // cooldown short-circuit via fail_until map
    svc.fail_until.insert("0xtok".to_string(), 5000.0);
    let r = svc.evaluate_act_front(&JsVal::str("0xtok"), &meta, &JsVal::object(), &JsVal::object());
    assert_eq!(prop(&r, "status").js_to_string(), "fail");
    assert_eq!(prop(&r, "reason").js_to_string(), "cooldown");
    assert_eq!(svc.stats.cooldown_skipped, 1);

    // disabled / invalid_token on evaluateActFront
    let mut off = make_svc(json!({}), true);
    assert_eq!(prop(&off.evaluate_act_front(&JsVal::str("0xt"), &JsVal::object(), &JsVal::object(), &JsVal::object()), "status").js_to_string(), "disabled");
    let mut on = make_svc(json!({"enabled": true}), true);
    assert_eq!(prop(&on.evaluate_act_front(&JsVal::str(""), &JsVal::object(), &JsVal::object(), &JsVal::object()), "status").js_to_string(), "invalid_token");
    // factorMode=false -> disabled when config enabled false; Jev v1 path excluded (non-tested)
}

struct TestSink {
    meta: Vec<(JsVal, JsVal)>,
    status: Vec<(JsVal, String, JsVal)>,
    meta_throw: bool,
}
impl EngineHookSink for TestSink {
    fn update_signal_metadata(&mut self, signal_id: &JsVal, meta: JsVal) -> Result<(), String> {
        self.meta.push((signal_id.clone(), meta));
        if self.meta_throw { Err("meta fail".to_string()) } else { Ok(()) }
    }
    fn update_signal_status(&mut self, signal_id: &JsVal, status: &str, info: JsVal) -> Result<(), String> {
        self.status.push((signal_id.clone(), status.to_string(), info));
        Ok(())
    }
}

struct StubAf {
    enabled: bool,
    factor_mode: bool,
    res: Option<JsVal>,
    throw_msg: Option<String>,
    calls: Rc<RefCell<Vec<(String, JsVal, JsVal, JsVal)>>>,
}
impl ActFrontGateService for StubAf {
    fn enabled(&self) -> bool { self.enabled }
    fn factor_mode(&self) -> bool { self.factor_mode }
    fn evaluate_act_front(&mut self, token: &str, meta: &JsVal, ctx: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
        self.calls.borrow_mut().push((token.to_string(), meta.clone(), ctx.clone(), opts.clone()));
        if let Some(m) = &self.throw_msg { Err(m.clone()) } else { Ok(self.res.clone().unwrap_or(JsVal::Null)) }
    }
}

fn run_af_hook(
    enabled_flag: JsVal,
    svc: Option<&mut dyn ActFrontGateService>,
    token: JsVal,
    signal_id: JsVal,
    ctx: JsVal,
    sink: &mut TestSink,
) -> JsVal {
    let mut logger = |_l: &str, _m: &str| {};
    act_front_gate_evaluate(
        "0xt", &token, &JsVal::Null, &signal_id, &ctx, &enabled_flag, svc,
        "exp-1", 15000.0, sink, &mut logger,
    )
}

#[test]
fn service_engine_hooks_exits_and_cheat_burst_for_bp() {
    let calls = Rc::new(RefCell::new(Vec::new()));
    // early exits: flag false / service disabled / service none
    let mut stub = StubAf { enabled: true, factor_mode: false, res: Some(d(json!({"status": "assessed", "path": "mid_full"}))), throw_msg: None, calls: calls.clone() };
    let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
    let r = run_af_hook(JsVal::Bool(false), Some(&mut stub), d(json!({"symbol": "T"})), JsVal::str("sig1"), JsVal::object(), &mut sink);
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(prop(&r, "skipCheat"), JsVal::Bool(false));
    assert!(matches!(prop(&r, "info"), JsVal::Null));
    assert!(calls.borrow().is_empty() && sink.meta.is_empty());
    let r = run_af_hook(JsVal::Bool(true), None, d(json!({"symbol": "T"})), JsVal::str("sig1"), JsVal::object(), &mut sink);
    assert!(matches!(prop(&r, "info"), JsVal::Null));
    let mut disabled = StubAf { enabled: false, factor_mode: false, res: None, throw_msg: None, calls: calls.clone() };
    let r = run_af_hook(JsVal::Bool(true), Some(&mut disabled), d(json!({"symbol": "T"})), JsVal::str("sig1"), JsVal::object(), &mut sink);
    assert!(matches!(prop(&r, "info"), JsVal::Null));

    // policy pass with signal -> metadata policy_pass
    let mut stub = StubAf { enabled: true, factor_mode: false, res: Some(d(json!({"status": "assessed", "path": "mid_full"}))), throw_msg: None, calls: calls.clone() };
    let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
    let ctx = d(json!({"pointTypePolicy": {"actFront": "pass"}}));
    let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol": "T"})), JsVal::str("sig1"), ctx.clone(), &mut sink);
    assert_eq!(prop(&prop(&r, "info"), "status").js_to_string(), "policy_pass");
    assert_eq!(prop(&prop(&r, "info"), "policy").js_to_string(), "actFront:pass");
    assert_eq!(sink.meta.len(), 1);
    assert_eq!(sink.meta[0].0.js_to_string(), "sig1");
    assert_eq!(prop(&prop(&sink.meta[0].1, "actFrontGate"), "status").js_to_string(), "policy_pass");
    assert!(calls.borrow().is_empty());
    // policy pass no signal -> no metadata
    let mut sink2 = TestSink { meta: vec![], status: vec![], meta_throw: false };
    let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol": "T"})), JsVal::Null, ctx, &mut sink2);
    assert_eq!(prop(&prop(&r, "info"), "status").js_to_string(), "policy_pass");
    assert!(sink2.meta.is_empty());

    // reject_low: meta + status + pass=false
    let res = d(json!({"status": "assessed", "act": "low", "sbw": "none", "wash": null, "path": "reject_low", "version": "AF3", "model": "factor@AF3", "arm": "near_dead", "trace": {}}));
    let mut stub = StubAf { enabled: true, factor_mode: false, res: Some(res.clone()), throw_msg: None, calls: calls.clone() };
    let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
    let token = d(json!({"symbol": "T", "platform": "flap", "createdAt": 1700000000, "creatorAddress": "0xc"}));
    let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), token, JsVal::str("sig1"), JsVal::object(), &mut sink);
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason").js_to_string(), "活跃度前置门拒买（act_front_low）");
    assert_eq!(keys(&prop(&r, "info")), vec!["status", "act", "sbw", "wash", "path", "version", "model", "arm", "trace"]);
    assert_eq!(sink.meta.len(), 1);
    assert_eq!(sink.status.len(), 1);
    assert_eq!(sink.status[0].1, "failed");
    assert_eq!(prop(&sink.status[0].2, "message").js_to_string(), "活跃度前置门拒买: reject_low（act=low）");
    assert_eq!(prop(&sink.status[0].2, "reason").js_to_string(), "act_front_low");
    // ctx call args: meta/context/opts construction
    let calls_b = calls.borrow();
    let (tok, meta, context, opts) = &calls_b[0];
    assert_eq!(tok, "0xt");
    assert_eq!(keys(meta), vec!["address", "symbol", "name", "platform", "createdAtMs", "creatorAddress", "totalSupply"]);
    assert!(matches!(prop(meta, "address"), JsVal::Undefined));
    assert_eq!(prop(meta, "symbol").js_to_string(), "T");
    assert_eq!(prop(meta, "platform").js_to_string(), "flap");
    assert_eq!(prop(meta, "createdAtMs").js_to_number(), 1700000000000.0);
    assert_eq!(prop(meta, "totalSupply"), JsVal::Null);
    assert_eq!(prop(context, "experimentId").js_to_string(), "exp-1");
    assert_eq!(prop(context, "signalId").js_to_string(), "sig1");
    assert_eq!(prop(opts, "awaitMs").js_to_number(), 15000.0);
    assert!(matches!(prop(opts, "anchorMs"), JsVal::Undefined));
    drop(calls_b);

    // factor_mode true omits awaitMs, passes anchorMs through
    let calls2: Rc<RefCell<Vec<(String, JsVal, JsVal, JsVal)>>> = Rc::new(RefCell::new(Vec::new()));
    let res_assessed = d(json!({"status": "assessed", "act": "mid", "sbw": "none", "path": "mid_full"}));
    let mut stub = StubAf { enabled: true, factor_mode: true, res: Some(res_assessed), throw_msg: None, calls: calls2.clone() };
    let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
    let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol": "T"})), JsVal::Null, d(json!({"anchorMs": 1760000000000.5})), &mut sink);
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(prop(&r, "skipCheat"), JsVal::Bool(false));
    assert!(sink.meta.is_empty());
    let calls2_b = calls2.borrow();
    let opts2 = &calls2_b[0].3;
    assert!(matches!(prop(opts2, "awaitMs"), JsVal::Undefined));
    assert_eq!(prop(opts2, "anchorMs").js_to_number(), 1760000000000.5);
    drop(calls2_b);

    // skip paths + non-assessed + catch error
    for path in ["burst_exempt", "restart_exempt", "high_skip"] {
        let mut stub = StubAf { enabled: true, factor_mode: false, res: Some(d(json!({"status": "assessed", "act": "low", "sbw": "burst", "path": path}))), throw_msg: None, calls: calls.clone() };
        let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
        let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol":"T"})), JsVal::str("sig"), JsVal::object(), &mut sink);
        assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
        assert_eq!(prop(&r, "skipCheat"), JsVal::Bool(true));
        assert_eq!(prop(&prop(&r, "info"), "path").js_to_string(), path);
    }
    for (res, status) in [
        (json!({"status": "insufficient_ticks", "anchorTickCount": 2}), "insufficient_ticks"),
        (json!({"status": "fail", "reason": "cooldown"}), "fail"),
        (json!({"status": "disabled"}), "disabled"),
        (json!({"status": "timeout_fail_open"}), "timeout_fail_open"),
    ] {
        let mut stub = StubAf { enabled: true, factor_mode: false, res: Some(d(res)), throw_msg: None, calls: calls.clone() };
        let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
        let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol":"T"})), JsVal::str("sig"), JsVal::object(), &mut sink);
        assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
        assert_eq!(prop(&r, "skipCheat"), JsVal::Bool(false));
        assert_eq!(prop(&prop(&r, "info"), "status").js_to_string(), status);
        assert_eq!(sink.meta.len(), 1);
    }
    let mut stub = StubAf { enabled: true, factor_mode: false, res: None, throw_msg: Some("boom af".to_string()), calls: calls.clone() };
    let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
    let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol":"T"})), JsVal::str("sig"), JsVal::object(), &mut sink);
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(prop(&prop(&r, "info"), "status").js_to_string(), "error");
    assert_eq!(prop(&prop(&r, "info"), "reason").js_to_string(), "boom af");
    assert!(sink.meta.is_empty());
    // metadata update throw still continues
    let mut stub = StubAf { enabled: true, factor_mode: false, res: Some(d(json!({"status": "assessed", "act": "mid", "sbw": "none", "path": "mid_full"}))), throw_msg: None, calls: calls.clone() };
    let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: true };
    let r = run_af_hook(JsVal::Bool(true), Some(&mut stub), d(json!({"symbol":"T"})), JsVal::str("sig"), JsVal::object(), &mut sink);
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(sink.meta.len(), 1);

    // Cheat factor hook
    struct StubCheat(Option<JsVal>, Option<String>);
    impl CheatFactorGateService for StubCheat {
        fn gate_buy_point(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, _o: &JsVal) -> Result<JsVal, String> {
            if let Some(m) = &self.1 { Err(m.clone()) } else { Ok(self.0.clone().unwrap_or(JsVal::Null)) }
        }
    }
    let run_cheat = |res: Option<JsVal>, throw: Option<String>, signal: JsVal| -> (JsVal, TestSink) {
        let mut svc = StubCheat(res, throw);
        let mut sink = TestSink { meta: vec![], status: vec![], meta_throw: false };
        let mut logger = |_l: &str, _m: &str| {};
        let r = cheat_gate_factor_evaluate("0xt", &d(json!({"symbol": "T"})), &signal, &mut svc, "exp-1", &mut sink, &mut logger);
        (r, sink)
    };
    let (r, sink) = run_cheat(
        Some(d(json!({"status": "analyzed", "grade": "healthy", "reasons": [], "levels": {"a": 1}, "buckets": {"b": 2}, "anchors": {"c": 3}, "model": "factor@CF1"}))),
        None,
        JsVal::str("s1"),
    );
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    let info = prop(&r, "info");
    assert_eq!(keys(&info), vec!["status", "grade", "cached", "reasons", "unhealthyGrades", "levels", "buckets", "anchors", "strongbackerLike", "exempt", "unblocked", "model"]);
    assert_eq!(prop(&info, "model").js_to_string(), "factor@CF1");
    assert!(sink.meta.is_empty());
    let (r, sink) = run_cheat(
        Some(d(json!({"status": "analyzed", "grade": "unhealthy", "reasons": [{"level":"unhealthy","code":"E_low_activity"}], "levels": {}, "buckets": {"activityLevel": "low"}, "anchors": {}, "model": "factor@CF1"}))),
        None,
        JsVal::str("s2"),
    );
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason").js_to_string(), "作弊门拒买（unhealthy [E_low_activity]）");
    assert_eq!(sink.meta.len(), 1);
    assert_eq!(prop(&prop(&sink.meta[0].1, "cheatCheck"), "grade").js_to_string(), "unhealthy");
    assert_eq!(prop(&sink.status[0].2, "message").js_to_string(), "作弊门拒买: unhealthy [E_low_activity]");
    assert_eq!(prop(&sink.status[0].2, "reason").js_to_string(), "cheat_gate_unhealthy");
    let (r, sink) = run_cheat(
        Some(d(json!({"status": "analyzed", "grade": "cheat", "reasons": [{"level":"cheat","code":"A_strong:wash_pair"}], "levels": {}, "buckets": {}, "anchors": {}, "model": "factor@CF1"}))),
        None,
        JsVal::Null,
    );
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason").js_to_string(), "作弊门拒买（cheat [A_strong:wash_pair]）");
    assert!(sink.meta.is_empty() && sink.status.is_empty());
    let (r, _) = run_cheat(Some(d(json!({"status": "fail", "reason": "factor_error"}))), None, JsVal::str("s3"));
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(prop(&prop(&r, "info"), "reason").js_to_string(), "factor_error");
    let (r, _) = run_cheat(None, None, JsVal::str("s4"));
    assert_eq!(prop(&prop(&r, "info"), "status").js_to_string(), "unknown");
    let (r, _) = run_cheat(None, Some("boom cheat".to_string()), JsVal::str("s5"));
    assert_eq!(prop(&prop(&r, "info"), "status").js_to_string(), "error");
    assert_eq!(prop(&prop(&r, "info"), "reason").js_to_string(), "boom cheat");

    // _cheatBurstForBp
    assert!(matches!(cheat_burst_for_bp(&JsVal::Null), JsVal::Null));
    assert!(matches!(cheat_burst_for_bp(&d(json!({"levels": {"stallBurstWave": 0}, "anchors": {}}))), JsVal::Null));
    assert!(matches!(cheat_burst_for_bp(&d(json!({"levels": null, "anchors": {}}))), JsVal::Null));
    let info = d(json!({
        "levels": {"stallBurstWave": 1},
        "anchors": {
            "burstMaxGapSec": 65, "burstWaveBuyBnb": 1.02, "burstWaveWallets": 5,
            "burstExitVsLaunchPct": 15.6, "burstWaveWalletNetBnb": -0.3
        }
    }));
    let b = cheat_burst_for_bp(&info);
    assert_eq!(keys(&b), vec![
        "source", "sbw", "maxGapSec", "waveBuyBnb", "waveWallets", "exitVsLaunchPct",
        "lastGapSec", "exitWaveBuyBnb", "exitWaveWallets", "secSinceWaveEnd",
        "waveWalletNetBnb", "waveSellBackPct", "waveWalletAvgBnb", "waveWalletMedianBnb"
    ]);
    assert_eq!(prop(&b, "source").js_to_string(), "cheat");
    assert_eq!(prop(&b, "sbw").js_to_number(), 1.0);
    assert_eq!(prop(&b, "maxGapSec").js_to_number(), 65.0);
    assert_eq!(prop(&b, "waveWalletNetBnb").js_to_number(), -0.3);
    // service 57 anchors: 7 additive keys null, waveWalletNetBnb preserved
    let answers = answers_default();
    let anchors90 = d(json!({
        "burstMaxGapSec": 65, "burstWaveBuyBnb": 1.02, "burstWaveWallets": 5,
        "burstExitVsLaunchPct": 15.6, "burstWaveWalletNetBnb": -0.3,
        "burstLastGapSec": 127, "burstExitWaveBuyBnb": 1, "burstExitWaveWallets": 3,
        "burstSecSinceWaveEnd": 6, "burstWaveSellBackPct": 6.1,
        "burstWaveWalletAvgBnb": 0.33, "burstWaveWalletMedianBnb": 0.4,
    }));
    let obs = build_observation(&answers, &anchors90).unwrap();
    let lv = levels_from_observation(&obs, &JsVal::object());
    let cheat_info = obj(vec![
        ("levels", d(json!({"stallBurstWave": 1}))),
        ("anchors", prop(&lv, "anchors")),
    ]);
    let b2 = cheat_burst_for_bp(&cheat_info);
    for k in [
        "lastGapSec", "exitWaveBuyBnb", "exitWaveWallets", "secSinceWaveEnd",
        "waveSellBackPct", "waveWalletAvgBnb", "waveWalletMedianBnb",
    ] {
        assert!(matches!(prop(&b2, k), JsVal::Null), "expected null for {}", k);
    }
    assert_eq!(prop(&b2, "waveWalletNetBnb").js_to_number(), -0.3);
    assert_eq!(prop(&b2, "maxGapSec").js_to_number(), 65.0);
}

#[test]
fn service_pull_helpers_watermark_shadow_digest_and_normalize_meta() {
    assert!(matches!(watermark_of(&JsVal::array(vec![])), JsVal::Null));
    assert!(matches!(watermark_of(&d(json!([{"log_index": 1}]))), JsVal::Null));
    assert!(matches!(watermark_of(&d(json!([{"block_number": null, "log_index": 1}]))), JsVal::Null));
    let wm = watermark_of(&d(json!([{"block_number": 5, "log_index": 3}, {"block_number": 9, "log_index": 0}])));
    assert_eq!(prop(&wm, "block").js_to_number(), 9.0);
    assert_eq!(prop(&wm, "log").js_to_number(), 0.0);
    assert_eq!(prop(&wm, "key").js_to_string(), "9:0");
    let wm2 = watermark_of(&d(json!([{"block_number": 7}])));
    assert!(matches!(prop(&wm2, "log"), JsVal::Null));
    assert_eq!(prop(&wm2, "key").js_to_string(), "7:0");

    assert_eq!(latest_quote_token(&d(json!([{"quote_token": "0xq1"}, {"quote_token": null}, {"quote_token": ""}, {"quote_token": "0xq2"}]))).js_to_string(), "0xq2");
    assert!(matches!(latest_quote_token(&d(json!([{"quote_token": null}, {}]))), JsVal::Null));

    // shadow digest: null/undefined outlier == false; string 'false' == false; '1' vs true; 0 vs false mismatch
    let row_a = d(json!({"block_number": 1, "log_index": 0, "trader_address": "0xa", "sender_address": null, "bnb_amount": 0.1, "trade_type": "buy", "price_bnb": 1e-9, "price_outlier": null}));
    let row_b = d(json!({"block_number": 1, "log_index": 0, "trader_address": "0xa", "sender_address": null, "bnb_amount": 0.1, "trade_type": "buy", "price_bnb": 1e-9, "price_outlier": false}));
    assert_eq!(shadow_digest(&JsVal::array(vec![row_a])), shadow_digest(&JsVal::array(vec![row_b.clone()])));
    let row_sf = d(json!({"block_number": 1, "log_index": 0, "trader_address": "0xa", "sender_address": null, "bnb_amount": 0.1, "trade_type": "buy", "price_bnb": 1e-9, "price_outlier": "false"}));
    assert_eq!(shadow_digest(&JsVal::array(vec![row_sf])), shadow_digest(&JsVal::array(vec![row_b.clone()])));
    let row_s1 = d(json!({"block_number": 1, "log_index": 0, "trader_address": "0xa", "sender_address": null, "bnb_amount": 0.1, "trade_type": "buy", "price_bnb": 1e-9, "price_outlier": "1"}));
    let row_t = d(json!({"block_number": 1, "log_index": 0, "trader_address": "0xa", "sender_address": null, "bnb_amount": 0.1, "trade_type": "buy", "price_bnb": 1e-9, "price_outlier": true}));
    assert_ne!(shadow_digest(&JsVal::array(vec![row_s1])), shadow_digest(&JsVal::array(vec![row_t])));
    let row_z = d(json!({"block_number": 1, "log_index": 0, "trader_address": "0xa", "sender_address": null, "bnb_amount": 0.1, "trade_type": "buy", "price_bnb": 1e-9, "price_outlier": 0}));
    assert_ne!(shadow_digest(&JsVal::array(vec![row_z])), shadow_digest(&JsVal::array(vec![row_b.clone()])));
    // alignment filters rows after watermark (block > wm.block or same block log > wm.log)
    let wm = obj(vec![("block", JsVal::Number(2.0)), ("log", JsVal::Number(1.0))]);
    let rows = d(json!([
        {"block_number": 2, "log_index": 0}, {"block_number": 2, "log_index": 1},
        {"block_number": 2, "log_index": 2}, {"block_number": 3, "log_index": 0}
    ]));
    let aligned = shadow_align(&rows, &wm);
    match aligned {
        JsVal::Array(a) => assert_eq!(a.len(), 2),
        _ => panic!(),
    }

    // normalizeMeta branches
    let norm = |token: &str, tm: Value, pull: Value, cm: Value| {
        normalize_meta(token, &d(tm), &d(pull), &d(cm))
    };
    let r = norm("0xtok", json!({"symbol": "SYM", "name": "Name", "platform": "flap", "createdAtMs": 1793318400000i64, "createdAt": "ignored", "totalSupply": 1000000000, "creatorAddress": "0xeng"}), json!({"quoteToken": "0xq"}), json!({"creator": "0xcrt", "txHash": "0xtx"})).unwrap();
    assert_eq!(keys(&r), vec!["address", "symbol", "name", "platform", "quoteToken", "createdAt", "totalSupply", "creatorAddress", "createTxHash"]);
    assert_eq!(prop(&r, "address").js_to_string(), "0xtok");
    assert_eq!(prop(&r, "createdAt").js_to_string(), "2026-10-30T00:00:00.000Z");
    assert_eq!(prop(&r, "creatorAddress").js_to_string(), "0xeng");
    assert_eq!(prop(&r, "createTxHash").js_to_string(), "0xtx");
    let r = norm("0xtok", json!({"symbol": "", "name": null, "platform": "", "createdAtMs": 0, "createdAt": "2026-10-30T00:00:00Z", "totalSupply": 0}), json!({"quoteToken": null}), json!({"creator": "0xcrt", "txHash": null})).unwrap();
    assert!(matches!(prop(&r, "symbol"), JsVal::Null));
    assert!(matches!(prop(&r, "name"), JsVal::Null));
    assert!(matches!(prop(&r, "platform"), JsVal::Null));
    assert!(matches!(prop(&r, "quoteToken"), JsVal::Null));
    assert_eq!(prop(&r, "createdAt").js_to_string(), "2026-10-30T00:00:00Z");
    assert_eq!(prop(&r, "totalSupply").js_to_number(), 0.0);
    assert_eq!(prop(&r, "creatorAddress").js_to_string(), "0xcrt");
    assert!(matches!(prop(&r, "createTxHash"), JsVal::Null));
    let r = norm("0xtok", json!({}), json!({}), json!({"creator": "0xcrt", "txHash": "0xT"})).unwrap();
    assert_eq!(prop(&r, "creatorAddress").js_to_string(), "0xcrt");
    assert_eq!(prop(&r, "createTxHash").js_to_string(), "0xT");
    let r = norm("0xtok", json!({"platform": "fourmeme", "createdAtMs": 1793318400000i64}), json!({"quoteToken": "0xq"}), json!(null)).unwrap();
    assert_eq!(prop(&r, "creatorAddress"), JsVal::Null);
    let e = norm("0xtok", json!({"createdAtMs": {"$jsNumber": "Infinity"}}), json!({}), json!(null)).unwrap_err();
    assert_eq!(e.name, "RangeError");
    assert_eq!(e.message, "Invalid time value");
    let e = norm("0xtok", json!({"createdAtMs": "not-a-date"}), json!({}), json!(null)).unwrap_err();
    assert_eq!(e.name, "RangeError");
    let r = norm("0xtok", json!({"createdAtMs": {"$jsNumber": "NaN"}, "createdAt": "2026-10-30T00:00:00Z"}), json!({}), json!(null)).unwrap();
    assert_eq!(prop(&r, "createdAt").js_to_string(), "2026-10-30T00:00:00Z");
}

struct MiniDb {
    rows: Vec<JsVal>,
    events: Vec<JsVal>,
    error_events: Option<String>,
    insert_error: Option<String>,
    fail_tail: Option<String>,
    inserts: Vec<JsVal>,
    tail_anchors: Vec<Option<String>>,
    queries: Vec<String>,
    row_sink: Option<Rc<RefCell<Vec<JsVal>>>>,
}
impl CheatDb for MiniDb {
    fn pull_ticks_tail(&mut self, _token: &str, anchor_iso: Option<&str>, _limit: f64) -> Result<Vec<JsVal>, String> {
        self.tail_anchors.push(anchor_iso.map(|s| s.to_string()));
        self.queries.push(format!("tail:{:?}", anchor_iso));
        if let Some(e) = &self.fail_tail { return Err(e.clone()); }
        Ok(self.rows.clone())
    }
    fn pull_ticks_head(&mut self, _token: &str, _anchor_iso: Option<&str>, _limit: f64) -> Result<Vec<JsVal>, String> {
        self.queries.push("head".to_string());
        Ok(self.rows.clone())
    }
    fn load_create_event_rows(&mut self, _token: &str) -> Result<Vec<JsVal>, String> {
        self.queries.push("events".to_string());
        if let Some(e) = &self.error_events { return Err(e.clone()); }
        Ok(self.events.clone())
    }
    fn insert_cheat_detection(&mut self, row: JsVal) -> Result<(), String> {
        self.queries.push("insert".to_string());
        if let Some(sink) = &self.row_sink { sink.borrow_mut().push(row.clone()); }
        if let Some(e) = &self.insert_error { return Err(e.clone()); }
        self.inserts.push(row);
        Ok(())
    }
}
struct SharedMinDb(Rc<RefCell<MiniDb>>);
impl CheatDb for SharedMinDb {
    fn pull_ticks_tail(&mut self, t: &str, a: Option<&str>, l: f64) -> Result<Vec<JsVal>, String> { self.0.borrow_mut().pull_ticks_tail(t, a, l) }
    fn pull_ticks_head(&mut self, t: &str, a: Option<&str>, l: f64) -> Result<Vec<JsVal>, String> { self.0.borrow_mut().pull_ticks_head(t, a, l) }
    fn load_create_event_rows(&mut self, t: &str) -> Result<Vec<JsVal>, String> { self.0.borrow_mut().load_create_event_rows(t) }
    fn insert_cheat_detection(&mut self, row: JsVal) -> Result<(), String> { self.0.borrow_mut().insert_cheat_detection(row) }
}
struct SharedMarker(Rc<RefCell<Vec<String>>>);
impl SleepSink for SharedMarker {
    fn sleep_ms(&mut self, ms: f64) { self.0.borrow_mut().push(format!("sleep:{}", ms)); }
}
impl PullTicksSource for SharedMarker {
    fn pull_ticks(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        self.0.borrow_mut().push(format!("pull:{}:{:?}", token, anchor_ms));
        Ok(JsVal::object_pairs([("rows", JsVal::array(vec![]))]))
    }
}

#[test]
fn service_pull_mem_miss_anchor_passthrough_load_create_meta_and_write_row() {
    // Mem miss waits settleFlushMs and forwards anchorMs to DB (tail lte anchor iso)
    let marker = Rc::new(RefCell::new(Vec::new()));
    let db = Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![d(json!({"payload": {"creator": "0xcr", "tx_hash": "0xTxS"}}))],
        error_events: None, insert_error: None, fail_tail: None, inserts: vec![],
        tail_anchors: vec![], queries: vec![], row_sink: None,
    }));
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.pull_ticks = Some(Box::new(SharedMarker(marker.clone())));
    deps.sleep = Some(Box::new(SharedMarker(marker.clone())));
    deps.db = Some(Box::new(SharedMinDb(db.clone())));
    let svc = CheatCheckService::new(&d(json!({"enabled": true, "settleDelayMs": 0, "settleFlushMs": 600})), deps).unwrap();
    let mut svc = svc;
    let pull = svc.pull_ticks("0xtok", Some(1793318362000.0)).unwrap();
    assert_eq!(prop(&pull, "anchorTickCount").js_to_number(), 0.0);
    let seq = marker.borrow().clone();
    assert_eq!(seq[0], "pull:0xtok:Some(1793318362000.0)");
    assert_eq!(seq[1], "sleep:600");
    let anchors = db.borrow().tail_anchors.clone();
    assert_eq!(anchors.len(), 1);
    assert_eq!(anchors[0].as_deref(), Some("2026-10-29T23:59:22.000Z"));
    // loadCreateMeta caches and maps tx_hash snake fallback
    let cm = svc.load_create_meta("0xtok");
    assert_eq!(prop(&cm, "creator").js_to_string(), "0xcr");
    assert_eq!(prop(&cm, "txHash").js_to_string(), "0xTxS");
    let qlen_before = db.borrow().queries.len();
    let cm2 = svc.load_create_meta("0xtok");
    assert_eq!(prop(&cm2, "txHash").js_to_string(), "0xTxS");
    assert_eq!(db.borrow().queries.len(), qlen_before, "cache hit must not query");
    assert_eq!(svc.create_meta_cache.as_ref().unwrap().len(), 1);
    // loadCreateMeta error fail-open caches {}
    let db_err = Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![], error_events: Some("events down".to_string()),
        insert_error: None, fail_tail: None, inserts: vec![], tail_anchors: vec![], queries: vec![], row_sink: None,
    }));
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.db = Some(Box::new(SharedMinDb(db_err.clone())));
    let mut svc2 = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let out = svc2.load_create_meta("0xtok");
    assert!(matches!(out, JsVal::Object(ref es) if es.is_empty()));
    assert_eq!(svc2.create_meta_cache.as_ref().unwrap().len(), 1);
    let out2 = svc2.load_create_meta("0xtok");
    assert!(matches!(out2, JsVal::Object(ref es) if es.is_empty()));

    // writeRow: persist=false skips; first/second prompt; insert error loud warn; CF1 version
    let rows_sink = Rc::new(RefCell::new(Vec::new()));
    let dbw = Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![], error_events: None, insert_error: None, fail_tail: None,
        inserts: vec![], tail_anchors: vec![], queries: vec![], row_sink: Some(rows_sink.clone()),
    }));
    let logs: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let logs2 = logs.clone();
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.db = Some(Box::new(SharedMinDb(dbw.clone())));
    deps.logger = Some(Box::new(move |l, m| logs2.borrow_mut().push((l.to_string(), m.to_string()))));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let pull = obj(vec![
        ("rows", d(json!([{"trade_type":"buy","bnb_amount":0.1},{"trade_type":"sell","bnb_amount":0.2}]))),
        ("anchorTickCount", JsVal::Number(2.0)),
        ("capped", JsVal::Bool(false)),
        ("watermark", obj(vec![("block", JsVal::Number(9.0)), ("log", JsVal::Number(0.0)), ("key", JsVal::str("9:0"))])),
        ("quoteToken", JsVal::Null),
    ]);
    let meta = d(json!({"platform": "flap"}));
    let mapped = d(json!({"phenomena": {"equal_amount_split": "none"}, "grade": "healthy", "anchorSellCount": 1}));
    let raw = d(json!({"answers": {"a": 1}, "model": "m1", "usage": null, "state": "STATE"}));
    let ctx = d(json!({"experimentId": "exp-1"}));
    let derived = d(json!({"ticksPerMin": 1.5, "activityLevel": "mid", "activityCv": 0.5, "activityUneven": false}));
    svc.write_row("0xzt", &meta, &pull, &mapped, &raw, &ctx, &derived);
    svc.write_row("0xzt", &meta, &pull, &mapped, &raw, &ctx, &derived);
    assert_eq!(svc.stats.rows_written, 2);
    assert_eq!(svc.prompt_written.len(), 1);
    let inserted = rows_sink.borrow();
    assert_eq!(inserted.len(), 2);
    let row0 = &inserted[0];
    assert_eq!(prop(row0, "token_address").js_to_string(), "0xzt");
    assert_eq!(prop(row0, "platform").js_to_string(), "flap");
    assert_eq!(prop(row0, "question_version").js_to_string(), "CF1");
    assert_eq!(prop(row0, "verdict").js_to_string(), "observed");
    assert_eq!(prop(row0, "jev_prompt").js_to_string(), "STATE");
    assert_eq!(prop(row0, "source_experiment_id").js_to_string(), "exp-1");
    let dg0 = prop(row0, "snapshot_digest");
    assert_eq!(prop(&dg0, "buyBnb").js_to_number(), 0.1);
    assert_eq!(prop(&dg0, "sellBnb").js_to_number(), 0.2);
    assert_eq!(keys(&prop(&dg0, "activity")).len(), 29);
    assert_eq!(prop(&prop(&dg0, "activity"), "level").js_to_string(), "mid");
    assert_eq!(prop(&dg0, "abnormalBehavior"), JsVal::Null);
    assert_eq!(prop(&dg0, "strongbackerLike").js_to_number(), 0.0);
    let row1 = &inserted[1];
    assert!(matches!(prop(row1, "jev_prompt"), JsVal::Null));
    assert_eq!(prop(&prop(row1, "snapshot_digest"), "tickCount").js_to_number(), 2.0);
    drop(inserted);

    // persist:false -> skipped
    let dbw2 = Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![], error_events: None, insert_error: None, fail_tail: None,
        inserts: vec![], tail_anchors: vec![], queries: vec![], row_sink: None,
    }));
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.db = Some(Box::new(SharedMinDb(dbw2.clone())));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true, "persist": false})), deps).unwrap();
    svc.write_row("0xzt", &meta, &pull, &mapped, &raw, &ctx, &derived);
    assert_eq!(svc.stats.persist_skipped, 1);
    assert_eq!(svc.stats.rows_written, 0);
    assert!(dbw2.borrow().inserts.is_empty());

    // insert error -> writeFailed + exact loud warn
    let dbw3 = Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![], error_events: None, insert_error: Some("insert rejected".to_string()),
        fail_tail: None, inserts: vec![], tail_anchors: vec![], queries: vec![], row_sink: None,
    }));
    let logs: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let logs2 = logs.clone();
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.db = Some(Box::new(SharedMinDb(dbw3.clone())));
    deps.logger = Some(Box::new(move |l, m| logs2.borrow_mut().push((l.to_string(), m.to_string()))));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    svc.write_row("0xzt", &meta, &pull, &mapped, &raw, &ctx, &derived);
    assert_eq!(svc.stats.write_failed, 1);
    assert_eq!(svc.stats.rows_written, 0);
    assert_eq!(svc.prompt_written.len(), 0);
    assert!(logs.borrow().iter().any(|(l, m)| l == "error" && m == " CheatCheck 落库失败（行丢，loud 留痕） | 0xzt insert rejected"));
    // factorMode=false version comes from llmVersion
    let mut deps = base_deps();
    deps.llm_version = Some("D3.77".to_string());
    let svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    assert_eq!(svc.version_js().js_to_string(), "D3.77");
}

#[test]
fn service_fa_projection_59_keys_holes_and_price_anchor() {
    // default cg null: 59 keys, 56 null + 3 zero (unhealthyGrades/blocked/strongbackerLike)
    let map = build_cheat_factor_map(&JsVal::Null, &JsVal::Null, JsVal::Null);
    assert_eq!(keys(&map).len(), 59);
    for k in CHEAT_FACTOR_KEYS.iter() {
        assert!(keys(&map).iter().any(|x| x == k), "missing key {}", k);
    }
    let zero_keys = ["cheatUnhealthyGrades", "cheatBlocked", "cheatStrongbackerLike"];
    let mut null_count = 0;
    for k in CHEAT_FACTOR_KEYS.iter() {
        let v = prop(&map, k);
        if zero_keys.contains(k) {
            assert_eq!(v.js_to_number(), 0.0, "{}", k);
        } else {
            assert!(matches!(v, JsVal::Null), "expected null {}", k);
            null_count += 1;
        }
    }
    assert_eq!(null_count, 56);

    // curated cg projection
    let cg = d(json!({
        "grade": "unhealthy", "unhealthyGrades": 2, "blocked": false,
        "levels": {
            "equalAmountSplit": 2, "coordinatedSellBack": null, "creatorFrontRun": 1,
            "sellDispersion": 0, "stallBurstWave": 1, "amountTiering": null,
            "sameBlockBuyWave": 3, "insiderSupplySell": null, "slowGrindPump": 2,
            "washPair": 3, "activityLevel": 0, "bundledDominance": 2,
            "holdingsBalance": 3, "abnormalBehavior": 2, "burstSpikeConcentration": 3,
            "strongBackerPressure": 3
        },
        "anchors": {
            "sameBlockHoldPct": 66.1, "equalBandHoldPct": 57.2, "washPairCount": 10,
            "washPairSellPct": 95.1, "washPairBuyPct": 27.3, "top1HoldSupplyPct": 25.6,
            "top1HoldCircPct": 53.4, "top2HoldSupplyPct": 9.4, "top1Top2HoldSupplyPct": 35,
            "top1Top2FirstBuyGapSec": 1, "posHolderCount": 23, "top1Top2HoldCircPct": 76.1,
            "top3HoldCircPct": 78.5, "clusterHoldSupplyPct": 14.5, "t1PlusClusterSupplyPct": 40.1,
            "burstMaxGapSec": 65, "burstWaveBuyBnb": 1.02, "burstWaveWallets": 5,
            "noBuySellPct": 63.3, "maxBlockBuyCount": 8, "maxBlockBuyPct": 58.8,
            "maxBlockPreGapSec": 412, "sameAmountWalletPct": 66.7,
            "creatorPeakHoldSupplyPct": 35.2, "spikeBuyPctInBurst": 99.3,
            "spikeHoldPctAll": 96.7, "anchorBuySellRatio": 4.74, "routerEntryBuyPct": 42.9
        },
        "strongbackerLike": 1,
        "codeLevels": {"washPair": {"level": 3, "bucket": "strong"}, "insiderSupplySell": {"level": 2, "bucket": "moderate"}}
    }));
    let vs = (5e-9 / FOURMEME_LAUNCH_PRICE_BNB - 1.0) * 100.0;
    let map = build_cheat_factor_map(&cg, &JsVal::Number(vs), JsVal::Null);
    assert_eq!(prop(&map, "cheatGrade").js_to_number(), 1.0);
    assert_eq!(prop(&map, "cheatUnhealthyGrades").js_to_number(), 2.0);
    assert_eq!(prop(&map, "cheatBlocked").js_to_number(), 0.0);
    assert_eq!(prop(&map, "cheatWashPairCodeLevel").js_to_number(), 3.0);
    assert_eq!(prop(&map, "cheatInsiderSupplyCodeLevel").js_to_number(), 2.0);
    assert_eq!(prop(&map, "cheatCreatorFrontRun").js_to_number(), 1.0);
    assert_eq!(prop(&map, "cheatHoldingsBalance").js_to_number(), 3.0);
    assert_eq!(prop(&map, "cheatAbnormalBehaviorRatio").js_to_number(), 2.0);
    assert_eq!(prop(&map, "cheatRouterEntryBuyPct").js_to_number(), 42.9);
    assert_eq!(prop(&map, "cheatStrongbackerLike").js_to_number(), 1.0);
    assert_eq!(prop(&map, "preCheatResult").js_to_string(), "unhealthy");
    assert_eq!(prop(&map, "bpHolderConcentration").js_to_number(), 3.0);
    assert!(matches!(prop(&map, "cheatTop1Top2HoldCircPct"), JsVal::Undefined));

    // 57-anchor service projection drops routerEntryBuyPct/posHolderCount -> bp holder null
    let anchors57 = d(json!({
        "top1HoldCircPct": 53.4, "washPairCount": 4, "burstMaxGapSec": 65, "noBuySellPct": 5.8
    }));
    let cg57 = obj(vec![
        ("grade", JsVal::str("healthy")),
        ("unhealthyGrades", JsVal::Number(0.0)),
        ("blocked", JsVal::Bool(false)),
        ("levels", d(json!({}))),
        ("buckets", d(json!({}))),
        ("anchors", anchors57),
        ("strongbackerLike", JsVal::Number(0.0)),
    ]);
    let map57 = build_cheat_factor_map(&cg57, &JsVal::Null, JsVal::Null);
    assert_eq!(prop(&map57, "cheatGrade").js_to_number(), 0.0);
    assert!(matches!(prop(&map57, "bpHolderConcentration"), JsVal::Null));
    assert!(matches!(prop(&map57, "cheatRouterEntryBuyPct"), JsVal::Null));
    assert_eq!(prop(&map57, "cheatWashPairCount").js_to_number(), 4.0);
    assert_eq!(prop(&map57, "preCheatResult").js_to_string(), "healthy");
    assert_eq!(prop(&map57, "priceBackToAlmostLaunch"), JsVal::Null);

    // price anchor: mark at 60 -> 0; dip to 8 -> 1; min 10 boundary -> 1; 10.01 -> 0; null current skips update
    let mut state = CheatFaState::new();
    state.clear_cheat_gate_price_anchor("t");
    let m0 = state.project("t", &JsVal::Number(60.0));
    assert!(matches!(prop(&m0, "priceBackToAlmostLaunch"), JsVal::Null));
    state.mark_cheat_gate_evaluated("t", JsVal::Number(60.0));
    let m1 = state.project("t", &JsVal::Number(60.0));
    assert_eq!(prop(&m1, "priceBackToAlmostLaunch").js_to_number(), 0.0);
    let m2 = state.project("t", &JsVal::Number(8.0));
    assert_eq!(prop(&m2, "priceBackToAlmostLaunch").js_to_number(), 1.0);
    // null currentVsLaunchPct does not update min
    let m3 = state.project("t", &JsVal::Null);
    assert_eq!(prop(&m3, "priceBackToAlmostLaunch").js_to_number(), 1.0);
    assert_eq!(prop(&state.get_cheat_gate_price_anchor("t"), "minVsLaunch").js_to_number(), 8.0);
    state.mark_cheat_gate_evaluated("t", JsVal::Number(10.0));
    let m4 = state.project("t", &JsVal::Number(10.0));
    assert_eq!(prop(&m4, "priceBackToAlmostLaunch").js_to_number(), 1.0);
    state.mark_cheat_gate_evaluated("t", JsVal::Number(10.01));
    let m5 = state.project("t", &JsVal::Number(10.01));
    assert_eq!(prop(&m5, "priceBackToAlmostLaunch").js_to_number(), 0.0);
    state.clear_cheat_gate_price_anchor("t");
    assert!(matches!(state.get_cheat_gate_price_anchor("t"), JsVal::Null));
    let m6 = state.project("t", &JsVal::Number(5.0));
    assert!(matches!(prop(&m6, "priceBackToAlmostLaunch"), JsVal::Null));
    // override state: set/clear cheats changes preCheatResult
    state.set_cheat_factors("t", cg);
    let m7 = state.project("t", &JsVal::Null);
    assert_eq!(prop(&m7, "preCheatResult").js_to_string(), "unhealthy");
    state.clear_cheat_factors("t");
    let m8 = state.project("t", &JsVal::Null);
    assert!(matches!(prop(&m8, "preCheatResult"), JsVal::Null));
    // helper pick_keys emits undefined for missing (e.g. cheatTop1Top2HoldCircPct)
    let picked = pick_keys(&map57, &["cheatWashPairCount".to_string(), "cheatTop1Top2HoldCircPct".to_string()]);
    assert_eq!(prop(&picked, "cheatWashPairCount").js_to_number(), 4.0);
    assert!(matches!(prop(&picked, "cheatTop1Top2HoldCircPct"), JsVal::Undefined));
    let _ = (jval(&map), HashMap::<String, JsVal>::new());
}

#[test]
fn service_write_row_string_bnb_typeerror_loud_warn_no_insert() {
    let dbw = Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![], error_events: None, insert_error: None, fail_tail: None,
        inserts: vec![], tail_anchors: vec![], queries: vec![], row_sink: None,
    }));
    let logs: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let logs2 = logs.clone();
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.db = Some(Box::new(SharedMinDb(dbw.clone())));
    deps.logger = Some(Box::new(move |l, m| logs2.borrow_mut().push((l.to_string(), m.to_string()))));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let pull = obj(vec![
        ("rows", d(json!([{"trade_type": "buy", "bnb_amount": "0.1"}]))),
        ("anchorTickCount", JsVal::Number(1.0)),
        ("capped", JsVal::Bool(false)),
        ("watermark", obj(vec![("block", JsVal::Number(1.0)), ("log", JsVal::Number(0.0)), ("key", JsVal::str("1:0"))])),
        ("quoteToken", JsVal::Null),
    ]);
    let meta = d(json!({"platform": "flap"}));
    let mapped = d(json!({"grade": "healthy"}));
    let raw = d(json!({"answers": {}, "model": "m", "usage": null, "state": "S"}));
    let ctx = d(json!({}));
    let derived = d(json!({}));
    svc.write_row("0xstr", &meta, &pull, &mapped, &raw, &ctx, &derived);
    assert_eq!(svc.stats.write_failed, 1);
    assert_eq!(svc.stats.rows_written, 0);
    assert!(svc.stats.persist_skipped == 0);
    assert_eq!(svc.prompt_written.len(), 0);
    assert!(dbw.borrow().inserts.is_empty());
    assert_eq!(svc.stats.factor_errors, 0);
    let lg = logs.borrow();
    assert_eq!(lg.len(), 1);
    assert_eq!(lg[0].0, "error");
    assert_eq!(
        lg[0].1,
        " CheatCheck 落库失败（行丢，loud 留痕） | 0xstr buyBnb.toFixed is not a function"
    );
    // sell-side string also throws (sellBnb.toFixed)
    let mut deps = base_deps();
    deps.factor_mode = true;
    deps.db = Some(Box::new(SharedMinDb(Rc::new(RefCell::new(MiniDb {
        rows: vec![], events: vec![], error_events: None, insert_error: None, fail_tail: None,
        inserts: vec![], tail_anchors: vec![], queries: vec![], row_sink: None,
    })))));
    let mut svc = CheatCheckService::new(&d(json!({"enabled": true})), deps).unwrap();
    let pull_sell = obj(vec![
        ("rows", d(json!([{"trade_type": "sell", "bnb_amount": "0.2"}]))),
        ("anchorTickCount", JsVal::Number(1.0)),
        ("capped", JsVal::Bool(false)),
        ("watermark", JsVal::Null),
        ("quoteToken", JsVal::Null),
    ]);
    svc.write_row("0xsell", &meta, &pull_sell, &mapped, &raw, &ctx, &derived);
    assert_eq!(svc.stats.write_failed, 1);
    assert_eq!(svc.stats.rows_written, 0);
}

#[test]
fn production_redlines_cheat_sources() {
    use std::path::PathBuf;
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files: Vec<PathBuf> = vec![
        base.join("cheat_grade.rs"),
        base.join("cheat_result_mapper.rs"),
        base.join("cheat_shadow_judge.rs"),
        base.join("cheat_state_builder.rs"),
    ];
    for (dir, names) in [
        ("cheat_snapshot", &["mod.rs", "constants.rs", "model.rs", "wallets.rs", "activity.rs"][..]),
        ("cheat_service", &["mod.rs", "types.rs", "exemptions.rs", "pull.rs", "contract.rs"][..]),
    ] {
        for n in names {
            files.push(base.join(dir).join(n));
        }
    }
    let forbidden = [
        ".unwrap(", ".expect(", "panic!", "unreachable!", "todo!", "unimplemented!",
        "unsafe ", "SystemTime", "std::time", ".round()", "Date.now",
    ];
    for f in &files {
        let text = std::fs::read_to_string(f).unwrap_or_else(|e| panic!("read {:?}: {e}", f));
        for tok in forbidden {
            assert!(!text.contains(tok), "forbidden token {:?} found in {:?}", tok, f);
        }
    }
    // No wall-clock source in pure modules; only injected now (cheat_service has no SystemTime)
    assert_eq!(files.len(), 14);
    // B4 single-owner lock: cheat_service must not carry owner implementations.
    let svc_mod = std::fs::read_to_string(base.join("cheat_service/mod.rs")).unwrap();
    assert!(!svc_mod.contains("pub mod af_compat"));
    assert!(!svc_mod.contains("pub mod fa_projection"));
    assert!(!svc_mod.contains("fn judge_cheat_factor"));
    assert!(svc_mod.contains("crate::factor_checks::act_judge::"));
    assert!(svc_mod.contains("crate::factor_checks::responders::judge_cheat_factor_default"));
    assert!(!base.join("cheat_service/af_compat.rs").exists());
    assert!(!base.join("cheat_service/fa_projection.rs").exists());
}
