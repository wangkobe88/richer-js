//! 代币生命周期分类 + pointType `tokenType` 拆分判据集成测试（零 DB/网络）。

use std::collections::HashSet;
use std::path::PathBuf;

use richer_strategy::js_value::JsValue;
use richer_strategy::strategy::point_type::{
    assert_point_types_valid, classify_point_type_with_token_type, point_types,
    PointTypeEntry, PointTypeRuntime,
};
use richer_strategy::strategy::token_lifecycle::{
    compile_token_lifecycle_config, validate_token_type_refs_against, LifecycleSegmentBuilder,
    TokenLifecycleTracker,
};
use richer_strategy::condition_evaluator::ConditionEvaluator;
use richer_strategy::strategy::value::{JsVal, OrderedMap};
use richer_strategy::FactorKeySets;
use richer_strategy::FactorResults;
use serde_json::json;

fn default_config() -> serde_json::Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../config/token-lifecycle/default.json");
    let text = std::fs::read_to_string(&p).expect("默认分类配置缺失");
    serde_json::from_str(&text).expect("默认分类配置 JSON 非法")
}

fn known_keys() -> HashSet<String> {
    FactorKeySets::baseline()
        .fa
        .iter()
        .filter_map(|v| match v {
            JsValue::String(s) => Some(s.to_string()),
            _ => None,
        })
        .collect()
}

#[test]
fn default_lifecycle_config_compiles_and_refs_are_defined() {
    let known = known_keys();
    let cfg = compile_token_lifecycle_config(&default_config(), Some(&known))
        .expect("默认分类配置编译失败")
        .expect("默认分类配置不应关闭");
    assert!(cfg.classes.len() >= 7);
    assert_eq!(cfg.fallback, "other");
    for t in point_types() {
        if let Some(expr) = &t.condition_v2 {
            validate_token_type_refs_against(&cfg, &t.id, expr)
                .unwrap_or_else(|e| panic!("{}", e));
        }
    }
    // 拆分判据里的 v2 条件必须出现在默认分类配置中
    let referenced: Vec<String> = point_types()
        .iter()
        .filter_map(|t| t.condition_v2.as_ref())
        .flat_map(|e| richer_strategy::strategy::token_lifecycle::extract_token_type_ids(e))
        .collect();
    assert!(referenced.iter().any(|x| x == "market_maker_regular"));
    assert!(referenced.iter().any(|x| x == "strong_market_maker"));
}

#[test]
fn registry_conditions_and_v2_validate() {
    let keys = FactorKeySets::baseline().fa;
    assert_point_types_valid(&keys).expect("现行注册表校验失败");
}

#[test]
fn classify_uses_v2_when_token_type_present_and_falls_back_to_v1() {
    // 注入一个带 v2 的自定义类型（真实注册表条件过重，单测用极小表达式）
    let policy = JsVal::from_json_value(&json!({"factorCheckArms": "skip"}));
    let entry = PointTypeEntry::new(
        "mm_x",
        true,
        "测试类型",
        Some("x >= 5".to_string()),
        policy,
        None,
    );
    let mut entry = entry;
    entry.condition_v2 = Some("tokenType == \"market_maker_regular\" AND x >= 5".to_string());
    let entries = vec![entry];
    let rt = PointTypeRuntime::from_owned(entries);
    let factors = FactorResults::from_js_value(
        &JsValue::from_fixture_json(&json!({"x": 6})).unwrap(),
    );
    let active: OrderedMap = OrderedMap::new();
    // 无生命周期上下文 → v1 判据（含 tokenType 的 v2 不参与）
    let r1 = classify_point_type_with_token_type(&factors, Some(&active), &rt, None);
    assert_eq!(r1.as_ref().map(|i| i.type_id.as_str()), Some("mm_x"));
    // 有 tokenType 且匹配 → v2 命中
    let r2 = classify_point_type_with_token_type(
        &factors,
        Some(&active),
        &rt,
        Some("market_maker_regular"),
    );
    assert_eq!(r2.as_ref().map(|i| i.type_id.as_str()), Some("mm_x"));
    // tokenType 不匹配 → v2 不命中
    let r3 = classify_point_type_with_token_type(&factors, Some(&active), &rt, Some("cold"));
    assert!(r3.is_none());
}

#[test]
fn tracker_state_machine_and_segments_smoke() {
    let raw = json!({
        "fallback": "other",
        "classes": [
            {"id":"hot","label":"高热","family":"heat","enter":"x >= 10","stay":"x >= 5","exit":"x <= 1","minDwellBlocks":2},
            {"id":"cold","label":"冷门","family":"cold","enter":"x <= 2","minDwellBlocks":1}
        ]
    });
    let cfg = compile_token_lifecycle_config(&raw, None).unwrap().unwrap();
    let mut tr = TokenLifecycleTracker::default();
    let mut sb = LifecycleSegmentBuilder::default();
    let fx = |x: f64| {
        FactorResults::from_js_value(
            &JsValue::from_fixture_json(&json!({"x": x})).unwrap(),
        )
    };
    let s1 = tr.observe("t", &cfg, 10, &fx(10.0));
    sb.observe("t", 10, 1000, &s1);
    assert_eq!(s1.token_type, "hot");
    let s2 = tr.observe("t", &cfg, 11, &fx(10.0));
    sb.observe("t", 11, 2000, &s2);
    let s3 = tr.observe("t", &cfg, 12, &fx(0.0));
    sb.observe("t", 12, 3000, &s3);
    assert_eq!(s3.token_type, "cold");
    // 同块重复 observe 不变
    assert_eq!(tr.observe("t", &cfg, 12, &fx(10.0)).token_type, "cold");
    let segs = sb.close_all();
    assert_eq!(segs.len(), 2);
    assert_eq!(segs[0].token_type, "hot");
    assert_eq!(segs[0].start_block, 10);
    assert_eq!(segs[0].end_block, 11);
    assert_eq!(segs[1].token_type, "cold");
    assert_eq!(segs[1].start_block, 12);
    let _ = ConditionEvaluator::new();
}
