//! M3-T2 buy-point-state-builder parity against JS oracle fixture
//! (`rust/fixtures/analysis/tools/buy_point_state.json`, recorded by
//! `scripts/rust-parity/m3-tools-batch2-fixtures.cjs`). Zero DB/network.

use std::fs;
use std::path::PathBuf;

use richer_analysis::buy_point::state_builder::{build_buy_point_state, MAX_STATE_CHARS};
use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

#[test]
fn buy_point_state_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("buy_point_state.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let ops = doc.get("ops").and_then(|v| v.as_array()).unwrap();
    assert_eq!(ops.len(), 19);
    let opts = CompareOptions {
        max_diffs: 12,
        ..CompareOptions::default()
    };
    for op in ops {
        let input = decode_fixture(op.get("input").unwrap()).unwrap();
        let snapshot = prop(&input, "snapshot");
        let expected = op.get("expect").cloned().unwrap_or(Value::Null);
        let got = jval(&build_buy_point_state(&snapshot));
        let diffs = compare_json(&expected, &got, &opts);
        if !diffs.is_empty() {
            if let (Some(js_s), Some(rs_s)) = (
                expected.get("state").and_then(|v| v.as_str()),
                got.get("state").and_then(|v| v.as_str()),
            ) {
                let jl: Vec<&str> = js_s.lines().collect();
                let rl: Vec<&str> = rs_s.lines().collect();
                for i in 0..jl.len().max(rl.len()) {
                    let a = jl.get(i).copied().unwrap_or("<EOF>");
                    let b = rl.get(i).copied().unwrap_or("<EOF>");
                    if a != b {
                        eprintln!("first line diff at {i}:\n JS: {a}\n RS: {b}");
                        break;
                    }
                }
            }
            let mut msg = format!(
                "{} {} diffs:",
                op.get("expectId").and_then(|v| v.as_str()).unwrap_or(""),
                diffs.len()
            );
            for d in diffs.iter().take(3) {
                msg.push_str(&format!(
                    "\n  path={} reason={}\n   js={}\n rust={}",
                    d.path,
                    d.reason,
                    d.js.as_deref().unwrap_or("<missing>"),
                    d.rust.as_deref().unwrap_or("<missing>")
                ));
            }
            panic!("{msg}");
        }
    }
}

#[test]
fn state_minimal_no_truncation_and_budget_constant() {
    let snap = JsVal::object_pairs([
        ("tokenMeta", JsVal::object()),
        (
            "anchor",
            JsVal::object_pairs([("tickCount", JsVal::Number(1.0))]),
        ),
        ("capped", JsVal::Bool(false)),
        ("dtBase", JsVal::str("created")),
        ("ticks", JsVal::array(vec![])),
        ("wallets", JsVal::array(vec![])),
        ("cheatDerived", JsVal::object()),
        ("buyDerived", JsVal::object()),
        ("signalInfo", JsVal::Null),
        ("cheatBurst", JsVal::Null),
    ]);
    let out = build_buy_point_state(&snap);
    assert_eq!(MAX_STATE_CHARS, 20000);
    let tr = prop(&out, "truncated");
    assert_eq!(prop(&tr, "ticks").js_truthy(), false);
    assert_eq!(prop(&tr, "wallets").js_truthy(), false);
    assert_eq!(prop(&tr, "hardCap").js_truthy(), false);
    let state = prop(&out, "state");
    assert!(state.js_to_string().starts_with("[TOKEN]"));
}
