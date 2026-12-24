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

use richer_backtest::determinism::{
    Clock, ClockSite, ScriptedClock,
};
use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig, ReplayTick};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::pure;
use richer_backtest::replay::*;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::sha::sha256_hex;
use richer_backtest::tick_cache::codec::{TickCacheError, TickRow};
use richer_backtest::tick_cache::sidecar::GradEvent;
use richer_backtest::tick_source::{
    CountFetchPage, CountFetchQuery, KeysetQuery, ProbeQuery, TickQueryClient,
};
use richer_core::block_clock::BlockClock;
use richer_engine::r#abstract::signals::TradeOutcome;
use richer_engine::token_pool::PoolToken;
use richer_fa::types::FactorMap;
use serde_json::{json, Value};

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
    assert_eq!(entries.len(), 7, "expected 7 M2-T9 fixtures");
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
    assert_eq!(mc["count"], 14);
    assert_eq!(mc["m2T9Count"], 7);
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
