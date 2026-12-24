//! M5 factor_adapter: unique FA FactorMap → FactorResults adapter (zero DB/clock).

use richer_engine::factor_adapter::*;
use richer_fa::types::FactorMap;
use richer_strategy::{FactorResults, JsValue};

fn sample_map() -> FactorMap {
    let mut m = FactorMap::new();
    m.insert_number("tokenAgeSec", 20.0);
    m.insert_number("nanKey", f64::NAN);
    m.insert_number("posInf", f64::INFINITY);
    m.insert_number("negInf", f64::NEG_INFINITY);
    m.insert_number("negZero", -0.0);
    m.insert_string("symbol", "TEST".to_string());
    m.insert_bool("isBuy", true);
    m.insert_null("nullKey");
    m.insert_undefined("undefKey");
    // 缺失键不插入：仅确保 map 中没有 missingKey
    assert!(!m.contains_key("missingKey"));
    m
}

#[test]
fn adapter_maps_every_value_kind_and_preserves_key_order() {
    let map = sample_map();
    let results = adapter_for_frame(&map);
    let keys = factor_results_keys(&results);
    assert_eq!(
        keys,
        vec![
            "tokenAgeSec",
            "nanKey",
            "posInf",
            "negInf",
            "negZero",
            "symbol",
            "isBuy",
            "nullKey",
            "undefKey"
        ]
    );
    assert!(matches!(
        factor_results_get(&results, "tokenAgeSec"),
        Some(JsValue::Number(n)) if *n == 20.0
    ));
    assert!(matches!(
        factor_results_get(&results, "nanKey"),
        Some(JsValue::Number(n)) if n.is_nan()
    ));
    assert!(matches!(
        factor_results_get(&results, "posInf"),
        Some(JsValue::Number(n)) if *n == f64::INFINITY
    ));
    assert!(matches!(
        factor_results_get(&results, "negInf"),
        Some(JsValue::Number(n)) if *n == f64::NEG_INFINITY
    ));
    match factor_results_get(&results, "negZero") {
        Some(JsValue::Number(n)) => {
            assert_eq!(*n, 0.0);
            assert!(n.is_sign_negative());
        }
        other => panic!("negZero expected Number, got {other:?}"),
    }
    assert!(matches!(
        factor_results_get(&results, "symbol"),
        Some(JsValue::String(s)) if s == "TEST"
    ));
    assert!(matches!(
        factor_results_get(&results, "isBuy"),
        Some(JsValue::Bool(true))
    ));
    assert!(matches!(
        factor_results_get(&results, "nullKey"),
        Some(JsValue::Null)
    ));
    assert!(matches!(
        factor_results_get(&results, "undefKey"),
        Some(JsValue::Undefined)
    ));
    assert!(factor_results_get(&results, "missingKey").is_none());
}

#[test]
fn empty_map_converts_to_empty_object() {
    let map = FactorMap::new();
    let results = adapter_for_frame(&map);
    assert_eq!(results, FactorResults::empty_object());
    assert!(factor_results_keys(&results).is_empty());
}

#[test]
fn conversion_counter_one_per_frame() {
    let mut counter = ConversionCounter::new();
    let map = sample_map();
    counter.begin_frame();
    let _f1 = EvalFrame::from_fa_fire_map(&map, &mut counter);
    assert_eq!(counter.current_frame_conversions(), 1);
    let frame = counter.end_frame();
    assert_eq!(frame, vec![1]);

    counter.begin_frame();
    let _f2 = adapter_for_frame_counted(&map, &mut counter);
    let frame = counter.end_frame();
    assert_eq!(frame, vec![1]);
    counter.assert_one_per_frame().unwrap();
    assert_eq!(counter.total_conversions(), 2);
    assert_eq!(counter.frame_count(), 2);

    // A frame that converts twice is caught by the invariant check.
    let mut bad = ConversionCounter::new();
    bad.begin_frame();
    let _ = adapter_for_frame_counted(&map, &mut bad);
    let _ = adapter_for_frame_counted(&map, &mut bad);
    let _ = bad.end_frame();
    assert!(bad.assert_one_per_frame().is_err());
    assert_eq!(bad.completed_frame_counts(), vec![2]);
}

#[test]
fn eval_frame_borrows_single_shared_factor_results() {
    let mut counter = ConversionCounter::new();
    counter.begin_frame();
    let map = sample_map();
    let frame = EvalFrame::from_fa_fire_map_for_token(&map, "0xtoken", &mut counter);
    assert_eq!(frame.token_address(), Some("0xtoken"));
    assert!(factor_results_get(frame.factors(), "symbol").is_some());
    let factors = frame.into_factors();
    assert!(matches!(
        factor_results_get(&factors, "symbol"),
        Some(JsValue::String(s)) if s == "TEST"
    ));
}

#[test]
fn nonblocking_open_frame_validated() {
    let mut counter = ConversionCounter::new();
    let map = sample_map();
    counter.begin_frame();
    let _ = adapter_for_frame_counted(&map, &mut counter);
    let _ = adapter_for_frame_counted(&map, &mut counter);
    // without end_frame the open frame is still validated
    assert!(counter.assert_one_per_frame().is_err());
}
