//! Parity unit tests for `cheat_snapshot` against recorded M3 buy-point fixtures.
//! Covers full `BuyPointSnapshot` output (tokenMeta/anchor/ticks/wallets/derived)
//! so all 182 `cheatDerived` keys are locked.

use std::fs;
use std::path::PathBuf;

use richer_analysis::cheat_snapshot::{
    aggregate_wallets, compute_derived_checked, count_pump_dumps, try_build_snapshot_from_rows,
};
use richer_analysis::jsutil::{decode_fixture, jval};
use richer_core::compare::{compare_json, CompareOptions};
use serde_json::Value;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/buy-point")
}

fn run_snapshot_build(input: &Value) -> Value {
    let rows = input
        .get("rows")
        .and_then(|v| decode_fixture(v).ok())
        .unwrap_or(richer_strategy::JsVal::Null);
    let token_meta_raw = input.get("tokenMeta").cloned().unwrap_or(Value::Object(Default::default()));
    let token_meta = decode_fixture(&token_meta_raw).unwrap_or(richer_strategy::JsVal::Null);
    let options_raw = input.get("options").cloned().unwrap_or(Value::Object(Default::default()));
    let options = decode_fixture(&options_raw).unwrap_or(richer_strategy::JsVal::Null);
    match try_build_snapshot_from_rows(&rows, &token_meta, &options) {
        Ok(v) => jval(&v),
        Err(e) => {
            if e.name == "TypeError" {
                serde_json::json!({"$jsThrow": {"name": "TypeError", "message": e.message}})
            } else {
                serde_json::json!({"$jsThrow": {"name": "Error", "message": e.message}})
            }
        }
    }
}

#[test]
fn cheat_snapshot_fixture_parity_snapshot_build() {
    let opts = CompareOptions { max_diffs: 30, ..CompareOptions::default() };
    let files = [
        "snapshot_rows_a.json",
        "snapshot_empty.json",
        "snapshot_dt_nan.json",
        "snapshot_fuzz.json",
        "snapshot_windows_edges.json",
        "snapshot_dump_stuffing.json",
        "snapshot_famous.json",
        "snapshot_launch.json",
        "snapshot_phase_flow.json",
        "snapshot_burst_squad_defer.json",
        "service_prepare_gate_layer.json",
        "service_evaluate_factor_bp.json",
        "snapshot_strings.json",
    ];
    let mut ran = 0usize;
    let mut failed = 0usize;
    let mut out_of_scope = 0usize;
    let mut skipped_other_ops = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for fname in files.iter() {
        let path = fixtures_dir().join(fname);
        let text = fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
        let root: Value = serde_json::from_str(&text)
            .unwrap_or_else(|e| panic!("parse {}: {}", fname, e));
        let fxs = root
            .get("fixtures")
            .and_then(|v| v.as_array())
            .unwrap_or_else(|| panic!("{}: missing fixtures", fname));
        for fx in fxs {
            let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
            let ops = fx
                .get("ops")
                .and_then(|v| v.as_array())
                .unwrap_or_else(|| panic!("{}::{}: missing ops", fname, fid));
            let expects = fx
                .get("expect")
                .and_then(|v| v.as_object())
                .unwrap_or_else(|| panic!("{}::{}: missing expect", fname, fid));
            for op in ops {
                let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
                let is_js_only = op.get("jsOnly").and_then(|v| v.as_bool()).unwrap_or(false);
                if is_js_only {
                    continue;
                }
                if op_name != "snapshot.build" && op_name != "snapshot.computeDerivedFromSnapshot" {
                    // Ops owned by buy_point_fixtures_parity (same fixture files shared
                    // with buy-point): counted explicitly below, never silently skipped.
                    skipped_other_ops += 1;
                    continue;
                }
                let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("");
                let expected = expects
                    .get(eid)
                    .unwrap_or_else(|| panic!("{}::{}: missing expect {}", fname, fid, eid));
                let input = op.get("input").cloned().unwrap_or(Value::Object(Default::default()));
                let mut rust_val = if op_name == "snapshot.build" {
                    run_snapshot_build(&input)
                } else {
                    let rows = input
                        .get("rows")
                        .and_then(|v| decode_fixture(v).ok())
                        .unwrap_or(richer_strategy::JsVal::Null);
                    let meta = input
                        .get("tokenMeta")
                        .and_then(|v| decode_fixture(v).ok())
                        .unwrap_or(richer_strategy::JsVal::Null);
                    let options = input
                        .get("options")
                        .and_then(|v| decode_fixture(v).ok())
                        .unwrap_or(richer_strategy::JsVal::Null);
                    match try_build_snapshot_from_rows(&rows, &meta, &options) {
                        Ok(snap) => {
                            let mut derived = richer_strategy::JsVal::Null;
                            if let richer_strategy::JsVal::Object(entries) = &snap {
                                for (k, v) in entries.iter() {
                                    if k == "derived" {
                                        derived = v.clone();
                                        break;
                                    }
                                }
                            }
                            jval(&derived)
                        }
                        Err(e) => {
                            serde_json::json!({"$jsThrow": {"name": e.name, "message": e.message}})
                        }
                    }
                };
                if op_name == "snapshot.build" {
                    // buy-point-snapshot.js wraps cheat-snapshot's `derived` as
                    // `cheatDerived` and adds buyDerived/signalInfo/cheatBurst
                    // (owned by buy_point::snapshot). Compare the shared base.
                    if let (Some(ro), Some(_)) = (rust_val.as_object_mut(), expected.as_object()) {
                        if let Some(d) = ro.remove("derived") {
                            ro.insert("cheatDerived".to_string(), d);
                        }
                    }
                }
                let filtered_expected = if op_name == "snapshot.build" {
                    let mut e = expected.clone();
                    if let Some(eo) = e.as_object_mut() {
                        eo.remove("buyDerived");
                        eo.remove("signalInfo");
                        eo.remove("cheatBurst");
                    }
                    e
                } else {
                    expected.clone()
                };
                // snapshot_strings throw cases may throw in buy-point-snapshot.js
                // `buyDerived` (outside cheat_snapshot); skip those explicitly.
                if op_name == "snapshot.build"
                    && filtered_expected.get("$jsThrow").is_some()
                    && rust_val.get("$jsThrow").is_none()
                {
                    out_of_scope += 1;
                    continue;
                }
                ran += 1;
                let diffs = compare_json(&filtered_expected, &rust_val, &opts);
                if !diffs.is_empty() {
                    failed += 1;
                    let mut msg = format!(
                        "{} [{}] op={} {} diffs:",
                        fname,
                        eid,
                        op_name,
                        diffs.len()
                    );
                    for d in diffs.iter().take(12) {
                        msg.push_str(&format!(
                            "\n  path={} reason={} js={} rust={}",
                            d.path,
                            d.reason,
                            d.js.as_deref().unwrap_or("<missing>"),
                            d.rust.as_deref().unwrap_or("<missing>")
                        ));
                    }
                    failures.push(msg);
                }
            }
        }
    }
    if !failures.is_empty() {
        for f in failures.iter().take(25) {
            eprintln!("{}", f);
        }
        if failures.len() > 25 {
            eprintln!("... and {} more", failures.len() - 25);
        }
    }
    println!(
        "cheat_snapshot snapshot.build parity: ran={} failed={} buyDerivedThrowSkipped={} skippedOtherOps={}",
        ran, failed, out_of_scope, skipped_other_ops
    );
    // buyDerived-layer throws are owned by buy_point_fixtures_parity (full
    // snapshot.build replay over the same fixtures), not cheat_snapshot; lock the
    // exact counts so silent fixture drift cannot hide skipped cases.
    assert_eq!(ran, 241, "snapshot.build/computeDerived runnable ops changed");
    assert_eq!(out_of_scope, 39, "buyDerived throw cases explicit count changed");
    assert_eq!(skipped_other_ops, 82, "non-snapshot ops owned by buy_point parity changed");
    assert_eq!(ran + out_of_scope + skipped_other_ops, 362, "total fixture ops changed");
    assert_eq!(failed, 0, "cheat_snapshot parity failures: {}", failed);
}


fn jsval_at(v: &Value, k: &str) -> richer_strategy::JsVal {
    let mut cur = v;
    for part in k.split('.') {
        cur = cur.get(part).unwrap_or(&Value::Null);
    }
    decode_fixture(cur).unwrap_or(richer_strategy::JsVal::Null)
}

#[test]
fn cheat_snapshot_public_paths_match_fixtures() {
    let opts = CompareOptions { max_diffs: 30, ..CompareOptions::default() };
    let path = fixtures_dir().join("snapshot_rows_a.json");
    let root: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let fx = &root["fixtures"][0];
    let ops = fx["ops"].as_array().unwrap();
    let expects = fx["expect"].as_object().unwrap();

    // rowsA default roster
    let op0 = &ops[0];
    let input = &op0["input"];
    let rows = jsval_at(input, "rows");
    let meta = jsval_at(input, "tokenMeta");
    let options = jsval_at(input, "options");
    let snap = try_build_snapshot_from_rows(&rows, &meta, &options).unwrap();
    let snap_json = jval(&snap);
    let exp0 = &expects[op0["expectId"].as_str().unwrap()];
    let snap_ticks = richer_analysis::jsutil::prop(&snap, "ticks");
    let snap_meta = richer_analysis::jsutil::prop(&snap, "tokenMeta");
    assert!(compare_json(&jval(&aggregate_wallets(&snap_ticks, &snap_meta)), &exp0["wallets"], &opts).is_empty(),
        "aggregate_wallets mismatch");
    // direct computeDerived(snapshot, undefined) -> default roster
    let derived = compute_derived_checked(&snap, &richer_strategy::JsVal::Undefined).unwrap();
    assert!(compare_json(&jval(&derived), &exp0["cheatDerived"], &opts).is_empty(),
        "compute_derived(undefined roster) mismatch");
    let _ = snap_json;

    // rowsA null roster
    let op1 = &ops[1];
    let input1 = &op1["input"];
    let rows1 = jsval_at(input1, "rows");
    let meta1 = jsval_at(input1, "tokenMeta");
    let options1 = jsval_at(input1, "options");
    let snap1 = try_build_snapshot_from_rows(&rows1, &meta1, &options1).unwrap();
    let exp1 = &expects[op1["expectId"].as_str().unwrap()];
    let derived1 = compute_derived_checked(&snap1, &richer_strategy::JsVal::Null).unwrap();
    assert!(compare_json(&jval(&derived1), &exp1["cheatDerived"], &opts).is_empty(),
        "compute_derived(null roster) mismatch");

    // countPumpDumps probes
    let cases = [
        (vec![1.0, 1.2, 1.0, 1.2, 1.0, 1.2], serde_json::json!({}), serde_json::json!({"pumps":0,"dumps":0,"total":0})),
        (vec![1.0, 1.2, 1.0, 1.2, 1.0, 1.2], serde_json::json!({"minPct":10,"sigmaMult":0.5}), serde_json::json!({"pumps":1,"dumps":1,"total":2})),
        (vec![1.0, 0.8, 1.0, 0.8, 1.0], serde_json::json!({"minPct":10,"sigmaMult":0.5}), serde_json::json!({"pumps":0,"dumps":1,"total":1})),
        (vec![1.0, 2.0], serde_json::json!({}), Value::Null),
    ];
    for (prices, o, exp) in cases.iter() {
        let arr = richer_strategy::JsVal::array(prices.iter().map(|x| richer_strategy::JsVal::Number(*x)).collect());
        let o_js = decode_fixture(o).unwrap();
        assert!(compare_json(exp, &jval(&count_pump_dumps(&arr, &o_js)), &opts).is_empty());
    }
}
