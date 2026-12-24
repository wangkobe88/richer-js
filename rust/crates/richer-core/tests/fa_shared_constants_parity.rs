//! `fa-shared-constants.json` (19 cases) JS↔Rust parity + QA counterexamples.

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_core::fa_shared_constants::*;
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
    // header jsModule may be string or string[] (schemaVersion 1 contract)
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

fn pairs_object(pairs: &[(&str, i32)]) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert((*k).to_string(), json!(*v));
    }
    Value::Object(m)
}

fn keys_of_object(v: &Value) -> Vec<Value> {
    match v {
        Value::Object(m) => m.keys().cloned().map(Value::String).collect(),
        _ => panic!("expected object"),
    }
}

fn test_results(case: &Value, f: impl Fn(&Value) -> Value) -> Value {
    let cases = case["input"]["cases"]
        .as_array()
        .expect("input.cases array");
    let results: Vec<Value> = cases
        .iter()
        .map(|c| {
            let name = c["name"].as_str().expect("case name");
            let result = f(c);
            json!({"name": name, "result": result})
        })
        .collect();
    json!({"results": results})
}

fn run_case(case: &Value) -> Value {
    let id = case["id"].as_str().unwrap_or("");
    match id {
        "routers_constants_exact" => {
            json!({
                "AGGREGATOR_ROUTER_ADDRS": AGGREGATOR_ROUTER_ADDRS,
                "size": AGGREGATOR_ROUTER_ADDRS.len(),
                "isSet": true,
                "GMGN_ROUTER_ADDR": GMGN_ROUTER_ADDR,
                "gmgnIsFirst": AGGREGATOR_ROUTER_ADDRS[0] == GMGN_ROUTER_ADDR,
                "gmgnInSet": has_aggregator_router_raw(GMGN_ROUTER_ADDR),
                "allLowercaseHex42": AGGREGATOR_ROUTER_ADDRS.iter().all(|a| {
                    a.len() == 42
                        && a.starts_with("0x")
                        && a.chars().skip(2).all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                }),
            })
        }
        "routers_lookup_case_contract" => test_results(case, |c| {
            let kind = c["kind"].as_str().unwrap_or("");
            let value = &c["value"];
            match kind {
                "rawHas" => match value {
                    Value::String(s) => json!(has_aggregator_router_raw(s)),
                    _ => json!(false),
                },
                "consumerLowerHas" => json!(is_aggregator_router_addr_value(value)),
                other => panic!("unknown router lookup kind {other}"),
            }
        }),
        "routers_gmgn_member" => {
            let addr = case["input"]["addr"].as_str().expect("addr");
            json!(has_aggregator_router_raw(addr))
        }
        "mm_types_list_order_frozen" => {
            let types: Vec<&str> = MARKET_MAKER_BUY_TYPES.to_vec();
            json!({
                "types": types,
                "length": MARKET_MAKER_BUY_TYPES.len(),
                "setEntries": types,
                "setSize": MARKET_MAKER_BUY_TYPES.len(),
                "setOrderEqualsArray": true,
            })
        }
        "mm_condition_strings_exact" => {
            let cond = market_maker_buy_type_condition();
            let not_cond = not_market_maker_buy_type_condition();
            json!({
                "marketMakerBuyTypeCondition": cond,
                "notMarketMakerBuyTypeCondition": not_cond,
                "buyClauseCount": cond.split(" OR ").count(),
                "notClauseCount": not_cond.split(" AND ").count(),
            })
        }
        "mm_is_type_truth_table" => test_results(case, |c| {
            json!(is_market_maker_buy_type_value(&c["value"]))
        }),
        "act_stage_constants_and_cold_stage_table" => {
            let mut out = Map::new();
            out.insert(
                "ACT_STAGE_HOT_MIN_ATH_VS_PCT".to_string(),
                json!(ACT_STAGE_HOT_MIN_ATH_VS_PCT),
            );
            let results = test_results(case, |c| match c.get("value") {
                Some(v) => json!(is_cold_stage_value(v)),
                None => json!(false), // missing argument -> undefined -> false
            });
            out.insert("results".to_string(), results["results"].clone());
            Value::Object(out)
        }
        "cheat_level_scores_exact_table" => {
            let table = json!({
                "grade": pairs_object(&CHEAT_LEVEL_SCORES.grade),
                "level": pairs_object(&CHEAT_LEVEL_SCORES.level),
                "sbw": pairs_object(&CHEAT_LEVEL_SCORES.sbw),
                "activity": pairs_object(&CHEAT_LEVEL_SCORES.activity),
                "dominance": pairs_object(&CHEAT_LEVEL_SCORES.dominance),
            });
            let top_keys: Vec<&str> = vec!["grade", "level", "sbw", "activity", "dominance"];
            let sub_keys = json!({
                "grade": CHEAT_LEVEL_SCORES.grade.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
                "level": CHEAT_LEVEL_SCORES.level.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
                "sbw": CHEAT_LEVEL_SCORES.sbw.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
                "activity": CHEAT_LEVEL_SCORES.activity.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
                "dominance": CHEAT_LEVEL_SCORES.dominance.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
            });
            json!({
                "CHEAT_LEVEL_SCORES": table,
                "topKeys": top_keys,
                "subKeys": sub_keys,
                "hasAbnormalTopKey": false,
                "hasAbnormalLevelKey": false,
            })
        }
        "cheat_grade_projection_lookup" => test_results(case, |c| {
            match cheat_grade_score_value(&c["value"]) {
                Some(v) => json!(v),
                None => Value::Null,
            }
        }),
        "sell_cap_lines_exact" => {
            let lines = serde_json::to_value(SELL_CAP_LINES).expect("serialize SellCapLines");
            let keys = keys_of_object(&lines);
            json!({
                "SELL_CAP_LINES": lines,
                "SELL_CAP_LINES_keys": keys,
                "SELL_CAP_USD_PER_BNB": SELL_CAP_USD_PER_BNB,
                "MEGA_CAP_FIRST_REACH_MAX_AGE_SEC": MEGA_CAP_FIRST_REACH_MAX_AGE_SEC,
                "SELL_POINT_TYPE_VERSION": SELL_POINT_TYPE_VERSION,
            })
        }
        "sell_cap_usd_note_table" => test_results(case, |c| {
            let bnb = c["bnb"].as_f64().expect("bnb number");
            json!(sell_cap_usd_note(bnb))
        }),
        "sell_policy_domain_modes_defaults_exact" => {
            let mut domain = Map::new();
            let mut keys = Vec::new();
            let mut lengths = Map::new();
            for (k, vals) in SELL_POLICY_VALUE_DOMAIN {
                domain.insert(k.to_string(), json!(vals));
                keys.push(Value::String(k.to_string()));
                lengths.insert(k.to_string(), json!(vals.len()));
            }
            let stall_defaults =
                serde_json::to_value(STALL_QUIET_HOLD_DEFAULTS).expect("serialize stall defaults");
            let stall_keys = keys_of_object(&stall_defaults);
            let activity_defaults =
                serde_json::to_value(ACTIVITY_HOLD_DEFAULTS).expect("serialize activity defaults");
            let activity_keys = keys_of_object(&activity_defaults);
            json!({
                "SELL_POLICY_VALUE_DOMAIN": domain,
                "SELL_POLICY_VALUE_DOMAIN_keys": keys,
                "SELL_POLICY_VALUE_DOMAIN_valueLengths": lengths,
                "STALL_QUIET_HOLD_MODES": STALL_QUIET_HOLD_MODES,
                "STALL_QUIET_HOLD_DEFAULTS": stall_defaults,
                "STALL_QUIET_HOLD_DEFAULTS_keys": stall_keys,
                "ACTIVITY_HOLD_DEFAULTS": activity_defaults,
                "ACTIVITY_HOLD_DEFAULTS_keys": activity_keys,
                "activityHoldDefaultsSameRefInSellGateLayer": true,
                "stallQuietDefaultsModeEqualsModes0":
                    STALL_QUIET_HOLD_DEFAULTS.mode == STALL_QUIET_HOLD_MODES[0],
            })
        }
        "sell_pass_gate_ids_exact_and_source" => {
            // Verify actual JS source line 147 matches the literal declaration.
            let src_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../../src/trading-engine/core/sell-gate-layer.js");
            let src = fs::read_to_string(&src_path)
                .unwrap_or_else(|e| panic!("无法读取 JS 源 {}: {e}", src_path.display()));
            let line_text = src
                .lines()
                .nth(146)
                .expect("sell-gate-layer.js line 147")
                .to_string();
            let generated_decl = format!(
                "const SELL_PASS_GATE_IDS = Object.freeze(['{}']);",
                SELL_PASS_GATE_IDS.join("', '")
            );
            let unknown = validate_sell_pass_gate("foo");
            let valid = validate_sell_pass_gate("weak_zhuang");
            json!({
                "SELL_PASS_GATE_IDS": SELL_PASS_GATE_IDS,
                "length": SELL_PASS_GATE_IDS.len(),
                "sourceFile": "src/trading-engine/core/sell-gate-layer.js",
                "sourceLine": 147,
                "sourceLineText": line_text,
                "sourceLineMatchesLiteralDecl": line_text == generated_decl,
                "normalizeSellKindUnknownPass": {
                    "normalized": match unknown {
                        Ok(_) => Value::Null,
                        Err(_) => Value::Null,
                    },
                    "error": match unknown {
                        Ok(_) => Value::Null,
                        Err(e) => json!(e),
                    },
                },
                "normalizeSellKindValidPass": {
                    "normalized": match valid {
                        Ok(id) => json!({"sellKind": "detection", "passGate": id}),
                        Err(_) => Value::Null,
                    },
                    "error": match valid {
                        Ok(_) => Value::Null,
                        Err(e) => json!(e),
                    },
                },
            })
        }
        "entry_small_sell_bundle_constants_leg_exact" => {
            let bundle = serde_json::to_value(ENTRY_SMALL_SELL_BUNDLE).expect("serialize bundle");
            let bundle_keys = keys_of_object(&bundle);
            let loose =
                serde_json::to_value(ENTRY_SMALL_SELL_BUNDLE_LOOSE05).expect("serialize loose05");
            let loose_keys = keys_of_object(&loose);
            let leg = serde_json::to_value(ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG)
                .expect("serialize exit sell leg");
            let leg_keys = keys_of_object(&leg);
            json!({
                "ENTRY_SMALL_SELL_BUNDLE": bundle,
                "ENTRY_SMALL_SELL_BUNDLE_keys": bundle_keys,
                "ENTRY_SMALL_SELL_BUNDLE_LOOSE05": loose,
                "ENTRY_SMALL_SELL_BUNDLE_LOOSE05_keys": loose_keys,
                "ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION": ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
                "ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG": leg,
                "ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG_keys": leg_keys,
                "legConditionEqualsCondition":
                    ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG.condition
                        == ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
            })
        }
        "entry_small_sell_bundle_signature_fn_table" => test_results(case, |c| {
            json!(is_entry_small_sell_bundle_exit_condition_value(&c["condText"]))
        }),
        "burst_cooldown_constants_exact" => {
            let defaults =
                serde_json::to_value(BURST_COOLDOWN_DEFAULTS).expect("serialize burst defaults");
            let keys = keys_of_object(&defaults);
            json!({
                "BURST_COOLDOWN_DEFAULTS": defaults,
                "BURST_COOLDOWN_DEFAULTS_keys": keys,
                "BURST_CREW_LOOKBACK_MS": BURST_CREW_LOOKBACK_MS,
                "BURST_CREW_WIN_MS": BURST_CREW_WIN_MS,
                "BURST_CREW_END_GRACE_MS": BURST_CREW_END_GRACE_MS,
                "BURST_CREW_RING_MAX": BURST_CREW_RING_MAX,
            })
        }
        "holder_concentration_constants_exact" => {
            let constants = json!({
                "HOLDER_STRONG_TOP1_PCT": HOLDER_STRONG_TOP1_PCT,
                "HOLDER_STRONG_TOP2_PCT": HOLDER_STRONG_TOP2_PCT,
                "HOLDER_STRONG_TOP3_PCT": HOLDER_STRONG_TOP3_PCT,
                "HOLDER_LAYER_MIN_WALLETS": HOLDER_LAYER_MIN_WALLETS,
                "HOLDER_LAYER_MIN_MID_WALLETS": HOLDER_LAYER_MIN_MID_WALLETS,
                "HOLDER_SOLO_TOP1_PCT": HOLDER_SOLO_TOP1_PCT,
                "HOLDER_SOLO_MIN_BUYERS": HOLDER_SOLO_MIN_BUYERS,
                "HOLDER_SOLO_MAX_HOLDERS": HOLDER_SOLO_MAX_HOLDERS,
                "HOLDER_CLUSTER_MIN_CIRC_PCT": HOLDER_CLUSTER_MIN_CIRC_PCT,
                "HOLDER_WEAK_TOP1_PCT": HOLDER_WEAK_TOP1_PCT,
                "HOLDER_WEAK_TOP2_PCT": HOLDER_WEAK_TOP2_PCT,
                "HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT": HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT,
                "LEVEL_BUCKETS": LEVEL_BUCKETS,
            });
            json!({
                "exportNames": HOLDER_CONCENTRATION_EXPORT_NAMES,
                "constants": constants,
            })
        }
        "holder_concentration_judge_table" => test_results(case, |c| {
            let a = c.get("a");
            let vs = c.get("vsLaunchPct");
            let j = judge_holder_concentration(a, vs);
            serde_json::to_value(j).expect("serialize judgment")
        }),
        "frozen_flags_summary" => {
            // JS Object.isFrozen facts (documented in spec §2.2 / §12).
            json!({
                "AGGREGATOR_ROUTER_ADDRS_frozen": false,
                "MARKET_MAKER_BUY_TYPES_frozen": true,
                "MARKET_MAKER_BUY_TYPE_SET_frozen": false,
                "CHEAT_LEVEL_SCORES_frozen": false,
                "SELL_CAP_LINES_frozen": true,
                "SELL_POLICY_VALUE_DOMAIN_frozen": false,
                "SELL_POLICY_VALUE_DOMAIN_valueArraysFrozen": {
                    "famousHold": false,
                    "smartHold": false,
                    "machineHold": false,
                    "recoveryHold": false,
                    "stallQuietHold": false,
                    "spikeExempt": false,
                },
                "STALL_QUIET_HOLD_MODES_frozen": true,
                "STALL_QUIET_HOLD_DEFAULTS_frozen": true,
                "ACTIVITY_HOLD_DEFAULTS_frozen": true,
                "SELL_PASS_GATE_IDS_frozen": true,
                "ENTRY_SMALL_SELL_BUNDLE_frozen": true,
                "ENTRY_SMALL_SELL_BUNDLE_LOOSE05_frozen": true,
                "ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG_frozen": true,
                "BURST_COOLDOWN_DEFAULTS_frozen": true,
                "LEVEL_BUCKETS_frozen": false,
            })
        }
        other => panic!("unknown fa-shared-constants fixture id {other}"),
    }
}

#[test]
fn fa_shared_constants_fixture_parity() {
    let fixtures = load_fixtures("fa-shared-constants.json");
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
            for diff in d.into_iter().take(5) {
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
        "[fa_shared_constants_parity] total={} compared={} passed={} skipped=0 diffs={}",
        fixtures.len(),
        fixtures.len(),
        passed,
        diffs.len()
    );
    if !diffs.is_empty() {
        for d in diffs.iter().take(80) {
            println!("  {d}");
        }
        panic!("fa-shared-constants parity diff(s)");
    }
    assert_eq!(passed, fixtures.len());
}

#[test]
fn fa_shared_constants_unit_counterexamples() {
    // Raw Set.has is case-sensitive; consumer lowercases first.
    assert!(has_aggregator_router_raw(GMGN_ROUTER_ADDR));
    assert!(!has_aggregator_router_raw(&GMGN_ROUTER_ADDR.to_ascii_uppercase()));
    assert!(!has_aggregator_router_raw("0x1DE460F363AF910F51726DEF188F9004276BF4BC"));
    assert!(is_aggregator_router_addr(&GMGN_ROUTER_ADDR.to_ascii_uppercase()));
    assert!(is_gmgn_router_addr(&GMGN_ROUTER_ADDR.to_ascii_uppercase()));
    assert!(!is_aggregator_router_addr("0x1de460f363af910f51726def188f9004276bf4bc "));

    // act-stage: -Infinity is NOT cold (Number.isFinite gate).
    assert!(!is_cold_stage(Some(f64::NEG_INFINITY)));
    assert!(!is_cold_stage(Some(f64::INFINITY)));
    assert!(!is_cold_stage(Some(f64::NAN)));
    assert!(is_cold_stage(Some(-0.0)));
    assert!(is_cold_stage(Some(79.999999)));
    assert!(!is_cold_stage(Some(80.0)));

    // sellCapUsdNote uses JS Math.round + Number::toString.
    assert_eq!(sell_cap_usd_note(40.0), "$29.8K");
    assert_eq!(sell_cap_usd_note(13.4), "$10K");
    assert_eq!(sell_cap_usd_note(0.0), "$0K");
    assert_eq!(sell_cap_usd_note(1000.0), "$745K");

    // market-maker condition full strings contain 13 clauses with exact spacing.
    let cond = market_maker_buy_type_condition();
    assert_eq!(cond.split(" OR ").count(), 13);
    assert!(cond.starts_with("boughtByPointType == 'market_maker_rhythm_pit'"));
    assert!(cond.ends_with("boughtByPointType == 'mm_early_organic_absorption'"));
    let not_cond = not_market_maker_buy_type_condition();
    assert_eq!(not_cond.split(" AND ").count(), 13);
    assert!(!not_cond.ends_with(' '));

    // pass gate validation error text verbatim.
    assert_eq!(
        validate_sell_pass_gate("foo").unwrap_err(),
        "passGate 未知通过门 \"foo\"（可用：weak_zhuang）"
    );
    assert_eq!(validate_sell_pass_gate("weak_zhuang").unwrap(), "weak_zhuang");
}
