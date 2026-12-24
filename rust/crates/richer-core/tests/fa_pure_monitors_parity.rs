//! `fa-pure-monitors.json` (37 cases) JS↔Rust parity + typed/value API tests.
//! QA counterexamples for the hand-written JS-equivalent regex matcher are
//! also covered here.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_core::error::RicherError;
use richer_core::fa_pure_monitors::*;
use serde_json::{json, Map, Value};

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/core")
}

fn load_fixtures(file: &str) -> Vec<Value> {
    let path = fixture_dir().join(file);
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("无法读取 fixture {}: {e}", path.display()));
    let v: Value = serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("fixture JSON 解析失败 {}: {e}", path.display()));
    let js_module = &v["jsModule"];
    assert!(
        js_module.is_string() || js_module.is_array(),
        "fixture header jsModule 须为 string 或 string[]"
    );
    v["fixtures"]
        .as_array()
        .cloned()
        .unwrap_or_else(|| panic!("fixture {} 缺少 fixtures 数组", path.display()))
}

fn opt_bool_json(v: Option<bool>) -> Value {
    match v {
        Some(b) => Value::Bool(b),
        None => Value::Null,
    }
}

fn crew_to_json(c: &BurstCrew) -> Value {
    let mut crew_set = Map::new();
    crew_set.insert(
        "$jsSet".to_string(),
        Value::Array(c.crew_set.iter().cloned().map(Value::String).collect()),
    );
    let mut m = Map::new();
    m.insert("crewSet".to_string(), Value::Object(crew_set));
    m.insert("winStartMs".to_string(), json!(c.win_start_ms));
    m.insert("winEndMs".to_string(), json!(c.win_end_ms));
    m.insert("crewBnb".to_string(), json!(c.crew_bnb));
    Value::Object(m)
}

fn opt_crew_to_json(c: Option<BurstCrew>) -> Value {
    match c {
        Some(c) => crew_to_json(&c),
        None => Value::Null,
    }
}

fn view_to_json(v: &BurstCooldownView) -> Value {
    serde_json::to_value(v).expect("serialize BurstCooldownView")
}

fn verdict_to_json(v: Option<BurstCooldownVerdictValue>) -> Value {
    match v {
        Some(v) => v.to_json_value(),
        None => Value::Null,
    }
}

fn results_json(case: &Value, f: impl Fn(&Value) -> Value) -> Value {
    let cases = case["input"]["cases"]
        .as_array()
        .expect("input.cases array");
    let results: Vec<Value> = cases
        .iter()
        .map(|c| {
            let name = c["name"].as_str().expect("case name");
            json!({"name": name, "result": f(c)})
        })
        .collect();
    json!({"results": results})
}

fn lines_object(lines: &[(&str, f64); 5]) -> Value {
    let mut m = Map::new();
    for (k, v) in lines {
        m.insert((*k).to_string(), json!(*v));
    }
    Value::Object(m)
}

fn decode_input(case: &Value, key: &str) -> JsValue {
    decode_js_value(&case[key])
}

fn eval_swings_case(case: &Value, is_fa: bool) -> Value {
    let thr = case["thrPct"].as_f64().expect("thrPct");
    if is_fa {
        detect_swings_fa_value(&decode_input(case, "arr"), thr)
    } else {
        let rel = decode_input(case, "rel");
        match detect_swings_bp_value(&rel, thr) {
            Ok(v) => v,
            Err(e) => throw_to_json(&e),
        }
    }
}

fn throw_to_json(err: &RicherError) -> Value {
    json!({"$jsThrow": {"name": err.js_name(), "message": err.to_string()}})
}

fn run_case(case: &Value) -> Value {
    let id = case["id"].as_str().unwrap_or("");
    match id {
        "burst_locate_crew_empty_and_bounds"
        | "burst_locate_crew_basic_577c" => results_json(case, |c| {
            let ring = decode_input(c, "ring");
            let t0 = c["t0Ms"].as_f64().expect("t0Ms");
            opt_crew_to_json(locate_burst_crew_value(&ring, t0))
        }),
        "burst_locate_crew_tiebreak_0x4509"
        | "burst_locate_crew_tiebreak_buy_power"
        | "burst_locate_crew_tiebreak_later_end"
        | "burst_locate_crew_sell_cluster" => {
            let inp = &case["input"];
            let ring = decode_input(inp, "ring");
            let t0 = inp["t0Ms"].as_f64().expect("t0Ms");
            opt_crew_to_json(locate_burst_crew_value(&ring, t0))
        }
        "burst_tiebreak_0x4509_view_eval" => {
            let inp = &case["input"];
            let ring = decode_input(inp, "ring");
            let arm = decode_input(inp, "arm");
            let cfg = decode_input(inp, "cfg");
            let view = build_burst_cooldown_view_value(&ring, &arm, &cfg);
            let view_json = view_to_json(&view);
            let view_js = decode_js_value(&view_json);
            let now_ms = inp["nowMs"].as_f64().expect("nowMs");
            let verdict = evaluate_burst_cooldown_value(&view_js, now_ms, &cfg);
            json!({"view": view_json, "evaluate": verdict_to_json(verdict)})
        }
        "burst_build_view_buckets_exclusions" => {
            let inp = &case["input"];
            let ring = decode_input(inp, "ring");
            let arm = decode_input(inp, "arm");
            let cfg = decode_input(inp, "cfg");
            view_to_json(&build_burst_cooldown_view_value(&ring, &arm, &cfg))
        }
        "burst_build_view_boundaries_and_rounding"
        | "burst_build_view_falsy_cfg_and_null_ring"
        | "burst_build_view_unordered_ring" => results_json(case, |c| {
            let ring = decode_input(c, "ring");
            let arm = decode_input(c, "arm");
            let cfg = decode_input(c, "cfg");
            view_to_json(&build_burst_cooldown_view_value(&ring, &arm, &cfg))
        }),
        "burst_eval_gate_order_boundaries"
        | "burst_eval_fast_line"
        | "burst_eval_reason_info_exact_and_release" => results_json(case, |c| {
            let view = decode_input(c, "view");
            let cfg = decode_input(c, "cfg");
            let now_ms = c["nowMs"].as_f64().expect("nowMs");
            verdict_to_json(evaluate_burst_cooldown_value(&view, now_ms, &cfg))
        }),
        "swings_lt2_empty"
        | "swings_dir0_tracking_no_confirm"
        | "swings_peak_and_valley_confirm"
        | "swings_f64_threshold_no_epsilon"
        | "swings_legs_tofixed2"
        | "swings_bp_adapter_ext_raw"
        | "swings_bp_adapter_ext_duplicate_index"
        | "swings_bp_adapter_ext_index_rules" => results_json(case, |c| eval_swings_case(c, false)),
        "swings_peak_priority_both_threshold"
        | "swings_peak_just_below_then_valley"
        | "swings_bp_null_throws" => eval_swings_case(&case["input"], false),
        "swings_fa_adapter_9groups" | "swings_fa_adapter_ext_normalized" => {
            results_json(case, |c| eval_swings_case(c, true))
        }
        "swings_flex_thr_8_and_callers" => {
            let constants = json!({
                "BP_SWING_THRESHOLD_PCT": BP_SWING_THRESHOLD_PCT,
                "TREND_SWING_PCT": TREND_SWING_PCT,
                "factorParams_flexFallSwingPct_default": FLEX_FALL_SWING_PCT_DEFAULT,
            });
            let results = results_json(case, |c| {
                let kind = c["kind"].as_str().expect("kind");
                match kind {
                    "fa" => eval_swings_case(c, true),
                    "bp" => eval_swings_case(c, false),
                    other => panic!("unknown swings kind {other}"),
                }
            });
            json!({"constants": constants, "results": results["results"].clone()})
        }
        "mm_shape_constants_exact" => {
            json!({
                "MM_SHAPE_LOOSE_LINES": lines_object(&MM_SHAPE_LOOSE_LINES),
                "MM_SHAPE_LOOSE_LINES_keys":
                    MM_SHAPE_LOOSE_LINES.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
                "MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT": MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
                "MM_SHAPE_LOOSE_KEYS": MM_SHAPE_LOOSE_KEYS,
                "MM_SHAPE_BROKEN_MIN_SEC": MM_SHAPE_BROKEN_MIN_SEC,
                "MM_SHAPE_EXEMPT_BUY_TYPES": MM_SHAPE_EXEMPT_BUY_TYPES,
                "MM_SHAPE_EXEMPT_BUY_TYPES_length": MM_SHAPE_EXEMPT_BUY_TYPES.len(),
                "MM_SHAPE_STRICT_LINES": lines_object(&MM_SHAPE_STRICT_LINES),
                "MM_SHAPE_STRICT_LINES_keys":
                    MM_SHAPE_STRICT_LINES.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
                "MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT": MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
                "MM_SHAPE_STRICT_KEYS": MM_SHAPE_STRICT_KEYS,
                "strictKeysEqualsLooseKeysContent": MM_SHAPE_STRICT_KEYS == MM_SHAPE_LOOSE_KEYS,
            })
        }
        "mm_shape_loose_table" | "mm_shape_loose_evidence_precedence" => {
            results_json(case, |c| opt_bool_json(is_mm_shape_alive_loose(c.get("factors"))))
        }
        "mm_shape_strict_table" | "mm_shape_strict_evidence_precedence" => {
            results_json(case, |c| opt_bool_json(is_mm_shape_alive_strict(c.get("factors"))))
        }
        "mm_shape_loose_vs_strict_same_frame" => results_json(case, |c| {
            let f = c.get("factors");
            json!({
                "loose": opt_bool_json(is_mm_shape_alive_loose(f)),
                "strict": opt_bool_json(is_mm_shape_alive_strict(f)),
            })
        }),
        "mm_shape_exempt_types_table" => results_json(case, |c| {
            json!(is_mm_shape_exempt_buy_type_value(&c["value"]))
        }),
        "mm_downside_leg_signature_table" => results_json(case, |c| {
            json!(is_mm_downside_exit_leg(c.get("leg")))
        }),
        "mm_shape_broken_min_sec" => {
            let boundary = [("2.9", 2.9), ("3.0", 3.0), ("3.1", 3.1)];
            let gte: Vec<Value> = boundary
                .iter()
                .map(|(name, value)| {
                    json!({
                        "name": name,
                        "value": value,
                        "result": *value >= MM_SHAPE_BROKEN_MIN_SEC,
                    })
                })
                .collect();
            json!({
                "MM_SHAPE_BROKEN_MIN_SEC": MM_SHAPE_BROKEN_MIN_SEC,
                "gteBoundary": gte,
            })
        }
        other => panic!("unknown fa-pure-monitors fixture id {other}"),
    }
}

#[test]
fn fa_pure_monitors_fixture_parity() {
    let fixtures = load_fixtures("fa-pure-monitors.json");
    let mut passed = 0usize;
    let mut diffs = Vec::new();
    for case in &fixtures {
        let id = case["id"].as_str().unwrap_or("<missing>");
        let actual = run_case(case);
        let expected = &case["expected"];
        let d = compare_json(expected, &actual, &CompareOptions::default());
        if d.is_empty() {
            passed += 1;
        } else {
            for diff in d.into_iter().take(8) {
                diffs.push(format!(
                    "case={id} path={} reason={} expected={} actual={}",
                    diff.path,
                    diff.reason,
                    diff.js.unwrap_or_else(|| "<missing>".into()),
                    diff.rust.unwrap_or_else(|| "<missing>".into())
                ));
            }
        }
    }
    println!(
        "[fa_pure_monitors_parity] total={} compared={} passed={} skipped=0 diffs={}",
        fixtures.len(),
        fixtures.len(),
        passed,
        diffs.len()
    );
    if !diffs.is_empty() {
        for d in diffs.iter().take(100) {
            println!("  {d}");
        }
        panic!("fa-pure-monitors parity diff(s)");
    }
    assert_eq!(passed, fixtures.len());
}

#[test]
fn burst_typed_api_and_serde_contract() {
    // typed build -> evaluate complete view (0x4509 semantics)
    let ring = vec![
        BurstCrewRow { ms: 1700000000000.0, side: "buy".into(), w: Some("c".into()), bnb: Some(0.5) },
        // beyond locate's fire+5s grace -> not a crew member, counted as absorption
        BurstCrewRow { ms: 1700000006000.0, side: "buy".into(), w: Some("a".into()), bnb: Some(0.099) },
    ];
    let arm = BurstArm { t0_ms: 1700000000000.0, own_wallets: None };
    let view = build_burst_cooldown_view(Some(&ring), &arm, &BURST_COOLDOWN_DEFAULTS);
    assert_eq!(view.crew_size, 1);
    assert_eq!(view.crew_bnb, 0.5);
    assert_eq!(view.w1_bnb, 0.099);
    assert_eq!(view.last_abs1_ms, Some(1700000006000.0));
    assert!(evaluate_burst_cooldown(Some(&view), 1700000014900.0, &BURST_COOLDOWN_DEFAULTS).is_none());
    let v = evaluate_burst_cooldown(Some(&view), 1700000015000.0, &BURST_COOLDOWN_DEFAULTS).unwrap();
    let json = serde_json::to_value(&v).unwrap();
    assert_eq!(json["action"], "sell");
    assert_eq!(json["batch"], "w1");
    assert_eq!(json["reason"], "burst 承接冷盘·批1(15s 承接不足)");
    assert_eq!(json["info"]["batch"], "w1");
    assert_eq!(json["info"]["elapsedSec"], 15);
    let top_keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(top_keys, vec!["action", "batch", "reason", "info"]);
    let info_keys: Vec<&str> = json["info"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(info_keys, vec!["batch", "w1Bnb", "w2Bnb", "crewSize", "elapsedSec"]);

    // BurstCdInfo JSON keys exact (no snake_case leak)
    let info = BurstCdInfo {
        batch: "w2-fast".into(),
        w1_bnb: 0.2,
        w2_bnb: 0.01,
        crew_size: 6,
        elapsed_sec: 23,
    };
    let info_json = serde_json::to_value(&info).unwrap();
    let keys: Vec<&str> = info_json.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys, vec!["batch", "w1Bnb", "w2Bnb", "crewSize", "elapsedSec"]);

    // `||` vs `!= null` on typed complete config (zero seconds fallback; x zero stays)
    let cfg = BurstCooldownConfig {
        check1_sec: 0.0,
        check1_min_absorb_bnb: 0.0,
        check2_confirm_sec: 8.0,
        check2_sec: 0.0,
        check2_min_absorb_bnb: 0.0,
    };
    let zero_view = BurstCooldownView {
        t0_ms: 1700000000000.0,
        crew_size: 1,
        crew_bnb: 0.0,
        w1_bnb: 0.0,
        w2_bnb: 0.0,
        w2_so_far_bnb: 0.0,
        last_abs1_ms: None,
        last_abs2_ms: None,
    };
    // c1 falls back to 15s, c2 to 30s; x1=0 retained -> w1 0 < 0 false -> release at 30s
    assert!(evaluate_burst_cooldown(Some(&zero_view), 1700000014000.0, &cfg).is_none());
    let rel = evaluate_burst_cooldown(Some(&zero_view), 1700000030000.0, &cfg).unwrap();
    let rel_json = serde_json::to_value(&rel).unwrap();
    assert_eq!(rel_json, json!({"action": "release", "reason": "burst 承接在场(30s 存活解除)"}));
    assert_eq!(rel_json.as_object().unwrap().len(), 2);

    // Value layer: view={} is truthy but elapsed NaN -> null
    let empty_view = decode_js_value(&json!({}));
    let cfg_js = decode_js_value(&serde_json::to_value(BURST_COOLDOWN_DEFAULTS).unwrap());
    assert!(evaluate_burst_cooldown_value(&empty_view, 1700000030000.0, &cfg_js).is_none());
}

#[test]
fn swings_core_ext_index_and_null_guard() {
    // Duplicate (dt, priceBnb) with different extra fields: later equal update wins.
    let pts = [(1.0, 100.0), (2.0, 120.0), (3.0, 114.0), (3.0, 114.0)];
    let r = detect_swings_core(&pts, 5.0);
    assert_eq!(r.ext_index, Some(3));
    assert_eq!(r.last_dir, Some(-1));
    assert_eq!(r.points.len(), 1);
    assert_eq!(r.points[0].kind, SwingKind::High);
    assert_eq!(r.legs, vec![SwingLeg { from_dt: 2.0, to_dt: 3.0, ampl_pct: -5.0 }]);

    // <2 guard
    let empty = detect_swings_core(&[], 5.0);
    assert_eq!(empty.last_dir, None);
    assert_eq!(empty.ext_index, None);
    assert_eq!(empty.ext, None);

    // BP null throws verbatim JS TypeError; FA null returns empty structure.
    let err = detect_swings_bp_value(&JsValue::Null, 5.0).unwrap_err();
    assert_eq!(err.js_name(), "TypeError");
    assert_eq!(err.to_string(), "Cannot read properties of null (reading 'length')");
    let fa = detect_swings_fa_value(&JsValue::Null, 5.0);
    assert_eq!(fa, json!({"points": [], "legs": [], "lastDir": null, "ext": null}));

    // Thresholds: 5/8/20 on same sequence; no epsilon on -4.999999999999989
    let seq = [(1.0, 100.0), (2.0, 90.0), (3.0, 96.0)];
    assert_eq!(detect_swings_core(&seq, 5.0).points.len(), 1);
    assert_eq!(detect_swings_core(&seq, 8.0).points.len(), 0);
    assert_eq!(detect_swings_core(&seq, 20.0).points.len(), 0);
    let no_eps = [(1.0, 100.0), (2.0, 106.0), (3.0, 100.7)];
    assert_eq!(detect_swings_core(&no_eps, 5.0).points.len(), 0);
}

#[test]
fn mm_regex_js_equivalent_counterexamples() {
    // QA-required Unicode \s / ASCII \b counterexamples.
    let pos_ok = "boughtByPointType == 'mm_early_confirm' AND ";
    assert!(is_mm_downside_exit_leg(Some(&json!({
        "condition": format!("{pos_ok}profitPercent <= -5")
    }))));
    // é is non-ASCII word -> ASCII \b holds before profitPercent
    assert!(mm_loss_drawdown_condition_matches("éprofitPercent <= 1"));
    assert!(mm_loss_drawdown_condition_matches("éprofitPercent <= -5"));
    // U+0085 is NOT JS \s
    assert!(!mm_loss_drawdown_condition_matches("profitPercent\u{0085}<= 1"));
    assert!(!mm_positive_type_condition_matches(
        "boughtByPointType\u{0085}== 'mm_early_confirm'"
    ));
    // U+FEFF IS JS \s
    assert!(mm_loss_drawdown_condition_matches("profitPercent\u{feff}<= 1"));
    assert!(mm_positive_type_condition_matches(
        "boughtByPointType\u{feff}== 'mm_early_confirm'"
    ));
    // NBSP / ideographic space / line separators / tab / newline / vertical tab
    for ws in [
        "\u{00a0}",
        "\u{3000}",
        "\u{2028}",
        "\u{2029}",
        "\t",
        "\n",
        "\u{000b}",
        "\u{000c}",
        "\r",
        " ",
    ] {
        assert!(
            mm_positive_type_condition_matches(&format!(
                "boughtByPointType{ws}=={ws}'mm_early_confirm'"
            )),
            "positive matcher rejected JS whitespace {ws:?}"
        );
        assert!(
            mm_loss_drawdown_condition_matches(&format!("profitPercent{ws}<= 1")),
            "loss matcher rejected JS whitespace {ws:?}"
        );
    }
    // fullwidth p is not ASCII p; underscore / letters are word chars (no boundary)
    assert!(!mm_loss_drawdown_condition_matches("ｐrofitPercent <= -5"));
    assert!(!mm_loss_drawdown_condition_matches("_profitPercent <= -5"));
    assert!(!mm_loss_drawdown_condition_matches("myprofitPercent <= -5"));
    assert!(!mm_loss_drawdown_condition_matches("xprofitPercent <= -5"));
    assert!(mm_loss_drawdown_condition_matches("-profitPercent <= -5"));
    // operators
    assert!(mm_loss_drawdown_condition_matches("profitPercent < -5"));
    assert!(mm_loss_drawdown_condition_matches("profitPercent<-5"));
    assert!(mm_loss_drawdown_condition_matches("drawdownFromHighestSinceLastBuy<=-10"));
    assert!(!mm_loss_drawdown_condition_matches("profitPercent = -5"));
    assert!(!mm_loss_drawdown_condition_matches("profitPercent > -5"));
    // positive type quoting / membership
    assert!(!mm_positive_type_condition_matches(
        "boughtByPointType == \"mm_early_confirm\""
    ));
    assert!(!mm_positive_type_condition_matches(
        "boughtByPointType == 'mm_early_confirmX'"
    ));
    assert!(!mm_positive_type_condition_matches(
        "boughtByPointType == 'normal'"
    ));
    assert!(!mm_positive_type_condition_matches(
        "boughtByPointType == 'market_maker_low_pit'"
    ));
    for t in [
        "market_maker_rhythm_pit",
        "mm_early_organic_momentum",
        "high_momentum_cool_turnover",
        "market_maker_regular_pit",
        "mm_early_confirm",
        "mm_early_sellpoint_block",
        "market_maker_late_pit",
        "mm_early_sellpoint_famous",
        "mm_early_sellpoint_peakcap",
        "mm_early_sellpoint_effective_buy",
        "mm_early_absorption_rebound",
        "mm_early_sellpoint",
        "mm_early_organic_absorption",
    ] {
        assert!(mm_positive_type_condition_matches(&format!(
            "boughtByPointType == '{t}'"
        )));
    }

    // condition/conditionText precedence
    assert!(!is_mm_downside_exit_leg(Some(&json!({
        "condition": "tokenAgeSec >= 3",
        "conditionText": "boughtByPointType == 'mm_early_confirm' AND profitPercent <= -5"
    }))));
    assert!(is_mm_downside_exit_leg(Some(&json!({
        "condition": 123,
        "conditionText": "boughtByPointType == 'mm_early_confirm' AND profitPercent <= -5"
    }))));
    assert!(!is_mm_downside_exit_leg(Some(&json!({
        "condition": "",
        "conditionText": "boughtByPointType == 'mm_early_confirm' AND profitPercent <= -5"
    }))));
    assert!(!is_mm_downside_exit_leg(Some(&json!({
        "condition": {},
        "conditionText": 123
    }))));
    assert!(!is_mm_downside_exit_leg(None));
    assert!(!is_mm_downside_exit_leg(Some(&Value::Null)));
}

#[test]
fn mm_shape_map_api_evidence_precedence() {
    let mut alive = HashMap::new();
    for (k, v) in [
        ("blockGapLe1Pct16", 80.0),
        ("tradesPerSecSinceLaunch", 1.5),
        ("actTotalBnb", 2.5),
        ("bundle2WalletBnbSharePct", 60.0),
        ("bundle2WalletBnbShareWinPct", 60.0),
        ("currentVsLaunchPct", 80.0),
    ] {
        alive.insert(k.to_string(), v);
    }
    assert_eq!(is_mm_shape_alive_loose_map(Some(&alive)), Some(true));
    assert_eq!(is_mm_shape_alive_strict_map(Some(&alive)), Some(true));
    assert_eq!(is_mm_shape_alive_loose_map(None), None);
    let mut missing = alive.clone();
    missing.remove("actTotalBnb");
    assert_eq!(is_mm_shape_alive_loose_map(Some(&missing)), None);
    let mut nan = alive.clone();
    nan.insert("actTotalBnb".into(), f64::NAN);
    assert_eq!(is_mm_shape_alive_loose_map(Some(&nan)), None);
    let mut broken = alive.clone();
    broken.insert("actTotalBnb".into(), 0.28);
    broken.insert("blockGapLe1Pct16".into(), 10.0);
    assert_eq!(is_mm_shape_alive_loose_map(Some(&broken)), Some(false));
    assert_eq!(is_mm_shape_alive_strict_map(Some(&broken)), Some(false));
    // Evidence precedence: broken threshold + non-finite evidence -> None
    let mut broken_nan = broken.clone();
    broken_nan.insert("currentVsLaunchPct".into(), f64::INFINITY);
    assert_eq!(is_mm_shape_alive_loose_map(Some(&broken_nan)), None);
}
const MM_REGEX_FUZZ_JS: &[(&str, bool, bool)] = &[
    ("drawdownFromHighestSinceLastBuy\u{ff50}\u{b}\u{e9}", false, false),
    ("profitPercent\u{e9}profitPercent\n-5\t<=\t1", false, false),
    ("\u{3000}\n\u{2028}\u{3000}\t", false, false),
    ("boughtByPointType''mm_early_confirm'== ", false, false),
    ("'AND'high_momentum_cool_turnover'", false, false),
    ("- 1\u{e9}>profitPercent<=\u{b}=='mm_early_confirm'", false, true),
    ("ANDboughtByPointType'high_momentum_cool_turnover'(", false, false),
    ("=(\u{2028}'market_maker_late_pit'", false, false),
    ("\u{e9}-1<drawdownFromHighestSinceLastBuy1", false, false),
    (")!=", false, false),
    ("\t\u{e9}>profitPercent\rprofitPercent\u{feff}", false, false),
    ("x--boughtByPointType=\u{b}", false, false),
    ("'mm_early_sellpoint'!=boughtByPointType''market_maker_late_pit''mm_early_sellpoint_peakcapX'", false, false),
    ("=='mm_early_organic_absorption'", false, false),
    ("0<=1drawdownFromHighestSinceLastBuy>\u{200a}\u{ff50}", false, false),
    ("'normal''mm_early_organic_absorption'", false, false),
    ("=='mm_early_sellpoint_famous'", false, false),
    ("AND!=)('mm_early_sellpoint_famous''mm_early_sellpoint_peakcapX'\u{1680}'", false, false),
    ("boughtByPointType'mm_early_sellpoint_peakcap''mm_early_confirm'('market_maker_late_pit''mm_early_sellpoint''mm_early_sellpoint_famous'", false, false),
    ("'mm_early_sellpoint_effective_buy''MM_EARLY_CONFIRM'('MM_EARLY_CONFIRM''mm_early_sellpoint''high_momentum_cool_turnover'\u{b}=", false, false),
    ("boughtByPointType\n'MM_EARLY_CONFIRM'boughtByPointType\n'mm_early_sellpoint_block''mm_early_sellpoint_block'\u{c}'mm_early_sellpoint_effective_buy'", false, false),
    ("'market_maker_regular_pit'\"('market_maker_regular_pit'''mm_early_absorption_rebound'boughtByPointType", false, false),
    ("'mm_early_sellpoint_effective_buy''mm_early_sellpoint_famous''mm_early_sellpoint_famous'!='market_maker_late_pit''mm_early_confirm'", false, false),
    ("''mm_early_sellpoint_block'=='mm_early_sellpoint'", false, false),
    ("\t<=\n=\u{c}<", false, false),
    ("xprofitPercent\u{85}drawdownFromHighestSinceLastBuy\u{b}", false, false),
    ("-5\u{200b}!=\u{85}=mydrawdownFromHighestSinceLastBuy", false, false),
    ("'mm_early_sellpoint_peakcap''mm_early_organic_momentum'boughtByPointType'normal')'MM_EARLY_CONFIRM'", false, false),
    ("\n'mm_early_sellpoint_effective_buy''mm_early_sellpoint_famous''mm_early_sellpoint_peakcap'", false, false),
    ("'mm_early_organic_absorption''mm_early_sellpoint_effective_buy'AND'mm_early_organic_momentum''market_maker_rhythm_pit'\u{1680}(", false, false),
    ("\u{2028}\u{e9}", false, false),
    ("'mm_early_sellpoint_peakcap''MM_EARLY_CONFIRM''MM_EARLY_CONFIRM'boughtByPointType", false, false),
    ("'MM_EARLY_CONFIRM''market_maker_rhythm_pit'\n", false, false),
    ("'MM_EARLY_CONFIRM''high_momentum_cool_turnover'\u{205f}'mm_early_sellpoint_effective_buy'", false, false),
    ("=='mm_early_confirm' \u{b}1\u{200b}\u{feff}", false, false),
    ("1\u{feff}\u{b}\u{200a}0", false, false),
    ("11\u{3000}\u{3000}", false, false),
    ("'MM_EARLY_CONFIRM'boughtByPointType'mm_early_confirm''mm_early_sellpoint_famous''high_momentum_cool_turnover'''mm_early_sellpoint_effective_buy'", false, false),
    ("'MM_EARLY_CONFIRM''normal''market_maker_rhythm_pit'==\u{1680}'mm_early_sellpoint_famous'", false, false),
    ("()'MM_EARLY_CONFIRM'== \u{2028}!=", false, false),
    ("\u{3000}\u{200b}<my1\u{b}0", false, false),
    (">\u{a0}drawdownFromHighestSinceLastBuy<=1>", false, true),
    ("\u{ff50}1", false, false),
    ("\t<=1", false, false),
    ("profitPercent ", false, false),
    ("'mm_early_organic_momentum'boughtByPointType)'mm_early_organic_momentum'", false, false),
    ("'mm_early_organic_momentum'boughtByPointTypeboughtByPointTypeboughtByPointType'mm_early_sellpoint''mm_early_sellpoint_effective_buy'", false, false),
    ("=='market_maker_rhythm_pit'\u{feff}'mm_early_confirm'", false, false),
    ("\u{200b}my\u{3000}-<\n<=", false, false),
    ("('mm_early_confirm'\"", false, false),
    ("AND<=\t!=\u{ff50}=='mm_early_confirm'-", false, false),
    ("'normal'boughtByPointType'market_maker_low_pit''mm_early_organic_absorption'==( ", false, false),
    (")'normal'==AND'mm_early_sellpoint_peakcap'='mm_early_sellpoint_peakcapX'", false, false),
    ("\u{b}\n\u{a0}\u{ff50}\u{200b}\n=\u{3000}=='mm_early_confirm'", false, false),
    ("\u{3000}profitPercent<\u{200b}\u{2028}!=", false, true),
    ("xprofitPercent0", false, false),
    ("'high_momentum_cool_turnover'!='market_maker_regular_pit''MM_EARLY_CONFIRM'", false, false),
    ("='market_maker_low_pit''market_maker_low_pit''market_maker_regular_pit''MM_EARLY_CONFIRM''mm_early_absorption_rebound' \u{200a}!=", false, false),
    ("\u{feff}\u{2028}profitPercent\u{a0}1", false, false),
    ("\u{c}boughtByPointType\u{205f}profitPercent", false, false),
    (")== \r\"", false, false),
    ("\"'mm_early_sellpoint'=='mm_early_sellpoint_block''market_maker_regular_pit''market_maker_regular_pit'boughtByPointType", false, false),
    ("  <=\u{ff50}drawdownFromHighestSinceLastBuyprofitPercent", false, false),
    ("'mm_early_sellpoint_famous' 'high_momentum_cool_turnover''mm_early_sellpoint_peakcap'", false, false),
    ("'high_momentum_cool_turnover''mm_early_sellpoint_block''MM_EARLY_CONFIRM')", false, false),
    ("!='''MM_EARLY_CONFIRM'==\u{205f}\"", false, false),
    ("drawdownFromHighestSinceLastBuy0_ \u{3000}drawdownFromHighestSinceLastBuy", false, false),
    ("\u{b}drawdownFromHighestSinceLastBuy\u{e9}", false, false),
    ("-\r=='mm_early_confirm'xx\u{b}\u{e9}", false, false),
    ("'mm_early_organic_absorption''normal''mm_early_sellpoint_peakcap''market_maker_regular_pit''", false, false),
    ("x<=\t", false, false),
    ("\"='market_maker_low_pit'x\n\u{a0}'mm_early_sellpoint'", false, false),
    ("\u{a0}\u{200b}profitPercent<=-5!=", false, true),
    ("my>", false, false),
    ("==\"'mm_early_sellpoint''mm_early_confirm''market_maker_low_pit'", false, false),
    ("\u{feff}_\u{2028}boughtByPointType\u{a0}>", false, false),
    ("=='mm_early_confirm'\n\u{3000}xprofitPercent\u{e9} ", false, false),
    ("profitPercentdrawdownFromHighestSinceLastBuyboughtByPointType", false, false),
    ("'mm_early_sellpoint_famous''mm_early_sellpoint_peakcapX''mm_early_organic_absorption'\n ", false, false),
    (")'mm_early_confirm''market_maker_late_pit''market_maker_late_pit''mm_early_sellpoint_block'", false, false),
    ("1\u{b}<=\u{a0}\u{85}-", false, false),
    ("=='mm_early_organic_absorption'boughtByPointType'mm_early_confirm'\u{1680}x", false, false),
    ("'mm_early_sellpoint_effective_buy'\n", false, false),
    ("AND\u{b}\u{85}1\u{e9}", false, false),
    ("'mm_early_sellpoint_peakcapX''mm_early_sellpoint_peakcap''market_maker_rhythm_pit'!===", false, false),
    ("\n'market_maker_late_pit''high_momentum_cool_turnover'=='market_maker_late_pit'", false, false),
    ("\u{ff50}\u{e9}\u{3000}\u{ff50}", false, false),
    ("'mm_early_sellpoint_effective_buy'=='market_maker_rhythm_pit'x'mm_early_sellpoint_effective_buy'\u{c}(", false, false),
    ("'market_maker_rhythm_pit''normal'!='normal'", false, false),
    ("\u{e9}\u{a0}\r\tprofitPercent\n", false, false),
    ("\"==", false, false),
    ("AND!=", false, false),
    ("'mm_early_sellpoint_peakcapX''mm_early_sellpoint_effective_buy'", false, false),
    ("((boughtByPointTypeboughtByPointTypeboughtByPointType'mm_early_sellpoint_famous'boughtByPointType", false, false),
    (" 'mm_early_sellpoint_effective_buy''mm_early_confirm''mm_early_sellpoint')x", false, false),
    (" <=\u{200b}!=my\u{2029}<=", false, false),
    ("=='MM_EARLY_CONFIRM''market_maker_low_pit'boughtByPointType)", false, false),
    ("'normal''normal''mm_early_sellpoint_effective_buy'", false, false),
    ("\nprofitPercentAND", false, false),
    ("\u{feff}drawdownFromHighestSinceLastBuy=x -5\u{3000}\t", false, false),
    ("'market_maker_low_pit'==\"", false, false),
    ("<=\u{3000}\u{c}", false, false),
    ("'market_maker_regular_pit'=(boughtByPointTypeboughtByPointType\u{2028}'mm_early_sellpoint_peakcap'", false, false),
    ("\u{2028}\u{b} \u{feff}", false, false),
    ("\n\n\u{3000}'mm_early_confirm'", false, false),
    (" -5\u{b}", false, false),
    ("\u{200b}\u{200b}_-<=\u{1680}\t", false, false),
    ("\n'MM_EARLY_CONFIRM'boughtByPointType'market_maker_rhythm_pit'AND'mm_early_sellpoint''mm_early_confirm'\u{c}'mm_early_sellpoint_famous'", false, false),
    ("__<\r>\t\u{feff}\rmy", false, false),
    ("x== )'market_maker_regular_pit''market_maker_low_pit'", false, false),
    ("'market_maker_rhythm_pit''mm_early_sellpoint_peakcap'=='mm_early_sellpoint''market_maker_late_pit'!=", false, false),
    ("\u{ff50}\u{3000}!=profitPercent\u{205f}\u{feff}", false, false),
    ("\u{b}\u{b}1-5\u{2028}\u{e9}", false, false),
    ("xboughtByPointType \n", false, false),
    ("'mm_early_sellpoint''mm_early_sellpoint_block''mm_early_sellpoint_block' ''mm_early_sellpoint_block'\u{2028}'mm_early_sellpoint_block'", false, false),
    ("AND'MM_EARLY_CONFIRM'=='high_momentum_cool_turnover'\u{c}=", false, false),
    ("'mm_early_sellpoint''high_momentum_cool_turnover')'mm_early_sellpoint''MM_EARLY_CONFIRM'\u{2028}'mm_early_organic_absorption'", false, false),
    ("'mm_early_absorption_rebound''mm_early_confirm''normal'x'mm_early_sellpoint_peakcap'AND", false, false),
    ("'market_maker_rhythm_pit''mm_early_sellpoint_block'", false, false),
    ("\n'mm_early_confirm'\u{200a}==", false, false),
    ("_\u{200b}-=\u{e9}profitPercentprofitPercent\u{202f}\u{b}", false, false),
    ("'market_maker_regular_pit''MM_EARLY_CONFIRM''mm_early_sellpoint_famous'\n'market_maker_regular_pit'", false, false),
    ("=='mm_early_sellpoint_block''mm_early_absorption_rebound''mm_early_sellpoint_peakcapX''mm_early_organic_absorption''market_maker_late_pit'", false, false),
    ("=-5AND\u{1680}<=", false, false),
    ("ANDboughtByPointTypeAND\u{c}'market_maker_regular_pit'", false, false),
    ("(=='market_maker_late_pit'\n'mm_early_sellpoint_peakcap'", false, false),
    ("\nboughtByPointType", false, false),
    ("-5\u{3000} \u{85}\u{3000}>", false, false),
    ("\u{feff}<-\u{b}\u{a0}-5\u{2000}\u{feff}", false, false),
    ("-profitPercent-profitPercent=='mm_early_confirm'\u{200a}\u{a0}", false, false),
    ("AND!='mm_early_absorption_rebound''mm_early_sellpoint_peakcapX'=boughtByPointType\n 'mm_early_absorption_rebound'", false, false),
    ("'mm_early_absorption_rebound'!=", false, false),
    ("'mm_early_absorption_rebound''mm_early_sellpoint'\"'mm_early_sellpoint_effective_buy'", false, false),
    (" \u{e9}\u{200b}", false, false),
    ("))'mm_early_absorption_rebound'='normal''mm_early_sellpoint_block'", false, false),
    ("'mm_early_sellpoint_famous''mm_early_sellpoint_peakcap'boughtByPointType \n'mm_early_organic_absorption'x\u{205f}'mm_early_sellpoint_peakcapX'", false, false),
    ("'mm_early_absorption_rebound'ANDboughtByPointType= \u{c}'normal'", false, false),
    ("\u{3000}\u{ff50}", false, false),
    ("!=\n boughtByPointType!='mm_early_sellpoint_block'", false, false),
    ("profitPercent\u{feff}<=\u{a0}\n\u{a0}<=drawdownFromHighestSinceLastBuy", false, true),
    ("\u{a0}\u{2028}boughtByPointType\u{200b}AND\u{b}", false, false),
    ("myprofitPercent\u{b}", false, false),
    ("\u{e9}\u{a0}\u{feff}\u{3000}=='mm_early_confirm'", false, false),
    ("-5boughtByPointType=\u{a0}=='mm_early_confirm'\u{a0}", false, false),
    ("'mm_early_sellpoint_effective_buy'('mm_early_sellpoint_famous''MM_EARLY_CONFIRM''mm_early_sellpoint_effective_buy''market_maker_rhythm_pit'", false, false),
    ("'market_maker_low_pit''mm_early_sellpoint_block''market_maker_late_pit'", false, false),
    ("=='mm_early_sellpoint''mm_early_confirm''mm_early_sellpoint_famous'boughtByPointType\u{c}'mm_early_sellpoint_peakcap'", false, false),
    ("\r\t0\u{feff}", false, false),
    ("\u{e9}profitPercentx\u{3000}", false, false),
    ("0!=\u{a0}<=ANDprofitPercent\u{feff}", false, false),
    (">>drawdownFromHighestSinceLastBuyprofitPercent-\u{b}!=\u{2029}my", false, false),
    ("'mm_early_confirm'='high_momentum_cool_turnover'='market_maker_rhythm_pit''mm_early_sellpoint''high_momentum_cool_turnover'\u{205f}'mm_early_sellpoint'", false, false),
    ("!=='mm_early_sellpoint_famous''mm_early_sellpoint_peakcap''mm_early_sellpoint_block'\u{2029}'market_maker_low_pit'", false, false),
    ("boughtByPointType'mm_early_sellpoint_famous''MM_EARLY_CONFIRM''normal''normal''normal'\"\r'market_maker_rhythm_pit'", false, false),
    ("\u{b}profitPercentx\u{c}\u{ff50}", false, false),
    ("'normal'boughtByPointType='mm_early_sellpoint_block'('mm_early_sellpoint_famous'", false, false),
    ("\r ", false, false),
    ("profitPercentprofitPercent\u{3000}>\u{200b}1!=", false, false),
    ("'mm_early_confirm''mm_early_sellpoint_peakcapX''high_momentum_cool_turnover' 'mm_early_sellpoint'\u{feff}'market_maker_regular_pit'", false, false),
    ("boughtByPointType'mm_early_confirm'boughtByPointType'mm_early_sellpoint_effective_buy'==", false, false),
    ("'mm_early_sellpoint_peakcapX''high_momentum_cool_turnover''mm_early_sellpoint_block' x", false, false),
    ("drawdownFromHighestSinceLastBuy\u{85} _", false, false),
    ("'mm_early_absorption_rebound''\u{202f}'MM_EARLY_CONFIRM'", false, false),
    ("x)))('market_maker_regular_pit''mm_early_sellpoint_peakcapX'", false, false),
    ("profitPercent\u{85}\r", false, false),
    ("!=\u{feff}drawdownFromHighestSinceLastBuyxboughtByPointTypemy", false, false),
    ("\u{c}<=0\u{202f}profitPercent", false, false),
    ("\"'mm_early_organic_absorption'AND'market_maker_late_pit'\t!=", false, false),
    ("'market_maker_regular_pit''boughtByPointType'market_maker_late_pit''mm_early_sellpoint'\u{205f}'mm_early_confirm'", false, false),
    ("'mm_early_sellpoint_peakcap')'market_maker_late_pit'x'market_maker_low_pit' ", false, false),
    ("\u{e9}\r\u{a0}", false, false),
    ("-drawdownFromHighestSinceLastBuy", false, false),
    (" \u{b}\u{ff50}profitPercent\rx", false, false),
    ("'market_maker_low_pit'==", false, false),
    ("=>boughtByPointType\u{a0}\u{c}drawdownFromHighestSinceLastBuy<", false, true),
    ("='mm_early_sellpoint_block'\r'mm_early_absorption_rebound'", false, false),
    ("'mm_early_sellpoint''mm_early_absorption_rebound''market_maker_low_pit'''mm_early_sellpoint_peakcap''high_momentum_cool_turnover'\n'market_maker_regular_pit'", false, false),
    ("x\u{feff}\r\n", false, false),
    ("= \u{200a}0", false, false),
    ("'market_maker_late_pit''mm_early_sellpoint_effective_buy'", false, false),
    ("boughtByPointType=='mm_early_sellpoint_effective_buy'profitPercent<= -5", true, true),
    ("profitPercent\u{1680}<=\u{202f}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\u{b}<\u{2000}0", false, true),
    ("boughtByPointType== 'mm_early_confirm' profitPercent < = -5", true, true),
    ("boughtByPointType\u{a0}==\u{200a}'mm_early_sellpoint_famous'\u{1d}profitPercent\u{a0}<= -5", true, true),
    ("profitPercent\t<=\u{3000}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\u{205f}<0", false, true),
    ("boughtByPointType==\r'mm_early_sellpoint'\rprofitPercent\r< = -5", true, true),
    ("boughtByPointType\u{feff}=='high_momentum_cool_turnover'profitPercent\u{feff}<= -5", true, true),
    ("\u{1d}profitPercent\u{2000}<=-5", false, true),
    ("\u{1f}drawdownFromHighestSinceLastBuy\t<\u{200a}0", false, true),
    ("boughtByPointType\u{180e}==\u{1680}'mm_early_sellpoint_famous'\u{1680}profitPercent\u{1680}< = -5", false, true),
    ("boughtByPointType\u{feff}==\u{feff}'mm_early_sellpoint_block'profitPercent\u{feff}<= -5", true, true),
    ("profitPercent\u{200a}<=\u{c}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\u{c}<\u{1680}0", false, true),
    ("boughtByPointType\u{1e}=='mm_early_organic_momentum'profitPercent< = -5", false, true),
    ("boughtByPointType==\u{2028}'mm_early_confirm'profitPercent<= -5", true, true),
    ("profitPercent\u{c}<=\n-5", false, true),
    ("drawdownFromHighestSinceLastBuy\u{b}<\u{c}0", false, true),
    ("boughtByPointType==\u{200a}'mm_early_sellpoint_famous'\u{200a}profitPercent\u{200a}< = -5", true, true),
    ("boughtByPointType\u{2028}==\u{200a}'mm_early_organic_absorption'\u{1d}profitPercent\u{2028}<= -5", true, true),
    ("profitPercent\u{feff}<=\u{202f}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\u{205f}<\u{3000}0", false, true),
    ("boughtByPointType\u{85}==\u{200a}'mm_early_sellpoint_block'\u{200a}profitPercent\u{200a}< = -5", false, true),
    ("boughtByPointType\u{1680}== 'mm_early_sellpoint_famous'profitPercent\u{1680}<= -5", true, true),
    ("\u{1c}profitPercent\u{2028}<=\u{3000}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\r< 0", false, true),
    ("boughtByPointType==\u{a0}'mm_early_absorption_rebound'\u{a0}profitPercent\u{a0}< = -5", true, true),
    ("boughtByPointType\u{1680}==\u{b}'mm_early_sellpoint_famous'profitPercent\u{1680}<= -5", true, true),
    ("profitPercent<=\u{a0}-5", false, true),
    ("\u{1e}drawdownFromHighestSinceLastBuy\u{1680}<\u{200a}0", false, true),
    ("boughtByPointType\u{1f}=='mm_early_sellpoint_effective_buy'profitPercent< = -5", false, true),
    ("boughtByPointType==\u{feff}'mm_early_absorption_rebound'profitPercent<= -5", true, true),
    ("profitPercent<=\u{b}-5", false, true),
    ("\u{1c}drawdownFromHighestSinceLastBuy\u{b}<\u{2028}0", false, true),
    ("boughtByPointType\u{85}=='mm_early_sellpoint_famous'profitPercent< = -5", false, true),
    ("boughtByPointType\r==\u{2029}'market_maker_late_pit'profitPercent\r<= -5", true, true),
    ("profitPercent<=\u{1680}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\n<\u{3000}0", false, true),
    ("boughtByPointType=='mm_early_sellpoint'profitPercent< = -5", true, true),
    ("boughtByPointType\r==\u{2029}'market_maker_rhythm_pit'profitPercent\r<= -5", true, true),
    ("\u{1d}profitPercent\u{b}<=\u{2000}-5", false, true),
    ("drawdownFromHighestSinceLastBuy<\u{2028}0", false, true),
    ("boughtByPointType==\u{b}'mm_early_sellpoint'\u{b}profitPercent\u{b}< = -5", true, true),
    ("boughtByPointType\u{1680}==\u{b}'mm_early_sellpoint_famous'profitPercent\u{1680}<= -5", true, true),
    ("profitPercent\u{feff}<=-5", false, true),
    ("drawdownFromHighestSinceLastBuy\t<\u{2029}0", false, true),
    ("boughtByPointType==\u{c}'market_maker_late_pit'\u{c}profitPercent\u{c}< = -5", true, true),
    ("boughtByPointType\t==\u{205f}'mm_early_organic_absorption'profitPercent\t<= -5", true, true),
    ("profitPercent\u{b}<=\u{200a}-5", false, true),
    ("drawdownFromHighestSinceLastBuy\t<\r0", false, true),
    ("boughtByPointType=='mm_early_sellpoint_effective_buy'profitPercent< = -5", true, true),
    ("boughtByPointType\t==\t'mm_early_sellpoint_effective_buy'profitPercent\t<= -5", true, true),
    ("profitPercent\u{1680}<=-5", false, true),
    ("drawdownFromHighestSinceLastBuy\t<\r0", false, true),
    ("boughtByPointType==\u{202f}'mm_early_sellpoint_effective_buy'\u{202f}profitPercent\u{202f}< = -5", true, true),
    ("boughtByPointType\u{b}=='mm_early_sellpoint_peakcap'profitPercent\u{b}<= -5", true, true),
    ("\u{200b}profitPercent<=-5", false, true),
    ("drawdownFromHighestSinceLastBuy\u{202f}<\u{3000}0", false, true),
    ("boughtByPointType==\t'high_momentum_cool_turnover'\tprofitPercent\t< = -5", true, true),
    ("=='mm_early_confirm'(a", false, false),
    ("profitPercent)\u{3000}1a\u{feff}", false, false),
    ("Y!", false, false),
    ("\u{e9}profitPercent=='mm_early_confirm'c(Z\u{85}_\t\u{3000}X>", false, false),
    ("\u{85}bZ\na>'\n1", false, false),
    ("9", false, false),
    ("\"\u{e9}\u{e9}(cc>\u{ff50}\u{e9}'", false, false),
    ("\u{85}_\u{4e2d}<()\u{85}", false, false),
    ("\u{feff}X\u{2028}Y<(bY", false, false),
    ("boughtByPointTypeXdrawdownFromHighestSinceLastBuy\u{1f600})profitPercent\"X ')>", false, false),
    (")\u{1f600}\u{2028}\u{85}", false, false),
    ("\"X\n\u{2028}(Z9!(\t", false, false),
    ("\u{4e2d}\u{ff50}boughtByPointType'_(Za\u{a0}profitPercent9X", false, false),
    ("X\u{4e2d}=\n0!X", false, false),
    ("_>!", false, false),
    ("9\u{85}\n_drawdownFromHighestSinceLastBuy\u{2028}')\u{2028}\u{4e2d}\u{85}<", false, false),
    ("=='mm_early_confirm'X_\u{3000}='>a(\u{4e2d}", false, false),
    ("Y9'\u{200b}XY( ", false, false),
    ("\u{2028}\u{85}10=='mm_early_confirm'a!0 b", false, false),
    ("drawdownFromHighestSinceLastBuy\u{200b}\"(\u{1f600}\u{3000}profitPercent\u{2028}'=='mm_early_confirm'<drawdownFromHighestSinceLastBuy", false, false),
    (" \u{feff}'\n\u{1f600}\u{a0}\u{200b}boughtByPointType", false, false),
    ("drawdownFromHighestSinceLastBuy)\u{ff50}\u{1f600}<)\u{4e2d}0)\u{2028} b", false, false),
    ("(=='mm_early_confirm'\tZ\u{1f600}\u{3000}", false, false),
    ("XboughtByPointType \u{2028}a1drawdownFromHighestSinceLastBuy", false, false),
    ("(_\u{feff}Y>\" \t(", false, false),
    ("b\u{2028}=='mm_early_confirm'X =\u{2028}>", false, false),
    (" '\u{4e2d}\u{2028}\u{a0}bba\u{1f600}", false, false),
    ("<", false, false),
    ("<\u{ff50}0boughtByPointType\u{1f600}", false, false),
    ("==ZZ'\u{1f600}drawdownFromHighestSinceLastBuy<", false, true),
    ("drawdownFromHighestSinceLastBuya=='mm_early_confirm'\u{feff}1_boughtByPointType\u{4e2d}=", false, false),
    ("0\u{1f600}<1\t!\u{a0}", false, false),
    ("=='mm_early_confirm'_drawdownFromHighestSinceLastBuy\u{2028}\u{1f600}Z9X\u{1f600}Y", false, false),
    (")Ya1", false, false),
    ("\u{feff}X\u{a0}(=='mm_early_confirm' ", false, false),
    ("\u{ff50}>'0=1boughtByPointType", false, false),
    ("boughtByPointType\u{3000}\u{200b}\u{e9}X\u{85}\u{4e2d}\u{3000}\u{1f600}\u{200b}", false, false),
    ("Y\t!=_\u{a0}\u{feff}\u{a0}<1profitPercentprofitPercent", false, false),
    (" ", false, false),
    ("\u{3000}!(", false, false),
    ("XdrawdownFromHighestSinceLastBuy\u{4e2d}", false, false),
    ("\u{e9}profitPercent9\u{e9}<\u{ff50}\u{3000}\"", false, false),
    (" ", false, false),
    ("\"\"0c", false, false),
    ("c\u{2028}Y", false, false),
    ("\u{2028}profitPercent\u{2028}\u{e9}\n1a \"", false, false),
    ("<>\u{200b}", false, false),
    ("Z", false, false),
    ("YX9", false, false),
    ("drawdownFromHighestSinceLastBuy \u{a0}Y)\u{feff}1>Z\u{e9}", false, false),
    ("\u{4e2d}=", false, false),
    ("=='mm_early_confirm'(=profitPercent\u{a0}c", false, false),
    ("'\u{200b}c", false, false),
    ("\u{85}", false, false),
    ("\u{e9}Z\u{a0})a9=profitPercent", false, false),
    ("a", false, false),
    ("!b1boughtByPointType\u{feff} =\u{1f600}0=", false, false),
    ("Y\u{200b}cprofitPercent!a\u{3000}\u{ff50}", false, false),
    (">11drawdownFromHighestSinceLastBuy", false, false),
    ("=\u{1f600}\"", false, false),
    ("=>a_\u{ff50})\n", false, false),
    ("Z1a \u{4e2d}", false, false),
    ("1\u{feff} profitPercent\u{e9}0!((\t", false, false),
    ("\u{85}\u{85}\t\u{3000}\u{a0}\u{feff}'a\u{200b}profitPercent", false, false),
    ("'()profitPercentX", false, false),
    ("=='mm_early_confirm'profitPercent\u{200b}_\"\u{3000} \u{ff50}", false, false),
    (")<!\"9boughtByPointType\u{2028}=='mm_early_confirm'\"_\t", true, false),
    ("1\u{1f600}", false, false),
    ("'\u{1f600}profitPercent", false, false),
    ("b9=='mm_early_confirm'''Zb >boughtByPointType\u{a0}", false, false),
    (")", false, false),
    ("\u{4e2d}\u{1f600}_", false, false),
    ("\u{ff50}1=='mm_early_confirm'\u{a0}a\u{e9}\u{85}profitPercent", false, false),
    ("\u{1f600}9'0<!a", false, false),
    ("!\u{ff50}1!boughtByPointTypeY", false, false),
    ("\u{e9}<", false, false),
    ("\u{2028}0", false, false),
    ("ZZ_", false, false),
    ("drawdownFromHighestSinceLastBuydrawdownFromHighestSinceLastBuy\u{85}Z\u{a0}\tX _", false, false),
    ("boughtByPointType\u{3000}\nZ_>\u{a0}", false, false),

];

/// Deterministic differential fuzz corpus recorded with Node v23.4.0 against
/// the actual JS regexes:
///   POS = new RegExp(`boughtByPointType\\s*==\\s*'(?:${MARKET_MAKER_BUY_TYPES.join('|')})'`)
///   LOSS = /\b(?:profitPercent|drawdownFromHighestSinceLastBuy)\s*<=?/
/// (fixed mulberry32 seed 0xC0FFEE123; 320 texts covering Unicode whitespace,
/// non-ASCII prefixes, quotes/operators/types, random unicode).
#[test]
fn mm_regex_diff_fuzz_vs_js() {
    assert_eq!(MM_REGEX_FUZZ_JS.len(), 320);
    for (i, (text, exp_pos, exp_loss)) in MM_REGEX_FUZZ_JS.iter().enumerate() {
        let got_pos = mm_positive_type_condition_matches(text);
        let got_loss = mm_loss_drawdown_condition_matches(text);
        assert_eq!(
            got_pos, *exp_pos,
            "positive matcher fuzz mismatch at #{i}: text={text:?} js={exp_pos} rust={got_pos}"
        );
        assert_eq!(
            got_loss, *exp_loss,
            "loss matcher fuzz mismatch at #{i}: text={text:?} js={exp_loss} rust={got_loss}"
        );
    }
}


#[test]
fn n2_swings_nonfinite_output_encoding() {
    // QA N2: non-finite amplPct/price must remain `$jsNumber` markers (not
    // serde_json null). Expected JSON recorded with Node v23.4.0 +
    // `core-fixture-codec.cjs` encode(actual JS detectSwings output).
    let cases: Vec<(Value, Value)> = vec![
        (
            json!([
                {"dt": 1, "priceBnb": 100},
                {"dt": 2, "priceBnb": 120},
                {"dt": 3, "priceBnb": 114},
                {"dt": 4, "priceBnb": 0},
                {"dt": 5, "priceBnb": 50}
            ]),
            json!({
                "points": [
                    {"dt": 2, "price": 120, "kind": "high"},
                    {"dt": 4, "price": 0, "kind": "low"}
                ],
                "legs": [
                    {"fromDt": 2, "toDt": 4, "amplPct": -100},
                    {"fromDt": 4, "toDt": 5, "amplPct": {"$jsNumber": "Infinity"}}
                ],
                "lastDir": 1,
                "ext": {"dt": 5, "priceBnb": 50}
            }),
        ),
        (
            json!([
                {"dt": 1, "priceBnb": 0},
                {"dt": 2, "priceBnb": -1},
                {"dt": 3, "priceBnb": -0.5}
            ]),
            json!({
                "points": [{"dt": 1, "price": 0, "kind": "high"}],
                "legs": [
                    {"fromDt": 1, "toDt": 3, "amplPct": {"$jsNumber": "-Infinity"}}
                ],
                "lastDir": -1,
                "ext": {"dt": 3, "priceBnb": -0.5}
            }),
        ),
        (
            json!([
                {"dt": 1, "priceBnb": {"$jsNumber": "Infinity"}},
                {"dt": 2, "priceBnb": -1},
                {"dt": 3, "priceBnb": 0},
                {"dt": 4, "priceBnb": {"$jsNumber": "-Infinity"}, "tag": "extra"}
            ]),
            json!({
                "points": [
                    {"dt": 1, "price": {"$jsNumber": "Infinity"}, "kind": "high"}
                ],
                "legs": [
                    {"fromDt": 1, "toDt": 4, "amplPct": {"$jsNumber": "NaN"}}
                ],
                "lastDir": -1,
                "ext": {"dt": 4, "priceBnb": {"$jsNumber": "-Infinity"}, "tag": "extra"}
            }),
        ),
    ];
    for (i, (rel_json, expected)) in cases.iter().enumerate() {
        let rel = decode_js_value(rel_json);
        let actual = detect_swings_bp_value(&rel, 5.0).expect("bp adapter ok");
        let diffs = compare_json(expected, &actual, &CompareOptions::default());
        assert!(
            diffs.is_empty(),
            "swings nonfinite case #{i} diff: {:?} expected={expected} actual={actual}",
            diffs
        );
    }

    // FA adapter: same sequence, normalized ext and markers preserved.
    let arr = decode_js_value(&json!([
        {"ts": 1, "price": 100, "tag": "a"},
        {"ts": 2, "price": 120, "tag": "b"},
        {"ts": 3, "price": 114, "tag": "c"},
        {"ts": 4, "price": 0, "tag": "d"},
        {"ts": 5, "price": 50, "tag": "e"}
    ]));
    let fa_actual = detect_swings_fa_value(&arr, 5.0);
    let fa_expected = json!({
        "points": [
            {"dt": 2, "price": 120, "kind": "high"},
            {"dt": 4, "price": 0, "kind": "low"}
        ],
        "legs": [
            {"fromDt": 2, "toDt": 4, "amplPct": -100},
            {"fromDt": 4, "toDt": 5, "amplPct": {"$jsNumber": "Infinity"}}
        ],
        "lastDir": 1,
        "ext": {"dt": 5, "priceBnb": 50}
    });
    let diffs = compare_json(&fa_expected, &fa_actual, &CompareOptions::default());
    assert!(diffs.is_empty(), "FA nonfinite diff: {:?} actual={fa_actual}", diffs);
}

#[test]
fn n2_burst_partial_view_js_semantics() {
    // QA N2: partial / NaN views follow JS exactly. Expected JSON recorded
    // with Node v23.4.0 + `core-fixture-codec.cjs` encode(actual JS
    // evaluateBurstCooldown output) on BURST_COOLDOWN_DEFAULTS.
    let defaults = decode_js_value(&serde_json::to_value(BURST_COOLDOWN_DEFAULTS).unwrap());
    let t0 = 1_700_000_000_000.0_f64;
    let cases: Vec<(Value, f64, Value)> = vec![
        (
            json!({"crewSize": 7, "w1Bnb": 0.05, "w2Bnb": 0, "w2SoFarBnb": 0, "lastAbs1Ms": null, "lastAbs2Ms": null}),
            t0 + 15_000.0,
            json!({
                "action": "sell", "batch": "w1",
                "reason": "burst 承接冷盘·批1(15s 承接不足)",
                "info": {"batch": "w1", "w1Bnb": 0.05, "w2Bnb": 0, "crewSize": 7,
                         "elapsedSec": {"$jsNumber": "NaN"}}
            }),
        ),
        (
            json!({"w1Bnb": 0.05}),
            t0 + 15_000.0,
            json!({
                "action": "sell", "batch": "w1",
                "reason": "burst 承接冷盘·批1(15s 承接不足)",
                "info": {"batch": "w1", "w1Bnb": 0.05,
                         "w2Bnb": {"$jsUndefined": true},
                         "crewSize": {"$jsUndefined": true},
                         "elapsedSec": {"$jsNumber": "NaN"}}
            }),
        ),
        (
            json!({"w1Bnb": null}),
            t0 + 15_000.0,
            json!({
                "action": "sell", "batch": "w1",
                "reason": "burst 承接冷盘·批1(15s 承接不足)",
                "info": {"batch": "w1", "w1Bnb": null,
                         "w2Bnb": {"$jsUndefined": true},
                         "crewSize": {"$jsUndefined": true},
                         "elapsedSec": {"$jsNumber": "NaN"}}
            }),
        ),
        (
            json!({"w1Bnb": "0.05"}),
            t0 + 15_000.0,
            json!({
                "action": "sell", "batch": "w1",
                "reason": "burst 承接冷盘·批1(15s 承接不足)",
                "info": {"batch": "w1", "w1Bnb": "0.05",
                         "w2Bnb": {"$jsUndefined": true},
                         "crewSize": {"$jsUndefined": true},
                         "elapsedSec": {"$jsNumber": "NaN"}}
            }),
        ),
        (
            json!({"t0Ms": {"$jsNumber": "NaN"}, "w1Bnb": 0.05, "w2Bnb": 0, "crewSize": 7}),
            t0 + 15_000.0,
            json!({
                "action": "sell", "batch": "w1",
                "reason": "burst 承接冷盘·批1(15s 承接不足)",
                "info": {"batch": "w1", "w1Bnb": 0.05, "w2Bnb": 0, "crewSize": 7,
                         "elapsedSec": {"$jsNumber": "NaN"}}
            }),
        ),
        (
            json!({"t0Ms": t0, "w1Bnb": "0.05", "w2Bnb": 0}),
            t0 + 15_000.0,
            json!({
                "action": "sell", "batch": "w1",
                "reason": "burst 承接冷盘·批1(15s 承接不足)",
                "info": {"batch": "w1", "w1Bnb": "0.05", "w2Bnb": 0,
                         "crewSize": {"$jsUndefined": true}, "elapsedSec": 15}
            }),
        ),
        (
            json!({"t0Ms": t0, "w2Bnb": 0, "crewSize": 7}),
            t0 + 30_000.0,
            json!({
                "action": "sell", "batch": "w2-final",
                "reason": "burst 承接冷盘·批2(30s 承接不足)",
                "info": {"batch": "w2-final",
                         "w1Bnb": {"$jsUndefined": true},
                         "w2Bnb": 0, "crewSize": 7, "elapsedSec": 30}
            }),
        ),
        (
            json!({"t0Ms": t0, "w1Bnb": 0.2, "w2Bnb": 0}),
            t0 + 30_000.0,
            json!({
                "action": "sell", "batch": "w2-final",
                "reason": "burst 承接冷盘·批2(30s 承接不足)",
                "info": {"batch": "w2-final", "w1Bnb": 0.2, "w2Bnb": 0,
                         "crewSize": {"$jsUndefined": true}, "elapsedSec": 30}
            }),
        ),
        (
            json!({"t0Ms": t0, "w1Bnb": 0.2, "w2SoFarBnb": 0.01, "lastAbs2Ms": null}),
            t0 + 23_000.0,
            json!({
                "action": "sell", "batch": "w2-fast",
                "reason": "burst 承接冷盘·批2(段内承接枯竭)",
                "info": {"batch": "w2-fast", "w1Bnb": 0.2, "w2Bnb": 0.01,
                         "crewSize": {"$jsUndefined": true}, "elapsedSec": 23}
            }),
        ),
        (
            json!({"t0Ms": t0, "w1Bnb": 0.2, "w2SoFarBnb": null, "lastAbs2Ms": null, "crewSize": 5}),
            t0 + 23_000.0,
            json!({
                "action": "sell", "batch": "w2-fast",
                "reason": "burst 承接冷盘·批2(段内承接枯竭)",
                "info": {"batch": "w2-fast", "w1Bnb": 0.2, "w2Bnb": null,
                         "crewSize": 5, "elapsedSec": 23}
            }),
        ),
        (
            json!({"t0Ms": t0, "w1Bnb": "2", "w2Bnb": 0, "w2SoFarBnb": 0, "lastAbs2Ms": null}),
            t0 + 15_000.0,
            Value::Null,
        ),
        (json!({}), t0 + 30_000.0, Value::Null),
    ];
    for (i, (view_json, now, expected)) in cases.iter().enumerate() {
        let view = decode_js_value(view_json);
        let actual = match evaluate_burst_cooldown_value(&view, *now, &defaults) {
            Some(v) => {
                // Serialize impl must also carry the exact fixture encoding.
                let serialized = serde_json::to_value(&v).expect("serialize verdict value");
                let direct = v.to_json_value();
                assert_eq!(serialized, direct, "serialize vs to_json_value at #{i}");
                direct
            }
            None => Value::Null,
        };
        let diffs = compare_json(expected, &actual, &CompareOptions::default());
        assert!(
            diffs.is_empty(),
            "burst partial view case #{i} diff: {:?} expected={expected} actual={actual}",
            diffs
        );
    }

    // String-vs-string relational comparison: cfg x1="10", view.w1Bnb="2":
    // JS "2" < "10" is false lexicographically (numeric would be true) -> None.
    let view = decode_js_value(&json!({"t0Ms": t0, "w1Bnb": "2", "w2Bnb": 0}));
    let cfg = decode_js_value(&json!({
        "check1Sec": 15, "check1MinAbsorbBnb": "10", "check2ConfirmSec": 8,
        "check2Sec": 30, "check2MinAbsorbBnb": 0.05
    }));
    assert!(evaluate_burst_cooldown_value(&view, t0 + 15_000.0, &cfg).is_none());
}
