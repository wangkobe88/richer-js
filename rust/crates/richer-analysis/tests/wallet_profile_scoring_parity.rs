//! M3 wallet-profile-scoring JS oracle fixture parity (W1-W5 pure + real TPA scenario).
//!
//! Reads `rust/fixtures/analysis/wallet-profile-scoring.json` (schema v1) and replays every
//! op through `support::ops::run_op`, comparing encoded output against the JS-recorded
//! expectation (strict non-float equality; float abs/rel ≤ 1e-9; key order ignored;
//! missing ≠ null ≠ $jsUndefined). Ops flagged `jsOnlyExpectIds` are counted and skipped.

#![allow(dead_code)]

mod support;

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use serde_json::Value;

fn fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/wallet-profile-scoring.json")
}

fn run_all() -> (usize, usize, usize, usize, usize) {
    let path = fixture_path();
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
    let root: Value =
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", path.display(), e));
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
        .unwrap_or_else(|| panic!("missing fixtures"));
    let opts = CompareOptions {
        max_diffs: 30,
        ..CompareOptions::default()
    };
    let mut ops_run = 0usize;
    let mut ops_skipped = 0usize;
    let mut passed = 0usize;
    let mut failed = 0usize;
    let mut fixtures_seen = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for fx in fixtures {
        fixtures_seen += 1;
        let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
        let ops = fx
            .get("ops")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let expects = fx
            .get("expect")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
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
            let input = op
                .get("input")
                .cloned()
                .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
            let rust_val = match support::ops::run_op(op_name, &input) {
                Ok(v) => v,
                Err(e) => e.to_fixture(),
            };
            let expected = match expects.get(eid) {
                Some(v) => v.clone(),
                None => {
                    failed += 1;
                    failures.push(format!("{} [{}] missing expect entry", fid, eid));
                    continue;
                }
            };
            let diffs = compare_json(&expected, &rust_val, &opts);
            if diffs.is_empty() {
                passed += 1;
            } else {
                failed += 1;
                let mut lines =
                    format!("{} [{}] op={} {} diffs:", fid, eid, op_name, diffs.len());
                for d in diffs.iter().take(12) {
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
        eprintln!("── wallet-profile-scoring: {} failed ──", failed);
        for f in failures.iter().take(80) {
            eprintln!("{}", f);
        }
    }
    println!(
        "wallet-profile-scoring fixtures={} run={} passed={} failed={} skipped_jsOnly={}",
        fixtures_seen, ops_run, passed, failed, ops_skipped
    );
    (fixtures_seen, ops_run, passed, failed, ops_skipped)
}

#[test]
fn wallet_profile_scoring_fixture_parity() {
    let (fixtures, run, passed, failed, skipped) = run_all();
    assert_eq!(fixtures, 14, "fixture count drift (expected 14 pure/TPA fixtures)");
    assert_eq!(failed, 0, "wallet-profile-scoring fixture parity failures: {}", failed);
    assert_eq!(run, passed, "all executed ops must pass");
    assert_eq!(skipped, 8, "expected exactly 8 jsOnly skips (DIV-001/003/004/007)");
    assert!(run > 400, "op coverage unexpectedly small: {}", run);
}

#[test]
fn wallet_profile_scoring_fixture_metadata_and_encoding() {
    let text = fs::read_to_string(fixture_path()).expect("read fixture");
    let root: Value = serde_json::from_str(&text).expect("parse fixture");
    assert_eq!(root["schemaVersion"], 1);
    assert_eq!(root["baselineCommit"], "093732b3");
    assert_eq!(root["generatedBy"], "scripts/rust-parity/record-m3-wallet-fixtures.cjs");
    assert_eq!(root["encoding"], "scripts/rust-parity/core-fixture-codec.cjs");
    let spec_rel = root["spec"].as_str().expect("spec path");
    let root_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let spec_text = fs::read_to_string(root_dir.join(spec_rel)).expect("read spec");
    let hash = support::sha256::sha256_hex(spec_text.as_bytes());
    assert_eq!(root["specSha256"].as_str(), Some(hash.as_str()), "spec sha256 drift");
    let src = root["sourceSha256"].as_object().expect("sourceSha256");
    for f in [
        "src/services/wallet-profile-builder.js",
        "src/services/wallet-scorer.js",
        "src/services/low-level-bad-action.js",
        "src/services/tiny-level-bad-action.js",
        "src/services/good-action.js",
        "src/market-analysis/tpa-gate.js",
        "scripts/build-wallet-profiles.cjs",
        "scripts/wallet-profiles/lib/tick-data-cache.js",
        "scripts/wallet-profiles/lib/data-fetcher.js",
    ] {
        let path = root_dir.join(f);
        let data = fs::read(&path).unwrap_or_else(|e| panic!("read {}: {}", f, e));
        let got = support::sha256::sha256_hex(&data);
        assert_eq!(
            src.get(f).and_then(|v| v.as_str()),
            Some(got.as_str()),
            "sourceSha256 drift for {}",
            f
        );
    }
    // Every expectId is unique and matches op count
    let mut ids = std::collections::HashSet::new();
    let mut ops = 0usize;
    for fx in root["fixtures"].as_array().expect("fixtures") {
        for op in fx["ops"].as_array().expect("ops") {
            let eid = op["expectId"].as_str().expect("expectId");
            assert!(ids.insert(eid.to_string()), "duplicate expectId {}", eid);
            assert!(fx["expect"].get(eid).is_some(), "missing expect {}", eid);
            ops += 1;
        }
    }
    let listed = root["expectIds"].as_array().expect("expectIds").len();
    assert_eq!(listed, ops);
}
