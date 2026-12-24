//! M5 sell-gate wrapper over `richer-analysis::engine_contract` (§6.1).

use richer_engine::r#abstract::sell_gate_wrapper::*;
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn jsv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

#[test]
fn init_null_is_absent_and_dirty_config_throws() {
    let mut w = SellGateWrapper::new();
    let logs = w.init(None, "exp-1", &JsVal::Null).unwrap();
    assert!(logs.is_empty());
    assert!(!w.cfg_present());

    // `{enabled:false}` normalizes to null → JS quirk TypeError in M3 engine_contract
    let mut w = SellGateWrapper::new();
    let err = w
        .init(Some(&jsv(json!({"enabled": false}))), "exp-1", &JsVal::Null)
        .unwrap_err();
    assert_eq!(err.name, "TypeError");
    assert!(err.message.contains("smartHold"));

    // invalid config → exact prefix
    let mut w = SellGateWrapper::new();
    let err = w
        .init(Some(&jsv(json!({"famousHold": {"maxSinceBuySec": -5}}))), "exp-1", &JsVal::Null)
        .unwrap_err();
    assert!(err.message.starts_with("factorSellFilter 配置非法："));
    assert!(err.message.ends_with("，拒绝启动"));

    // valid empty object → defaults, configured, logs one SellEval line
    let mut w = SellGateWrapper::new();
    let logs = w.init(Some(&jsv(json!({"enabled": true}))), "exp-1", &JsVal::Null).unwrap();
    assert!(w.cfg_present());
    assert_eq!(logs.len(), 1);
    assert!(logs[0].contains("exp-1 SellEval"));
    assert!(logs[0].contains("SG8"));
}

#[test]
fn evaluate_no_cfg_non_detection_early_return_three_keys() {
    let mut w = SellGateWrapper::new();
    let out = w.evaluate(
        None,
        None,
        &jsv(json!({"token": "0xt", "symbol": "T"})),
        &jsv(json!({"id": "sell_0_0", "name": "P0"})),
        &jsv(json!({"profitPercent": 5})),
        1000.0,
        "exp-1",
    );
    assert!(out.logs.is_empty());
    assert!(out.persisted.is_none());
    let keys: Vec<String> = out.result.keys();
    assert_eq!(keys, vec!["blocked", "rule", "info"]);
    assert_eq!(out.result.prop("blocked"), JsVal::Bool(false));
    assert_eq!(out.result.prop("rule"), JsVal::Null);
    assert_eq!(out.result.prop("info"), JsVal::Null);

    // detection leg passes through even without cfg (T298): 5-key judge result shape
    let out = w.evaluate(
        None,
        None,
        &jsv(json!({"token": "0xt", "symbol": "T"})),
        &jsv(json!({"id": "sell_det", "sellKind": "detection", "passGate": "weak_zhuang"})),
        &jsv(json!({"entryWeakZhuangShape": 1, "actTotalBnb30s": 0.1})),
        1000.0,
        "exp-1",
    );
    let keys: Vec<String> = out.result.keys();
    assert!(keys.contains(&"blocked".to_string()));
    assert!(keys.contains(&"gateLayer".to_string()));
}

#[test]
fn evaluate_with_cfg_dedupes_blocked_log_and_persist() {
    let mut w = SellGateWrapper::new();
    let _ = w.init(Some(&jsv(json!({"enabled": true}))), "exp-1", &JsVal::Null).unwrap();
    let token = jsv(json!({"token": "0xt", "symbol": "TKN"}));
    let strategy = jsv(json!({"id": "sell_0_0", "name": "卖出策略 P0"}));
    // Famous-hold block: sinceLastFamousBigBuySec <= 180 and recentFamousSellBnb < 0.4
    let factors = jsv(json!({
        "marketCap": 30,
        "profitPercent": 105.6,
        "currentVsLaunchPct": 15,
        "sinceLastFamousBigBuySec": 42,
        "recentFamousSellBnb": 0.287,
        "currentPrice": 0.2
    }));
    let out1 = w.evaluate(None, None, &token, &strategy, &factors, 1000.0, "exp-1");
    assert_eq!(out1.result.prop("blocked"), JsVal::Bool(true));
    assert_eq!(out1.logs.len(), 1);
    assert!(out1.logs[0].contains("因子卖出过滤拦截（famous_hold）"));
    assert!(out1.persisted.is_some());

    // same key + same rule → deduped (no logs, no persisted)
    let out2 = w.evaluate(None, None, &token, &strategy, &factors, 2000.0, "exp-1");
    assert_eq!(out2.result.prop("blocked"), JsVal::Bool(true));
    assert!(out2.logs.is_empty());
    assert!(out2.persisted.is_none());
    assert_eq!(w.log_seen().len(), 1);

    // pass path: deletes dedupe entry, zero logs
    let pass_factors = jsv(json!({"sinceLastFamousBigBuySec": 999, "recentFamousSellBnb": 0.0, "marketCap": 30, "profitPercent": 105.6, "currentVsLaunchPct": 15}));
    let out3 = w.evaluate(None, None, &token, &strategy, &pass_factors, 3000.0, "exp-1");
    assert_eq!(out3.result.prop("blocked"), JsVal::Bool(false));
    assert!(out3.logs.is_empty());
    assert!(out3.persisted.is_none());
    assert_eq!(w.log_seen().len(), 0);
}

#[test]
fn blocked_signal_shape_keys_reason_and_created_at_fallback() {
    let token = jsv(json!({"token": "0xt", "symbol": "TKN"}));
    let strategy = jsv(json!({"id": "sell_0_0", "name": "卖出策略 P0"}));
    let factors = jsv(json!({"currentPrice": 0.2, "profitPercent": 10}));
    let res = jsv(json!({
        "blocked": true,
        "rule": "famous_hold",
        "info": {"profitPercent": 10},
        "pointType": {"type": "normal"},
        "gateLayer": {"v": "SG8"}
    }));
    let shape = SellGateWrapper::blocked_signal_shape(
        &jsv(json!("exp-1")),
        &token,
        &strategy,
        &factors,
        &res,
        &JsVal::Number(1234.0),
        9999.0,
    );
    assert_eq!(
        shape.metadata_keys(),
        vec![
            "execution_status",
            "execution_reason",
            "factorSellFilter",
            "strategyId",
            "strategyName",
            "price",
            "currentPrice",
            "profitPercent",
            "sellPointType",
            "sellGateLayer"
        ]
    );
    assert_eq!(shape.reason, "🛡 因子卖出过滤拦截（famous_hold）");
    let md = shape.metadata_jsval();
    assert_eq!(md.prop("execution_status").as_str(), Some("blocked"));
    assert_eq!(md.prop("execution_reason").as_str(), Some("因子卖出过滤拦截（famous_hold）"));
    assert_eq!(md.prop("price").js_to_number(), 0.2);
    assert_eq!(shape.created_at_ms, 1234.0);

    // non-finite now_ts → fallback_now_ms
    let shape = SellGateWrapper::blocked_signal_shape(
        &jsv(json!("exp-1")),
        &token,
        &strategy,
        &factors,
        &res,
        &JsVal::Number(f64::NAN),
        7777.0,
    );
    assert_eq!(shape.created_at_ms, 7777.0);

    // without pointType / gateLayer keys those are absent
    let res_min = jsv(json!({"blocked": true, "rule": "smart_hold", "info": {}}));
    let shape = SellGateWrapper::blocked_signal_shape(
        &jsv(json!("exp-1")),
        &token,
        &strategy,
        &factors,
        &res_min,
        &JsVal::Number(1.0),
        1.0,
    );
    assert_eq!(
        shape.metadata_keys(),
        vec![
            "execution_status",
            "execution_reason",
            "factorSellFilter",
            "strategyId",
            "strategyName",
            "price",
            "currentPrice",
            "profitPercent"
        ]
    );
}

#[test]
fn sell_debounce_type_key_resolution() {
    let factors = jsv(json!({"marketCap": 30}));
    let fsf = jsv(json!({"pointType": {"type": "ultra_cap"}}));
    // no strategy / no sellDebounceByType → None
    assert_eq!(sell_debounce_type_key(Some(&factors), Some(&fsf), None, None), None);
    let no_type = jsv(json!({"id": "s0"}));
    assert_eq!(sell_debounce_type_key(Some(&factors), Some(&fsf), Some(&no_type), None), None);
    // fsf.pointType.type wins
    let with_type = jsv(json!({"id": "s0", "sellDebounceByType": {"ultra_cap": {"debounceMs": 1000}}}));
    assert_eq!(
        sell_debounce_type_key(Some(&factors), Some(&fsf), Some(&with_type), None),
        Some("ultra_cap".to_string())
    );
    // fsf absent → classify at current factors → marketCap 30 → ultra_cap
    assert_eq!(
        sell_debounce_type_key(Some(&factors), None, Some(&with_type), None),
        Some("ultra_cap".to_string())
    );
    let low = jsv(json!({"marketCap": 2}));
    assert_eq!(
        sell_debounce_type_key(Some(&low), Some(&jsv(json!(null))), Some(&with_type), None),
        Some("normal".to_string())
    );
    // non-string pointType.type falls back to classification
    let bad = jsv(json!({"pointType": {"type": 123}}));
    assert_eq!(
        sell_debounce_type_key(Some(&factors), Some(&bad), Some(&with_type), None),
        Some("ultra_cap".to_string())
    );
}
