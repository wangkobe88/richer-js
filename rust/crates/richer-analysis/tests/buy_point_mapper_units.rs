//! Buy-point mapper / responder / retained judges JS-oracle fixture replay.
//!
//! Replays `mapper.build` and `judges.*` ops from
//! `rust/fixtures/analysis/buy-point/*.json` directly through the Rust ports and
//! compares fixture-encoded output field-by-field (non-float exact, float tol).

use std::fs;
use std::path::PathBuf;

use richer_analysis::buy_point::judges::{
    judge_crash_form, judge_crash_numeric, judge_malicious_dump,
};
use richer_analysis::buy_point::mapper::{
    build_buy_point_observation, ASSESSMENT_LEVELS, CHIP_GATE_ENABLED, DIMENSION_IDS,
    DUMP_EXEMPT_TOTAL_VOLUME_BNB, ENTRY_GATE_POOR_BUCKETS, ENTRY_SHAPE_LEVELS,
    HOLDER_CONCENTRATION_LEVELS, MARKET_PATTERN_LEVELS, NORMAL_ENTRY_LAUNCH_PCT,
    PATTERN_GATE_POOR_BUCKETS, PRICE_LEVEL_LEVELS, PRICE_TREND_LEVELS, STUFFING_MAX_EQ_WALLETS,
};
use richer_analysis::buy_point::responder::{
    answer_buy_point_questions, BUY_POINT_FACTOR_VERSION, BUY_POINT_QUESTION_IDS,
    BUY_POINT_QUESTIONS_VERSION,
};
use richer_analysis::buy_point::BpError;
use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_core::compare::{compare_json, CompareOptions};
use serde_json::Value;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/buy-point")
}

fn throw_to_fixture(e: &BpError) -> Value {
    serde_json::json!({"$jsThrow": {"name": e.name, "message": e.message}})
}

fn run_mapper_op(input: &Value) -> Value {
    let decoded = decode_fixture(input).unwrap_or_else(|e| panic!("decode input: {e}"));
    let answers = prop(&decoded, "answers");
    let chip = matches!(prop(&decoded, "chipGateEnabled"), richer_strategy::JsVal::Bool(true));
    let anchors_omitted = matches!(prop(&decoded, "anchorsOmitted"), richer_strategy::JsVal::Bool(true));
    let anchors_val = prop(&decoded, "anchors");
    let anchors_opt = if anchors_omitted {
        None
    } else if decoded.has_own("anchors") {
        Some(&anchors_val)
    } else {
        None
    };
    match build_buy_point_observation(&answers, anchors_opt, chip) {
        Ok(v) => jval(&v),
        Err(e) => throw_to_fixture(&e),
    }
}

fn run_judge_op(op: &str, input: &Value) -> Value {
    let decoded = decode_fixture(input).unwrap_or_else(|e| panic!("decode input: {e}"));
    let bd = prop(&decoded, "bd");
    let out = match op {
        "judges.maliciousDump" => judge_malicious_dump(&bd),
        "judges.crashNumeric" => judge_crash_numeric(&bd),
        "judges.crashForm" => judge_crash_form(&bd),
        other => panic!("unexpected judge op {other}"),
    };
    jval(&out)
}

#[test]
fn replay_mapper_and_judges_ops() {
    let opts = CompareOptions {
        max_diffs: 30,
        ..CompareOptions::default()
    };
    let mut run = 0usize;
    let mut passed = 0usize;
    let mut failures: Vec<String> = Vec::new();
    let mut files: Vec<PathBuf> = fs::read_dir(fixtures_dir())
        .expect("read fixtures dir")
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension().and_then(|s| s.to_str()) == Some("json")
                && p.file_name().and_then(|s| s.to_str()) != Some("index.json")
        })
        .collect();
    files.sort();
    for path in files {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("?")
            .to_string();
        let root: Value = serde_json::from_str(&fs::read_to_string(&path).expect("read fixture"))
            .expect("parse fixture");
        let fixtures = root.get("fixtures").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        for fx in fixtures {
            let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
            for op in ops {
                let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
                let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("");
                let is_ours = op_name == "mapper.build" || op_name.starts_with("judges.");
                if !is_ours {
                    continue;
                }
                run += 1;
                let input = op.get("input").cloned().unwrap_or_else(|| serde_json::json!({}));
                let rust_val = if op_name == "mapper.build" {
                    run_mapper_op(&input)
                } else {
                    run_judge_op(op_name, &input)
                };
                let Some(expected) = expects.get(eid) else {
                    failures.push(format!("{name} [{eid}] missing expected"));
                    continue;
                };
                let diffs = compare_json(expected, &rust_val, &opts);
                if diffs.is_empty() {
                    passed += 1;
                } else {
                    let mut msg = format!("{name} [{eid}] op={op_name} {} diffs:", diffs.len());
                    for d in diffs.iter().take(8) {
                        msg.push_str(&format!(
                            "\n    path={} reason={} js={} rust={}",
                            d.path,
                            d.reason,
                            d.js.as_deref().unwrap_or("<missing>"),
                            d.rust.as_deref().unwrap_or("<missing>")
                        ));
                    }
                    failures.push(msg);
                }
            }
        }
    }
    if !failures.is_empty() {
        for f in failures.iter().take(40) {
            eprintln!("{f}");
        }
    }
    println!("buy-point mapper+judges ops: run={run} passed={passed} failed={}", failures.len());
    assert_eq!(failures.len(), 0, "mapper/judges fixture failures");
    assert_eq!(run, 122, "expected 122 mapper+judge ops");
    assert_eq!(passed, run);
}

#[test]
fn constants_and_responder_projection() {
    assert_eq!(DIMENSION_IDS.len(), 5);
    assert_eq!(PRICE_TREND_LEVELS.len(), 6);
    assert_eq!(ENTRY_SHAPE_LEVELS.len(), 5);
    assert_eq!(STUFFING_MAX_EQ_WALLETS, 8.0);
    assert_eq!(DUMP_EXEMPT_TOTAL_VOLUME_BNB, 20.0);
    assert_eq!(NORMAL_ENTRY_LAUNCH_PCT, 28.5);
    assert!(!CHIP_GATE_ENABLED);
    assert_eq!(PATTERN_GATE_POOR_BUCKETS, ["famous_monopoly", "one_wave_dump"]);
    assert_eq!(ENTRY_GATE_POOR_BUCKETS, ["crash", "malicious_dump"]);
    assert_eq!(HOLDER_CONCENTRATION_LEVELS, ["none", "weak", "moderate", "strong"]);
    assert_eq!(PRICE_LEVEL_LEVELS.len(), 6);
    assert_eq!(MARKET_PATTERN_LEVELS, ["famous_monopoly", "one_wave_dump", "none"]);
    assert_eq!(ASSESSMENT_LEVELS, ["good", "neutral", "poor", "insufficient"]);

    assert_eq!(BUY_POINT_FACTOR_VERSION, "BPF3");
    assert_eq!(BUY_POINT_QUESTIONS_VERSION, "BP69");
    assert_eq!(
        BUY_POINT_QUESTION_IDS,
        ["market_pattern", "entry_shape", "holder_concentration"]
    );
    for snapshot in [richer_strategy::JsVal::Null, richer_strategy::JsVal::object()] {
        let got = jval(&answer_buy_point_questions(&snapshot));
        assert_eq!(
            got,
            serde_json::json!({"answers": {}, "model": "factor@BPF3", "usage": null})
        );
    }
}

#[test]
fn mapper_gate_semantics_and_errors() {
    // stuffing 8 -> poor/stuffing_gate; 7 -> neutral/gates_passed
    let mk_anchors = |eq: f64| {
        richer_strategy::JsVal::object_pairs([("exactEqualBlockMaxWallets", richer_strategy::JsVal::Number(eq))])
    };
    let empty_answers = richer_strategy::JsVal::object();
    let a8 = mk_anchors(8.0);
    let obs8 = build_buy_point_observation(&empty_answers, Some(&a8), false).expect("obs8");
    assert_eq!(
        jval(&prop(&obs8, "assessment")),
        serde_json::json!({"bucket": "poor", "prob": null, "rule": "stuffing_gate"})
    );
    let a7 = mk_anchors(7.0);
    let obs7 = build_buy_point_observation(&empty_answers, Some(&a7), false).expect("obs7");
    assert_eq!(
        jval(&prop(&obs7, "assessment")),
        serde_json::json!({"bucket": "neutral", "prob": null, "rule": "gates_passed"})
    );

    // unknown bucket -> Error with exact message
    let answers = decode_fixture(&serde_json::json!({
        "market_pattern": {"probabilities": {"golden_point": 0.9}}
    }))
    .expect("decode");
    let err = build_buy_point_observation(&answers, None, false).expect_err("must throw");
    assert_eq!(err.name, "Error");
    assert_eq!(
        err.message,
        "题 market_pattern 未知桶名 'golden_point'（题集/映射漂移——桶域须同步）"
    );

    // empty probabilities -> TypeError exact message
    let answers = decode_fixture(&serde_json::json!({
        "price_trend": {"probabilities": {}}
    }))
    .expect("decode");
    let err = build_buy_point_observation(&answers, None, false).expect_err("must throw");
    assert_eq!(err.name, "TypeError");
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'bucket')"
    );

    // chip gate parameterised true -> poor/chip_gate 0.9
    let answers = decode_fixture(&serde_json::json!({
        "market_pattern": {"probabilities": {"none": 0.9}},
        "entry_shape": {"probabilities": {"normal_dip": 0.8}},
        "holder_concentration": {"probabilities": {"strong": 0.9}}
    }))
    .expect("decode");
    let obs_false = build_buy_point_observation(&answers, None, false).expect("false");
    assert_eq!(
        jval(&prop(&obs_false, "assessment")),
        serde_json::json!({"bucket": "neutral", "prob": null, "rule": "gates_passed"})
    );
    let obs_true = build_buy_point_observation(&answers, None, true).expect("true");
    assert_eq!(
        jval(&prop(&obs_true, "assessment")),
        serde_json::json!({"bucket": "poor", "prob": 0.9, "rule": "chip_gate"})
    );
}

#[test]
fn judges_direct_edges() {
    let bd = decode_fixture(&serde_json::json!({"chg5Pct": -2, "chg10Pct": -2,
        "secSinceSwingHigh": 100, "currentVsSwingHighPct": -5, "swingRiseSec": 0,
        "swingRisePct": 30, "recentDip5Pct": -5, "recentDip5SecAgo": 100,
        "recentDip5UnrecoveredPct": -5,
        "activity": {"nearTail10BuyN": 0, "nearTail10BuyBnb": 0, "nearTail10SellBnb": 0.5, "nearTail5BuyN": 0},
        "win": {"120": {"buyBnb": 0.05, "maxBuyBnb": 0.02, "sellBnb": 0.5}}}))
    .expect("decode");
    let got = jval(&judge_crash_numeric(&bd));
    assert_eq!(prop_str(&got, "branch"), "arm_a");
    assert_eq!(got.get("hit"), Some(&serde_json::Value::Bool(true)));

    let null_v = richer_strategy::JsVal::Null;
    assert_eq!(prop_str(&jval(&judge_malicious_dump(&null_v)), "branch"), "<null>");
    assert_eq!(prop_str(&jval(&judge_crash_form(&null_v)), "branch"), "no_snapshot");
}

fn prop_str(v: &Value, key: &str) -> String {
    match v.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) => "<null>".to_string(),
        _ => "<missing>".to_string(),
    }
}

#[test]
fn anchors_and_observation_key_order_locked_to_oracle() {
    let dir = fixtures_dir();
    let exports: Value = serde_json::from_str(
        &fs::read_to_string(dir.join("exports_constants.json")).expect("read exports"),
    )
    .expect("parse exports");
    let expected_anchor_keys: Vec<String> = exports["fixtures"][0]["expect"]["bp_meta_exports"]
        ["emptyAnchorsKeys"]
        .as_array()
        .expect("emptyAnchorsKeys")
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    let empty_answers = richer_strategy::JsVal::object();
    let obs = build_buy_point_observation(&empty_answers, None, false).expect("empty obs");
    assert_eq!(obs.keys(), vec!["dimensions", "assessment", "anchors"]);
    let dims = prop(&obs, "dimensions");
    assert_eq!(
        dims.keys(),
        vec![
            "price_trend",
            "holder_concentration",
            "price_level",
            "market_pattern",
            "entry_shape"
        ]
    );
    let anchors = prop(&obs, "anchors");
    assert_eq!(anchors.keys(), expected_anchor_keys);
    assert_eq!(anchors.keys().len(), 146);

    // projection fixture locks the same order in `anchorsKeys`
    let proj: Value = serde_json::from_str(
        &fs::read_to_string(dir.join("mapper_anchors_projection.json")).expect("read proj"),
    )
    .expect("parse proj");
    let expected_proj_keys: Vec<String> = proj["fixtures"][0]["expect"]["proj_rows_a_diff"]
        ["anchorsKeys"]
        .as_array()
        .expect("anchorsKeys")
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    assert_eq!(anchors.keys(), expected_proj_keys);
}
