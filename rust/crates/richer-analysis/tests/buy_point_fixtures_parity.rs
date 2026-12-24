//! M3 buy-point-analysis JS oracle fixtures parity.
//!
//! Loads `rust/fixtures/analysis/buy-point/*.json` (index.json `files` list) and replays
//! every op through `support::ops::run_op`, comparing encoded output against the recorded
//! JS oracle expectation. Ops listed in `jsOnlyExpectIds` / flagged `jsOnly` are legacy
//! Jev-chain reference only (Lead Gate 0) and are skipped explicitly.

#![allow(dead_code)]

mod support;

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use serde_json::Value;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/buy-point")
}

#[test]
fn m3_buy_point_fixtures_parity() {
    let index_path = fixtures_dir().join("index.json");
    let index_text = fs::read_to_string(&index_path)
        .unwrap_or_else(|e| panic!("read {:?}: {}", index_path, e));
    let index: Value = serde_json::from_str(&index_text)
        .unwrap_or_else(|e| panic!("parse index.json: {}", e));
    let files: Vec<String> = index
        .get("files")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|f| f.get("file").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    assert_eq!(files.len(), 24, "expected 24 fixture files");

    let opts = CompareOptions { max_diffs: 50, ..CompareOptions::default() };
    let mut total_run = 0usize;
    let mut total_passed = 0usize;
    let mut total_failed = 0usize;
    let mut total_skipped = 0usize;
    let mut failures: Vec<String> = Vec::new();

    for name in files.iter() {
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
        for fx in fixtures {
            let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
            let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
            for op in ops {
                let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("?");
                let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("?");
                let is_js_only = op.get("jsOnly").and_then(|v| v.as_bool()).unwrap_or(false)
                    || js_only_ids.iter().any(|x| x == eid);
                if is_js_only {
                    total_skipped += 1;
                    continue;
                }
                total_run += 1;
                let input = op
                    .get("input")
                    .cloned()
                    .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                let result = support::ops::run_op(op_name, &input);
                let rust_val = match result {
                    Ok(v) => v,
                    Err(e) => e.to_fixture(),
                };
                let expected = match expects.get(eid) {
                    Some(v) => v.clone(),
                    None => {
                        total_failed += 1;
                        failures.push(format!("{}:{} [{}] missing expect entry", name, fid, eid));
                        continue;
                    }
                };
                let diffs = compare_json(&expected, &rust_val, &opts);
                if diffs.is_empty() {
                    total_passed += 1;
                } else {
                    total_failed += 1;
                    let mut lines = format!(
                        "{}:{} [{}] op={} {} diffs:",
                        name, fid, eid, op_name, diffs.len()
                    );
                    for d in diffs.iter().take(30) {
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
    }
    if !failures.is_empty() {
        eprintln!("── buy-point fixtures: {} failed ──", total_failed);
        for f in failures.iter().take(80) {
            eprintln!("{}", f);
        }
        if failures.len() > 80 {
            eprintln!("... and {} more failures", failures.len() - 80);
        }
    }
    println!(
        "M3 BUY-POINT FIXTURES TOTAL: run={} passed={} failed={} skipped_jsOnly={}",
        total_run, total_passed, total_failed, total_skipped
    );
    assert_eq!(total_failed, 0, "fixture parity failures: {}", total_failed);
    assert_eq!(total_skipped, 12, "expected 12 jsOnly skips");
    assert_eq!(total_run, 605, "expected 605 runnable ops (617 - 12 jsOnly)");
    assert_eq!(total_passed, 605, "expected 605 passed ops");
}
