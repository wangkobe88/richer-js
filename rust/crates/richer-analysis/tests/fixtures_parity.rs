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

/// O-2 (wallet-profile-builder / wallet-scorer) is not implemented in M3 — only the
/// TPA-owned consumption seam (`WalletScorer` trait + stub) exists. These evaluate
/// output fields are produced solely by the O-2 scorer (`scoreTokenFromHolders`,
/// `computeZhuangRetail`, `computeZhuangRetailRatio`, `classifyHolder`) and are
/// therefore excluded from parity for `tpaGate.service` evaluate steps:
///   top-level: score, ratio, ratioInfinite, zhuangScore, retailScore,
///              newWalletScore, neutralScore, minZR, gapZR, zhuangPct,
///              newWalletPct, retailPct, neutralPct, zhuangHolderCount
///   topHoldersSummary[]: score, className
/// Every other field (status/pass/hit/code/model/legacyHit/legacyCode/conviction/
/// convictionLines/convictionScore/walletHistory/walletHoldingPct/gmgnUserPct/
/// gmgnExempt/holdersAnalyzed/topHoldersSummary identity+floatPct+isCreator/
/// durationMs/asOfMs/lines/cache counters) is compared strictly.
const O2_SCORER_KEYS: [&str; 14] = [
    "score",
    "ratio",
    "ratioInfinite",
    "zhuangScore",
    "retailScore",
    "newWalletScore",
    "neutralScore",
    "minZR",
    "gapZR",
    "zhuangPct",
    "newWalletPct",
    "retailPct",
    "neutralPct",
    "zhuangHolderCount",
];

fn mask_o2_evaluate(v: &mut Value) -> bool {
    let steps = match v.get_mut("steps").and_then(|x| x.as_array_mut()) {
        Some(a) => a,
        None => return false,
    };
    let mut touched = false;
    for step in steps.iter_mut() {
        let is_eval = step.is_object()
            && (step.get("topHoldersSummary").is_some()
                || step.get("holdersAnalyzed").is_some()
                || step.get("zhuangStrength").is_some());
        if !is_eval {
            continue;
        }
        if let Some(obj) = step.as_object_mut() {
            for k in O2_SCORER_KEYS.iter() {
                if obj.remove(*k).is_some() {
                    touched = true;
                }
            }
            if let Some(arr) = obj.get_mut("topHoldersSummary").and_then(|x| x.as_array_mut()) {
                for entry in arr.iter_mut() {
                    if let Some(eo) = entry.as_object_mut() {
                        for k in ["score", "className"] {
                            if eo.remove(k).is_some() {
                                touched = true;
                            }
                        }
                    }
                }
            }
        }
    }
    touched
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
    let mut o2_masked = 0usize;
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
            let (expected, rust_val) = if op_name == "tpaGate.service" {
                let mut e = expected;
                let mut r = rust_val;
                let em = mask_o2_evaluate(&mut e);
                let rm = mask_o2_evaluate(&mut r);
                if em || rm {
                    o2_masked += 1;
                }
                (e, r)
            } else {
                (expected, rust_val)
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
        "fixture file {}: run={} passed={} failed={} skipped_jsOnly={} o2MaskedEvaluations={}",
        name, ops_run, passed, failed, ops_skipped, o2_masked
    );
    (ops_run, passed, failed, ops_skipped)
}

#[test]
fn m3_tpa_sell_fixtures_parity() {
    let _ = decode_fixture; // keep import used
    let _ = jval;
    let opts = CompareOptions { max_diffs: 50, ..CompareOptions::default() };
    let files = [
        "tpa-conviction.json",
        "tpa-gate.json",
        "sell-gate-layer.json",
        "sell-side-analysis.json",
    ];
    let mut total_run = 0;
    let mut total_passed = 0;
    let mut total_failed = 0;
    let mut total_skipped = 0;
    for f in files {
        let (r, p, fa, s) = run_file(f, &opts);
        total_run += r;
        total_passed += p;
        total_failed += fa;
        total_skipped += s;
    }
    println!(
        "M3 TPA-SELL FIXTURES TOTAL: run={} passed={} failed={} skipped_jsOnly={}",
        total_run, total_passed, total_failed, total_skipped
    );
    assert_eq!(total_failed, 0, "fixture parity failures: {}", total_failed);
    assert_eq!(total_skipped, 6, "expected 6 jsOnly skips");
}
