//! M3 tpa-sell-gate JS oracle fixtures parity.
//!
//! Loads `rust/fixtures/analysis/tpa-sell/*.json` (schema v1) and replays every
//! fixture op through `support::ops::run_op`, comparing encoded output against
//! the recorded JS oracle expectation. Ops flagged `jsOnly` are skipped (typed
//! Value-level harness has no equivalent for raw JS iterable/throw shapes).

#![allow(dead_code)]

mod support;

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_analysis::jsutil::{jval, decode_fixture};
use serde_json::Value;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tpa-sell")
}

fn encode_output(v: &Value) -> Value {
    // Already encoded JSON (harness returns encoded fixture values via jval/decode);
    // normalize by round-tripping through JsVal to cover $jsNumber etc if any.
    v.clone()
}

fn run_file(name: &str, opts: &CompareOptions) -> (usize, usize, usize, usize) {
    let path = fixtures_dir().join(name);
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
    let root: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", name, e));
    let js_only_ids: Vec<String> = root
        .get("jsOnlyExpectIds")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let fixtures = root
        .get("fixtures")
        .and_then(|v| v.as_array())
        .unwrap_or_else(|| panic!("{}: missing fixtures", name));
    let mut ops_run = 0usize;
    let mut ops_skipped = 0usize;
    let mut passed = 0usize;
    let mut failed = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for fx in fixtures {
        let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
        let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        for op in ops {
            let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("?");
            let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("?");
            let is_js_only = op
                .get("jsOnly")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                || js_only_ids.iter().any(|x| x == eid);
            if is_js_only {
                ops_skipped += 1;
                continue;
            }
            ops_run += 1;
            let input = op.get("input").cloned().unwrap_or_else(|| Value::Object(serde_json::Map::new()));
            let result = support::ops::run_op(op_name, &input);
            let rust_val = match result {
                Ok(v) => encode_output(&v),
                Err(e) => e.to_fixture(),
            };
            let expected = match expects.get(eid) {
                Some(v) => v.clone(),
                None => {
                    failed += 1;
                    failures.push(format!("{}:{} [{}] missing expect entry", name, fid, eid));
                    continue;
                }
            };
            let diffs = compare_json(&expected, &rust_val, opts);
            if diffs.is_empty() {
                passed += 1;
            } else {
                failed += 1;
                let mut lines = format!("{}:{} [{}] op={} {} diffs:", name, fid, eid, op_name, diffs.len());
                for d in diffs.iter().take(50) {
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
        eprintln!("── {}: {} failed ──", name, failed);
        for f in failures.iter().take(60) {
            eprintln!("{}", f);
        }
        if failures.len() > 60 {
            eprintln!("... and {} more failures", failures.len() - 60);
        }
    }
    println!(
        "fixture file {}: run={} passed={} failed={} skipped_jsOnly={}",
        name, ops_run, passed, failed, ops_skipped
    );
    (ops_run, passed, failed, ops_skipped)
}

#[test]
fn m3_tpa_sell_fixtures_parity() {
    let _ = decode_fixture; // keep import used
    let _ = jval;
    let opts = CompareOptions { max_diffs: 50, ..CompareOptions::default() };
    let files = [
        ("tpa-conviction.json", 153usize),
        ("tpa-gate.json", 204usize),
        ("sell-gate-layer.json", 321usize),
        ("sell-side-analysis.json", 127usize),
    ];
    let mut total_run = 0;
    let mut total_passed = 0;
    let mut total_failed = 0;
    let mut total_skipped = 0;
    for (f, expected_ops) in files {
        let (r, p, fa, s) = run_file(f, &opts);
        assert_eq!(r, expected_ops, "{}: op count drift", f);
        total_run += r;
        total_passed += p;
        total_failed += fa;
        total_skipped += s;
    }
    println!(
        "M3 TPA-SELL FIXTURES TOTAL: run={} passed={} failed={} skipped_jsOnly={}",
        total_run, total_passed, total_failed, total_skipped
    );
    assert_eq!(total_run, 805);
    assert_eq!(total_passed, 805);
    assert_eq!(total_failed, 0, "fixture parity failures: {}", total_failed);
    assert_eq!(total_skipped, 6, "expected 6 jsOnly skips");
}
