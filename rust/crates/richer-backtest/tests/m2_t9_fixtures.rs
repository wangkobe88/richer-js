//! M2-T9 JS-oracle fixtures replay (zero DB / zero network).
//!
//! Fixtures live in `rust/fixtures/backtest/M2-T9/` and are produced by
//! `scripts/rust-parity/record-backtest.cjs` from real JS modules with
//! deterministic frozen clock. This test replays them against the current
//! Rust implementation and asserts only shared, observable outputs.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;

use richer_backtest::backtest_io::BufferedReplaySink;
use richer_backtest::backtest_runtime::{BacktestRuntime, RuntimeInit};
use richer_backtest::config::ParsedStopLoss;
use richer_backtest::data_sources::TokenMetaMap;
use richer_backtest::determinism::{
    Clock, ClockError, ClockSite, IdGenerator, IdKind, ScriptedClock,
};
use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig, ReplayTick};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::pure;
use richer_backtest::replay::*;
use richer_backtest::runtime::{NoopSleeper, RecordingSleeper};
use richer_backtest::sha::sha256_hex;
use richer_backtest::tick_cache::codec::{TickCacheError, TickRow};
use richer_backtest::tick_cache::sidecar::GradEvent;
use richer_backtest::tick_source::{
    CountFetchPage, CountFetchQuery, KeysetQuery, ProbeQuery, TickQueryClient,
};
use richer_analysis::buy_point::service::{BuyPointCheckService, ServiceDeps as BpServiceDeps};
use richer_core::block_clock::BlockClock;
use richer_engine::factor_adapter::{adapter_for_frame, factor_results_keys};
use richer_engine::r#abstract::buy_path::evaluate_gate_layer_pure;
use richer_engine::r#abstract::gate_orchestrator::{
    FactorChecksPreBuyJudge, GateLayerContext, GateServices,
};
use richer_engine::r#abstract::lifecycle::{
    build_factor_values_for_time_series, factor_results_to_jsval, jsval_to_json,
};
use richer_engine::r#abstract::signals::TradeOutcome;
use richer_engine::token_pool::PoolToken;
use richer_fa::types::{FactorMap, FactorValue};
use richer_strategy::strategy::value::{JsVal, OrderedMap};
use richer_strategy::strategy::{
    classify_point_type, classify_sell_point_type, effective_sell_point_type_active,
    resolve_sell_point_type_override, resolve_sell_point_type_policy_override,
};
use richer_strategy::FactorResults;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::sync::Mutex;

const FROZEN_NOW_MS: i64 = 1_798_101_460_316;

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/backtest/M2-T9")
}

fn load_fixture(name: &str) -> Value {
    let p = fixtures_dir().join(name);
    let text = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {}", p.display(), e));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", p.display(), e))
}

fn js_val(v: &Value) -> JsonValue {
    js_json::parse_json(&v.to_string()).unwrap()
}

fn serde_from_js(v: &JsonValue) -> Value {
    serde_json::from_str(&v.stringify()).unwrap()
}

/// Exact numeric equality (N2): epoch-ms/integer/time fields must match bit-exact;
/// no relative tolerance (the old 1e-9 relative tolerance allowed ±~1700ms drift
/// on 1.7e12 timestamps). All fixture numbers are exact JS integer or f64 literals.
fn num_eq(a: f64, b: f64) -> bool {
    a == b || (a.is_nan() && b.is_nan())
}

fn values_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => {
            let xf = x.as_f64().unwrap_or(f64::NAN);
            let yf = y.as_f64().unwrap_or(f64::NAN);
            num_eq(xf, yf)
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(xi, yi)| values_equal(xi, yi))
        }
        (Value::Object(x), Value::Object(y)) => {
            if x.len() != y.len() {
                return false;
            }
            x.iter().all(|(k, xv)| y.get(k).map(|yv| values_equal(xv, yv)).unwrap_or(false))
        }
        _ => false,
    }
}

fn value_eq(a: &Value, b: &Value, path: &str) {
    match (a, b) {
        (Value::Null, Value::Null) => {}
        (Value::Bool(x), Value::Bool(y)) => assert_eq!(x, y, "{path}: bool mismatch"),
        (Value::String(x), Value::String(y)) => assert_eq!(x, y, "{path}: string mismatch"),
        (Value::Number(x), Value::Number(y)) => {
            let xf = x.as_f64().unwrap_or(f64::NAN);
            let yf = y.as_f64().unwrap_or(f64::NAN);
            assert!(num_eq(xf, yf), "{path}: number mismatch (exact) actual={xf} expected={yf}");
        }
        (Value::Array(x), Value::Array(y)) => {
            assert_eq!(x.len(), y.len(), "{path}: array len actual={} expected={}", x.len(), y.len());
            for (i, (xi, yi)) in x.iter().zip(y.iter()).enumerate() {
                value_eq(xi, yi, &format!("{path}[{i}]"));
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            let mut xk: Vec<&String> = x.keys().collect();
            let mut yk: Vec<&String> = y.keys().collect();
            xk.sort();
            yk.sort();
            assert_eq!(xk, yk, "{path}: object key set mismatch actual={xk:?} expected={yk:?}");
            for k in xk {
                value_eq(&x[k], &y[k], &format!("{path}.{k}"));
            }
        }
        _ => panic!("{path}: type mismatch actual={a} expected={b}"),
    }
}

fn assert_events(actual: &[String], expected: &Value, label: &str) {
    let exp: Vec<String> = expected
        .as_array()
        .unwrap_or_else(|| panic!("{label}: expected.events must be array"))
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    if actual != exp.as_slice() {
        let mut first = None;
        for i in 0..actual.len().max(exp.len()) {
            let a = actual.get(i).map(|s| s.as_str());
            let e = exp.get(i).map(|s| s.as_str());
            if a != e {
                first = Some((i, a, e));
                break;
            }
        }
        panic!(
            "{label}: stage events mismatch (actual {} / expected {}) first diff {:?}\nactual: {:?}\nexpected: {:?}",
            actual.len(),
            exp.len(),
            first,
            actual,
            exp
        );
    }
}

fn check_logs(logger: &RecordingLogger, expected: &Value, label: &str) {
    let msgs: Vec<String> = logger.messages().into_iter().map(|(_, m)| m).collect();
    let all = msgs.join("\n");
    if let Some(arr) = expected.get("logsMustContain").and_then(|v| v.as_array()) {
        for s in arr {
            let s = s.as_str().unwrap();
            assert!(all.contains(s), "{label}: logs missing anchor {s:?}\n{all}");
        }
    }
    if let Some(arr) = expected.get("logsMustNotContain").and_then(|v| v.as_array()) {
        for s in arr {
            let s = s.as_str().unwrap();
            assert!(!all.contains(s), "{label}: logs unexpectedly contain {s:?}\n{all}");
        }
    }
}

// ───────────────────────────── index / schema ─────────────────────────────

#[test]
fn m2_t9_index_schema_and_parent_registration() {
    let dir = fixtures_dir();
    let idx: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("index.json")).unwrap()).unwrap();
    assert_eq!(idx["slice"], "M2-T9");
    let entries = idx["fixtures"].as_array().unwrap();
    assert_eq!(entries.len(), 165, "expected 165 M2-T9 fixtures (7 T9 base + 158 independent coverage)");
    let mut seen = HashSet::new();
    for e in entries {
        let id = e["id"].as_str().unwrap();
        assert!(seen.insert(id.to_string()), "duplicate index id {id}");
        let file = e["file"].as_str().unwrap();
        let path = dir.join(file);
        let bytes = std::fs::read(&path).unwrap_or_else(|_| panic!("missing {}", path.display()));
        assert_eq!(sha256_hex(&bytes), e["sha256"].as_str().unwrap(), "sha256 mismatch {id}");
        let fx: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(fx["fixtureId"], id);
        assert_eq!(fx["slice"], "M2-T9");
        assert_eq!(fx["expectMode"], "exact");
        assert_eq!(fx["locale"], "C.UTF-8");
        assert_eq!(fx["tz"], "UTC");
        assert_eq!(fx["baselineCommit"], "093732b3");
        for k in ["PT", "SPT", "FP", "CF", "AF", "BPF"] {
            assert!(fx["versions"].get(k).is_some(), "{id}: missing version {k}");
        }
        let cov = fx["coverage"].as_object().expect("coverage object");
        for k in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
            assert!(cov.get(k).is_some(), "{id}: coverage missing {k}");
        }
        let cs = fx.get("clockScript").and_then(|v| v.as_object());
        assert!(cs.is_some(), "{id}: clockScript must be an object");
        let ids = fx.get("idScript").and_then(|v| v.as_object());
        assert!(ids.is_some(), "{id}: idScript must be an object");
        assert!(
            ids.unwrap().is_empty(),
            "{id}: idScript must be empty for current M2-T9 small fixtures (recorder fail-fasts on random/UUID calls; IdKind/idScript recording is a documented gap)"
        );
        assert!(fx.get("input").is_some(), "{id}: missing input");
        assert!(fx.get("expected").is_some(), "{id}: missing expected");
    }
    let names: Vec<String> = entries.iter().map(|e| e["id"].as_str().unwrap().to_string()).collect();
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!(names, sorted, "index entries must be sorted by id");

    // parent fixture-index.json registration
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest");
    let parent: Value = serde_json::from_str(&std::fs::read_to_string(root.join("fixture-index.json")).unwrap()).unwrap();
    let pfx = parent["fixtures"].as_array().unwrap();
    for e in entries {
        let id = e["id"].as_str().unwrap();
        let pe = pfx
            .iter()
            .find(|p| p["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("parent fixture-index missing {id}"));
        assert_eq!(pe["file"].as_str().unwrap(), format!("M2-T9/{id}.json"));
        assert_eq!(pe["sha256"].as_str().unwrap(), e["sha256"].as_str().unwrap(), "parent sha mismatch {id}");
        assert_eq!(pe["slice"], "M2-T9");
        assert_eq!(pe["expectMode"], "exact");
    }
}

#[test]
fn m2_t9_coverage_report_is_consistent_and_honest() {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../docs/rust-migration/gates/m2-coverage-report.json");
    let report: Value = serde_json::from_str(&fs_read(&p)).unwrap();
    assert_eq!(report["generator"], "scripts/rust-parity/check-m2-coverage.cjs");
    assert_eq!(report["expectedCounts"]["pointTypes"], 29);
    assert_eq!(report["expectedCounts"]["sellPointTypes"], 7);
    assert_eq!(report["expectedCounts"]["gateArms"], 119);
    assert_eq!(report["expectedCounts"]["factorKeys"], 490);
    let mc = &report["m2Fixtures"];
    // Parent backtest fixture-index grew from 172 to 187 rows (T5/T6/T7 row
    // fixtures + TPA active oracle); the regenerated report records 187 total
    // with the same 165 M2-T9 independent fixtures.
    assert_eq!(mc["count"], 187);
    assert_eq!(mc["m2T9Count"], 165);
    let bc = &report["backtestCoverage"];
    for key in ["m2T9Independent", "m2BacktestAll", "indirectM1M3M5", "union"] {
        assert!(bc.get(key).is_some(), "missing coverage block {key}");
    }
    // Truthfulness invariant: top-level pass must be false whenever any reported diff is non-empty.
    let diff = &report["diff"];
    let mut any_missing = 0usize;
    for scope in ["m2T9Independent", "m2BacktestAll", "indirectM1M3M5", "union"] {
        for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
            any_missing += diff[scope][sec].as_array().unwrap().len();
        }
    }
    if any_missing > 0 {
        assert_eq!(report["pass"], false, "report must not claim PASS with non-empty diff");
        assert_ne!(report["status"], "PASS");
    } else {
        // Coverage diff is now closed by M2-T9 independent fixtures, but full
        // M2-T9 Gate acceptance stays honestly INCOMPLETE (182 windows /
        // full ReplayEngine tick replay for every arm / real E2E Gate).
        assert_eq!(report["pass"], true);
        assert_eq!(report["coverageComplete"], true);
        assert_eq!(report["complete"], false, "full M2-T9 Gate must not be claimed complete");
        assert_eq!(report["fullGateStatus"], "INCOMPLETE");
        assert!(report["knownGaps"].as_array().unwrap().len() > 0);
        // Independent coverage must actually be 0 missing on all four dimensions.
        assert_eq!(bc["m2T9Independent"]["missingTotal"], 0);
        let indep = &bc["m2T9Independent"];
        assert_eq!(indep["coveredCounts"]["pointTypes"], 29);
        assert_eq!(indep["coveredCounts"]["sellPointTypes"], 7);
        assert_eq!(indep["coveredCounts"]["gateArms"], 119);
        assert_eq!(indep["coveredCounts"]["factorKeys"], 490);
        assert_eq!(indep["kindBreakdown"]["pointTypeFixtures"], 29);
        assert_eq!(indep["kindBreakdown"]["sellPointTypeFixtures"], 8);
        assert_eq!(indep["kindBreakdown"]["gateArmFixtures"], 119);
        assert_eq!(indep["kindBreakdown"]["factorKeyFixtures"], 2);
        assert_eq!(indep["kindBreakdown"]["baseT9Fixtures"], 7);
    }
    // Coverage numbers must match their missing lists (no hand-edited fake counts).
    assert_eq!(
        bc["m2T9Independent"]["missingTotal"].as_u64().unwrap() as usize,
        diff["m2T9Independent"]["pointTypes"].as_array().unwrap().len()
            + diff["m2T9Independent"]["sellPointTypes"].as_array().unwrap().len()
            + diff["m2T9Independent"]["gateArms"].as_array().unwrap().len()
            + diff["m2T9Independent"]["factorKeys"].as_array().unwrap().len()
    );
    assert_eq!(mc["consistency"]["pass"], true, "M2 fixture index must stay consistent");
    assert_eq!(report["registryCrossCheck"]["pass"], true, "registry cross-check must pass");
    // N1: report m5.consistency.indexCount must reconcile with the on-disk M5 engine index.
    let eng_idx_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../rust/fixtures/engine/index.json");
    let eng_idx: Value = serde_json::from_str(&fs_read(&eng_idx_path)).unwrap();
    let actual_m5_count = eng_idx.as_array().unwrap().len() as u64;
    let reported_m5_count = bc["indirectM1M3M5"]["m5"]["consistency"]["indexCount"].as_u64().unwrap();
    assert_eq!(reported_m5_count, actual_m5_count, "m2-coverage-report m5 indexCount must match rust/fixtures/engine/index.json");
    assert_eq!(bc["indirectM1M3M5"]["m5"]["consistency"]["pass"], true, "M5 engine index consistency must pass");
    assert!(!report["knownDifferences"].as_array().unwrap().is_empty(), "knownDifferences must be listed");
    // The 7 legacy M2-T2/T3/T4 fixtures currently lack clockScript/idScript (reported, not masked).
    let gaps: Vec<&str> = mc["schemaGaps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].as_str().unwrap())
        .collect();
    for legacy in [
        "bt-t2-source-meta-001",
        "bt-quirk-case-count-null",
        "bt-quirk-grad-tie",
        "bt-quirk-window-absorb-order",
        "bt-t3-strategy-assembly-001",
        "bt-t1-gate0-failfast-001",
        "bt-t4-loop-001",
    ] {
        assert!(gaps.contains(&legacy), "expected legacy schema gap listed: {legacy}");
    }
}

fn fs_read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("read {}: {}", p.display(), e))
}

// ───────────────────────────── pure functions ─────────────────────────────

#[test]
fn m2_t9_pure_chain_order_scope_replay() {
    let fx = load_fixture("bt-t9-pure-chain-order-scope-001.json");
    let input = &fx["input"];
    let expected = &fx["expected"];

    // compareByChainOrder
    for (i, pair) in input["comparePairs"].as_array().unwrap().iter().enumerate() {
        let a = js_val(&pair["a"]);
        let b = js_val(&pair["b"]);
        let got = pure::compare_by_chain_order(&a, &b);
        let exp = &expected["compareResults"][i];
        let exp_val = exp["value"].as_f64().unwrap();
        assert!(num_eq(got, exp_val), "compare {} value got={got} exp={exp_val}", exp["name"]);
        let sign = if got < 0.0 { -1 } else if got > 0.0 { 1 } else { 0 };
        assert_eq!(sign, exp["sign"].as_i64().unwrap(), "compare {} sign", exp["name"]);
    }

    // sort cases
    for (i, c) in input["sortCases"].as_array().unwrap().iter().enumerate() {
        let mut rows: Vec<JsonValue> = c["rows"].as_array().unwrap().iter().map(js_val).collect();
        rows.sort_by(|a, b| {
            let d = pure::compare_by_chain_order(a, b);
            d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        });
        let ids: Vec<i64> = rows.iter().map(|r| r.get("id").unwrap().js_to_number() as i64).collect();
        let exp_ids: Vec<i64> = expected["sortCases"][i]["expectedIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap())
            .collect();
        assert_eq!(ids, exp_ids, "sort case {}", c["name"]);
    }

    // filterTokenMetaByAddresses
    for (i, c) in input["filterTokenMetaCases"].as_array().unwrap().iter().enumerate() {
        let mut meta: Vec<(String, JsonValue)> = c["keys"]
            .as_array()
            .unwrap()
            .iter()
            .map(|k| (k.as_str().unwrap().to_string(), JsonValue::Object(vec![])))
            .collect();
        let addrs_v = c["addresses"].as_array().unwrap();
        let addrs: Vec<JsonValue> = addrs_v.iter().map(js_val).collect();
        let out = pure::filter_token_meta_by_addresses(&mut meta, Some(&addrs));
        let exp = &expected["filterTokenMetaCases"][i]["expected"];
        assert_eq!(out.before as i64, exp["before"].as_i64().unwrap(), "{} before", c["name"]);
        assert_eq!(out.kept as i64, exp["kept"].as_i64().unwrap(), "{} kept", c["name"]);
        assert_eq!(out.removed as i64, exp["removed"].as_i64().unwrap(), "{} removed", c["name"]);
        let exp_missing: Vec<String> = exp["missing"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(out.missing, exp_missing, "{} missing", c["name"]);
        let remaining: Vec<String> = meta.iter().map(|(k, _)| k.clone()).collect();
        let exp_rem: Vec<String> = exp["remainingKeys"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(remaining, exp_rem, "{} remainingKeys", c["name"]);
    }

    // filterTickRowsByTokenSet
    let rows_v = input["filterTickRows"]["rows"].as_array().unwrap();
    let rows: Vec<JsonValue> = rows_v.iter().map(js_val).collect();
    for (i, c) in input["filterTickRows"]["cases"].as_array().unwrap().iter().enumerate() {
        let filter_v: Vec<JsonValue> = c["filter"].as_array().unwrap().iter().map(js_val).collect();
        let out = pure::filter_tick_rows_by_token_set(rows.clone(), Some(&filter_v));
        let ids: Vec<i64> = out.iter().map(|r| r.get("id").unwrap().js_to_number() as i64).collect();
        let exp: Vec<i64> = expected["filterTickCases"][i]["expectedIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap())
            .collect();
        assert_eq!(ids, exp, "filterTick {}", c["name"]);
    }

    // scope keys
    for (i, c) in input["windowScopeCases"].as_array().unwrap().iter().enumerate() {
        let s = c["startMs"].as_f64().unwrap();
        let e = c["endMs"].as_f64().unwrap();
        let got = pure::build_window_cache_scope_key(s, e).unwrap();
        assert_eq!(got, expected["windowScopeCases"][i]["expected"].as_str().unwrap());
    }
    for (i, c) in input["caseScopeCases"].as_array().unwrap().iter().enumerate() {
        let id = c["id"].as_str().unwrap();
        let got = pure::build_case_cache_scope_key(id);
        assert_eq!(got, expected["caseScopeCases"][i]["expected"].as_str().unwrap());
    }

    // ensureTicksBlockTime
    for (i, c) in input["ensureCases"].as_array().unwrap().iter().enumerate() {
        let mut ticks: Vec<JsonValue> = c["ticks"].as_array().unwrap().iter().map(js_val).collect();
        let n = pure::ensure_ticks_block_time(&mut ticks).unwrap();
        let exp = &expected["ensureCases"][i];
        assert_eq!(n as i64, exp["expectedCount"].as_i64().unwrap(), "ensure count");
        let got_v: Vec<Value> = ticks.iter().map(serde_from_js).collect();
        value_eq(&Value::Array(got_v), &exp["expectedTicks"], &format!("ensure case {}", c["name"]));
    }

    // memPullTicksFromIndex (monotonic + vt probe + capped summary)
    for (i, c) in input["memPullCases"].as_array().unwrap().iter().enumerate() {
        let rows_v = c["rows"].as_array().unwrap();
        let token = c["token"].as_str().unwrap();
        let anchor = c["anchorMs"].as_f64();
        let mut idx = vec![(
            token.to_lowercase(),
            rows_v.iter().map(js_val).collect::<Vec<_>>(),
        )];
        let token_v = JsonValue::String(token.to_string());
        let res = pure::mem_pull_ticks_from_index(Some(&mut idx), Some(&token_v), anchor).unwrap();
        let exp = &expected["memPullCases"][i];
        let got_rows: Value = Value::Array(res.rows.iter().map(serde_from_js).collect());
        value_eq(&got_rows, &exp["rows"], &format!("memPull {} rows", c["name"]));
        assert_eq!(res.anchor_tick_count as i64, exp["anchorTickCount"].as_i64().unwrap(), "{} anchorTickCount", c["name"]);
        assert_eq!(res.capped, exp["capped"].as_bool().unwrap(), "{} capped", c["name"]);
        let idx_bts: Value = Value::Array(
            idx[0]
                .1
                .iter()
                .map(|r| r.get("block_time").map(serde_from_js).unwrap_or(Value::Null))
                .collect(),
        );
        value_eq(&idx_bts, &exp["indexBlockTimes"], &format!("memPull {} indexBlockTimes", c["name"]));
    }
    {
        let rule = &input["memPullCappedRule"];
        let count = rule["count"].as_u64().unwrap();
        let bn0 = rule["blockNumberStart"].as_f64().unwrap();
        let li = rule["logIndex"].as_f64().unwrap();
        let ts0 = rule["timestampStart"].as_f64().unwrap();
        let step = rule["timestampStep"].as_f64().unwrap();
        let rows: Vec<JsonValue> = (0..count)
            .map(|i| {
                let i_f = i as f64;
                JsonValue::Object(vec![
                    ("id".into(), JsonValue::Number(i_f + 1.0)),
                    ("block_number".into(), JsonValue::Number(bn0 + i_f)),
                    ("log_index".into(), JsonValue::Number(li)),
                    ("timestamp".into(), JsonValue::Number(ts0 + i_f * step)),
                ])
            })
            .collect();
        let mut idx = vec![("0xt".to_string(), rows)];
        let res = pure::mem_pull_ticks_from_index(Some(&mut idx), Some(&JsonValue::String("0xt".into())), None).unwrap();
        let exp = &expected["memPullCapped"];
        assert_eq!(res.rows.len() as i64, exp["rowCount"].as_i64().unwrap());
        assert_eq!(res.anchor_tick_count as i64, exp["anchorTickCount"].as_i64().unwrap());
        assert_eq!(res.capped, exp["capped"].as_bool().unwrap());
        let first_ids: Vec<i64> = res.rows[..3].iter().map(|r| r.get("id").unwrap().js_to_number() as i64).collect();
        let last_ids: Vec<i64> = res.rows[res.rows.len() - 3..].iter().map(|r| r.get("id").unwrap().js_to_number() as i64).collect();
        let exp_first: Vec<i64> = exp["firstIds"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
        let exp_last: Vec<i64> = exp["lastIds"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
        assert_eq!(first_ids, exp_first);
        assert_eq!(last_ids, exp_last);
        let first_bts: Vec<Value> = res.rows[..3].iter().map(|r| r.get("block_time").map(serde_from_js).unwrap_or(Value::Null)).collect();
        value_eq(&Value::Array(first_bts), &exp["firstBlockTimes"], "capped firstBlockTimes");
        assert_eq!(res.rows[300].get("block_number").unwrap().js_to_number() as i64, exp["row300BlockNumber"].as_i64().unwrap());
        assert_eq!(res.rows[300].get("id").unwrap().js_to_number() as i64, exp["row300Id"].as_i64().unwrap());
    }
}

// ───────────────────────────── block clock ─────────────────────────────

fn cadence_json(bc: &BlockClock) -> Value {
    serde_json::to_value(bc.check_cadence()).unwrap()
}
fn stats_json(bc: &BlockClock) -> Value {
    serde_json::to_value(bc.stats()).unwrap()
}

#[test]
fn m2_t9_block_clock_replay() {
    let fx = load_fixture("bt-t9-block-clock-001.json");
    let input = &fx["input"];
    let expected = &fx["expected"];
    assert_eq!(
        richer_core::block_clock::DEFAULT_BLOCK_INTERVAL_MS,
        input["defaultIntervalMs"].as_f64().unwrap()
    );
    for (i, c) in input["constructCases"].as_array().unwrap().iter().enumerate() {
        let opts = c.get("opts");
        let res = BlockClock::from_value(opts);
        let exp = &expected["constructResults"][i];
        let exp_ok = exp["ok"].as_bool().unwrap();
        if exp_ok {
            let bc = res.unwrap_or_else(|e| panic!("construct {} expected ok got {e}", c["name"]));
            let got = bc.block_interval_ms();
            let exp_num = exp["blockIntervalMsNumeric"].as_f64().unwrap();
            assert!(num_eq(got, exp_num), "construct {} interval got={got} exp={exp_num}", c["name"]);
            // N7: compare blockIntervalMsRaw when the JS raw value is numeric; JS
            // string raw ('250') is a non-behavioral internal type gap (Rust stores f64).
            let raw = exp.get("blockIntervalMsRaw").unwrap_or_else(|| panic!("construct {} missing blockIntervalMsRaw", c["name"]));
            if let Some(raw_num) = raw.as_f64() {
                assert!(num_eq(got, raw_num), "construct {} raw numeric got={got} exp={raw_num}", c["name"]);
            } else if let Some(raw_s) = raw.as_str() {
                let coerced: f64 = raw_s.parse().unwrap_or_else(|_| panic!("construct {} raw non-numeric string {raw_s}", c["name"]));
                assert!(num_eq(got, coerced), "construct {} raw string numeric coercion got={got} exp={coerced}", c["name"]);
            } else {
                panic!("construct {} unexpected blockIntervalMsRaw type: {raw}", c["name"]);
            }
        } else {
            let err = res.err().unwrap_or_else(|| panic!("construct {} expected error", c["name"]));
            assert_eq!(err.to_string(), exp["errorMessage"].as_str().unwrap(), "construct {} error", c["name"]);
        }
    }
    for (i, s) in input["sequences"].as_array().unwrap().iter().enumerate() {
        let interval = s.get("intervalOpts").filter(|v| !v.is_null());
        let mut bc = BlockClock::from_value(interval).unwrap_or_else(|e| panic!("clock {}: {e}", s["name"]));
        let calls = s["calls"].as_array().unwrap();
        let mut vts = Vec::new();
        for c in calls {
            let bn = c.get("blockNumber");
            let ts = c["blockTimeMs"].as_f64().unwrap();
            vts.push(bc.time_of_value(bn, ts));
        }
        let exp = &expected["sequences"][i]["expected"];
        let exp_vts: Vec<f64> = exp["vts"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        assert_eq!(vts.len(), exp_vts.len());
        for (j, (g, e)) in vts.iter().zip(exp_vts.iter()).enumerate() {
            assert!(num_eq(*g, *e), "seq {} vt[{j}] got={g} exp={e}", s["name"]);
        }
        value_eq(&stats_json(&bc), &exp["stats"], &format!("seq {} stats", s["name"]));
        value_eq(&cadence_json(&bc), &exp["cadence"], &format!("seq {} cadence", s["name"]));
    }
    for (i, c) in input["annotateInputs"].as_array().unwrap().iter().enumerate() {
        let mut bc = BlockClock::from_value(c.get("intervalOpts").filter(|v| !v.is_null())).unwrap();
        let mut ticks: Vec<Value> = c["ticks"].as_array().unwrap().clone();
        let written = bc.annotate(&mut ticks);
        let exp = &expected["annotateResults"][i]["expected"];
        assert_eq!(written as i64, exp["written"].as_i64().unwrap(), "annotate written");
        value_eq(&Value::Array(ticks), &exp["ticks"], "annotate ticks");
        value_eq(&stats_json(&bc), &exp["stats"], "annotate stats");
        value_eq(&cadence_json(&bc), &exp["cadence"], "annotate cadence");
    }
}

// ───────────────────────────── tick object / axes ─────────────────────────────

struct FixtureTickClient {
    rows: Vec<(Value, TickRow)>,
}

impl FixtureTickClient {
    fn new(rows: &[Value]) -> Self {
        FixtureTickClient {
            rows: rows
                .iter()
                .map(|r| {
                    let t = TickRow::from_raw(r.to_string()).unwrap();
                    (r.clone(), t)
                })
                .collect(),
        }
    }
    fn selected(&self, tokens: &[String], platform: &str, gt: f64, lte: f64) -> Vec<(Value, TickRow)> {
        self.rows
            .iter()
            .filter(|(v, t)| {
                let tok = v["token_address"].as_str().unwrap_or("");
                tokens.iter().any(|x| x == tok)
                    && v["platform"].as_str().unwrap_or("") == platform
                    && t.id_number > gt
                    && t.id_number <= lte
            })
            .cloned()
            .collect()
    }
}

impl TickQueryClient for FixtureTickClient {
    fn head_id(&mut self, _case: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        let mut head: Option<f64> = None;
        for (_, t) in &self.rows {
            head = Some(match head {
                Some(prev) if prev >= t.id_number => prev,
                _ => t.id_number,
            });
        }
        Ok(head)
    }
    fn probe_chunk(&mut self, _case: Option<&str>, _platform: &str, _q: &ProbeQuery) -> Result<Vec<f64>, TickCacheError> {
        Ok(vec![])
    }
    fn anchor_exists(&mut self, _case: Option<&str>, _id: f64) -> Result<bool, TickCacheError> {
        Ok(false)
    }
    fn count_fetch_chunk(&mut self, _case: Option<&str>, q: &CountFetchQuery) -> Result<CountFetchPage, TickCacheError> {
        let m = self.selected(&q.tokens, &q.platform, q.gt_id, q.lte_id);
        Ok(CountFetchPage {
            count: Some(m.len() as f64),
            data: m.into_iter().map(|(_, t)| t).collect(),
        })
    }
    fn keyset_page(&mut self, _case: Option<&str>, q: &KeysetQuery) -> Result<Vec<TickRow>, TickCacheError> {
        let mut m = self.selected(&[q.token.clone()], &q.platform, q.gt_id, q.lte_id);
        m.sort_by(|a, b| a.1.id_number.partial_cmp(&b.1.id_number).unwrap());
        Ok(m.into_iter().take(q.limit).map(|(_, t)| t).collect())
    }
}

#[test]
fn m2_t9_tick_object_axes_replay() {
    let fx = load_fixture("bt-t9-tick-object-axes-001.json");
    let input = &fx["input"];
    let expected = &fx["expected"];
    let raw_rows: Vec<Value> = input["rawRows"].as_array().unwrap().clone();
    let platforms: Vec<String> = input["platforms"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let addresses: Vec<String> = input["addresses"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();

    let mut first_ticks: Vec<ReplayTick> = Vec::new();
    for (i, c) in input["loadCases"].as_array().unwrap().iter().enumerate() {
        let mut client = FixtureTickClient::new(&raw_rows);
        let logger = RecordingLogger::new();
        let sleeper = RecordingSleeper::new();
        let cfg = EngineLoadConfig {
            platforms: platforms.clone(),
            addresses: addresses.clone(),
            source_experiment_id: None,
            tick_cache_scope_key: None,
            case_collection_id: None,
            token_address_filter: None,
            cache_enabled: false,
            force_refresh_cache: false,
            frozen_tick_cache: false,
            config_frozen_tick_cache: false,
            env_frozen: false,
            strip_sender_address: c["stripSenderAddress"].as_bool().unwrap_or(false),
            start_time_filter: c["startTimeFilter"].as_f64(),
            end_time_filter: c["endTimeFilter"].as_f64(),
            max_tick_rows: None,
            experiment_id: Some("exp-bt-t9-tick".to_string()),
        };
        let out = load_wss_ticks(&mut client, &cfg, Path::new("."), &logger, &sleeper, 0.0)
            .unwrap_or_else(|e| panic!("load case {}: {}", c["name"], e.0));
        let exp = &expected["loadCases"][i]["expected"];
        let exp_reg = exp["tsRegressions"].as_i64().unwrap_or_else(|| panic!("load {} missing tsRegressions", c["name"]));
        let actual_reg = out
            .ticks
            .windows(2)
            .filter(|w| w[1].timestamp < w[0].timestamp)
            .count() as i64;
        assert_eq!(actual_reg, exp_reg, "load {} tsRegressions (timestamp descents)", c["name"]);
        let got_v: Vec<Value> = out.ticks.iter().map(|t| t.to_json()).collect();
        assert_eq!(got_v.len() as i64, exp["tickCount"].as_i64().unwrap(), "load {} count", c["name"]);
        value_eq(&Value::Array(got_v), &exp["ticks"], &format!("load {} ticks", c["name"]));
        let warns: Vec<Value> = logger
            .messages()
            .into_iter()
            .filter(|(lvl, _)| *lvl == LogLevel::Warn)
            .map(|(_, m)| Value::String(m))
            .collect();
        value_eq(&Value::Array(warns), &exp["warnMessages"], &format!("load {} warns", c["name"]));
        if i == 0 {
            first_ticks = out.ticks;
        }
    }

    // annotate using loaded full ticks
    let mut ticks_for_annot: Vec<Value> = first_ticks.iter().map(|t| t.to_json()).collect();
    let mut bc = BlockClock::new(None).unwrap();
    let written = bc.annotate(&mut ticks_for_annot);
    let exp_annot = &expected["annotate"];
    assert_eq!(written as i64, exp_annot["written"].as_i64().unwrap());
    value_eq(&Value::Array(ticks_for_annot), &exp_annot["ticks"], "tick annotate ticks");
    value_eq(&stats_json(&bc), &exp_annot["stats"], "tick annotate stats");
    value_eq(&cadence_json(&bc), &exp_annot["cadence"], "tick annotate cadence");

    // ensureTicksBlockTime
    let mut js_ticks: Vec<JsonValue> = first_ticks.iter().map(|t| t.to_js_json()).collect();
    let n = pure::ensure_ticks_block_time(&mut js_ticks).unwrap();
    let exp_ens = &expected["ensure"];
    assert_eq!(n as i64, exp_ens["expectedCount"].as_i64().unwrap());
    let got_ens: Vec<Value> = js_ticks.iter().map(serde_from_js).collect();
    value_eq(&Value::Array(got_ens), &exp_ens["ticks"], "tick ensure");

    // memPull over loaded full ticks (token 0xAAA, anchor from fixture)
    let token = input["memPullCase"]["token"].as_str().unwrap();
    let anchor = input["memPullCase"]["anchorMs"].as_f64();
    let mut group: Vec<(String, Vec<JsonValue>)> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    for t in &first_ticks {
        let tj = t.to_js_json();
        let key = tj.get("token_address").map(|v| v.js_to_string().to_lowercase()).unwrap_or_default();
        let idx = *by_key.entry(key.clone()).or_insert_with(|| {
            group.push((key, Vec::new()));
            group.len() - 1
        });
        group[idx].1.push(tj);
    }
    let res = pure::mem_pull_ticks_from_index(Some(&mut group), Some(&JsonValue::String(token.to_string())), anchor).unwrap();
    let exp_mem = &expected["memPull"];
    let got_rows: Value = Value::Array(res.rows.iter().map(serde_from_js).collect());
    value_eq(&got_rows, &exp_mem["rows"], "tick memPull rows");
    assert_eq!(res.anchor_tick_count as i64, exp_mem["anchorTickCount"].as_i64().unwrap());
    assert_eq!(res.capped, exp_mem["capped"].as_bool().unwrap());
}

// ───────────────────────────── replay harness ─────────────────────────────

struct Shared {
    events: Vec<String>,
    fa_registers: Vec<Value>,
    registered_states: HashSet<String>,
    factors: HashMap<String, FactorMap>,
    skip_build: HashSet<String>,
    fail_process_tick: Option<String>,
    note_grad_calls: Vec<Value>,
    emit_success: VecDeque<bool>,
    write_buffer_enabled: bool,
    pending: usize,
    snapshots: Vec<Value>,
    token_rows: Vec<Value>,
    experiments_writes: Vec<Value>,
    stats_writes: Vec<Value>,
}

impl Shared {
    fn new(fixture_input: &Value) -> Self {
        let fa = &fixture_input["fa"];
        let mut factors = HashMap::new();
        if let Some(obj) = fa["factors"].as_object() {
            for (k, v) in obj {
                let mut fm = FactorMap::new();
                if let Some(n) = v.get("graduationProgress").and_then(|x| x.as_f64()) {
                    fm.insert_number("graduationProgress", n);
                }
                if let Some(n) = v.get("currentPrice").and_then(|x| x.as_f64()) {
                    fm.insert_number("currentPrice", n);
                }
                if let Some(n) = v.get("profitPercent").and_then(|x| x.as_f64()) {
                    fm.insert_number("profitPercent", n);
                }
                if let Some(n) = v.get("holdDuration").and_then(|x| x.as_f64()) {
                    fm.insert_number("holdDuration", n);
                }
                factors.insert(k.clone(), fm);
            }
        }
        let skip_build: HashSet<String> = fa["skipBuild"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let emit_success: VecDeque<bool> = fixture_input["emitSellSuccess"]
            .as_array()
            .map(|a| a.iter().map(|v| v.as_bool().unwrap_or(true)).collect())
            .unwrap_or_default();
        Shared {
            events: Vec::new(),
            fa_registers: Vec::new(),
            registered_states: HashSet::new(),
            factors,
            skip_build,
            fail_process_tick: fa["failProcessTick"].as_str().map(|s| s.to_string()),
            note_grad_calls: Vec::new(),
            emit_success,
            write_buffer_enabled: fixture_input["flags"]
                .get("writeBufferEnabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            pending: 0,
            snapshots: Vec::new(),
            token_rows: Vec::new(),
            experiments_writes: Vec::new(),
            stats_writes: Vec::new(),
        }
    }
}

struct T9Fa {
    s: Rc<RefCell<Shared>>,
}
impl LoopFa for T9Fa {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo, _now_ms: f64) {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("register@{token}"));
        s.registered_states.insert(token.to_string());
        let info_v = json!({
            "createdAtMs": info.created_at_ms,
            "totalSupply": info.total_supply,
            "symbol": info.symbol,
            "creatorAddress": info.creator_address,
            "createTxHash": info.create_tx_hash,
            "platform": info.platform,
            "graduationThresholdBnb": info.graduation_threshold_bnb,
            "launchPriceBnb": info.launch_price_bnb,
        });
        s.fa_registers.push(json!({"token": token, "info": info_v}));
    }
    fn process_tick(&mut self, tick: &ReplayTick) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        if s.fail_process_tick.as_deref() == Some(tick.token_address.as_str()) {
            return Err("simulated processTick failure".to_string());
        }
        s.events.push(format!("processTick@{}", tick.token_address));
        Ok(())
    }
    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap> {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("build@{token}@{}", fmt_num(now_ms)));
        s.factors.get(token).cloned()
    }
    fn should_skip_tick_build(&mut self, token: &str, now_ms: f64) -> bool {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("skip@{token}@{}", fmt_num(now_ms)));
        s.skip_build.contains(token)
    }
    fn get_state(&self, token: &str) -> Option<FaStateView> {
        if self.s.borrow().registered_states.contains(token) {
            Some(FaStateView::default())
        } else {
            None
        }
    }
    fn note_graduation(&mut self, token: &str, funds_bnb: Option<f64>, quote_token: Option<&str>) {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("noteGrad@{token}"));
        s.note_grad_calls.push(json!({
            "token": token,
            "fundsBnb": funds_bnb,
            "quoteToken": quote_token,
        }));
    }
    fn prune_stale_tokens(&mut self, _max_age_ms: f64, _protected: &indexmap::IndexSet<String>, _now_ms: f64) -> Result<i64, String> {
        Ok(0)
    }
    fn pre_filter_skipped(&self) -> u64 {
        0
    }
    fn set_market_feed_enabled(&self, _on: bool) {}
    fn set_pre_filter(&mut self, _ranges: Option<Vec<richer_fa::prefilter::AgeRange>>) {}
    fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        vec![]
    }
}

struct T9Hooks {
    s: Rc<RefCell<Shared>>,
}
impl LoopHooks for T9Hooks {
    fn premise_observe(&mut self, token: &str, _f: &FactorMap, _ts: f64, _st: &mut ReplayState) -> PremiseVerdict {
        self.s.borrow_mut().events.push(format!("premiseObserve@{token}"));
        PremiseVerdict::None
    }
    fn hard_exit_hit(&mut self, _kind: HardExitKind, _token: &str, _f: &FactorMap, _ts: f64, _now: f64, _st: &mut ReplayState) -> bool {
        false
    }
    fn evaluate_sell_path(&mut self, token: &PoolToken, _f: &FactorMap, tick: &ReplayTick, _st: &mut ReplayState) -> TradeOutcome {
        self.s.borrow_mut().events.push(format!("sellPath@{}@{}", token.token, fmt_num(tick.timestamp)));
        TradeOutcome::fail("stub sell path")
    }
    fn fp_retry_due(&mut self, _token: &str, _tick_now: f64, _st: &mut ReplayState) -> bool {
        false
    }
    fn run_buy_evaluation(&mut self, token: &str, _tick: Option<&Value>, fire_ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("buyFire@{token}@{}", fmt_num(fire_ts)));
    }
    fn on_sell_debounce_fire(&mut self, token: &str, _tick: Option<&Value>, fire_ts: f64, _info: Option<&richer_core::sell_debounce::FireInfo>, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("sellConfirmFire@{token}@{}", fmt_num(fire_ts)));
    }
    fn scan_stalled_sell_legs(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("stall@{}", fmt_num(ts)));
    }
    fn scan_burst_cooldown(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("burst@{}", fmt_num(ts)));
    }
    fn scan_premise_exit(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("premise@{}", fmt_num(ts)));
    }
    fn scan_holdings_stop_loss(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("stopLossScan@{}", fmt_num(ts)));
    }
    fn emit_sell_signal(&mut self, token: &PoolToken, strategy: &Value, _f: &FactorMap, now_ts: f64, _tick: Option<&ReplayTick>, _st: &mut ReplayState) -> TradeOutcome {
        let mut s = self.s.borrow_mut();
        let ok = s.emit_success.pop_front().unwrap_or(true);
        let strategy_id = strategy.get("id").and_then(|v| v.as_str()).unwrap_or("");
        s.events.push(format!("emitSell@{}@{}@{now_ts}@{}", token.token, strategy_id, if ok { "ok" } else { "fail" }));
        if ok {
            TradeOutcome::ok()
        } else {
            TradeOutcome::fail("stub sell fail")
        }
    }
    fn force_sell_one(&mut self, _request: &ForceSellRequest, _st: &mut ReplayState) -> ForceSellOutcome {
        ForceSellOutcome { signal_saved: true, executed: true }
    }
    fn drain_inflight(&mut self, _st: &mut ReplayState) {}
}

struct T9Sink {
    s: Rc<RefCell<Shared>>,
    clock: Arc<dyn Clock>,
}
impl ReplaySink for T9Sink {
    fn update_experiment_status(&mut self, status: &str, payload: Value) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("status@{status}"));
        s.experiments_writes.push(payload);
        Ok(())
    }
    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        let mut s = self.s.borrow_mut();
        if let Some(ts) = row.get("snapshot_time").and_then(|v| v.as_str()) {
            s.events.push(format!("snapshot@{ts}"));
        }
        if via_buffer {
            s.pending += 1;
        }
        s.snapshots.push(row);
    }
    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        if s.write_buffer_enabled {
            s.pending += 1;
        }
        s.token_rows.push(row);
        Ok(())
    }
    fn add_token_status_update(&mut self, _token: &str, _status: &str, _updated_at: &str) {}
    fn pending_flush_count(&self) -> usize {
        self.s.borrow().pending
    }
    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("flush@{experiment_id}"));
        s.pending = 0;
        Ok(())
    }
    fn calculate_stats(&mut self, _experiment_id: &str) -> Result<StatsWriteSummary, String> {
        let iso = self.clock.now_iso(ClockSite::StatsCalculatedAt).map_err(|e| e.0)?;
        let stats_json = json!({
            "tokenCount": 0,
            "profitCount": 0,
            "lossCount": 0,
            "winRate": 0,
            "totalReturn": 0,
            "bnbChange": 0,
            "totalSpent": 0,
            "totalReceived": 0,
            "calculatedAt": iso,
        });
        Ok(StatsWriteSummary {
            token_count: 0,
            win_rate: 0.0,
            bnb_change: 0.0,
            total_return: 0.0,
            stats_json,
        })
    }
    fn write_stats(&mut self, _experiment_id: &str, stats: Value) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        s.events.push("statsWrite".to_string());
        s.experiments_writes.push(json!({"stats": stats.clone()}));
        s.stats_writes.push(stats);
        Ok(())
    }
    fn destroy_tpa(&mut self) {}
}

fn fmt_num(x: f64) -> String {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 1e15 {
        format!("{}", x as i64)
    } else {
        richer_backtest::js_json::json_number_display(x)
    }
}

fn clock_from_script(clock_script: &Value) -> Arc<ScriptedClock> {
    let mut clock = ScriptedClock::new();
    let mut obs = None;
    let mut sites: Vec<(ClockSite, Vec<i64>)> = Vec::new();
    for (k, v) in clock_script.as_object().unwrap() {
        if k == "ObservationOnly" && v.as_str() == Some("*") {
            obs = Some(FROZEN_NOW_MS);
            continue;
        }
        let site = ClockSite::from_name(k).unwrap_or_else(|| panic!("unknown ClockSite {k}"));
        let vals: Vec<i64> = v
            .as_array()
            .unwrap()
            .iter()
            .map(|x| {
                let iso = x.as_str().unwrap();
                let ms = richer_backtest::time_iso::js_date_value_ms(Some(&JsonValue::String(iso.to_string())));
                ms as i64
            })
            .collect();
        sites.push((site, vals));
    }
    if let Some(v) = obs {
        clock = clock.with_observation_wildcard(v);
    }
    for (site, vals) in sites {
        clock = clock.with_site(site, vals);
    }
    Arc::new(clock)
}

fn tick_from_json(v: &Value) -> ReplayTick {
    let ts = v["timestamp"].as_f64().unwrap_or(0.0);
    ReplayTick {
        token_address: v["token_address"].as_str().unwrap_or("").to_string(),
        trade_type: v["trade_type"].as_str().unwrap_or("buy").to_string(),
        trader_address: v["trader_address"].as_str().unwrap_or("").to_string(),
        sender_address: v.get("sender_address").and_then(|x| x.as_str()).map(|s| s.to_string()),
        price_bnb: v["price_bnb"].as_f64().unwrap_or(0.0),
        price_usd: v.get("price_usd").and_then(|x| x.as_f64()),
        bnb_amount: v["bnb_amount"].as_f64().unwrap_or(0.0),
        token_amount: v["token_amount"].as_f64().unwrap_or(0.0),
        block_number: v["block_number"].as_f64().unwrap_or(f64::NAN),
        block_number_raw: v.get("block_number").cloned().unwrap_or(Value::Null),
        timestamp: ts,
        tx_hash: v["tx_hash"].as_str().unwrap_or("").to_string(),
        log_index: v["log_index"].as_f64().unwrap_or(0.0),
        log_index_raw: v.get("log_index").cloned().unwrap_or(Value::Null),
        price_outlier: v.get("price_outlier").cloned().unwrap_or(Value::Bool(false)),
        platform: v["platform"].as_str().unwrap_or("fourmeme").to_string(),
        quote_token: v.get("quote_token").and_then(|x| x.as_str()).map(|s| s.to_string()),
        vt: None,
        block_time: None,
    }
}

fn build_replay_config(input: &Value, experiment_id: &str) -> ReplayConfig {
    let flags = &input["flags"];
    let fb = |key: &str, default: bool| flags.get(key).and_then(|v| v.as_bool()).unwrap_or(default);
    let ff = |key: &str, default: f64| flags.get(key).and_then(|v| v.as_f64()).unwrap_or(default);
    let platforms: Vec<String> = input["platforms"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_else(|| vec!["fourmeme".to_string()]);
    let ticks_len = input["ticks"].as_array().map(|a| a.len()).unwrap_or(0);
    ReplayConfig {
        experiment_id: experiment_id.to_string(),
        initial_balance: input["initialBalance"].as_f64().unwrap_or(100.0),
        platforms,
        source_experiment_id: None,
        window_start_ms: None,
        window_end_ms: None,
        tick_build_skip: fb("tickBuildSkip", true),
        dust_tick_gate: fb("dustTickGate", true),
        min_tick_bnb: ff("minTickBnb", 0.001),
        fa_prune_max_age_ms: ff("faPruneMaxAgeMs", 0.0),
        fa_prune_interval_ms: ff("faPruneIntervalMs", 300_000.0),
        pre_filter_ranges: Vec::new(),
        pre_filter_enabled: false,
        stalled_sell_leg_scan_enabled: fb("stalledSellLegScanEnabled", false),
        stalled_scan_after_sec: ff("stalledScanAfterSec", 45.0),
        stop_loss_enabled: fb("stopLossEnabled", false),
        stop_loss_scan_ms: flags.get("stopLossScanMs").and_then(|v| v.as_f64()),
        burst_cooldown_enabled: fb("burstCooldownEnabled", false),
        premise_enabled: fb("premiseEnabled", false),
        premise_fail_exit_active: false,
        sell_hard_exits_enabled: true,
        write_buffer_enabled: fb("writeBufferEnabled", true),
        signal_debounce_ms: ff("signalDebounceMs", 200.0),
        signal_debounce_max_wait_ms: ff("signalDebounceMaxWaitMs", 1000.0),
        buy_signal_cooldown_ms: 3000.0,
        buy_signal_max_per_token: 5.0,
        buy_signal_cooldown_ticks: 0.0,
        max_sell_debounce_ms: ff("maxSellDebounceMs", 3500.0),
        burst_cooldown: None,
        strategy_count: 0,
        engine_id: None,
        processed_data_points: input["processedDataPoints"]
            .as_u64()
            .unwrap_or(ticks_len as u64),
        graduation_trace_token_meta_key_order: None,
    }
}

fn seed_engine(engine: &mut ReplayEngine, input: &Value) {
    if let Some(arr) = input["preSeen"].as_array() {
        for a in arr {
            engine.state.seen_tokens.insert(a.as_str().unwrap().to_string());
        }
    }
    if let Some(arr) = input["presetPool"].as_array() {
        for p in arr {
            let token = p["token"].as_str().unwrap();
            let chain = p["chain"].as_str().unwrap_or("bsc");
            let row = json!({
                "token": token,
                "chain": chain,
                "platform": p["platform"].as_str().unwrap_or("fourmeme"),
                "name": p["name"].as_str().unwrap_or(""),
                "symbol": p["symbol"].as_str().unwrap_or(""),
                "created_at": p["created_at"].as_f64().unwrap_or(0.0),
                "creator_address": p.get("creator_address").cloned().unwrap_or(Value::Null),
            });
            engine.state.add_pool_token(&row);
            let status = p["status"].as_str().unwrap_or("monitoring");
            if status == "bought" {
                if let Some(tok) = engine.state.token_pool.get_token_mut(token, Some(chain)) {
                    tok.status = "bought".to_string();
                }
            }
        }
    }
    if let Some(arr) = input["buyingTokens"].as_array() {
        for a in arr {
            engine.state.buying_tokens.insert(a.as_str().unwrap().to_string());
        }
    }
}

fn check_expected_pool(engine: &ReplayEngine, expected: &Value, label: &str) {
    if let Some(arr) = expected["registeredPool"].as_array() {
        for exp in arr {
            let token = exp["token"].as_str().unwrap();
            let chain = exp["chain"].as_str().unwrap_or("bsc");
            let got = engine
                .state
                .get_pool_token(token, Some(chain))
                .unwrap_or_else(|| panic!("{label}: pool missing {token}"));
            assert_eq!(got.chain, chain, "{label} {token} chain");
            assert_eq!(got.platform, exp["platform"].as_str().unwrap(), "{label} {token} platform");
            assert_eq!(got.name.clone().unwrap_or_default(), exp["name"].as_str().unwrap(), "{label} {token} name");
            assert_eq!(got.symbol.clone().unwrap_or_default(), exp["symbol"].as_str().unwrap(), "{label} {token} symbol");
            assert!(num_eq(got.created_at, exp["created_at"].as_f64().unwrap()), "{label} {token} created_at");
            let got_creator = got.creator_address.clone();
            let exp_creator = exp["creator_address"].as_str().map(|s| s.to_string());
            assert_eq!(got_creator, exp_creator, "{label} {token} creator_address");
            assert_eq!(got.status, exp["status"].as_str().unwrap(), "{label} {token} status");
        }
    } else {
        // failed-fixture / stages arrays exist anyway
        let orig = expected["faRegisterCalls"].as_array().unwrap().len();
        let _ = orig;
    }
}

fn run_mainloop_fixture(name: &str) {
    let fx = load_fixture(name);
    let input = &fx["input"];
    let expected = &fx["expected"];
    let clock = clock_from_script(&fx["clockScript"]);
    let logger = Arc::new(RecordingLogger::new());
    let shared = Rc::new(RefCell::new(Shared::new(input)));
    let ticks: Vec<ReplayTick> = input["ticks"].as_array().unwrap().iter().map(tick_from_json).collect();
    let mut meta = richer_backtest::data_sources::TokenMetaMap::new();
    if let Some(obj) = input["meta"].as_object() {
        for (k, v) in obj {
            meta.set(k.clone(), js_val(v));
        }
    }
    let grads: Vec<GradEvent> = input["graduationEvents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| GradEvent {
            token: g["token"].as_str().unwrap().to_string(),
            ts_ms: g["tsMs"].as_f64().unwrap(),
            funds_bnb: js_val(g.get("fundsBnb").unwrap_or(&Value::Null)),
            quote_token: js_val(g.get("quoteToken").unwrap_or(&Value::Null)),
        })
        .collect();
    let experiment_id = input["experimentId"].as_str().unwrap();
    let config = build_replay_config(input, experiment_id);
    let mut engine = ReplayEngine::new(
        config,
        clock.clone(),
        logger.clone(),
        ticks,
        meta,
        grads,
        Box::new(T9Fa { s: shared.clone() }),
        Box::new(T9Hooks { s: shared.clone() }),
        Box::new(T9Sink { s: shared.clone(), clock: clock.clone() }),
    )
    .unwrap();
    seed_engine(&mut engine, input);
    let outcome = engine.run();

    {
        let s = shared.borrow();
        assert_events(&s.events, &expected["events"], name);
        value_eq(
            &Value::Array(s.fa_registers.clone()),
            &expected["faRegisterCalls"],
            &format!("{name}: faRegisterCalls"),
        );
        value_eq(
            &Value::Array(s.token_rows.clone()),
            &expected["tokenRows"],
            &format!("{name}: tokenRows"),
        );
        value_eq(
            &Value::Array(s.snapshots.clone()),
            &expected["snapshots"],
            &format!("{name}: snapshots"),
        );
        value_eq(
            &Value::Array(s.experiments_writes.clone()),
            &expected["experimentsWrites"],
            &format!("{name}: experimentsWrites"),
        );
        assert_eq!(s.pending as i64, expected["finalPendingCount"].as_i64().unwrap(), "{name}: finalPendingCount");
        if let Some(exp_notes) = expected.get("noteGradCalls") {
            value_eq(&Value::Array(s.note_grad_calls.clone()), exp_notes, &format!("{name}: noteGradCalls"));
        }
    }
    value_eq(&outcome.metrics.to_value(), &expected["metrics"], &format!("{name}: metrics"));
    let counters = json!({
        "dustTicksSkipped": outcome.counters.dust_ticks_skipped,
        "faPruned": outcome.counters.fa_pruned,
        "preFilterSkipped": outcome.counters.pre_filter_skipped,
    });
    value_eq(&counters, &expected["counters"], &format!("{name}: counters"));
    check_expected_pool(&engine, expected, name);
    let exp_final_status = expected["finalStatus"].as_str().unwrap();
    assert_eq!(outcome.completed, exp_final_status == "completed", "{name}: outcome.completed");
    if let Some(msg) = expected.get("errorMessage").and_then(|v| v.as_str()) {
        assert_eq!(outcome.error.as_deref(), Some(msg), "{name}: outcome.error");
    } else {
        assert_eq!(outcome.error, None, "{name}: outcome.error expected None");
    }
    assert_eq!(engine.final_status_set, expected["finalStatusSet"].as_bool().unwrap(), "{name}: finalStatusSet");
    if let Some(exp_grad) = expected.get("graduatedTokens") {
        let got: Vec<Value> = engine.state.graduated_tokens.iter().map(|s| Value::String(s.clone())).collect();
        value_eq(&Value::Array(got), exp_grad, &format!("{name}: graduatedTokens"));
        let got_sold: Vec<Value> = engine.state.graduation_sold_tokens.iter().map(|s| Value::String(s.clone())).collect();
        value_eq(&Value::Array(got_sold), &expected["graduationSoldTokens"], &format!("{name}: graduationSoldTokens"));
        assert_eq!(engine.state.grad_evt_idx as i64, expected["gradEvtIdx"].as_i64().unwrap(), "{name}: gradEvtIdx");
    }
    check_logs(&logger, expected, name);
    clock.assert_consumed(&[]).unwrap_or_else(|e| panic!("{name}: clock script consumption: {e}"));
}

#[test]
fn m2_t9_mainloop_stages_replay() {
    run_mainloop_fixture("bt-t9-mainloop-stages-001.json");
}

#[test]
fn m2_t9_mainloop_graduation_replay() {
    run_mainloop_fixture("bt-t9-mainloop-graduation-001.json");
}

#[test]
fn m2_t9_mainloop_failed_replay() {
    run_mainloop_fixture("bt-t9-mainloop-failed-001.json");
}

// ───────────────────────────── stop semantics ─────────────────────────────

#[test]
fn m2_t9_stop_semantics_replay() {
    let fx = load_fixture("bt-t9-stop-semantics-001.json");
    let input = &fx["input"];
    let expected = &fx["expected"];
    // N7: each stop case has its own clockScript; assert consumption per case so
    // one case cannot under-consume while another over-consumes. Also reconcile
    // the aggregate top-level clockScript with the per-case scripts.
    let mut agg_counts: HashMap<String, usize> = HashMap::new();
    for (i, _c) in input["cases"].as_array().unwrap().iter().enumerate() {
        let exp_cs = &expected["cases"][i]["clockScript"];
        for (site, v) in exp_cs.as_object().unwrap() {
            if site == "ObservationOnly" {
                assert_eq!(v.as_str(), Some("*"));
                continue;
            }
            *agg_counts.entry(site.clone()).or_default() += v.as_array().unwrap().len();
        }
    }
    for (site, v) in fx["clockScript"].as_object().unwrap() {
        if site == "ObservationOnly" {
            assert_eq!(v.as_str(), Some("*"));
            continue;
        }
        assert_eq!(
            agg_counts.get(site).copied().unwrap_or(0),
            v.as_array().unwrap().len(),
            "stop top-level clockScript aggregate mismatch for {site}"
        );
    }
    for (site, n) in &agg_counts {
        if *n > 0 {
            assert!(fx["clockScript"].get(site).is_some(), "top-level clockScript missing aggregate site {site}");
        }
    }
    for (i, c) in input["cases"].as_array().unwrap().iter().enumerate() {
        let exp = &expected["cases"][i];
        let name = c["name"].as_str().unwrap();
        let clock = clock_from_script(&exp["clockScript"]);
        let logger = Arc::new(RecordingLogger::new());
        let shared = Rc::new(RefCell::new(Shared::new(&json!({
            "fa": {"factors": {}, "skipBuild": [], "failProcessTick": null},
            "emitSellSuccess": [],
            "flags": {"writeBufferEnabled": true}
        }))));
        shared.borrow_mut().pending = c["pendingCount"].as_u64().unwrap_or(0) as usize;
        let experiment_id = c["experimentId"].as_str().unwrap();
        let cfg = ReplayConfig {
            experiment_id: experiment_id.to_string(),
            initial_balance: 100.0,
            platforms: vec!["fourmeme".to_string()],
            source_experiment_id: None,
            window_start_ms: None,
            window_end_ms: None,
            tick_build_skip: true,
            dust_tick_gate: true,
            min_tick_bnb: 0.001,
            fa_prune_max_age_ms: 0.0,
            fa_prune_interval_ms: 300_000.0,
            pre_filter_ranges: Vec::new(),
            pre_filter_enabled: false,
            stalled_sell_leg_scan_enabled: false,
            stalled_scan_after_sec: 45.0,
            stop_loss_enabled: false,
            stop_loss_scan_ms: None,
            burst_cooldown_enabled: false,
            premise_enabled: false,
            premise_fail_exit_active: false,
            sell_hard_exits_enabled: true,
            write_buffer_enabled: true,
            signal_debounce_ms: 200.0,
            signal_debounce_max_wait_ms: 1000.0,
            buy_signal_cooldown_ms: 3000.0,
            buy_signal_max_per_token: 5.0,
            buy_signal_cooldown_ticks: 0.0,
            max_sell_debounce_ms: 3500.0,
            burst_cooldown: None,
            strategy_count: 0,
            engine_id: None,
            processed_data_points: 0,
            graduation_trace_token_meta_key_order: None,
        };
        let mut engine = ReplayEngine::new(
            cfg,
            clock.clone(),
            logger.clone(),
            vec![],
            richer_backtest::data_sources::TokenMetaMap::new(),
            vec![],
            Box::new(T9Fa { s: shared.clone() }),
            Box::new(T9Hooks { s: shared.clone() }),
            Box::new(T9Sink { s: shared.clone(), clock: clock.clone() }),
        )
        .unwrap();
        engine.final_status_set = c["finalStatusSet"].as_bool().unwrap();
        engine.is_stopped = c["isStopped"].as_bool().unwrap();
        engine.status = "running".to_string();
        engine.loop_count = c["loopCount"].as_u64().unwrap_or(0) as usize;
        engine.stop().unwrap_or_else(|e| panic!("{name}: stop failed {e}"));
        let s = shared.borrow();
        assert_events(&s.events, &exp["events"], &format!("stop/{name}"));
        value_eq(
            &Value::Array(s.snapshots.clone()),
            &exp["snapshots"],
            &format!("stop/{name}: snapshots"),
        );
        value_eq(
            &Value::Array(s.experiments_writes.clone()),
            &exp["experimentsWrites"],
            &format!("stop/{name}: experimentsWrites"),
        );
        assert_eq!(s.pending as i64, exp["finalPendingCount"].as_i64().unwrap(), "stop/{name}: finalPendingCount");
        drop(s);
        assert_eq!(engine.is_stopped, exp["isStopped"].as_bool().unwrap(), "stop/{name}: isStopped");
        assert_eq!(engine.status, exp["status"].as_str().unwrap(), "stop/{name}: status");
        assert_eq!(engine.final_status_set, exp["finalStatusSet"].as_bool().unwrap(), "stop/{name}: finalStatusSet");
        check_logs(&logger, exp, &format!("stop/{name}"));
        clock.assert_consumed(&[]).unwrap_or_else(|e| panic!("stop/{name}: clock script consumption: {e}"));
    }
}

// ═════════════════════════ M2-T9 independent coverage fixtures ═════════════════════════
//
// bt-pt-* (29 pointTypes), bt-spt-* (7 sellPointTypes + active/policy),
// bt-arm-* (119 gate arms), bt-key-* (490 factor keys).
// Every fixture is recorded from real JS oracle modules (record-backtest-coverage.cjs)
// and replayed against the M2 backtest seam (classifier / gate layer / factor
// adapter / runtime sell path). Zero DB/network.

fn fixture_file_names(prefix: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(fixtures_dir())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|f| f.starts_with(prefix) && f.ends_with(".json") && f != "index.json")
        .collect();
    names.sort();
    names
}

fn jsv(v: &Value) -> JsVal {
    JsVal::from_json_value(v)
}

fn ordered_map_from_json(v: &Value) -> Option<OrderedMap> {
    if v.is_null() {
        return None;
    }
    let obj = v.as_object().unwrap_or_else(|| panic!("expected JSON object, got {v}"));
    let mut m = OrderedMap::new();
    for (k, val) in obj {
        m.insert(k.clone(), jsv(val));
    }
    Some(m)
}

fn factor_results_from_json(v: &Value) -> FactorResults {
    FactorResults::from_fixture_json(v).unwrap_or_else(|e| panic!("FactorResults::from_fixture_json: {e}"))
}

fn ordered_map_to_js(m: &OrderedMap) -> JsVal {
    JsVal::object_from(m.entries().to_vec())
}

#[test]
fn m2_t9_independent_point_types_replay() {
    let files = fixture_file_names("bt-pt-");
    assert_eq!(files.len(), 29, "expected 29 bt-pt fixtures, got {:?}", files);
    let mut covered = HashSet::new();
    for f in &files {
        let fx = load_fixture(f);
        let id = fx["fixtureId"].as_str().unwrap();
        let expected_type = id.strip_prefix("bt-pt-").unwrap().strip_suffix("-001").unwrap();
        let cov = fx["coverage"]["pointTypes"].as_object().unwrap();
        assert!(cov.contains_key(expected_type), "{id}: coverage must claim {expected_type}");
        let tables = fx["input"]["activeTables"].as_object().unwrap();
        let cases = fx["input"]["cases"].as_array().unwrap();
        let exp_cases = fx["expected"]["cases"].as_array().unwrap();
        assert_eq!(cases.len(), exp_cases.len(), "{id}: case count");
        assert!(cases.len() >= 2, "{id}: need hit + miss cases");
        let mut saw_hit = false;
        let mut saw_miss = false;
        for (c, ec) in cases.iter().zip(exp_cases.iter()) {
            let name = c["name"].as_str().unwrap();
            assert_eq!(ec["name"].as_str().unwrap(), name, "{id}: case name order");
            let factors = factor_results_from_json(&c["factors"]);
            let active = ordered_map_from_json(&tables[c["activeRef"].as_str().unwrap()]);
            let got = classify_point_type(&factors, active.as_ref());
            let got_json = match &got {
                Some(info) => {
                    let v = jsval_to_json(&info.to_js_val());
                    // M2 seam: pointType policy -> gate activation/usage
                    let act = jsv(&v["policy"]);
                    let activation = richer_analysis::factor_checks::gate_layer::resolve_activation_val(&act);
                    let usage = richer_analysis::factor_checks::gate_layer::gate_usage_val(&activation);
                    value_eq(
                        &jsval_to_json(&activation),
                        &ec["activation"],
                        &format!("{id}/{name}: activation"),
                    );
                    value_eq(&jsval_to_json(&usage), &ec["usage"], &format!("{id}/{name}: usage"));
                    v
                }
                None => Value::Null,
            };
            value_eq(&got_json, &ec["result"], &format!("{id}/{name}: classification"));
            if got_json["type"].as_str() == Some(expected_type) {
                saw_hit = true;
            } else {
                saw_miss = true;
            }
        }
        assert!(saw_hit, "{id}: no positive case classified as {expected_type}");
        assert!(saw_miss, "{id}: no negative case");
        covered.insert(expected_type.to_string());
    }
    assert_eq!(covered.len(), 29, "all 29 point types must be covered");
}

// ── gate layer arm seam ──

struct ArmGateServices {
    bp: BuyPointCheckService,
    prep: JsVal,
    fp_calls: usize,
    af_calls: usize,
    cheat_calls: usize,
    tpa_calls: usize,
    bp_calls: usize,
}

impl GateServices for ArmGateServices {
    fn prepare_gate_layer(
        &mut self,
        _token_address: &str,
        _meta: &JsVal,
        _context: &JsVal,
        _opts: &JsVal,
    ) -> JsVal {
        self.prep.clone()
    }

    fn evaluate_factor_pre_buy(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        self.fp_calls += 1;
        let token = JsVal::String(token_address.to_string());
        self.bp
            .evaluate_factor_pre_buy(&token, meta, context, opts)
            .map_err(|e| e.message)
    }

    fn evaluate_act_front(
        &mut self,
        _token_address: &str,
        _meta: &JsVal,
        _context: &JsVal,
        _opts: &JsVal,
    ) -> JsVal {
        self.af_calls += 1;
        JsVal::Null
    }

    fn gate_buy_point(
        &mut self,
        _token_address: &str,
        _arg1: &JsVal,
        _arg2: &JsVal,
        _arg3: &JsVal,
    ) -> Result<JsVal, String> {
        self.cheat_calls += 1;
        Ok(JsVal::Null)
    }

    fn tpa_evaluate(&mut self, _input: &JsVal) -> Result<JsVal, String> {
        self.tpa_calls += 1;
        Ok(JsVal::Null)
    }

    fn evaluate_factor_bp(
        &mut self,
        _prep: &JsVal,
        _context: &JsVal,
        _opts: &JsVal,
    ) -> Result<JsVal, String> {
        self.bp_calls += 1;
        Ok(JsVal::Null)
    }

    fn has_tpa_service(&self) -> bool {
        false
    }
}

fn arm_outcome_json(out: &richer_engine::r#abstract::gate_orchestrator::GateLayerOutcome) -> Value {
    json!({
        "pass": out.pass,
        "reason": jsval_to_json(&out.reason),
        "primary": jsval_to_json(&out.primary),
        "t189SbwBurst": out.t189_sbw_burst,
        "statusUpdate": out.status_update.as_ref().map(jsval_to_json).unwrap_or(Value::Null),
        "faProjection": out.fa_projection.as_ref().map(jsval_to_json).unwrap_or(Value::Null),
        "sections": jsval_to_json(&out.sections),
        "gateLayer": jsval_to_json(&out.gate_layer),
        "metaUpdate": out.meta_update.as_ref().map(jsval_to_json).unwrap_or(Value::Null),
        "activation": jsval_to_json(&out.activation),
    })
}

#[test]
fn m2_t9_independent_gate_arms_replay() {
    let files = fixture_file_names("bt-arm-");
    assert_eq!(files.len(), 119, "expected 119 bt-arm fixtures, got {}", files.len());
    let mut covered = HashSet::new();
    for f in &files {
        let fx = load_fixture(f);
        let fid = fx["fixtureId"].as_str().unwrap();
        let arm_code = fid.strip_prefix("bt-arm-").unwrap().strip_suffix("-001").unwrap();
        let cov = fx["coverage"]["gateArms"].as_object().unwrap();
        assert!(cov.contains_key(arm_code), "{fid}: coverage must claim arm {arm_code}");
        let token = jsv(&fx["input"]["token"]);
        let fa_state = jsv(&fx["input"]["faState"]);
        let strategy = jsv(&fx["input"]["strategy"]);
        let signal_id = fx["input"]["signalId"].as_str().unwrap();
        let experiment_id = fx["input"]["experimentId"].as_str().unwrap();
        let anchor_ticks = fx["input"]["prep"]["anchorTickCount"].as_f64().unwrap();
        let capped = fx["input"]["prep"]["capped"].as_bool().unwrap();
        let cases = fx["input"]["cases"].as_array().unwrap();
        let exp_cases = fx["expected"]["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 2, "{fid}: hit+inactive cases");
        assert_eq!(exp_cases.len(), 2, "{fid}: expected cases");
        for (c, ec) in cases.iter().zip(exp_cases.iter()) {
            let cname = c["name"].as_str().unwrap();
            assert_eq!(ec["name"].as_str().unwrap(), cname);
            let prep = JsVal::from_json_value(&json!({
                "ok": true,
                "status": "ok",
                "pull": {"anchorTickCount": anchor_ticks, "capped": capped, "complete": true},
                "snapshot": c["snapshot"],
                "anchorTickCount": anchor_ticks,
                "capped": capped,
            }));
            let bp_cfg = jsv(&json!({
                "enabled": true,
                "factorCheck": {"enabled": true},
                "minTicks": 1,
                "persist": false,
                "settleDelayMs": 0,
            }));
            let bp = BuyPointCheckService::new(
                &bp_cfg,
                BpServiceDeps {
                    factor_mode: true,
                    prebuy_judge: Some(Box::new(FactorChecksPreBuyJudge)),
                    arb_bot_wallets: Some(vec![]),
                    ..Default::default()
                },
            );
            let mut svc = ArmGateServices {
                bp,
                prep,
                fp_calls: 0,
                af_calls: 0,
                cheat_calls: 0,
                tpa_calls: 0,
                bp_calls: 0,
            };
            let mut ctx = GateLayerContext::new(jsv(&c["policy"]), jsv(&c["trendFactors"]));
            ctx.anchor_ms = None;
            ctx.fire_price_bnb = None;
            ctx.strategy_name = Some("BT Arm Probe".to_string());
            ctx.signal_created_at = None;
            ctx.point_type_info = JsVal::Null;
            let out = evaluate_gate_layer_pure(
                &mut svc,
                "0x1111111111111111111111111111111111111111",
                &token,
                &fa_state,
                Some(signal_id),
                &strategy,
                &ctx,
                experiment_id,
                true,
                false,
            )
            .unwrap_or_else(|e| panic!("{fid}/{cname}: evaluate_gate_layer_pure error: {e}"));
            let got = arm_outcome_json(&out);
            for key in [
                "pass", "reason", "primary", "t189SbwBurst", "statusUpdate", "faProjection",
                "sections", "gateLayer", "metaUpdate", "activation",
            ] {
                value_eq(&got[key], &ec[key], &format!("{fid}/{cname}: {key}"));
            }
            let usage = richer_analysis::factor_checks::gate_layer::gate_usage_val(&out.activation);
            value_eq(
                &jsval_to_json(&usage),
                &ec["usage"],
                &format!("{fid}/{cname}: usage"),
            );
            // T447 activation-set pruning: pruned services must never be called.
            assert_eq!(svc.af_calls, 0, "{fid}/{cname}: AF must be pruned");
            assert_eq!(svc.cheat_calls, 0, "{fid}/{cname}: cheat must be pruned");
            assert_eq!(svc.tpa_calls, 0, "{fid}/{cname}: TPA must be pruned");
            assert_eq!(svc.bp_calls, 0, "{fid}/{cname}: BP must be pruned");
            // Gate-row triple invariant pass === !gates.some(blocked)
            let rows = got["sections"]["factorCheck"]["gates"].as_array().unwrap();
            let any_blocked = rows.iter().any(|r| r["blocked"].as_bool() == Some(true));
            assert_eq!(out.pass, !any_blocked, "{fid}/{cname}: pass invariant");
            if cname == "hit" {
                assert_eq!(svc.fp_calls, 1, "{fid}: hit case must invoke FP once");
                assert!(!out.pass, "{fid}: hit case must be blocked");
                let row = rows
                    .iter()
                    .find(|r| r["id"].as_str() == Some(arm_code))
                    .unwrap_or_else(|| panic!("{fid}: arm row {arm_code} missing in gateLayer"));
                assert_eq!(row["activated"], true, "{fid}: arm must be activated");
                assert_eq!(row["hit"], true, "{fid}: arm must hit");
                assert_eq!(row["blocked"], true, "{fid}: hit arm must be blocked");
                for k in ["hit", "activated", "blocked"] {
                    assert!(row[k].is_boolean(), "{fid}: row.{k} must be boolean");
                }
            } else {
                assert_eq!(cname, "inactive");
                assert_eq!(svc.fp_calls, 0, "{fid}: inactive case must not invoke FP");
                assert!(out.pass, "{fid}: inactive policy must pass");
                assert!(rows.is_empty(), "{fid}: inactive policy must emit no gate rows");
            }
        }
        covered.insert(arm_code.to_string());
    }
    assert_eq!(covered.len(), 119, "all 119 gate arms must be covered");
}

// ── factor adapter 490-key fixtures ──

#[test]
fn m2_t9_independent_factor_keys_replay() {
    let files = fixture_file_names("bt-key-");
    assert_eq!(files.len(), 2, "expected 2 bt-key fixtures, got {:?}", files);
    let mut all_covered = HashSet::new();
    for f in &files {
        let fx = load_fixture(f);
        let fid = fx["fixtureId"].as_str().unwrap();
        let cov_keys: Vec<String> = fx["coverage"]["factorKeys"].as_object().unwrap().keys().cloned().collect();
        assert_eq!(cov_keys.len(), 490, "{fid}: coverage must claim all 490 keys");
        let key_set: Vec<String> = fx["expected"]["keySet"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(key_set.len(), 490, "{fid}: expected.keySet len");
        let key_sha = fx["expected"]["keySetSha256"].as_str().unwrap();
        assert_eq!(
            sha256_hex(key_set.join("\n").as_bytes()),
            key_sha,
            "{fid}: 490 key-set sha mismatch"
        );
        assert_eq!(
            key_sha,
            "07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039",
            "{fid}: M1-T4 490-key sha constant"
        );
        for k in &key_set {
            assert!(cov_keys.contains(k), "{fid}: coverage missing key {k}");
        }
        let cases = fx["input"]["cases"].as_array().unwrap();
        let exp_cases = fx["expected"]["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 1);
        for (c, ec) in cases.iter().zip(exp_cases.iter()) {
            let cname = c["name"].as_str().unwrap();
            let entries = c["entries"].as_array().unwrap();
            assert_eq!(entries.len(), 492, "{fid}/{cname}: 490 keys + 2 shadow entries");
            let mut map = FactorMap::new();
            for e in entries {
                let arr = e.as_array().unwrap();
                let k: Cow<'static, str> = Cow::Owned(arr[0].as_str().unwrap().to_string());
                match arr[1].as_str().unwrap() {
                    "num" => { map.fields.insert(k, FactorValue::Number(arr[2].as_f64().unwrap())); }
                    "str" => { map.fields.insert(k, FactorValue::StrOwned(arr[2].as_str().unwrap().to_string())); }
                    "bool" => { map.fields.insert(k, FactorValue::Bool(arr[2].as_bool().unwrap())); }
                    "null" => { map.fields.insert(k, FactorValue::Null); }
                    other => panic!("{fid}/{cname}: unknown entry type {other}"),
                }
            }
            assert_eq!(map.len(), 492, "{fid}/{cname}: FactorMap len");
            let fr = adapter_for_frame(&map);
            let got_keys = factor_results_keys(&fr);
            let exp_keys: Vec<String> = ec["keys"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
            assert_eq!(got_keys, exp_keys, "{fid}/{cname}: fire-frame key order");
            let jsvals = factor_results_to_jsval(&fr);
            let trend = build_factor_values_for_time_series(&jsvals);
            value_eq(&trend, &ec["trendFactors"], &format!("{fid}/{cname}: trendFactors"));
            // Per-key Object.is-equivalent check over the whole 492-entry fire frame.
            let trend_obj = trend.as_object().unwrap();
            for e in entries {
                let arr = e.as_array().unwrap();
                let k = arr[0].as_str().unwrap();
                let tv = trend_obj.get(k).unwrap_or_else(|| panic!("{fid}/{cname}: trendFactors lost key {k}"));
                let ev = &ec["trendFactors"][k];
                value_eq(tv, ev, &format!("{fid}/{cname}: key {k}"));
            }
            for k in &key_set {
                assert!(trend_obj.contains_key(k), "{fid}/{cname}: missing 490 key {k}");
                all_covered.insert(k.clone());
            }
        }
    }
    assert_eq!(all_covered.len(), 490, "bt-key fixtures must cover all 490 FA keys");
}

// ── sell point types: pure classify + active/policy + runtime sell path ──

#[test]
fn m2_t9_independent_sell_point_types_classify_and_policy_replay() {
    let files = fixture_file_names("bt-spt-");
    assert_eq!(files.len(), 8, "expected 7 bt-spt-<type> + bt-spt-active-fallback, got {:?}", files);
    let spt_fix = files.iter().filter(|f| !f.starts_with("bt-spt-active-fallback")).collect::<Vec<_>>();
    assert_eq!(spt_fix.len(), 7);
    let mut covered = HashSet::new();
    for f in &files {
        let fx = load_fixture(f);
        let fid = fx["fixtureId"].as_str().unwrap();
        if f.starts_with("bt-spt-active-fallback") {
            let cfg = &fx["input"]["activeCfg"];
            let ov = resolve_sell_point_type_override(&jsv(cfg)).unwrap();
            let active = effective_sell_point_type_active(ov.as_ref());
            value_eq(
                &jsval_to_json(&ordered_map_to_js(&active)),
                &fx["expected"]["activeTable"],
                &format!("{fid}: activeTable"),
            );
            for (c, ec) in fx["input"]["cases"].as_array().unwrap().iter().zip(fx["expected"]["cases"].as_array().unwrap()) {
                let fr = factor_results_from_json(&c["factors"]);
                let got = classify_sell_point_type(&fr, Some(&active), None);
                let got_json = got.map(|i| jsval_to_json(&i.to_js_val())).unwrap_or(Value::Null);
                value_eq(&got_json, &ec["result"], &format!("{fid}/{cname}", cname = c["name"].as_str().unwrap()));
            }
            for (d, ed) in fx["input"]["dirty"].as_array().unwrap().iter().zip(fx["expected"]["dirty"].as_array().unwrap()) {
                let name = d["name"].as_str().unwrap();
                let input = jsv(&d["input"]);
                let got_err = match d["op"].as_str().unwrap() {
                    "resolveSellPointTypeOverride" => resolve_sell_point_type_override(&input).err(),
                    "resolveSellPointTypePolicyOverride" => resolve_sell_point_type_policy_override(&input).err(),
                    other => panic!("{fid}/{name}: unknown op {other}"),
                };
                let got_err = got_err.unwrap_or_else(|| panic!("{fid}/{name}: expected Err"));
                assert_eq!(
                    got_err,
                    ed["throws"]["message"].as_str().unwrap(),
                    "{fid}/{name}: error message mismatch"
                );
            }
            continue;
        }
        let expected_type = fid.strip_prefix("bt-spt-").unwrap().strip_suffix("-001").unwrap();
        let cov = fx["coverage"]["sellPointTypes"].as_object().unwrap();
        assert!(cov.contains_key(expected_type), "{fid}: coverage must claim {expected_type}");
        let active = ordered_map_from_json(&fx["input"]["activeById"]).unwrap();
        let policy_cfg = &fx["input"]["policyCfg"];
        let policy_override = resolve_sell_point_type_policy_override(&jsv(policy_cfg))
            .unwrap_or_else(|e| panic!("{fid}: policy override failed: {e}"));
        assert!(policy_override.is_some(), "{fid}: policy override must resolve");
        // Classification cases: hit + miss via M2/strategy sell classifier.
        let classify_cases = fx["input"]["classifyCases"].as_array().unwrap();
        let exp_classify = fx["expected"]["classifyCases"].as_array().unwrap();
        assert_eq!(classify_cases.len(), exp_classify.len());
        let mut saw_hit = false;
        let mut saw_other = false;
        for (c, ec) in classify_cases.iter().zip(exp_classify.iter()) {
            let fr = factor_results_from_json(&c["factors"]);
            let got = classify_sell_point_type(&fr, Some(&active), policy_override.as_ref());
            let got_json = got.map(|i| jsval_to_json(&i.to_js_val())).unwrap_or(Value::Null);
            value_eq(&got_json, &ec["result"], &format!("{fid}: classify {}", c["name"].as_str().unwrap()));
            if got_json["type"].as_str() == Some(expected_type) { saw_hit = true; } else { saw_other = true; }
        }
        assert!(saw_hit, "{fid}: no positive classification case");
        assert!(saw_other, "{fid}: no negative classification case");
        covered.insert(expected_type.to_string());
    }
    assert_eq!(covered.len(), 7, "all 7 sell point types must be covered; missing {:?}",
        ["market_maker_loss","mega_cap","ultra_cap","high_cap","mid_cap","low_cap","normal"]
            .iter().filter(|t| !covered.contains(**t)).collect::<Vec<_>>());
}

#[derive(Clone)]
struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

struct SeqIds(Mutex<HashMap<IdKind, u64>>);
impl SeqIds {
    fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}
impl IdGenerator for SeqIds {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
        let mut g = self.0.lock().unwrap();
        let n = g.entry(kind).or_insert(0);
        *n += 1;
        Ok(format!("{}-{}", kind.name(), *n))
    }
    fn next_u64(&self, kind: IdKind) -> Result<u64, ClockError> {
        let mut g = self.0.lock().unwrap();
        let n = g.entry(kind).or_insert(0);
        *n += 1;
        Ok(*n)
    }
}

struct SptFa {
    factors: FactorMap,
    states: HashMap<String, FaStateView>,
    premise: Option<richer_fa::types::EntryPremise>,
    burst_view: Option<richer_core::fa_pure_monitors::BurstCooldownView>,
}
impl SptFa {
    fn from_factors(factors: &Value) -> Self {
        let mut fm = FactorMap::new();
        for (k, v) in factors.as_object().unwrap() {
            let key: Cow<'static, str> = Cow::Owned(k.clone());
            match v {
                Value::Number(n) => { fm.fields.insert(key, FactorValue::Number(n.as_f64().unwrap())); }
                Value::String(s) => { fm.fields.insert(key, FactorValue::StrOwned(s.clone())); }
                Value::Bool(b) => { fm.fields.insert(key, FactorValue::Bool(*b)); }
                Value::Null => { fm.fields.insert(key, FactorValue::Null); }
                other => panic!("unsupported factor value {other}"),
            }
        }
        Self {
            factors: fm,
            states: HashMap::new(),
            premise: None,
            burst_view: None,
        }
    }
}
impl LoopFa for SptFa {
    fn register_token(&mut self, token: &str, _info: &FaRegisterInfo, now_ms: f64) {
        self.states.insert(
            token.to_string(),
            FaStateView {
                last_tick_at: Some(now_ms),
                last_substantial_tick_at: Some(now_ms),
                graduated: false,
                last_funds_bnb: 0.0,
                current_price_bnb: 0.5,
                tick_count: 1,
            },
        );
    }
    fn process_tick(&mut self, _tick: &ReplayTick) -> Result<(), String> { Ok(()) }
    fn build_factor_map(&mut self, _token: &str, _now_ms: f64) -> Option<FactorMap> {
        Some(self.factors.clone())
    }
    fn should_skip_tick_build(&mut self, _token: &str, _now_ms: f64) -> bool { false }
    fn get_state(&self, token: &str) -> Option<FaStateView> { self.states.get(token).cloned() }
    fn note_graduation(&mut self, _token: &str, _f: Option<f64>, _q: Option<&str>) {}
    fn prune_stale_tokens(
        &mut self,
        _max_age_ms: f64,
        _protected: &indexmap::IndexSet<String>,
        _now_ms: f64,
    ) -> Result<i64, String> { Ok(0) }
    fn pre_filter_skipped(&self) -> u64 { 0 }
    fn set_market_feed_enabled(&self, _on: bool) {}
    fn set_pre_filter(&mut self, _ranges: Option<Vec<richer_fa::prefilter::AgeRange>>) {}
    fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        self.factors.keys().map(|k| k.as_ref().to_string()).collect()
    }
    fn mark_buy_fire(&mut self, _token: &str, _p: f64) {}
    fn clear_buy_fire(&mut self, _token: &str) {}
    fn set_buy_state_default(&mut self, _token: &str, _b: f64, _u: f64, _t: f64, _s: f64, _n: f64) {}
    fn mark_bought_by_point_type(&mut self, _token: &str, _pt: Option<&str>) {}
    fn mark_entry_activity(&mut self, _token: &str, _t: f64) {}
    fn clear_buy_state(&mut self, _token: &str, _k: &str) {}
    fn mark_last_exit_kind(&mut self, _token: &str, _kind: &str, _at: Option<f64>) {}
    fn get_entry_premise(&self, _token: &str) -> Option<richer_fa::types::EntryPremise> { self.premise.clone() }
    fn set_entry_premise(&mut self, _token: &str, _arg: richer_fa::types::PremiseArg) -> bool { false }
    fn mark_entry_premise_checking(&mut self, _token: &str) -> bool { false }
    fn release_entry_premise_checking(&mut self, _token: &str) {}
    fn confirm_entry_premise(&mut self, _token: &str, _at_ms: Option<f64>) -> bool { false }
    fn mark_entry_premise_failed(&mut self, _token: &str) -> bool { false }
    fn revert_entry_anchors(&mut self, _token: &str) -> bool { true }
    fn burst_cooldown_view(
        &self,
        _token: &str,
        _cfg: Option<&richer_core::fa_shared_constants::BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView> {
        self.burst_view.clone()
    }
    fn clear_burst_cooldown(&mut self, _token: &str) { self.burst_view = None; }
}

struct SptNoopHooks;
impl LoopHooks for SptNoopHooks {}

fn spt_tick(token: &str, ts: f64) -> ReplayTick {
    ReplayTick {
        token_address: token.to_string(),
        trade_type: "buy".into(),
        trader_address: "0xtrader".into(),
        sender_address: Some("0xsender".into()),
        price_bnb: 0.5,
        price_usd: Some(0.5),
        bnb_amount: 0.1,
        token_amount: 0.2,
        block_number: 10.0,
        block_number_raw: json!(10),
        timestamp: ts,
        tx_hash: format!("0x{:x}", ts as i64),
        log_index: 0.0,
        log_index_raw: json!(0),
        price_outlier: json!(false),
        platform: "fourmeme".into(),
        quote_token: None,
        vt: None,
        block_time: None,
    }
}

fn spt_meta_map() -> TokenMetaMap {
    let mut m = TokenMetaMap::new();
    let row = json!({
        "createdAtSec": 1_700_000_000,
        "totalSupply": 1_000_000.0,
        "symbol": "TST",
        "creator": "0xcreator",
        "platform": "fourmeme",
    });
    m.set("0xt".to_string(), js_json::parse_json(&row.to_string()).unwrap());
    m
}

fn spt_replay_config() -> ReplayConfig {
    ReplayConfig {
        experiment_id: "exp-bt-spt".into(),
        initial_balance: 100.0,
        platforms: vec!["fourmeme".into()],
        source_experiment_id: None,
        window_start_ms: Some(0.0),
        window_end_ms: Some(1_000_000_000.0),
        tick_build_skip: true,
        dust_tick_gate: false,
        min_tick_bnb: 0.001,
        fa_prune_max_age_ms: 0.0,
        fa_prune_interval_ms: 300_000.0,
        pre_filter_ranges: Vec::new(),
        pre_filter_enabled: false,
        stalled_sell_leg_scan_enabled: false,
        stalled_scan_after_sec: 45.0,
        stop_loss_enabled: false,
        stop_loss_scan_ms: None,
        burst_cooldown_enabled: false,
        premise_enabled: false,
        premise_fail_exit_active: false,
        sell_hard_exits_enabled: true,
        write_buffer_enabled: true,
        signal_debounce_ms: 200.0,
        signal_debounce_max_wait_ms: 1000.0,
        buy_signal_cooldown_ms: 3000.0,
        buy_signal_max_per_token: 5.0,
        buy_signal_cooldown_ticks: 0.0,
        max_sell_debounce_ms: 3500.0,
        burst_cooldown: None,
        strategy_count: 2,
        engine_id: Some("bt-spt".into()),
        processed_data_points: 0,
        graduation_trace_token_meta_key_order: None,
    }
}

#[test]
fn m2_t9_independent_sell_point_types_runtime_replay() {
    let files: Vec<String> = fixture_file_names("bt-spt-")
        .into_iter()
        .filter(|f| !f.starts_with("bt-spt-active-fallback"))
        .collect();
    assert_eq!(files.len(), 7);
    for f in &files {
        let fx = load_fixture(f);
        let fid = fx["fixtureId"].as_str().unwrap();
        let active = ordered_map_from_json(&fx["input"]["activeById"]).unwrap();
        let policy_override = resolve_sell_point_type_policy_override(&jsv(&fx["input"]["policyCfg"]))
            .unwrap();
        let buy_leg = fx["input"]["buyLeg"].clone();
        let sell_leg = fx["input"]["sellLeg"].clone();
        let legs = vec![jsv(&buy_leg), jsv(&sell_leg)];
        let mut strategy_engine = richer_strategy::strategy::StrategyEngine::new();
        strategy_engine.load_strategies(&legs, None, None, None).unwrap();
        let init = RuntimeInit {
            experiment_id: "exp-bt-spt".into(),
            initial_balance: 100.0,
            trade_amount: 0.1,
            per_card_bnb: None,
            write_normal_signals: false,
            signal_gate_real: false,
            unified_gate_layer: false,
            pack_cheat_check: false,
            pack_act_front: false,
            pack_buy_point: false,
            pack_factor_check: false,
            pack_point_type: false,
            ws_cfg_raw: json!({}),
            tpa_gate: json!({}),
            tpa_load_active: false,
            factor_sell_filter: Some(fx["input"]["factorSellFilter"].clone()),
            stop_loss: ParsedStopLoss { price_pct: None, time_sec: None, scan_interval_ms: None },
            sell_hard_exits_enabled: true,
            burst_cooldown: false,
            burst_cooldown_config: None,
            stalled_sell_leg_scan_enabled: false,
            stalled_scan_after_sec: 45.0,
            max_sell_debounce_ms: 3500.0,
            premise_enabled: false,
            premise_fail_exit_active: false,
            cum_loss_lock_pct: None,
            strategy_engine,
            buy_trigger_keys: None,
            trigger_cheap_keys: None,
            sg_excluded_ids: None,
            point_type_active_by_id: None,
            point_type_card_quota: None,
            sell_point_type_active_by_id: active,
            sell_point_type_policy_by_id: policy_override,
            premise_by_type: Vec::new(),
            premise_leg_ids: Default::default(),
        };
        let clock = Arc::new(FixedClock(1_700_000_000_000));
        let ids = Arc::new(SeqIds::new());
        let logger = Arc::new(RecordingLogger::new());
        let sink = BufferedReplaySink::new(
            "exp-bt-spt",
            clock.clone(),
            logger.clone(),
            Arc::new(NoopSleeper),
            true,
        );
        let store = sink.store.clone();
        let rt = BacktestRuntime::new(init, clock.clone(), ids.clone());
        let rt = rt.unwrap_or_else(|e| panic!("{fid}: BacktestRuntime init failed: {e}"));
        let base = 1_700_000_000_000.0;
        let fa = SptFa::from_factors(&fx["input"]["factors"]);
        let mut eng = ReplayEngine::new(
            spt_replay_config(),
            clock,
            logger,
            vec![spt_tick("0xt", base), spt_tick("0xt", base + 500.0)],
            spt_meta_map(),
            Vec::new(),
            Box::new(fa),
            Box::new(SptNoopHooks),
            Box::new(sink),
        )
        .unwrap();
        eng.set_runtime(Box::new(rt));
        let outcome = eng.run();
        assert!(outcome.completed, "{fid}: replay failed: {:?}", outcome.error);
        let g = store.lock().unwrap();
        let signals = g.rows_for("strategy_signals");
        let sell_sig = signals
            .iter()
            .find(|r| r["action"] == "sell")
            .unwrap_or_else(|| panic!("{fid}: no sell signal row; signals={signals:?}"));
        let md = &sell_sig["metadata"];
        value_eq(
            &md["sellPointType"],
            &fx["expected"]["runtime"]["pointType"],
            &format!("{fid}: sellPointType metadata"),
        );
        value_eq(
            &md["sellGateLayer"],
            &fx["expected"]["runtime"]["gateLayer"],
            &format!("{fid}: sellGateLayer metadata"),
        );
        assert_eq!(
            fx["expected"]["runtime"]["blocked"].as_bool().unwrap(),
            false,
            "{fid}: fixture scenario expected non-blocked sell"
        );
        let trades = g.rows_for("trades");
        assert!(
            trades.iter().any(|t| t["trade_direction"] == "sell"),
            "{fid}: sell trade not executed; trades={trades:?}"
        );
    }
}

#[test]
fn m2_t9_independent_coverage_tamper_negative_controls() {
    // Each independent-coverage fixture family must fail closed when its
    // expected value is altered (the exact comparator used by the replay
    // tests must reject the tamper).
    fn assert_eq_panics(a: &Value, b: &Value, path: &str) {
        assert!(!values_equal(a, b), "{path}: values_equal unexpectedly true");
        let res = std::panic::catch_unwind(|| value_eq(a, b, path));
        assert!(res.is_err(), "{path}: value_eq must panic on tamper");
    }

    // bt-pt-*: pointType classification result + policy activation tamper.
    let pt = load_fixture("bt-pt-normal-001.json");
    let mut pt_mut = pt.clone();
    pt_mut["expected"]["cases"][0]["result"]["type"] = json!("not_normal");
    assert_eq_panics(
        &pt["expected"]["cases"][0]["result"],
        &pt_mut["expected"]["cases"][0]["result"],
        "bt-pt result tamper",
    );
    let mut pt_mut2 = pt.clone();
    pt_mut2["expected"]["cases"][0]["activation"]["cheat"] = json!("skip");
    assert_eq_panics(
        &pt["expected"]["cases"][0]["activation"],
        &pt_mut2["expected"]["cases"][0]["activation"],
        "bt-pt activation tamper",
    );

    // bt-arm-*: gate row hit/blocked + gateLayer summary + pass tamper.
    let arm = load_fixture("bt-arm-confirm_age_stale-001.json");
    let arm_got = &arm["expected"]["cases"][0];
    let mut arm_mut = arm.clone();
    arm_mut["expected"]["cases"][0]["sections"]["factorCheck"]["gates"][0]["blocked"] = json!(false);
    assert_eq_panics(
        &arm_got["sections"],
        &arm_mut["expected"]["cases"][0]["sections"],
        "bt-arm gate row tamper",
    );
    let mut arm_mut2 = arm.clone();
    arm_mut2["expected"]["cases"][0]["gateLayer"]["summary"]["blocked"] = json!(0);
    assert_eq_panics(
        &arm_got["gateLayer"],
        &arm_mut2["expected"]["cases"][0]["gateLayer"],
        "bt-arm gateLayer summary tamper",
    );
    let mut arm_mut3 = arm.clone();
    arm_mut3["expected"]["cases"][0]["pass"] = json!(true);
    assert_eq_panics(
        &arm_got["pass"],
        &arm_mut3["expected"]["cases"][0]["pass"],
        "bt-arm pass tamper",
    );
    let mut arm_mut4 = arm.clone();
    arm_mut4["expected"]["cases"][1]["primary"] = json!({"gate": "fp", "code": "x"});
    assert_eq_panics(
        &arm["expected"]["cases"][1]["primary"],
        &arm_mut4["expected"]["cases"][1]["primary"],
        "bt-arm inactive primary tamper",
    );

    // bt-spt-*: sellPointType policy + sellGateLayer row tamper.
    let spt = load_fixture("bt-spt-mega_cap-001.json");
    let mut spt_mut = spt.clone();
    spt_mut["expected"]["runtime"]["pointType"]["policy"]["famousHold"] = json!("active");
    assert_eq_panics(
        &spt["expected"]["runtime"]["pointType"],
        &spt_mut["expected"]["runtime"]["pointType"],
        "bt-spt pointType tamper",
    );
    let mut spt_mut2 = spt.clone();
    let rows = spt_mut2["expected"]["runtime"]["gateLayer"]["rows"].as_array_mut().unwrap();
    rows[0]["blocked"] = json!(true);
    assert_eq_panics(
        &spt["expected"]["runtime"]["gateLayer"],
        &spt_mut2["expected"]["runtime"]["gateLayer"],
        "bt-spt gateLayer row tamper",
    );

    // bt-key-*: per-key value tamper + ordered key-list tamper + 490-set hash tamper.
    let key = load_fixture("bt-key-full-490-001.json");
    let trend = &key["expected"]["cases"][0]["trendFactors"];
    let first_key = key["expected"]["cases"][0]["keys"][0].as_str().unwrap().to_string();
    let mut key_mut = key.clone();
    let orig = trend[&first_key].as_f64().unwrap();
    key_mut["expected"]["cases"][0]["trendFactors"][&first_key] = json!(orig + 1.0);
    assert_eq_panics(
        trend,
        &key_mut["expected"]["cases"][0]["trendFactors"],
        "bt-key value tamper",
    );
    let mut keys_got: Vec<String> = key["expected"]["cases"][0]["keys"].as_array().unwrap()
        .iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let mut keys_mut = keys_got.clone();
    keys_mut.swap(0, 1);
    assert_ne!(keys_got, keys_mut, "bt-key key-order tamper must differ");
    keys_got.remove(0);
    let key_sha = key["expected"]["keySetSha256"].as_str().unwrap();
    assert_eq!(sha256_hex(key["expected"]["keySet"].as_array().unwrap().iter()
        .map(|v| v.as_str().unwrap()).collect::<Vec<_>>().join("\n").as_bytes()), key_sha);
    assert_eq!(key_sha, "07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039");
}

#[test]
fn m2_t9_strict_numeric_comparator_rejects_1000ms_drift() {
    // N2 negative control: +1000ms on epoch-ms / integer / time fields MUST be rejected
    // by the exact numeric comparator (the old 1e-9 relative tolerance accepted it).
    let bc = load_fixture("bt-t9-block-clock-001.json");
    let mut bc_mut = bc.clone();
    let v = bc["expected"]["sequences"][0]["expected"]["vts"][3].as_f64().unwrap();
    bc_mut["expected"]["sequences"][0]["expected"]["vts"][3] = json!(v + 1000.0);
    assert!(!values_equal(&bc_mut["expected"], &bc["expected"]), "BlockClock vt +1000ms must be rejected");
    assert!(!num_eq(v + 1000.0, v));

    let tick = load_fixture("bt-t9-tick-object-axes-001.json");
    let mut tick_mut = tick.clone();
    let ts = tick["expected"]["loadCases"][0]["expected"]["ticks"][0]["timestamp"].as_f64().unwrap();
    tick_mut["expected"]["loadCases"][0]["expected"]["ticks"][0]["timestamp"] = json!(ts + 1000.0);
    assert!(!values_equal(&tick_mut["expected"], &tick["expected"]), "tick timestamp +1000ms must be rejected");

    let stages = load_fixture("bt-t9-mainloop-stages-001.json");
    let mut stages_mut = stages.clone();
    let created = stages["expected"]["faRegisterCalls"][0]["info"]["createdAtMs"].as_f64().unwrap();
    stages_mut["expected"]["faRegisterCalls"][0]["info"]["createdAtMs"] = json!(created + 1000.0);
    assert!(!values_equal(&stages_mut["expected"], &stages["expected"]), "faRegisterCalls createdAtMs +1000ms must be rejected");

    // Also prove value_eq (used by replay assertions) panics on such a drift.
    let panic = std::panic::catch_unwind(|| {
        value_eq(
            &bc_mut["expected"]["sequences"][0]["expected"]["vts"],
            &bc["expected"]["sequences"][0]["expected"]["vts"],
            "negative-control",
        );
    });
    assert!(panic.is_err(), "value_eq must panic on +1000ms epoch-ms drift");
}
