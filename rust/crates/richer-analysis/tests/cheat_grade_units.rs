//! Unit tests for `cheat_grade` (G24 channels/rulesets, 57-key whitelist,
//! strongbacker rule, golden 42 recalc).

use std::fs;
use std::path::PathBuf;

use richer_analysis::cheat_grade::*;
use richer_analysis::cheat_result_mapper::{build_observation, LEVEL_ORDER_KEYS, OBSERVATION_ANCHOR_KEYS};
use richer_analysis::jsutil::{decode_fixture, prop};
use richer_core::fa_shared_constants::CHEAT_LEVEL_SCORES;
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn d(v: Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn keys(v: &JsVal) -> Vec<String> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

fn obs_with(ph: Value, ext: Value, act: Option<&str>, anchors: Value) -> JsVal {
    let mut entries = vec![
        ("phenomena", d(ph)),
        ("extLevels", d(ext)),
        (
            "activityLevel",
            match act {
                Some(b) => d(json!({"bucket": b, "prob": 0.9})),
                None => JsVal::Null,
            },
        ),
        ("bundledDominance", JsVal::Null),
        ("anchors", d(anchors)),
    ];
    if entries[0].1.is_nullish() {
        entries[0].1 = JsVal::object();
    }
    JsVal::object_from(entries.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn grade_a_channel_and_single_pump_burst_downgrade() {
    let obs = obs_with(json!({"equal_amount_split": "strong"}), json!({}), Some("mid"), json!({}));
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "cheat");
    let reasons = prop(&g, "reasons");
    match reasons {
        JsVal::Array(a) => {
            assert_eq!(a.len(), 1);
            assert_eq!(prop(&a[0], "level").js_to_string(), "cheat");
            assert_eq!(prop(&a[0], "code").js_to_string(), "A_strong:equal_amount_split");
        }
        _ => panic!("reasons not array"),
    }
    // Multiple strong joined in MAIN_IDS order
    let obs = obs_with(
        json!({"sell_dispersion": "strong", "equal_amount_split": "strong"}),
        json!({"wash_pair": "strong"}),
        Some("mid"),
        json!({}),
    );
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(
        prop(&prop(&g, "reasons"), "0").is_nullish(),
        false
    );
    let reasons = prop(&g, "reasons");
    let code = match reasons {
        JsVal::Array(a) => prop(&a[0], "code").js_to_string(),
        _ => String::new(),
    };
    assert_eq!(code, "A_strong:equal_amount_split+sell_dispersion+wash_pair");

    // Lone pump strong + sbw burst + modAll<3 -> unhealthy downgrade
    let obs = obs_with(
        json!({}),
        json!({
            "stall_burst_wave": "burst",
            "slow_grind_pump": "strong",
            "amount_tiering": "moderate",
            "wash_pair": "moderate",
        }),
        Some("mid"),
        json!({}),
    );
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "unhealthy");
    match prop(&g, "reasons") {
        JsVal::Array(a) => {
            assert_eq!(prop(&a[0], "code").js_to_string(), "A_downgrade_single_pump_burst")
        }
        _ => panic!(),
    }
    // modAll == 3 -> not downgraded -> cheat
    let obs = obs_with(
        json!({}),
        json!({
            "stall_burst_wave": "burst",
            "slow_grind_pump": "strong",
            "amount_tiering": "moderate",
            "same_block_buy_wave": "moderate",
            "wash_pair": "moderate",
        }),
        Some("mid"),
        json!({}),
    );
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "cheat");
    // Pump strong with sbw none -> cheat
    let obs = obs_with(
        json!({}),
        json!({"stall_burst_wave": "none", "slow_grind_pump": "strong"}),
        Some("mid"),
        json!({}),
    );
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "cheat");
    // g23NoSlowGrind excludes slow_grind_pump from strong
    let obs = obs_with(
        json!({}),
        json!({"slow_grind_pump": "strong"}),
        Some("mid"),
        json!({}),
    );
    let g = grade_observation(&obs, &d(json!({"ruleset": "g23NoSlowGrind"}))).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "healthy");
    assert_eq!(prop(&g, "version").js_to_string(), "G24@g23NoSlowGrind");
}

#[test]
fn grade_e_l_m_n_channels_and_rulesets() {
    // E: low & sbw != burst -> unhealthy
    let obs = obs_with(json!({}), json!({"stall_burst_wave": "none"}), Some("low"), json!({}));
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "unhealthy");
    let reasons = match prop(&g, "reasons") {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    assert!(reasons.iter().any(|r| prop(r, "code").js_to_string() == "E_low_activity"));
    // sbw burst -> skip E
    let obs = obs_with(json!({}), json!({"stall_burst_wave": "burst"}), Some("low"), json!({}));
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "healthy");
    // sbw null -> treated as non-burst -> unhealthy
    let obs = obs_with(json!({}), json!({"stall_burst_wave": null}), Some("low"), json!({}));
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "unhealthy");
    // cold stage: 79.9 cold -> E suppressed; 80 not cold -> unhealthy; null ath -> unhealthy
    let obs_low = obs_with(json!({}), json!({}), Some("low"), json!({}));
    for (ath, expected) in [
        (Some(79.9), "healthy"),
        (Some(80.0), "unhealthy"),
        (Some(80.01), "unhealthy"),
        (Some(10.0), "healthy"),
        (None, "unhealthy"),
    ] {
        let mut ex_entries: Vec<(String, JsVal)> = vec![
            ("enableActStageCold".to_string(), JsVal::Bool(true)),
        ];
        if let Some(a) = ath {
            ex_entries.push(("stageAthVsLaunchPct".to_string(), JsVal::Number(a)));
        }
        let ex = JsVal::object_from(ex_entries);
        let g = grade_observation(&obs_low, &ex).unwrap();
        assert_eq!(prop(&g, "grade").js_to_string(), expected, "ath {:?}", ath);
    }
    // enableActStageCold only === true (string ignored)
    let ex = d(json!({"enableActStageCold": "true", "stageAthVsLaunchPct": 10}));
    let g = grade_observation(&obs_low, &ex).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "unhealthy");
    // g23NoE removes E only
    for rs in ["g23NoE", "g23NoSlowGrind"] {
        let g = grade_observation(&obs_low, &d(json!({"ruleset": rs}))).unwrap();
        assert_eq!(prop(&g, "grade").js_to_string(), "healthy", "rs {}", rs);
    }

    // L: insider moderate/strong ∧ noBuySellPct >= 25 threshold boundaries
    for (insider, nbs, expected_code) in [
        ("moderate", 24.9, None),
        ("moderate", 25.0, Some("L_insider_sell25")),
        ("strong", 25.0, Some("L_insider_sell25")),
        ("strong", 30.4, Some("L_insider_sell30")),
        ("weak", 95.0, None),
        ("none", 95.0, None),
    ] {
        let obs = obs_with(
            json!({}),
            json!({"insider_supply_sell": insider}),
            Some("mid"),
            json!({"noBuySellPct": nbs}),
        );
        let g = grade_observation(&obs, &JsVal::object()).unwrap();
        let reasons = match prop(&g, "reasons") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let codes: Vec<String> = reasons.iter().map(|r| prop(r, "code").js_to_string()).collect();
        match expected_code {
            Some(c) => assert!(codes.iter().any(|x| x == c), "insider={} nbs={} codes={:?}", insider, nbs, codes),
            None => assert!(codes.is_empty(), "insider={} nbs={} codes={:?}", insider, nbs, codes),
        }
    }
    // noBuySellPct null -> L not triggered (moderate avoids A main-判)
    let obs = obs_with(
        json!({}),
        json!({"insider_supply_sell": "moderate"}),
        Some("mid"),
        json!({"noBuySellPct": null}),
    );
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "healthy");

    // M: ultra
    let obs = obs_with(json!({}), json!({}), Some("ultra"), json!({}));
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "unhealthy");
    match prop(&g, "reasons") {
        JsVal::Array(a) => assert_eq!(prop(&a[0], "code").js_to_string(), "M_hyper_activity"),
        _ => panic!(),
    }
    // high/mid/low not M
    for a in ["high", "mid", "low"] {
        let obs = obs_with(json!({}), json!({}), Some(a), json!({}));
        let g = grade_observation(&obs, &JsVal::object()).unwrap();
        if a != "low" {
            assert_eq!(prop(&g, "grade").js_to_string(), "healthy");
        }
    }

    // N: routerEntryBuyPct <10 strict; null no trigger; 10.0 no trigger; 0 triggers
    for (v, expected) in [
        (Some(9.9), Some("N_no_retail_entry9.9")),
        (Some(10.0), None),
        (Some(0.0), Some("N_no_retail_entry0.0")),
        (None, None),
        (Some(-1.0), None),
        (Some(f64::NAN), None),
    ] {
        let mut anchors = serde_json::Map::new();
        if let Some(x) = v {
            if x.is_nan() {
                anchors.insert("routerEntryBuyPct".into(), json!({"$jsNumber": "NaN"}));
            } else {
                anchors.insert("routerEntryBuyPct".into(), json!(x));
            }
        }
        let obs = obs_with(json!({}), json!({}), Some("mid"), Value::Object(anchors));
        let g = grade_observation(&obs, &JsVal::object()).unwrap();
        let reasons = match prop(&g, "reasons") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let codes: Vec<String> = reasons.iter().map(|r| prop(r, "code").js_to_string()).collect();
        match expected {
            Some(c) => assert_eq!(codes, vec![c.to_string()], "v {:?}", v),
            None => assert!(codes.is_empty(), "v {:?} codes={:?}", v, codes),
        }
    }

    // Reason ordering A -> E -> L -> M -> N; grade cheat wins
    let obs = obs_with(
        json!({"equal_amount_split": "strong"}),
        json!({"insider_supply_sell": "strong"}),
        Some("ultra"),
        json!({"noBuySellPct": 30, "routerEntryBuyPct": 5}),
    );
    let g = grade_observation(&obs, &JsVal::object()).unwrap();
    assert_eq!(prop(&g, "grade").js_to_string(), "cheat");
    let codes: Vec<String> = match prop(&g, "reasons") {
        JsVal::Array(a) => a.iter().map(|r| prop(r, "code").js_to_string()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(
        codes,
        vec![
            "A_strong:equal_amount_split+insider_supply_sell",
            "L_insider_sell30",
            "M_hyper_activity",
            "N_no_retail_entry5.0"
        ]
    );
}

#[test]
fn grade_null_and_unknown_ruleset_and_score_level() {
    // Null-ish observation -> healthy G24
    for obs in [JsVal::Null, JsVal::object()] {
        let g = grade_observation(&obs, &JsVal::object()).unwrap();
        assert_eq!(prop(&g, "grade").js_to_string(), "healthy");
        assert_eq!(prop(&g, "version").js_to_string(), "G24");
        assert!(matches!(prop(&g, "reasons"), JsVal::Array(a) if a.is_empty()));
    }
    // ruleset undefined or g23 -> g23; null is explicit non-string -> throw
    let g = grade_observation(&JsVal::Null, &d(json!({"ruleset": "g23"}))).unwrap();
    assert_eq!(prop(&g, "version").js_to_string(), "G24");
    let e = grade_observation(&JsVal::Null, &d(json!({"ruleset": "nope"}))).unwrap_err();
    assert_eq!(
        e.message,
        "[cheat-grade] 未知规则集 \"nope\"（可用：g23/g23NoSlowGrind/g23NoE）"
    );
    let e = grade_observation(&JsVal::Null, &d(json!({"ruleset": null}))).unwrap_err();
    assert_eq!(
        e.message,
        "[cheat-grade] 未知规则集 null（可用：g23/g23NoSlowGrind/g23NoE）"
    );
    let g = grade_observation(&JsVal::Null, &d(json!({"ruleset": "g23NoE"}))).unwrap();
    assert_eq!(prop(&g, "version").js_to_string(), "G24@g23NoE");
    // ruleset key present as undefined -> defaults g23
    let g = grade_observation(
        &JsVal::Null,
        &d(json!({"ruleset": {"$jsUndefined": true}})),
    )
    .unwrap();
    assert_eq!(prop(&g, "version").js_to_string(), "G24");

    // scoreLevel
    let grade_map = cheat_level_scores_map("grade").unwrap();
    assert_eq!(score_level(&grade_map, &JsVal::str("unhealthy")).js_to_number(), 1.0);
    assert!(score_level(&grade_map, &JsVal::Null).is_nullish());
    assert!(score_level(&grade_map, &JsVal::Undefined).is_nullish());
    assert!(score_level(&grade_map, &JsVal::str("bogus")).is_nullish());
    assert!(score_level(&grade_map, &JsVal::Number(1.0)).is_nullish());
    assert_eq!(CHEAT_LEVEL_SCORES.grade[2], ("cheat", 2));
    assert_eq!(CHEAT_LEVEL_SCORES.level[3], ("strong", 3));
    assert_eq!(CHEAT_LEVEL_SCORES.sbw[1], ("burst", 1));
    assert_eq!(CHEAT_LEVEL_SCORES.activity[3], ("ultra", 3));
    assert_eq!(CHEAT_LEVEL_SCORES.dominance[2], ("high", 2));
    assert_eq!(CHEAT_GRADE_RULES_VERSION, "G24");
}

#[test]
fn grade_levels_from_observation_57_whitelist_and_33_dropped() {
    let obs = obs_with(
        json!({"equal_amount_split": "strong", "coordinated_sell_back": "weak", "sell_dispersion": "moderate"}),
        json!({
            "stall_burst_wave": "burst",
            "amount_tiering": "moderate",
            "same_block_buy_wave": "weak",
            "insider_supply_sell": "strong",
            "slow_grind_pump": "moderate",
            "wash_pair": "weak"
        }),
        Some("high"),
        json!({
            "sameBlockHoldPct": 42.5,
            "burstWaveNetBnb": -1.2,
            "burstWaveWalletNetBnb": -0.5,
            "pumpDumpPumps": -2,
            "routerEntryBuyPct": 5,
            "posHolderCount": 23,
            "burstPreSegBnbPerMin": 0.3,
            "burstPreSegTicksPerMin": 1,
            "burstLastGapSec": 127,
            "burstExitWaveFromDt": 60,
            "burstExitWaveEndDt": 64,
            "burstExitWaveBuyBnb": 1,
            "burstExitWaveWallets": 3,
            "burstSecSinceWaveEnd": 6,
            "burstWaveSellBackPct": 6.1,
            "burstWaveWalletAvgBnb": 0.3333,
            "burstWaveWalletMedianBnb": 0.4,
            "top1Top2HoldCircPct": 76.1,
            "top3HoldCircPct": 78.5,
            "exactEqualBlockBuyPct": 24.2,
            "maxBlockBuyCount": 3,
            "clusterRoundTripPct": 93.2,
            "postStallSpanSec": 3,
            "sameBlockHoldPctNeg": -5,
            "equalBandHoldPct": {"$jsNumber": "NaN"},
            "washPairCount": 0
        }),
    );
    let r = levels_from_observation(&obs, &JsVal::object());
    let levels = prop(&r, "levels");
    assert_eq!(
        keys(&levels),
        vec![
            "equalAmountSplit", "coordinatedSellBack", "sellDispersion", "stallBurstWave",
            "amountTiering", "sameBlockBuyWave", "insiderSupplySell", "slowGrindPump",
            "washPair", "activityLevel"
        ]
    );
    assert_eq!(prop(&levels, "equalAmountSplit").js_to_number(), 3.0);
    assert_eq!(prop(&levels, "coordinatedSellBack").js_to_number(), 1.0);
    assert_eq!(prop(&levels, "sellDispersion").js_to_number(), 2.0);
    assert_eq!(prop(&levels, "stallBurstWave").js_to_number(), 1.0);
    assert_eq!(prop(&levels, "activityLevel").js_to_number(), 2.0);
    // buckets preserve strings
    assert_eq!(prop(&prop(&r, "buckets"), "washPair").js_to_string(), "weak");
    assert_eq!(prop(&prop(&r, "buckets"), "activityLevel").js_to_string(), "high");

    let an = prop(&r, "anchors");
    let an_keys = keys(&an);
    assert_eq!(an_keys.len(), 57);
    let expected_57: Vec<&str> = LEVELS_ANCHOR_KEYS.iter().map(|(k, _)| *k).collect();
    assert_eq!(an_keys, expected_57.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    let has = |k: &str| an_keys.iter().any(|x| x == k);
    // Signed keys preserved; negative _pct -> null; NaN -> null; 0 preserved
    assert_eq!(prop(&an, "burstWaveNetBnb").js_to_number(), -1.2);
    assert_eq!(prop(&an, "burstWaveWalletNetBnb").js_to_number(), -0.5);
    assert!(prop(&an, "pumpDumpPumps").is_nullish());
    assert_eq!(prop(&an, "washPairCount").js_to_number(), 0.0);
    // 33 dropped keys MUST be absent (not explicit null)
    for k in [
        "routerEntryBuyPct", "posHolderCount", "burstPreSegBnbPerMin", "burstPreSegTicksPerMin",
        "top1Top2HoldCircPct", "top3HoldCircPct", "burstLastGapSec", "burstExitWaveFromDt",
        "burstExitWaveEndDt", "burstExitWaveBuyBnb", "burstExitWaveWallets", "burstSecSinceWaveEnd",
        "burstWaveSellBackPct", "burstWaveWalletAvgBnb", "burstWaveWalletMedianBnb",
        "pumpDumpPumps", "pumpDumpDumps", "pumpStablePoints", "pumpStableSpanSec",
        "pumpStableR2", "pumpStableSlopePctPerMin", "pumpRisePerBuyBnb", "pumpSellTickCountPct",
        "clusterRoundTripPct", "clusterRoundTripSellPct", "clusterRoundTripBlocks",
        "postStallSpanSec", "postStallBuyBnb", "postStallBuyerCount", "postStallFreshBuyerPct",
        "postStallEqualClusterPct", "postStallMaxBlockBuyPct", "bundleBuyPct",
    ] {
        assert!(!has(k), "dropped key present: {}", k);
    }
    assert_eq!(an_keys.len() - 0, 57);
    // Check 33-key difference exactly
    let dropped: Vec<&str> = OBSERVATION_ANCHOR_KEYS
        .iter()
        .map(|(k, _)| *k)
        .filter(|k| !has(k))
        .collect();
    assert_eq!(dropped.len(), 90 - 57);
    // Null-ish observation -> 10 null levels/buckets, 57 null anchors
    let r = levels_from_observation(&JsVal::Null, &JsVal::object());
    assert_eq!(keys(&prop(&r, "levels")).len(), 10);
    assert_eq!(keys(&prop(&r, "anchors")).len(), 57);
    assert!(matches!(prop(&prop(&r, "levels"), "activityLevel"), JsVal::Null));
    assert!(matches!(prop(&prop(&r, "anchors"), "sameBlockHoldPct"), JsVal::Null));
}

#[test]
fn grade_strongbacker_shape_hit_boundaries() {
    let base = |burst: Value, top2: Value, sa: Value, wash: Value, act: Value| {
        d(json!({
            "burstWaveBuyBnb": burst,
            "top2HoldSupplyPct": top2,
            "sameAmountWalletPct": sa,
            "washPairCount": wash,
            "activityLevel": act,
        }))
    };
    assert!(!strongbacker_shape_hit(&JsVal::Null));
    assert!(strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(14.9), json!(null), json!("mid"))));
    assert!(!strongbacker_shape_hit(&base(json!(2.19), json!(4.5), json!(14.9), json!(null), json!("mid"))));
    assert!(!strongbacker_shape_hit(&base(json!(2.2), json!(4.49), json!(14.9), json!(null), json!("mid"))));
    assert!(!strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(15.0), json!(null), json!("mid"))));
    assert!(!strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(null), json!(null), json!("mid"))));
    assert!(strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(14.9), json!(0), json!("mid"))));
    assert!(strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(14.9), json!(null), json!("mid"))));
    assert!(!strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(14.9), json!(1), json!("mid"))));
    assert!(!strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(14.9), json!(null), json!("low"))));
    assert!(strongbacker_shape_hit(&base(json!(2.2), json!(4.5), json!(14.9), json!(null), json!(null))));
    // missing burst/top2 defaults (??0) fail
    assert!(!strongbacker_shape_hit(&d(json!({"sameAmountWalletPct": 1, "activityLevel": "mid"}))));
    // JS `>=` semantics: NaN / non-numeric strings compare false; numeric strings coerce.
    assert!(!strongbacker_shape_hit(&d(json!({
        "burstWaveBuyBnb": {"$jsNumber": "NaN"}, "top2HoldSupplyPct": 4.5,
        "sameAmountWalletPct": 14.9, "washPairCount": null, "activityLevel": "mid"
    }))));
    assert!(!strongbacker_shape_hit(&d(json!({
        "burstWaveBuyBnb": "abc", "top2HoldSupplyPct": 4.5,
        "sameAmountWalletPct": 14.9, "washPairCount": null, "activityLevel": "mid"
    }))));
    assert!(!strongbacker_shape_hit(&d(json!({
        "burstWaveBuyBnb": 3, "top2HoldSupplyPct": "abc",
        "sameAmountWalletPct": 14.9, "washPairCount": null, "activityLevel": "mid"
    }))));
    assert!(strongbacker_shape_hit(&d(json!({
        "burstWaveBuyBnb": "2.5", "top2HoldSupplyPct": 4.5,
        "sameAmountWalletPct": 14.9, "washPairCount": null, "activityLevel": "mid"
    }))));
    // NaN in sameAmountWalletPct: `NaN < 15` false -> no hit
    assert!(!strongbacker_shape_hit(&d(json!({
        "burstWaveBuyBnb": 3, "top2HoldSupplyPct": 5,
        "sameAmountWalletPct": {"$jsNumber": "NaN"}, "washPairCount": null, "activityLevel": "mid"
    }))));
}

#[test]
fn grade_golden42_recalc_matches_recorded_baseline() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/cheat-detection/data/cheat-grade-golden-42.json");
    let root: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(root["rulesVersion"].as_str(), Some("G24"));
    let cases = root["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 42);
    let mut agree = 0;
    let mut diffs: Vec<String> = Vec::new();
    let mut dist = std::collections::BTreeMap::<String, usize>::new();
    let mut ruleset_agree = std::collections::BTreeMap::<&str, usize>::new();
    for rs in CHEAT_RULESET_IDS {
        ruleset_agree.insert(rs, 0);
    }
    for c in cases.iter() {
        let case_id = c["caseId"].as_str().unwrap();
        let expect = c["expect"].as_str().unwrap();
        *dist.entry(expect.to_string()).or_insert(0) += 1;
        let obs = decode_fixture(&c["observation"]).unwrap();
        let extras_v = c.get("extras").cloned().unwrap_or_else(|| json!({}));
        let extras = decode_fixture(&extras_v).unwrap();
        let g = grade_observation(&obs, &extras).unwrap();
        let got = prop(&g, "grade").js_to_string();
        if got == expect {
            agree += 1;
        } else {
            diffs.push(format!("{}:{}>{}", case_id, expect, got));
        }
        for rs in CHEAT_RULESET_IDS {
            let mut es: Vec<(String, JsVal)> = Vec::new();
            if let JsVal::Object(entries) = &extras {
                for (k, v) in entries.iter() {
                    es.push((k.clone(), v.clone()));
                }
            }
            if let Some(slot) = es.iter_mut().find(|(k, _)| k == "ruleset") {
                slot.1 = JsVal::str(rs);
            } else {
                es.push(("ruleset".to_string(), JsVal::str(rs)));
            }
            let rr = grade_observation(&obs, &JsVal::object_from(es)).unwrap();
            if prop(&rr, "grade").js_to_string() == expect {
                *ruleset_agree.get_mut(rs).unwrap() += 1;
            }
        }
    }
    assert_eq!(agree, 28);
    assert_eq!(
        diffs,
        vec![
            "CD56:cheat>healthy",
            "CD84:healthy>unhealthy",
            "CD95:unhealthy>healthy",
            "CD97:cheat>healthy",
            "CD100:unhealthy>healthy",
            "CD103:unhealthy>healthy",
            "CD105:healthy>unhealthy",
            "CD107:healthy>unhealthy",
            "CD108:cheat>unhealthy",
            "CD113:unhealthy>healthy",
            "CD114:unhealthy>healthy",
            "CD116:unhealthy>healthy",
            "CD119:cheat>healthy",
            "CD121:cheat>healthy",
        ]
    );
    assert_eq!(dist.get("cheat"), Some(&23));
    assert_eq!(dist.get("unhealthy"), Some(&11));
    assert_eq!(dist.get("healthy"), Some(&8));
    assert_eq!(ruleset_agree["g23"], 28);
    assert_eq!(ruleset_agree["g23NoSlowGrind"], 19);
    assert_eq!(ruleset_agree["g23NoE"], 27);
    // Silence unused helpers
    let _ = (LEVEL_ORDER_KEYS, build_observation);
}
