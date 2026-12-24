//! M5 Gate 0 fail-fast: E1/E5/E6/E7/E8, E2 (M3 helper reuse), E2b U1/U2/U3,
//! E3/E4 leg fields, fixed aggregation order/messages, config-before-DB order.
//! Zero DB / network / clock.

use std::cell::RefCell;

use richer_engine::r#abstract::strategy_pack::*;
use richer_engine::traits::{RepoResult, StrategyPackRepo};
use richer_strategy::strategy::assert_gate0_jev_modules_allowed;
use richer_strategy::strategy::JsVal;
use serde_json::{json, Value};

fn jsv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

fn cfg_input<'a>(cfg: &'a JsVal) -> Gate0ConfigInput<'a> {
    Gate0ConfigInput::from_config(cfg)
}

fn messages(violations: &[Gate0Violation]) -> Vec<String> {
    violations.iter().map(|v| v.message.clone()).collect()
}

const HEADER: &str = "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：";

#[test]
fn gate0_header_is_exact() {
    assert_eq!(GATE0_AGGREGATE_HEADER, HEADER);
    assert_eq!(GATE0_AGGREGATE_HEADER, format!("[T-Gate0/B1] {}（{} / {}）：", richer_strategy::BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY, richer_strategy::JEV_V1_MODULE_EXCLUDED_BY_GATE0, "存在未迁移的 Gate 0 停用服务依赖"));
}

#[test]
fn config_checks_e1_e5_e6_e7_e8_exact_messages() {
    // E1: config.platform gang vs resolved platforms vs token meta
    let cfg = jsv(json!({ "platform": "gang" }));
    let v = collect_config_gate0_violations(&cfg_input(&cfg));
    assert_eq!(messages(&v), vec!["平台 gang 不迁移（来源=config.platform）"]);

    let cfg = jsv(json!({ "platform": "fourmeme" }));
    let input = Gate0ConfigInput {
        experiment_config: &cfg,
        resolved_platforms: Some(vec!["fourmeme".into(), "gang".into()]),
        token_meta_platforms: &["gang".to_string()],
    };
    let v = collect_config_gate0_violations(&input);
    assert_eq!(
        messages(&v),
        vec![
            "平台 gang 不迁移（来源=resolved platforms）",
            "平台 gang 不迁移（来源=token meta）"
        ]
    );
    // unknown platform falls back to fourmeme (B11) — no violation
    let cfg = jsv(json!({ "platform": "mystery" }));
    assert!(collect_config_gate0_violations(&cfg_input(&cfg)).is_empty());

    // E5: experiment own preBuyCheck (non-null) or knownFactorShortCircuit
    let cfg = jsv(json!({ "preBuyCheck": { "foo": 1 } }));
    let v = collect_config_gate0_violations(&cfg_input(&cfg));
    assert_eq!(
        messages(&v),
        vec![
            "实验配置 config.preBuyCheck 在场（={\"foo\":1}）—— legacy preBuy 链不迁移"
        ]
    );
    let cfg = jsv(json!({ "preBuyCheck": null }));
    assert!(collect_config_gate0_violations(&cfg_input(&cfg)).is_empty());

    // E6: permanentBlockCondition (non-empty trim)
    let cfg = jsv(json!({ "strategiesConfig": { "permanentBlockCondition": " x > 1 " } }));
    let v = collect_config_gate0_violations(&cfg_input(&cfg));
    assert_eq!(
        messages(&v),
        vec![
            "实验配置 config.strategiesConfig.permanentBlockCondition 在场（=\" x > 1 \"）—— legacy 永久阻断链不迁移"
        ]
    );
    let cfg = jsv(json!({ "strategiesConfig": { "permanentBlockCondition": "   " } }));
    assert!(collect_config_gate0_violations(&cfg_input(&cfg)).is_empty());

    // E7: onlineProfile root and ws sections
    let cfg = jsv(json!({
        "onlineProfile": { "enabled": true },
        "fourmemeWs": { "onlineProfile": { "enabled": true } },
        "flapWs": { "onlineProfile": { "enabled": true } }
    }));
    assert_eq!(
        messages(&collect_config_gate0_violations(&cfg_input(&cfg))),
        vec![
            "实验配置 config.onlineProfile.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
            "实验配置 config.fourmemeWs.onlineProfile.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
            "实验配置 config.flapWs.onlineProfile.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移"
        ]
    );
    // base defaults (enabled:false / absent) do not trigger
    let cfg = jsv(json!({
        "onlineProfile": { "enabled": false },
        "fourmemeWs": { "onlineProfile": { "enabled": false } }
    }));
    assert!(collect_config_gate0_violations(&cfg_input(&cfg)).is_empty());

    // E8: services (root + fourmemeWs only for fourmeme platform; both sections for both)
    let cfg = jsv(json!({
        "fourmemeWs": {
            "gmgnPreBuy": { "enabled": true },
            "gmgnWalletStats": { "enabled": true },
            "accountHealthCheck": { "enabled": true },
            "gmgnEntryCheck": { "enabled": true }
        },
        "flapWs": { "gmgnPreBuy": { "enabled": true } }
    }));
    let input = Gate0ConfigInput {
        experiment_config: &cfg,
        resolved_platforms: Some(vec!["fourmeme".into()]),
        token_meta_platforms: &[],
    };
    assert_eq!(
        messages(&collect_config_gate0_violations(&input)),
        vec![
            "实验配置 config.fourmemeWs.gmgnPreBuy.enabled=true（gmgnPreBuy 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
            "实验配置 config.fourmemeWs.gmgnWalletStats.enabled=true（gmgnWalletStats 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
            "实验配置 config.fourmemeWs.accountHealthCheck.enabled=true（accountHealthCheck 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
            "实验配置 config.fourmemeWs.gmgnEntryCheck.enabled=true（gmgnEntryCheck 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移"
        ]
    );
    let input_both = Gate0ConfigInput {
        experiment_config: &cfg,
        resolved_platforms: Some(vec!["fourmeme".into(), "flap".into()]),
        token_meta_platforms: &[],
    };
    let both = messages(&collect_config_gate0_violations(&input_both));
    assert_eq!(both.len(), 5);
    assert!(both.iter().any(|m| m.contains("config.flapWs.gmgnPreBuy.enabled=true")));

    // observationSignals.enabled true is NOT E8 (Lead B3 exception)
    let cfg = jsv(json!({
        "fourmemeWs": { "observationSignals": { "enabled": true } },
        "observationSignals": { "enabled": true }
    }));
    assert!(collect_config_gate0_violations(&cfg_input(&cfg)).is_empty());

    // corpusEnrich base true is NOT blocked (E10)
    let cfg = jsv(json!({
        "fourmemeWs": { "corpusEnrich": { "enabled": true } },
        "flapWs": { "corpusEnrich": { "enabled": true } }
    }));
    assert!(collect_config_gate0_violations(&cfg_input(&cfg)).is_empty());

    // root-level experiment own key for a default-off service also triggers E8
    let cfg = jsv(json!({ "gmgnPreBuy": { "enabled": true } }));
    let v = collect_config_gate0_violations(&cfg_input(&cfg));
    assert_eq!(v.len(), 1);
    assert!(v[0].message.contains("config.gmgnPreBuy.enabled=true"));
}

#[test]
fn e2_m3_helper_messages_exact_and_order_follows_module_keys() {
    let modules = jsv(json!({
        "buyPointCheck": "v1",
        "cheatCheck": "v1",
        "actFrontGate": "v1"
    }));
    let err = assert_gate0_jev_modules_allowed(&modules).unwrap_err();
    let expected = format!(
        "{}\n  - 策略包 modules.buyPointCheck=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移\n  - 策略包 modules.cheatCheck=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移\n  - 策略包 modules.actFrontGate=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移",
        HEADER
    );
    assert_eq!(err.message(), expected);

    // Non-string / null / v3 are all violations (predicate is !== "v2")
    for bad in [json!(null), json!(1), json!("v3"), json!(["v1"]), json!({"v": "v1"})] {
        let modules = js(json!({ "cheatCheck": bad }));
        let v = collect_e2_violations(&modules);
        assert_eq!(v.len(), 1, "value {bad}");
        assert!(v[0].message.contains("策略包 modules.cheatCheck="));
    }
    // factorCheck v1 and pointType v1 allowed by helper
    let modules = jsv(json!({"factorCheck":"v1","pointType":"v1"}));
    assert!(assert_gate0_jev_modules_allowed(&modules).is_ok());
    // non-object modules → helper Ok
    assert!(assert_gate0_jev_modules_allowed(&js(json!([]))).is_ok());
    assert!(assert_gate0_jev_modules_allowed(&js(json!(null))).is_ok());
}

fn js(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

#[test]
fn unified_v2_u1_u2_u3_table() {
    let empty_buys = js(json!([]));
    // U1 valid: three v2 + factorCheck present
    let m = jsv(json!({"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2","factorCheck":"v1"}));
    assert_eq!(classify_unified_v2(&m, &empty_buys), Ok(UnifiedV2Mode::Unified));

    // U1 missing a gate key → E2b missing message (gap order cheatCheck→actFrontGate→buyPointCheck)
    let m = jsv(json!({"cheatCheck":"v2","factorCheck":"v1"}));
    let v = classify_unified_v2(&m, &empty_buys).unwrap_err();
    assert_eq!(
        messages(&v),
        vec![
            "策略包 modules.actFrontGate 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.buyPointCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）"
        ]
    );

    // U1 missing factorCheck
    let m = jsv(json!({"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2"}));
    let v = classify_unified_v2(&m, &empty_buys).unwrap_err();
    assert_eq!(
        messages(&v),
        vec!["策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）"]
    );

    // U1 with non-v2 value: M3 helper violation first (not reported as missing)
    let m = jsv(json!({"cheatCheck":"v1","actFrontGate":"v2","buyPointCheck":"v2","factorCheck":"v1"}));
    let v = classify_unified_v2(&m, &empty_buys).unwrap_err();
    assert_eq!(v.len(), 1);
    assert_eq!(
        v[0].message,
        "策略包 modules.cheatCheck=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移"
    );

    // U2: no gate keys + factorCheck present
    let m = jsv(json!({"factorCheck":"v1"}));
    let v = classify_unified_v2(&m, &empty_buys).unwrap_err();
    assert_eq!(
        messages(&v),
        vec![
            "策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.actFrontGate 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.buyPointCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）"
        ]
    );

    // U2: signalGate leg without any gate modules (and without factorCheck)
    let buys_sg = js(json!([{ "condition": "x > 1", "signalGate": { "maxTriggers": 1 } }]));
    let m = js(json!({}));
    let v = classify_unified_v2(&m, &buys_sg).unwrap_err();
    assert_eq!(
        messages(&v),
        vec![
            "策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.actFrontGate 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.buyPointCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）",
            "策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）"
        ]
    );

    // U3: no gates, no factorCheck, no signalGate leg → pure condition allowed
    let m = js(json!(null));
    assert_eq!(classify_unified_v2(&m, &empty_buys), Ok(UnifiedV2Mode::PureCondition));
    let m = js(json!({}));
    let buys_no_sg = js(json!([{ "condition": "x > 1", "signalGate": null }]));
    assert_eq!(
        classify_unified_v2(&m, &buys_no_sg),
        Ok(UnifiedV2Mode::PureCondition)
    );
}

#[test]
fn e3_e4_leg_fields_scan_order_and_exact_messages() {
    let def = jsv(json!({
        "buyLegs": [
            { "id": "b0", "condition": "x > 1" },
            {
                "id": "b1",
                "preBuyCheckCondition": "earlyTrades > 1",
                "narrativePrefetchCondition": "rating >= 2",
                "cheatCheckCondition": "   "
            }
        ],
        "sellLegs": [
            {
                "id": "s0",
                "gmgnCheckCondition": "gmgnRiskCovered == 1",
                "narrativeCallCondition": "foo",
                "narrativeTriggerCondition": 0
            }
        ]
    }));
    let v = collect_leg_gate0_violations(&def);
    assert_eq!(
        messages(&v),
        vec![
            "策略腿字段 preBuyCheckCondition（buy[1] id=b1）=\"earlyTrades > 1\" —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
            "策略腿字段 narrativePrefetchCondition（buy[1] id=b1）=\"rating >= 2\" —— legacy 叙事直调/触发/预触发不迁移",
            "策略腿字段 gmgnCheckCondition（sell[0] id=s0）=\"gmgnRiskCovered == 1\" —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
            "策略腿字段 narrativeCallCondition（sell[0] id=s0）=\"foo\" —— legacy 叙事直调/触发/预触发不迁移",
            "策略腿字段 narrativeTriggerCondition（sell[0] id=s0）=0 —— legacy 叙事直调/触发/预触发不迁移"
        ]
    );
    // null / undefined / whitespace do not trigger
    let def = jsv(json!({
        "buyLegs": [{
            "id": "b0",
            "preBuyCheckCondition": null,
            "repeatBuyCheckCondition": "  ",
            "gmgnCheckCondition": "",
            "cheatCheckCondition": null,
            "narrativeCallCondition": null,
            "narrativeTriggerCondition": null,
            "narrativePrefetchCondition": null
        }],
        "sellLegs": [{ "id": "s0", "condition": "x > 1", "cards": 1, "bypassDebounce": true }]
    }));
    assert!(collect_leg_gate0_violations(&def).is_empty());
}

#[test]
fn aggregation_order_config_modules_legs_with_unique_header() {
    let cfg = jsv(json!({
        "platform": "gang",
        "preBuyCheck": { "a": 1 },
        "strategiesConfig": { "permanentBlockCondition": "block == 1" },
        "onlineProfile": { "enabled": true },
        "fourmemeWs": { "gmgnPreBuy": { "enabled": true } }
    }));
    let def = jsv(json!({
        "modules": { "buyPointCheck": "v1" },
        "buyLegs": [{ "id": "b0", "cheatCheckCondition": "c" }],
        "sellLegs": [{ "id": "s0", "narrativeCallCondition": "n" }]
    }));
    let input = Gate0ConfigInput {
        experiment_config: &cfg,
        resolved_platforms: Some(vec!["fourmeme".into()]),
        token_meta_platforms: &[],
    };
    let err = assert_startup_gate0(&input, Some(&def)).unwrap_err();
    let expected_items = vec![
        "平台 gang 不迁移（来源=config.platform）",
        "实验配置 config.preBuyCheck 在场（={\"a\":1}）—— legacy preBuy 链不迁移",
        "实验配置 config.strategiesConfig.permanentBlockCondition 在场（=\"block == 1\"）—— legacy 永久阻断链不迁移",
        "实验配置 config.onlineProfile.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
        "实验配置 config.fourmemeWs.gmgnPreBuy.enabled=true（gmgnPreBuy 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
        "策略包 modules.buyPointCheck=\"v1\" 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移",
        "策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
        "策略包 modules.actFrontGate 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
        "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）",
        "策略腿字段 cheatCheckCondition（buy[0] id=b0）=\"c\" —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
        "策略腿字段 narrativeCallCondition（sell[0] id=s0）=\"n\" —— legacy 叙事直调/触发/预触发不迁移",
    ];
    assert_eq!(err.code, "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY");
    assert_eq!(messages(&err.violations), expected_items);
    assert_eq!(
        err.message,
        format!("{}\n  - {}", HEADER, expected_items.join("\n  - "))
    );
}

#[test]
fn leg_assembly_key_order_and_names() {
    let cfg = jsv(json!({
        "buyStrategies": [
            { "condition": "a", "priority": 5, "buyPhase": "first", "cards": 4, "cooldownSec": 10,
              "groups": ["g"], "cycle": "c", "maxExecutions": 0, "description": "" },
            { "condition": "b", "priority": 12, "buyPhase": "repeat", "signalGate": { "maxTriggers": 1 } }
        ],
        "sellStrategies": [
            { "condition": "s1", "priority": 0, "bypassDebounce": true, "cards": "all",
              "cumulativeLossLockPct": -25, "sellDebounce": { "debounceMs": 1000, "minTicks": 1, "maxWaitMs": 60000 },
              "sellPercentage": 0.5, "sellKind": "detection", "passGate": "weak_zhuang" },
            { "condition": "s2", "priority": 3, "lockTokenAfterSell": true, "cumulativeLossLockPct": "x" }
        ]
    }));
    let buys = assemble_buy_legs(&cfg);
    assert_eq!(buys.len(), 2);
    assert_eq!(
        buys[0].keys(),
        vec![
            "id", "name", "description", "action", "condition", "priority", "maxExecutions",
            "buyPhase", "preBuyCheckCondition", "repeatBuyCheckCondition", "gmgnCheckCondition",
            "narrativeCallCondition", "narrativePrefetchCondition", "narrativeTriggerCondition",
            "cheatCheckCondition", "signalGate", "cards", "cooldownSec", "groups", "cycle", "enabled"
        ]
    );
    assert_eq!(buys[0].prop("id").as_str(), Some("buy_0_5"));
    assert_eq!(buys[0].prop("name").as_str(), Some("买入策略 P5·首买"));
    assert_eq!(buys[0].prop("maxExecutions"), JsVal::Null);
    assert_eq!(buys[0].prop("action").as_str(), Some("buy"));
    assert_eq!(buys[0].prop("enabled"), JsVal::Bool(true));
    assert_eq!(buys[1].prop("id").as_str(), Some("buy_1_12"));
    assert_eq!(buys[1].prop("name").as_str(), Some("买入策略 P12·再买"));
    assert!(buys[1].prop("signalGate").is_plain_object());

    let sells = assemble_sell_legs(&cfg);
    assert_eq!(sells.len(), 2);
    assert_eq!(
        sells[0].keys(),
        vec![
            "id", "name", "description", "action", "condition", "priority", "maxExecutions",
            "bypassDebounce", "lockTokenAfterSell", "cumulativeLossLockPct", "sellDebounce",
            "sellPercentage", "cards", "cooldownSec", "sellKind", "passGate", "groups", "cycle", "enabled"
        ]
    );
    assert_eq!(sells[0].prop("id").as_str(), Some("sell_0_0"));
    assert_eq!(sells[0].prop("name").as_str(), Some("卖出策略 P0"));
    assert_eq!(sells[0].prop("dump"), JsVal::Undefined);
    assert!(matches!(sells[0].prop("cumulativeLossLockPct"), JsVal::Number(n) if n == -25.0));
    assert_eq!(sells[0].prop("sellPercentage"), JsVal::Number(0.5));
    assert_eq!(sells[0].prop("sellKind").as_str(), Some("detection"));
    assert_eq!(sells[0].prop("passGate").as_str(), Some("weak_zhuang"));
    assert_eq!(sells[1].prop("cumulativeLossLockPct"), JsVal::Null);
    assert_eq!(sells[1].prop("lockTokenAfterSell"), JsVal::Bool(true));
    assert_eq!(sells[1].prop("bypassDebounce"), JsVal::Bool(false));
    assert_eq!(cumulative_loss_lock_pct(&cfg), Some(-25.0));
    assert_eq!(cumulative_loss_lock_pct(&js(json!({}))), None);
}

struct FakeRepo {
    row: Option<Value>,
    calls: RefCell<Vec<String>>,
}

impl StrategyPackRepo for FakeRepo {
    fn find_by_id(&self, id: &str) -> RepoResult<Option<Value>> {
        self.calls.borrow_mut().push(id.to_string());
        Ok(self.row.clone())
    }
}

#[test]
fn resolve_with_gate0_config_checked_before_db_and_u2_before_pure_resolve() {
    let repo = FakeRepo {
        row: Some(json!({
            "id": "pack-1",
            "name": "test-pack",
            "version": 1,
            "definition": {
                "buyLegs": [{ "condition": "tokenAgeSec >= 3" }],
                "sellLegs": [{ "condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true }],
                "modules": { "cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2", "factorCheck": "v1" }
            }
        })),
        calls: RefCell::new(Vec::new()),
    };
    let exp = JsVal::str("exp-1");

    // 1) config Gate 0 fail-fast happens before any DB read
    let cfg_v = jsv(json!({ "strategyId": "pack-1", "preBuyCheck": {} }));
    let input = cfg_input(&cfg_v);
    let err = resolve_strategy_pack_with_gate0(&cfg_v, &exp, "2026-12-24T00:00:00Z", &repo, &input)
        .unwrap_err();
    assert!(err.message().starts_with(HEADER));
    assert!(err.message().contains("config.preBuyCheck 在场"));
    assert!(repo.calls.borrow().is_empty());

    // 2) U1 pack resolves (unified mode)
    let cfg_v = jsv(json!({ "strategyId": "pack-1" }));
    let input = cfg_input(&cfg_v);
    let out = resolve_strategy_pack_with_gate0(&cfg_v, &exp, "2026-12-24T00:00:00Z", &repo, &input)
        .expect("U1 pack resolves");
    assert_eq!(out.mode, UnifiedV2Mode::Unified);
    assert_eq!(repo.calls.borrow().as_slice(), &["pack-1".to_string()]);
    let resolved = out.pack.strategy_resolved.expect("strategyResolved");
    assert_eq!(resolved.prop("name").as_str(), Some("test-pack"));
    assert_eq!(resolved.prop("resolvedAt").as_str(), Some("2026-12-24T00:00:00Z"));
    let buy_legs = resolved.prop("legs").prop("buyLegs");
    assert_eq!(buy_legs.as_array().unwrap().len(), 1);
}

#[test]
fn resolve_with_gate0_u2_fails_before_sell_debounce_error() {
    // Pack has missing sellDebounce (pure validation would complain) AND a
    // signalGate leg without unified modules → E2b must fire first.
    let repo = FakeRepo {
        row: Some(json!({
            "id": "pack-2",
            "name": "bad-pack",
            "version": 1,
            "definition": {
                "buyLegs": [{ "condition": "tokenAgeSec >= 3", "signalGate": { "maxTriggers": 1 } }],
                "sellLegs": [{ "condition": "profitPercent >= 20" }],
                "modules": { "factorCheck": "v1" }
            }
        })),
        calls: RefCell::new(Vec::new()),
    };
    let exp = JsVal::str("exp-1");
    let cfg_v = jsv(json!({ "strategyId": "pack-2" }));
    let input = cfg_input(&cfg_v);
    let err = resolve_strategy_pack_with_gate0(&cfg_v, &exp, "2026-12-24T00:00:00Z", &repo, &input)
        .unwrap_err();
    assert!(err.message().contains("策略包含 signalGate 买腿但 modules 未启用 unified v2 门层"));
    assert!(!err.message().contains("去抖"));
}

#[test]
fn resolve_with_gate0_u3_pure_condition_pack_allowed() {
    let repo = FakeRepo {
        row: Some(json!({
            "id": "pack-u3",
            "name": "pure-condition",
            "version": 2,
            "definition": {
                "buyLegs": [{ "condition": "tokenAgeSec >= 3" }],
                "sellLegs": [{ "condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true }]
            }
        })),
        calls: RefCell::new(Vec::new()),
    };
    let exp = JsVal::str("exp-1");
    let cfg_v = jsv(json!({ "strategyId": "pack-u3", "backtest": { "knownFactorShortCircuit": true } }));
    let input = cfg_input(&cfg_v);
    let out = resolve_strategy_pack_with_gate0(&cfg_v, &exp, "2026-12-24T00:00:00Z", &repo, &input)
        .expect("U3 allowed; backtest.knownFactorShortCircuit ignored by M5");
    assert_eq!(out.mode, UnifiedV2Mode::PureCondition);
}

#[test]
fn resolve_with_gate0_legacy_legs_error_is_pure_resolver_owned() {
    let repo = FakeRepo { row: None, calls: RefCell::new(Vec::new()) };
    let exp = JsVal::str("exp-legacy");
    let cfg_v = jsv(json!({ "strategiesConfig": { "buyStrategies": [{ "condition": "x > 1" }] } }));
    let input = cfg_input(&cfg_v);
    let err = resolve_strategy_pack_with_gate0(&cfg_v, &exp, "2026-12-24T00:00:00Z", &repo, &input)
        .unwrap_err();
    assert!(err.message().starts_with("[T202]"));
    assert!(err.message().contains("旧内嵌策略腿"));
    assert!(repo.calls.borrow().is_empty());
}

#[test]
fn base_prebuycheck_root_config_does_not_trigger() {
    // E5 reads only experiment.config own key; the base default.json root
    // `preBuyCheck` object is never fed as experiment config.
    let base: Value = serde_json::from_str(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../config/default.json"
        ))
        .unwrap(),
    )
    .unwrap();
    assert!(base.get("preBuyCheck").is_some());
    let exp_cfg = jsv(json!({ "platform": "fourmeme" }));
    assert!(collect_config_gate0_violations(&cfg_input(&exp_cfg)).is_empty());
}
