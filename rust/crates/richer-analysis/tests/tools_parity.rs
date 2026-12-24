//! M3 analysis-tools pure-lib JS oracle fixtures parity
//! (`rust/fixtures/analysis/tools/*.json`, recorded by
//! `scripts/rust-parity/record-m3-tools-fixtures.cjs`). Zero DB/network.

use std::fs;
use std::path::PathBuf;

use richer_analysis::buy_point_lib as bp;
use richer_analysis::cheat_regression_lib as cheat;
use richer_analysis::golden_dog_lib as gd;
use richer_analysis::jsutil::{decode_fixture, jval, prop, to_num};
use richer_analysis::token_classifier as tc;
use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn dec(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Undefined)
}

fn get<'a>(input: &'a JsVal, key: &str) -> JsVal {
    prop(input, key)
}

fn get_or<'a>(input: &'a JsVal, key: &str, default: JsVal) -> JsVal {
    let v = prop(input, key);
    if matches!(v, JsVal::Undefined) {
        default
    } else {
        v
    }
}

type OpResult = Result<JsVal, richer_analysis::engine_contract::JsThrowError>;

fn run_op(op: &str, input: &JsVal) -> OpResult {
    match op {
        "tc.constants" => Ok(JsVal::object_pairs([
            ("CLASSIFIER_VERSION", JsVal::str(tc::CLASSIFIER_VERSION)),
            ("MAP_DUST_BNB", JsVal::Number(tc::MAP_DUST_BNB)),
            ("MIN_TICKS", JsVal::Number(tc::MIN_TICKS)),
            ("MIN_PRICE_UPDATE_BNB", JsVal::Number(tc::MIN_PRICE_UPDATE_BNB)),
            ("FLOOR_MC", JsVal::Number(tc::FLOOR_MC)),
            ("FLASH_CRASH_WINDOW_MS", JsVal::Number(tc::FLASH_CRASH_WINDOW_MS)),
            ("FLASH_CRASH_DROP_THRESHOLD", JsVal::Number(tc::FLASH_CRASH_DROP_THRESHOLD)),
            ("FLASH_CRASH_REBOUND_K", JsVal::Number(tc::FLASH_CRASH_REBOUND_K)),
            ("VIOLENT_BLOCK_PRE_MS", JsVal::Number(tc::VIOLENT_BLOCK_PRE_MS)),
            ("VIOLENT_BLOCK_POST_MS", JsVal::Number(tc::VIOLENT_BLOCK_POST_MS)),
            ("VIOLENT_BLOCK_TOP_K", JsVal::Number(tc::VIOLENT_BLOCK_TOP_K as f64)),
            ("VIOLENT_BLOCK_DROP_THRESHOLD", JsVal::Number(tc::VIOLENT_BLOCK_DROP_THRESHOLD)),
            ("BLOCK_DUMP_MAX_BLOCKS", JsVal::Number(tc::BLOCK_DUMP_MAX_BLOCKS)),
            ("BLOCK_DUMP_DROP_THRESHOLD", JsVal::Number(tc::BLOCK_DUMP_DROP_THRESHOLD)),
        ])),
        "tc.scoringParams" => Ok(tc::default_scoring_params_jsval()),
        "tc.opbDefaults" => Ok(tc::opb_defaults_jsval()),
        "tc.mapDbTickRow" => Ok(tc::map_db_tick_row(&get(input, "t"))),
        "tc.findFlashCrashPeriod" => {
            let ticks = get(input, "ticks");
            let pk = prop(input, "peakTimeMs");
            let p = if matches!(pk, JsVal::Undefined) {
                None
            } else {
                Some(to_num(&pk))
            };
            Ok(tc::find_flash_crash_period(&ticks, p))
        }
        "tc.findBlockDump" => {
            let ticks = get(input, "ticks");
            let opts = get_or(input, "options", JsVal::object());
            Ok(tc::find_block_dump(&ticks, &opts))
        }
        "tc.computeTickMetrics" => {
            let ticks = get(input, "ticks");
            let ts = get_or(input, "totalSupply", JsVal::Number(0.0));
            tc::compute_tick_metrics(&ticks, to_num(&ts))
        }
        "tc.computeViolentCrashBlocks" => {
            let ticks = get(input, "ticks");
            let period = get(input, "period");
            Ok(tc::compute_violent_crash_blocks(&ticks, &period))
        }
        "tc.computeMaxBlockDropPct" => {
            let ticks = get(input, "ticks");
            let period = get(input, "period");
            Ok(JsVal::Number(tc::compute_max_block_drop_pct(&ticks, &period)))
        }
        "tc.isGraduationDump" => {
            let metrics = get(input, "metrics");
            let config = get_or(input, "config", JsVal::object());
            Ok(JsVal::Bool(tc::is_graduation_dump(&metrics, &config)))
        }
        "tc.isPumpAndDump" => {
            let metrics = get(input, "metrics");
            let config = get_or(input, "config", JsVal::object());
            Ok(JsVal::Bool(tc::is_pump_and_dump(&metrics, &config)))
        }
        "tc.classifyFromMetrics" => {
            let metrics = get(input, "metrics");
            let config = get_or(input, "config", JsVal::object());
            let options = get_or(input, "options", JsVal::object());
            let diag = prop(&options, "diagnostic").js_truthy();
            tc::classify_from_metrics(&metrics, &config, diag)
        }
        "tc.classifyToken" => {
            let ticks = get(input, "ticks");
            let config = get_or(input, "config", JsVal::object());
            let options = get_or(input, "options", JsVal::object());
            let diag = prop(&options, "diagnostic").js_truthy();
            tc::classify_token(&ticks, &config, diag)
        }
        "tc.computeFirstIdleVisibleAt" => {
            let ticks = get(input, "ticks");
            let cfg = get_or(input, "cfg", JsVal::object());
            Ok(tc::compute_first_idle_visible_at(&ticks, &cfg))
        }
        "cheat.loadAndValidateFixtures" => {
            let doc = get(input, "doc");
            Ok(cheat::load_and_validate_fixtures(&doc))
        }
        "cheat.interpret" => Ok(cheat::interpret(&get(input, "obs"))),
        "cheat.assertExpectation" => Ok(cheat::assert_expectation()),
        "cheat.buildCase" => Ok(cheat::build_case(&get(input, "input"))),
        "cheat.updateExpect" => Ok(cheat::update_expect(
            &get(input, "oldCase"),
            &get(input, "interp"),
            &get(input, "because"),
            &get(input, "today"),
        )),
        "cheat.anchorCountAt" => Ok(JsVal::Number(cheat::anchor_count_at(
            &get(input, "rows"),
            &get(input, "isoTime"),
        ))),
        "cheat.obsAnchors" => Ok(cheat::obs_anchors(&get(input, "d"))),
        "bp.dedupeBuySignals" => {
            let ws = get_or(input, "windowSec", JsVal::Number(60.0));
            Ok(bp::dedupe_buy_signals(&get(input, "signals"), to_num(&ws)))
        }
        "bp.sliceAsOf" => bp::slice_as_of(&get(input, "rows"), &get(input, "n")),
        "bp.computeForwardReturns" => {
            let rows = get(input, "rows");
            let ac = get(input, "anchorCount");
            let hs_v = prop(input, "horizonsSec");
            let hs = if matches!(hs_v, JsVal::Undefined) {
                None
            } else {
                Some(hs_v)
            };
            Ok(bp::compute_forward_returns(&rows, &ac, hs.as_ref()))
        }
        "bp.buildEpisodes" => Ok(bp::build_episodes(&get(input, "trades"))),
        "bp.episodePnlBnb" => {
            let mark = get_or(input, "markPriceBnb", JsVal::Null);
            Ok(bp::episode_pnl_bnb(&get(input, "episode"), &mark))
        }
        "bp.quoteTokenOf" => Ok(bp::quote_token_of(&get(input, "rows"))),
        "bp.buildTradePoints" => Ok(bp::build_trade_points(
            &get(input, "rows"),
            &get(input, "expId"),
        )),
        "bp.filterByCheatGrades" => {
            let gm_v = prop(input, "gradeMap");
            let gm = if matches!(gm_v, JsVal::Undefined) {
                JsVal::object_pairs([("$jsMap", JsVal::array(Vec::new()))])
            } else {
                gm_v
            };
            Ok(bp::filter_by_cheat_grades(&get(input, "points"), &gm))
        }
        "gd.constants" => Ok(JsVal::object_pairs([
            ("DEFAULT_MIN_GAIN", JsVal::Number(gd::DEFAULT_MIN_GAIN)),
            (
                "DEFAULT_EXCLUDE_CATEGORIES",
                JsVal::array(
                    gd::DEFAULT_EXCLUDE_CATEGORIES
                        .iter()
                        .map(|s| JsVal::str(*s))
                        .collect(),
                ),
            ),
            (
                "FAST_GRADUATION_BELOW_BLOCKS",
                JsVal::Number(gd::FAST_GRADUATION_BELOW_BLOCKS),
            ),
            ("POINT_TYPE_LABELS", gd::point_type_labels_jsval()),
            ("CATEGORY_LABELS", gd::category_labels_jsval()),
        ])),
        "gd.isFastGraduation" => gd::is_fast_graduation(&get(input, "input")).map(JsVal::Bool),
        "gd.selectGoldenDogs" => {
            let opts = get_or(input, "opts", JsVal::object());
            Ok(gd::select_golden_dogs(&get(input, "profiles"), &opts))
        }
        "gd.computeLegsAgeUnion" => Ok(gd::compute_legs_age_union(&get(input, "buyLegs"))),
        "gd.classifyMissBySignals" => Ok(gd::classify_miss_by_signals(&get(input, "input"))),
        "gd.classifyZeroSignalSubBucket" => {
            Ok(gd::classify_zero_signal_sub_bucket(&get(input, "input")))
        }
        "gd.normalizeSignal" => Ok(gd::normalize_signal(&get(input, "sig"))),
        "gd.legsForReplay" => gd::legs_for_replay(&get(input, "buyLegs")),
        "gd.pickEarliestShouldBuy" => Ok(gd::pick_earliest_should_buy(
            &get(input, "hits"),
            &get(input, "byId"),
        )),
        "gd.toCsv" => {
            let rows = get(input, "rows");
            let cols = get(input, "columns");
            Ok(JsVal::String(gd::to_csv(&rows, &cols)))
        }
        "gd.fmtGateRow" => Ok(JsVal::String(gd::fmt_gate_row(&get(input, "g")))),
        other => Err(richer_analysis::engine_contract::JsThrowError::error(format!(
            "tools_parity: unknown op {other}"
        ))),
    }
}

#[test]
fn tools_fixtures_parity() {
    let dir = tools_dir();
    let index_text = fs::read_to_string(dir.join("index.json")).expect("read tools index.json");
    let index: Value = serde_json::from_str(&index_text).expect("parse index");
    let fixtures = index
        .get("fixtures")
        .and_then(|v| v.as_array())
        .expect("fixtures array");
    assert!(fixtures.len() >= 7, "index must cover at least the 7 baseline tools fixtures");
    let mut total_ops = 0usize;
    let mut js_only = 0usize;
    let opts = CompareOptions {
        max_diffs: 10,
        ..CompareOptions::default()
    };
    for f in fixtures {
        let file = f.get("file").and_then(|v| v.as_str()).unwrap();
        // Only the 4 original pure-lib op fixtures are driven by this harness;
        // mine_ladder/daily_parse/golden_dog_cli and later batch fixtures are
        // exercised by richer-cli tests (tools_cli*, tools_parity siblings).
        if !matches!(
            file,
            "token_classifier.json"
                | "cheat_regression_lib.json"
                | "buy_point_lib.json"
                | "golden_dog_lib.json"
        ) {
            continue;
        }
        let text = fs::read_to_string(dir.join(file)).unwrap_or_else(|e| panic!("read {file}: {e}"));
        let doc: Value = serde_json::from_str(&text).unwrap();
        let ops = doc.get("ops").and_then(|v| v.as_array()).unwrap();
        for op in ops {
            let op_name = op.get("op").and_then(|v| v.as_str()).unwrap();
            let expect_id = op.get("expectId").and_then(|v| v.as_str()).unwrap();
            if op.get("jsOnly").and_then(|v| v.as_bool()) == Some(true) {
                js_only += 1;
                continue;
            }
            let input = dec(op.get("input").unwrap());
            let expected = op.get("expect").cloned().unwrap_or(Value::Null);
            let got: Value = match run_op(op_name, &input) {
                Ok(v) => jval(&v),
                Err(e) => e.to_fixture(),
            };
            let diffs = compare_json(&expected, &got, &opts);
            if !diffs.is_empty() {
                let mut msg = format!(
                    "{file}::{expect_id} ({op_name}) {} diffs:",
                    diffs.len()
                );
                for d in diffs.iter().take(8) {
                    msg.push_str(&format!(
                        "\n  path={} reason={} js={} rust={}",
                        d.path,
                        d.reason,
                        d.js.as_deref().unwrap_or("<missing>"),
                        d.rust.as_deref().unwrap_or("<missing>")
                    ));
                }
                panic!("{msg}");
            }
            total_ops += 1;
        }
    }
    assert!(total_ops >= 190, "expected >=190 ops, got {total_ops}");
    assert_eq!(js_only, 0, "no jsOnly ops expected");
}

#[test]
fn class_info_key_order_locked() {
    // classInfo 13 keys exact order (spec §2.5.1 / B6).
    let ticks = JsVal::array(
        (0..12)
            .map(|i| {
                JsVal::object_pairs([
                    ("ts", JsVal::Number(i as f64 * 1000.0)),
                    ("isBuy", JsVal::Bool(i % 2 == 0)),
                    ("bnbAmount", JsVal::Number(0.01)),
                    ("priceBnb", JsVal::Number(1.0 + i as f64 * 0.1)),
                    ("priceUsd", JsVal::Number(0.5)),
                    ("traderAddress", JsVal::str(format!("w{}", i % 3))),
                    ("blockNumber", JsVal::Number(10.0 + i as f64)),
                    ("priceReliable", JsVal::Bool(true)),
                ])
            })
            .collect(),
    );
    let cfg = JsVal::object_pairs([("totalSupply", JsVal::Number(1000.0))]);
    let out = tc::classify_token(&ticks, &cfg, false).expect("classify_token");
    let ci = prop(&out, "classInfo");
    let keys: Vec<String> = match &ci {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(
        keys,
        vec![
            "maxMarketCap",
            "uniqueTraders",
            "totalBuyBnb",
            "totalSellBnb",
            "priceChangePct",
            "drawdownFromHighestPct",
            "highestPriceBnb",
            "highestPriceUsd",
            "buyCount",
            "sellCount",
            "tickCount",
            "peakTimeSeconds",
            "hasFlashCrash"
        ]
    );
    // Header of classifyToken exact order.
    let top_keys: Vec<String> = match &out {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(
        top_keys,
        vec![
            "category",
            "maxMarketCap",
            "classInfo",
            "reason",
            "flashCrashPeriod",
            "blockDump",
            "violentCrashBlocks",
            "firstTickTime",
            "lastTickTime",
            "maxChangePercent",
            "finalChangePercent"
        ]
    );
    // Non-diagnostic reason key exists with undefined (missing ≠ null).
    assert!(matches!(prop(&out, "reason"), JsVal::Undefined));
}

#[test]
fn cheat_obs_anchors_key_count_and_rename() {
    assert_eq!(cheat::OBS_ANCHOR_KEYS.len(), 59);
    let d = JsVal::object_pairs([("maxGapSec", JsVal::Number(65.0))]);
    let out = cheat::obs_anchors(&d);
    assert_eq!(to_num(&prop(&out, "burstMaxGapSec")), 65.0);
    assert!(matches!(prop(&out, "sameBlockHoldPct"), JsVal::Null));
    let _ = json!(null);
}
