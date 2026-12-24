//! Unit tests for `cheat_result_mapper` (strict error states / tolerance / anchors).

use richer_analysis::cheat_result_mapper::*;
use richer_analysis::jsutil::{decode_fixture, prop};
use richer_strategy::JsVal;
use serde_json::json;

fn d(v: serde_json::Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_from(entries.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn ans_with(overrides: Vec<(&str, JsVal)>) -> JsVal {
    let make = |bucket: &str, domain: &[&str], p: f64| -> JsVal {
        let rest = (1.0 - p) / ((domain.len() - 1).max(1) as f64);
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        for b in domain {
            entries.push((
                (*b).to_string(),
                JsVal::Number(if *b == bucket { p } else { rest }),
            ));
        }
        obj(vec![("probabilities", JsVal::object_from(entries))])
    };
    let ph = ["none", "weak", "moderate", "strong"];
    let base = vec![
        ("equal_amount_split", make("none", &ph, 0.6)),
        ("coordinated_sell_back", make("none", &ph, 0.6)),
        ("sell_dispersion", make("none", &ph, 0.6)),
        ("stall_burst_wave", make("none", &["none", "burst"], 0.72)),
        ("amount_tiering", make("none", &ph, 0.6)),
        ("same_block_buy_wave", make("none", &ph, 0.6)),
        ("insider_supply_sell", make("none", &ph, 0.6)),
        ("slow_grind_pump", make("none", &ph, 0.6)),
        ("wash_pair", make("none", &ph, 0.6)),
        ("activity_level", make("mid", &["low", "mid", "high", "ultra"], 0.7)),
    ];
    let mut out: Vec<(String, JsVal)> = base
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
    for (k, v) in overrides {
        if let Some(slot) = out.iter_mut().find(|(kk, _)| kk == k) {
            slot.1 = v;
        } else {
            out.push((k.to_string(), v));
        }
    }
    JsVal::object_from(out)
}

#[test]
fn mapper_three_error_states_exact_messages() {
    // (a) answers={} / missing key -> undefined -> JSON.stringify(undefined).slice TypeError
    let ans_empty = d(json!({}));
    let e = read_phenomenon(&ans_empty, "equal_amount_split").unwrap_err();
    assert_eq!(e.name, "TypeError");
    assert_eq!(e.message, "Cannot read properties of undefined (reading 'slice')");
    let obs_empty = build_observation(&ans_empty, &JsVal::Null).unwrap_err();
    assert_eq!(obs_empty.name, "TypeError");
    assert_eq!(obs_empty.message, "Cannot read properties of undefined (reading 'slice')");

    // (b) answers=null OR answers[id]=null -> design Error with "null"
    let ans_null = JsVal::Null;
    let e = read_phenomenon(&ans_null, "equal_amount_split").unwrap_err();
    assert_eq!(e.name, "Error");
    assert_eq!(
        e.message,
        "现象题 equal_amount_split 答案缺失或无概率分布: null"
    );
    let ans_id_null = d(json!({"equal_amount_split": null}));
    let e = read_phenomenon(&ans_id_null, "equal_amount_split").unwrap_err();
    assert_eq!(e.name, "Error");
    assert_eq!(
        e.message,
        "现象题 equal_amount_split 答案缺失或无概率分布: null"
    );
    // buildObservation on answers=null reports the first phenomenon with null.
    let e = build_observation(&ans_null, &JsVal::Null).unwrap_err();
    assert_eq!(
        e.message,
        "现象题 equal_amount_split 答案缺失或无概率分布: null"
    );

    // (c) empty probabilities -> best=null -> reading 'bucket' TypeError
    for (id, call) in [
        ("phenomenon", 0),
        ("activity", 1),
        ("sbw", 2),
    ] {
        let ans = match call {
            0 => d(json!({"equal_amount_split": {"probabilities": {}}})),
            1 => d(json!({"activity_level": {"probabilities": {}}})),
            _ => d(json!({"stall_burst_wave": {"probabilities": {}}})),
        };
        let e = match call {
            0 => read_phenomenon(&ans, "equal_amount_split").unwrap_err(),
            1 => read_activity_level(&ans).unwrap_err(),
            _ => read_stall_burst(&ans).unwrap_err(),
        };
        assert_eq!(e.name, "TypeError", "case {}", id);
        assert_eq!(
            e.message,
            "Cannot read properties of null (reading 'bucket')",
            "case {}",
            id
        );
    }

    // Present object without probabilities: JSON.stringify(a).slice(0,120) (exact)
    let ans = d(json!({"equal_amount_split": {"foo": 1, "bar": "x"}}));
    let e = read_phenomenon(&ans, "equal_amount_split").unwrap_err();
    assert_eq!(e.name, "Error");
    assert!(e.message.starts_with("现象题 equal_amount_split 答案缺失或无概率分布: "));
}

#[test]
fn mapper_missing_probabilities_message_truncates_120_chars() {
    let big = "y".repeat(300);
    let ans = obj(vec![(
        "equal_amount_split",
        obj(vec![("probabilities", JsVal::Null), ("note", JsVal::String(big))]),
    )]);
    let e = read_phenomenon(&ans, "equal_amount_split").unwrap_err();
    // JSON.stringify(a) = {"probabilities":null,"note":"yyyy..."}; slice(0,120)
    let json_text = r#"{"probabilities":null,"note":""#.to_string();
    let prefix = "现象题 equal_amount_split 答案缺失或无概率分布: ";
    let body = e.message.strip_prefix(prefix).unwrap();
    assert_eq!(body.encode_utf16().count(), 120);
    assert!(body.starts_with(&json_text));
}

#[test]
fn mapper_unknown_bucket_messages() {
    let ph = d(json!({"equal_amount_split": {"probabilities": {"strange": 1.0}}}));
    let e = read_phenomenon(&ph, "equal_amount_split").unwrap_err();
    assert_eq!(
        e.message,
        "现象题 equal_amount_split 未知桶名 'strange'（题集/映射漂移——PHENOMENON_LEVELS 须同步）"
    );
    let act = d(json!({"activity_level": {"probabilities": {"bogus": 1.0}}}));
    let e = read_activity_level(&act).unwrap_err();
    assert_eq!(
        e.message,
        "活跃度题 activity_level 未知桶名 'bogus'（题集/映射漂移——ACTIVITY_LEVELS 须同步）"
    );
    let sbw = d(json!({"stall_burst_wave": {"probabilities": {"odd": 1.0}}}));
    let e = read_stall_burst(&sbw).unwrap_err();
    assert_eq!(
        e.message,
        "停滞突发波题 stall_burst_wave 未知桶名 'odd'（题集/映射漂移——STALL_BURST_LEVELS 须同步）"
    );
}

#[test]
fn mapper_argmax_tie_keeps_first_insertion_and_tolerates_missing() {
    // Insertion order: none then weak (both 0.4) -> none
    let probs = obj(vec![
        ("none", JsVal::Number(0.4)),
        ("weak", JsVal::Number(0.4)),
        ("moderate", JsVal::Number(0.1)),
        ("strong", JsVal::Number(0.1)),
    ]);
    let a = obj(vec![
        ("equal_amount_split", obj(vec![("probabilities", probs)])),
    ]);
    let r = read_phenomenon(&a, "equal_amount_split").unwrap();
    assert_eq!(prop(&r, "bucket").js_to_string(), "none");
    assert_eq!(prop(&r, "level").js_to_string(), "0");

    // Activity / stall burst tolerate missing answer -> null
    assert!(read_activity_level(&d(json!({}))).unwrap().is_nullish());
    assert!(read_stall_burst(&d(json!({}))).unwrap().is_nullish());
    // Legacy stall_burst buckets map to null (D3.3-D3.10)
    for legacy in ["weak", "moderate", "strong", "burst_suspect", "burst_cheat", "burst_normal"] {
        let a = d(json!({"stall_burst_wave": {"probabilities": {legacy: 0.9}}}));
        assert!(read_stall_burst(&a).unwrap().is_nullish(), "legacy {}", legacy);
    }
    let burst = d(json!({"stall_burst_wave": {"probabilities": {"none": 0.3, "burst": 0.7}}}));
    let r = read_stall_burst(&burst).unwrap();
    assert_eq!(prop(&r, "bucket").js_to_string(), "burst");
    assert_eq!(prop(&r, "prob").js_to_number(), 0.7);
}

#[test]
fn mapper_build_observation_shapes_and_90_anchors() {
    let answers = ans_with(vec![
        ("equal_amount_split", obj(vec![("probabilities", obj(vec![("strong", JsVal::Number(0.9))]))])),
        ("activity_level", obj(vec![("probabilities", obj(vec![("high", JsVal::Number(0.8))]))])),
    ]);
    let anchors = obj(vec![
        ("sameBlockHoldPct", JsVal::Number(42.5)),
        ("washPairCount", JsVal::Number(0.0)),
        ("pumpDumpPumps", JsVal::Number(-2.0)),
        ("bundleBuyPct", JsVal::Number(-1.0)),
        ("equalBandHoldPct", JsVal::Number(f64::NAN)),
        ("noBuySellPct", JsVal::Number(f64::INFINITY)),
        ("burstWaveWalletNetBnb", JsVal::Number(-0.5)),
        ("burstWaveNetBnb", JsVal::Number(-1.2)),
    ]);
    let obs = build_observation(&answers, &anchors).unwrap();
    let keys: Vec<String> = match &obs {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(
        keys,
        vec!["phenomena", "extLevels", "activityLevel", "bundledDominance", "anchors"]
    );
    let ph = prop(&obs, "phenomena");
    let ph_keys: Vec<String> = match &ph {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(ph_keys, vec!["equal_amount_split", "coordinated_sell_back", "sell_dispersion"]);
    assert_eq!(prop(&ph, "equal_amount_split").js_to_string(), "strong");
    let ext = prop(&obs, "extLevels");
    let ext_keys: Vec<String> = match &ext {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(
        ext_keys,
        vec![
            "stall_burst_wave",
            "amount_tiering",
            "same_block_buy_wave",
            "insider_supply_sell",
            "slow_grind_pump",
            "wash_pair"
        ]
    );
    assert!(prop(&obs, "bundledDominance").is_nullish());
    assert_eq!(prop(&prop(&obs, "activityLevel"), "bucket").js_to_string(), "high");
    let an = prop(&obs, "anchors");
    let an_keys: Vec<(String, bool)> = match &an {
        JsVal::Object(es) => es.iter().map(|(k, v)| (k.clone(), v.is_nullish())).collect(),
        _ => Vec::new(),
    };
    assert_eq!(an_keys.len(), 90);
    assert_eq!(an_keys.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), OBSERVATION_ANCHOR_KEYS.iter().map(|(k, _)| *k).collect::<Vec<_>>());
    let an_map: Vec<(String, JsVal)> = match &an {
        JsVal::Object(es) => es.as_ref().clone(),
        _ => Vec::new(),
    };
    let get = |k: &str| an_map.iter().find(|(kk, _)| kk == k).unwrap().1.clone();
    assert_eq!(get("sameBlockHoldPct").js_to_number(), 42.5);
    assert_eq!(get("washPairCount").js_to_number(), 0.0);
    assert_eq!(get("pumpDumpPumps").js_to_number(), -2.0);
    assert!(get("bundleBuyPct").is_nullish());
    assert!(get("equalBandHoldPct").is_nullish());
    assert!(get("noBuySellPct").is_nullish());
    assert_eq!(get("burstWaveWalletNetBnb").js_to_number(), -0.5);
    assert_eq!(get("burstWaveNetBnb").js_to_number(), -1.2);
}

#[test]
fn mapper_anchor_helpers_preserve_neg_zero_signed_negatives() {
    let anchors = obj(vec![
        ("sameBlockHoldPct", JsVal::Number(-1.0)),
        ("washPairCount", JsVal::Number(0.0)),
        ("pumpDumpPumps", JsVal::Number(-2.0)),
        ("bundleBuyPct", JsVal::Number(f64::INFINITY)),
        ("equalBandHoldPct", JsVal::Number(f64::NAN)),
        ("clusterRoundTripBlocks", JsVal::Number(-0.0)),
        ("burstWaveBuyBnb", JsVal::String("5".into())),
    ]);
    assert!(anchor_pct(&anchors, "sameBlockHoldPct").is_nullish());
    assert_eq!(anchor_num(&anchors, "sameBlockHoldPct").js_to_number(), -1.0);
    assert_eq!(anchor_pct(&anchors, "washPairCount").js_to_number(), 0.0);
    assert_eq!(anchor_num(&anchors, "pumpDumpPumps").js_to_number(), -2.0);
    assert!(anchor_pct(&anchors, "bundleBuyPct").is_nullish());
    assert!(anchor_num(&anchors, "equalBandHoldPct").is_nullish());
    assert!(anchor_pct(&anchors, "burstWaveBuyBnb").is_nullish());
    match anchor_pct(&anchors, "clusterRoundTripBlocks") {
        JsVal::Number(n) => assert!(n == 0.0 && n.is_sign_negative()),
        other => panic!("expected -0, got {:?}", other),
    }
    // Falsy anchors values behave like JS `anchors && anchors[key]` -> null
    assert!(anchor_pct(&JsVal::Null, "sameBlockHoldPct").is_nullish());
    assert!(anchor_num(&JsVal::Bool(false), "pumpDumpPumps").is_nullish());
}
