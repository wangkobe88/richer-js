//! M3 factor-checks JS oracle fixtures parity (47 logical fixtures / 1947 ops).
//!
//! Loads `rust/fixtures/analysis/factor-checks/*.json` (schema v1) and replays
//! every fixture op through `support::factor_checks_ops::run_op`, comparing
//! encoded output against the recorded JS oracle expectation. `jsOnly` ops are
//! asserted explicitly (counted, never silently skipped).

#![allow(dead_code)]

mod support;

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use serde_json::Value;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/factor-checks")
}

struct Stats {
    run: usize,
    passed: usize,
    failed: usize,
    skipped: usize,
    js_only_expect_ids: Vec<String>,
}

fn run_file(name: &str, opts: &CompareOptions, enforce_js_only: bool) -> Stats {
    let path = fixtures_dir().join(name);
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
    let root: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", name, e));
    let file_js_only: Vec<String> = root
        .get("jsOnlyExpectIds")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let fixtures = root
        .get("fixtures")
        .and_then(|v| v.as_array())
        .unwrap_or_else(|| panic!("{}: missing fixtures", name));
    let mut stats = Stats {
        run: 0,
        passed: 0,
        failed: 0,
        skipped: 0,
        js_only_expect_ids: Vec::new(),
    };
    let mut failures: Vec<String> = Vec::new();
    for fx in fixtures {
        let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
        let fx_js_only: Vec<String> = fx
            .get("jsOnlyExpectIds")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        for op in ops {
            let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("?");
            let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("?");
            let is_js_only = op.get("jsOnly").and_then(|v| v.as_bool()).unwrap_or(false)
                || fx_js_only.iter().any(|x| x == eid)
                || file_js_only.iter().any(|x| x == eid);
            if is_js_only {
                stats.skipped += 1;
                stats.js_only_expect_ids.push(eid.to_string());
                // jsOnly ops still must be declared in expects; assert presence.
                assert!(
                    expects.contains_key(eid),
                    "{}:{} [{}] jsOnly missing expect entry",
                    name, fid, eid
                );
                // Verify the JS-throw expectation is indeed a $jsThrow marker.
                if enforce_js_only {
                    let exp = &expects[eid];
                    assert!(
                        exp.get("$jsThrow").is_some(),
                        "{}:{} [{}] jsOnly expect should be $jsThrow, got {}",
                        name, fid, eid, exp
                    );
                }
                continue;
            }
            stats.run += 1;
            let input = op
                .get("input")
                .cloned()
                .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
            let rust_val = match support::factor_checks_ops::run_op(op_name, &input) {
                Ok(v) => v,
                Err(e) => e.to_fixture(),
            };
            let expected = match expects.get(eid) {
                Some(v) => v.clone(),
                None => {
                    stats.failed += 1;
                    failures.push(format!("{}:{} [{}] missing expect entry", name, fid, eid));
                    continue;
                }
            };
            let diffs = compare_json(&expected, &rust_val, opts);
            if diffs.is_empty() {
                stats.passed += 1;
            } else {
                stats.failed += 1;
                let mut lines = format!(
                    "{}:{} [{}] op={} {} diffs:",
                    name,
                    fid,
                    eid,
                    op_name,
                    diffs.len()
                );
                for d in diffs.iter().take(40) {
                    lines.push_str(&format!(
                        "\n    path={} reason={} js={} rust={}",
                        d.path,
                        d.reason,
                        d.js.as_deref().unwrap_or("<missing>"),
                        d.rust.as_deref().unwrap_or("<missing>")
                    ));
                }
                failures.push(lines);
            }
        }
    }
    if !failures.is_empty() {
        eprintln!("── {}: {} failed ──", name, stats.failed);
        for f in failures.iter().take(80) {
            eprintln!("{}", f);
        }
        if failures.len() > 80 {
            eprintln!("... and {} more failures", failures.len() - 80);
        }
    }
    println!(
        "fixture file {}: run={} passed={} failed={} skipped_jsOnly={}",
        name, stats.run, stats.passed, stats.failed, stats.skipped
    );
    stats
}

#[test]
fn m3_factor_checks_fixtures_parity() {
    let opts = CompareOptions {
        max_diffs: 40,
        ..CompareOptions::default()
    };
    let files: [(&str, usize, usize); 11] = [
        ("registry_constants.json", 19, 0),
        ("orders_and_hashes.json", 1, 0),
        ("fp_arms_boundary.json", 910, 0),
        ("fp_special_arms.json", 240, 0),
        ("fp_activation_modes.json", 105, 0),
        ("fp_fuzz.json", 6, 0),
        ("responders.json", 226, 0),
        ("gate_layer.json", 244, 0),
        ("module_registry.json", 45, 0),
        ("policy_activation_table.json", 90, 0),
        ("js_num_and_strings.json", 60, 1),
    ];
    let mut total_run = 0;
    let mut total_passed = 0;
    let mut total_failed = 0;
    let mut total_skipped = 0;
    let mut skipped_ids: Vec<String> = Vec::new();
    for (f, expected_run, expected_skip) in files {
        let s = run_file(f, &opts, expected_skip > 0);
        assert_eq!(s.run, expected_run, "{}: run op count drift", f);
        assert_eq!(
            s.skipped, expected_skip,
            "{}: jsOnly skip count drift (explicit jsOnlyExpectIds={:?})",
            f, s.js_only_expect_ids
        );
        total_run += s.run;
        total_passed += s.passed;
        total_failed += s.failed;
        total_skipped += s.skipped;
        skipped_ids.extend(s.js_only_expect_ids);
    }
    println!(
        "M3 FACTOR-CHECKS FIXTURES TOTAL: run={} passed={} failed={} skipped_jsOnly={} ids={:?}",
        total_run, total_passed, total_failed, total_skipped, skipped_ids
    );
    assert_eq!(total_run, 1946, "expected 1946 non-jsOnly ops");
    assert_eq!(total_skipped, 1, "expected exactly 1 jsOnly op (declared)");
    assert_eq!(skipped_ids, vec!["bad_row_big_buyer_dumping_string_lastSellSec".to_string()]);
    assert_eq!(total_passed, 1946);
    assert_eq!(total_failed, 0, "fixture parity failures: {}", total_failed);
}
