//! Unit/parity tests for `buy_point::primitives` + `buy_point::snapshot`.
//!
//! Replays all `snapshot.build` ops from `rust/fixtures/analysis/buy-point/snapshot_*.json`
//! through `build_buy_point_snapshot` and compares the buy-point-owned fields
//! (`tokenMeta/anchor/capped/dtBase/signalInfo/cheatBurst/buyDerived`) against the
//! JS oracle fixtures. Also replays `primitives.*` ops.

use std::fs;
use std::path::PathBuf;

use richer_analysis::buy_point::primitives::{
    bp_in_win, bp_t_end_of, detect_swings, SNAPSHOT_EXPORT_NAMES,
};
use richer_analysis::buy_point::snapshot::build_buy_point_snapshot;
use richer_analysis::jsutil::{decode_fixture, jval};
use richer_core::compare::{compare_json, CompareOptions};
use serde_json::Value;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/buy-point")
}

fn parse_fixture(name: &str) -> Value {
    let path = fixtures_dir().join(name);
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", name, e))
}

fn throw_parts(expected: &Value) -> Option<(String, String)> {
    let t = expected.get("$jsThrow")?;
    let name = t
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Error")
        .to_string();
    let msg = t
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Some((name, msg))
}

fn split_throw(err: &str) -> (String, String) {
    if let Some(rest) = err.strip_prefix("TypeError: ") {
        ("TypeError".to_string(), rest.to_string())
    } else if let Some(rest) = err.strip_prefix("Error: ") {
        ("Error".to_string(), rest.to_string())
    } else {
        ("Error".to_string(), err.to_string())
    }
}

const SNAPSHOT_FILES: [&str; 10] = [
    "snapshot_rows_a.json",
    "snapshot_empty.json",
    "snapshot_dt_nan.json",
    "snapshot_fuzz.json",
    "snapshot_launch.json",
    "snapshot_famous.json",
    "snapshot_phase_flow.json",
    "snapshot_windows_edges.json",
    "snapshot_dump_stuffing.json",
    "snapshot_burst_squad_defer.json",
];

const COMPARE_FIELDS: [&str; 7] = [
    "tokenMeta",
    "anchor",
    "capped",
    "dtBase",
    "signalInfo",
    "cheatBurst",
    "buyDerived",
];

#[test]
fn buy_point_snapshot_fixtures_parity() {
    let opts = CompareOptions {
        max_diffs: 30,
        ..CompareOptions::default()
    };
    let mut run = 0usize;
    let mut passed = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for file in SNAPSHOT_FILES {
        let root = parse_fixture(file);
        let fixtures = root
            .get("fixtures")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        for fx in fixtures {
            let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
            let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
            for op in ops {
                if op.get("op").and_then(|v| v.as_str()) != Some("snapshot.build") {
                    continue;
                }
                let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("?");
                let input_raw = op.get("input").cloned().unwrap_or(Value::Null);
                let input = match decode_fixture(&input_raw) {
                    Ok(v) => v,
                    Err(e) => {
                        failures.push(format!("{}:{} [{}] input decode: {}", file, fid, eid, e));
                        continue;
                    }
                };
                let expected = match expects.get(eid) {
                    Some(v) => v.clone(),
                    None => {
                        failures.push(format!("{}:{} [{}] missing expect", file, fid, eid));
                        continue;
                    }
                };
                run += 1;
                let rows = richer_analysis::jsutil::prop(&input, "rows");
                let token_meta = richer_analysis::jsutil::prop(&input, "tokenMeta");
                let options = richer_analysis::jsutil::prop(&input, "options");
                let res = build_buy_point_snapshot(
                    &if matches!(rows, richer_strategy::JsVal::Undefined) {
                        richer_strategy::JsVal::array(Vec::new())
                    } else {
                        rows
                    },
                    &if matches!(token_meta, richer_strategy::JsVal::Undefined) {
                        richer_strategy::JsVal::object()
                    } else {
                        token_meta
                    },
                    &options,
                );
                if let Some((name, msg)) = throw_parts(&expected) {
                    match res {
                        Ok(_) => failures.push(format!(
                            "{}:{} [{}] expected throw {}: {} but got Ok",
                            file, fid, eid, name, msg
                        )),
                        Err(e) => {
                            let (rn, rm) = split_throw(&e);
                            if rn != name || rm != msg {
                                failures.push(format!(
                                    "{}:{} [{}] throw mismatch js={}:{} rust={}:{}",
                                    file, fid, eid, name, msg, rn, rm
                                ));
                            } else {
                                passed += 1;
                            }
                        }
                    }
                    continue;
                }
                match res {
                    Err(e) => {
                        failures.push(format!("{}:{} [{}] unexpected Err: {}", file, fid, eid, e));
                    }
                    Ok(snap) => {
                        let encoded = jval(&snap);
                        let mut ok = true;
                        let mut diffs_out: Vec<String> = Vec::new();
                        for field in COMPARE_FIELDS {
                            let exp_f = expected.get(field).cloned().unwrap_or(Value::Null);
                            let got_f = encoded.get(field).cloned().unwrap_or(Value::Null);
                            let diffs = compare_json(&exp_f, &got_f, &opts);
                            if !diffs.is_empty() {
                                ok = false;
                                let mut line = format!(
                                    "{}:{} [{}] field={} {} diffs:",
                                    file,
                                    fid,
                                    eid,
                                    field,
                                    diffs.len()
                                );
                                for d in diffs.iter().take(12) {
                                    line.push_str(&format!(
                                        "\n    path={} reason={} js={} rust={}",
                                        d.path,
                                        d.reason,
                                        d.js.as_deref().unwrap_or("<missing>"),
                                        d.rust.as_deref().unwrap_or("<missing>")
                                    ));
                                }
                                diffs_out.push(line);
                            }
                        }
                        if ok {
                            passed += 1;
                        } else {
                            failures.push(diffs_out.join("\n"));
                        }
                    }
                }
            }
        }
    }
    if !failures.is_empty() {
        for f in failures.iter().take(40) {
            eprintln!("{}", f);
        }
        eprintln!("... total failures: {}", failures.len());
    }
    println!("buy-point snapshot parity: run={} passed={} failed={}", run, passed, failures.len());
    assert_eq!(failures.len(), 0, "snapshot parity failures: {}", failures.len());
    assert_eq!(run, 138, "expected 138 snapshot.build ops");
}

#[test]
fn buy_point_primitives_fixtures_parity() {
    let root = parse_fixture("primitives_swings.json");
    let fx = root
        .get("fixtures")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .cloned()
        .unwrap_or(Value::Null);
    let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    let opts = CompareOptions {
        max_diffs: 20,
        ..CompareOptions::default()
    };
    let mut run = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for op in ops {
        let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("?");
        let input_raw = op.get("input").cloned().unwrap_or(Value::Null);
        let input = decode_fixture(&input_raw).unwrap_or(richer_strategy::JsVal::Undefined);
        let expected = expects.get(eid).cloned().unwrap_or(Value::Null);
        let got = match op_name {
            "primitives.bpTEndOf" => jval(&bp_t_end_of(
                &richer_analysis::jsutil::prop(&input, "ticks"),
            )),
            "primitives.bpInWin" => {
                let tick = richer_analysis::jsutil::prop(&input, "tick");
                let t_end = richer_analysis::jsutil::prop(&input, "tEnd");
                let w = richer_analysis::jsutil::prop(&input, "W").js_to_number();
                jval(&richer_strategy::JsVal::Bool(bp_in_win(&tick, &t_end, w)))
            }
            "primitives.detectSwings" => {
                let rel = richer_analysis::jsutil::prop(&input, "rel");
                let thr_v = richer_analysis::jsutil::prop(&input, "thrPct");
                let thr = match thr_v {
                    richer_strategy::JsVal::Number(n) => Some(n),
                    _ => None,
                };
                jval(&detect_swings(&rel, thr))
            }
            _ => continue,
        };
        run += 1;
        let diffs = compare_json(&expected, &got, &opts);
        if !diffs.is_empty() {
            let mut line = format!("{} [{}] {} diffs:", op_name, eid, diffs.len());
            for d in diffs.iter().take(8) {
                line.push_str(&format!(
                    "\n  path={} reason={} js={} rust={}",
                    d.path,
                    d.reason,
                    d.js.as_deref().unwrap_or("<missing>"),
                    d.rust.as_deref().unwrap_or("<missing>")
                ));
            }
            failures.push(line);
        }
    }
    if !failures.is_empty() {
        for f in failures.iter() {
            eprintln!("{}", f);
        }
    }
    println!("buy-point primitives parity: run={} failed={}", run, failures.len());
    assert_eq!(failures.len(), 0, "primitives parity failures: {}", failures.len());
    let _ = SNAPSHOT_EXPORT_NAMES;
}

#[test]
fn buy_point_export_constants_match_fixture() {
    // Snapshot export list is part of the meta.exports oracle contract.
    assert_eq!(SNAPSHOT_EXPORT_NAMES.len(), 17);
    assert_eq!(SNAPSHOT_EXPORT_NAMES[0], "buildBuyPointSnapshot");
    assert_eq!(SNAPSHOT_EXPORT_NAMES[16], "detectSwings");
}
