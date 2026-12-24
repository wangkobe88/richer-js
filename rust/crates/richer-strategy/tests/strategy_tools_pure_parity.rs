//! M3 strategy tools pure-function JS oracle parity
//! (`rust/fixtures/analysis/tools/strategy_tools_pure.json`). Zero DB/network.

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::strategy::clone_config as cc;
use richer_strategy::strategy::pack_derive as pd;
use richer_strategy::strategy::sell_debounce_migration as mig;
use richer_strategy::JsVal;
use serde_json::Value;

fn fixture() -> JsVal {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/tools/strategy_tools_pure.json");
    let text = fs::read_to_string(p).expect("read strategy_tools_pure.json");
    serde_json::from_str::<JsVal>(&text).expect("parse fixture")
}

fn throw(msg: &str) -> JsVal {
    JsVal::object_from(vec![(
        "$jsThrow".to_string(),
        JsVal::object_from(vec![
            ("name".to_string(), JsVal::str("Error")),
            ("message".to_string(), JsVal::String(msg.to_string())),
        ]),
    )])
}

fn run(op: &str, input: &JsVal) -> JsVal {
    let cfg_in = input.prop("cfg");
    match op {
        "migrate.defaultFill" => mig::default_fill(),
        "migrate.migrateSellLeg" => {
            mig::migrate_sell_leg(&input.prop("leg"), &input.prop("fill"))
        }
        "migrate.migratePackSellLegs" => {
            mig::migrate_pack_sell_legs(&input.prop("sellLegs"), &input.prop("fill"))
        }
        "clone.liveStdWs" => cc::live_std_ws_val(),
        "clone.liveStdTop" => cc::live_std_top_val(),
        "clone.stripPackOwnedKeys" => {
            let mut cfg = cfg_in;
            let mut changes: Vec<String> = Vec::new();
            cc::strip_pack_owned_keys(&mut cfg, &mut changes);
            JsVal::object_pairs([
                ("cfg", cfg),
                (
                    "changes",
                    JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                ),
            ])
        }
        "clone.applyPackReference" => {
            let mut cfg = cfg_in;
            let mut changes: Vec<String> = Vec::new();
            let pid = input.prop("packId");
            let pid_opt = if matches!(pid, JsVal::Undefined) {
                None
            } else {
                Some(pid)
            };
            match cc::apply_pack_reference(&mut cfg, pid_opt.as_ref(), &mut changes) {
                Ok((sid, legacy)) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    (
                        "result",
                        JsVal::object_pairs([
                            ("strategyId", sid),
                            ("isLegacy", JsVal::Bool(legacy)),
                        ]),
                    ),
                ]),
                Err(e) => throw(&e),
            }
        }
        "clone.ensureLiveStandardSections" => {
            let mut cfg = cfg_in;
            let sec = input.prop("sec").js_to_string();
            let mut changes: Vec<String> = Vec::new();
            cc::ensure_live_standard_sections(&mut cfg, &sec, &mut changes);
            JsVal::object_pairs([
                ("cfg", cfg),
                (
                    "changes",
                    JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                ),
            ])
        }
        "clone.convertMode" => {
            let base = input.prop("baseMode").js_to_string();
            let target = input.prop("targetMode").js_to_string();
            let opts = input.prop("opts");
            match cc::convert_mode(cfg_in, &base, &target, &opts) {
                Ok((cfg, mode, changes)) => JsVal::object_pairs([
                    ("cfg", cfg),
                    ("mode", JsVal::String(mode)),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                ]),
                Err(e) => throw(&e),
            }
        }
        "clone.applyPointTypes" => {
            let mut cfg = cfg_in;
            let spec = input.prop("spec").js_to_string();
            let mut changes: Vec<String> = Vec::new();
            match cc::apply_point_types(&mut cfg, &spec, &mut changes) {
                Ok(res) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    ("result", res.unwrap_or(JsVal::Null)),
                ]),
                Err(e) => throw(&e),
            }
        }
        "clone.applyPointTypeQuota" => {
            let mut cfg = cfg_in;
            let spec = input.prop("spec").js_to_string();
            let mut changes: Vec<String> = Vec::new();
            match cc::apply_point_type_quota(&mut cfg, &spec, &mut changes) {
                Ok(res) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    ("result", res.unwrap_or(JsVal::Null)),
                ]),
                Err(e) => throw(&e),
            }
        }
        "clone.applySellPointTypes" => {
            let mut cfg = cfg_in;
            let spec = input.prop("spec").js_to_string();
            let mut changes: Vec<String> = Vec::new();
            match cc::apply_sell_point_types(&mut cfg, &spec, &mut changes) {
                Ok(res) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    ("result", res.unwrap_or(JsVal::Null)),
                ]),
                Err(e) => throw(&e),
            }
        }
        "clone.applySellPointTypePolicy" => {
            let mut cfg = cfg_in;
            let spec = input.prop("spec").js_to_string();
            let mut changes: Vec<String> = Vec::new();
            match cc::apply_sell_point_type_policy(&mut cfg, &spec, &mut changes) {
                Ok(res) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    ("result", res),
                ]),
                Err(e) => throw(&e),
            }
        }
        "clone.applyPerCardBnb" => {
            let mut cfg = cfg_in;
            let raw = input.prop("raw");
            let mut changes: Vec<String> = Vec::new();
            match cc::apply_per_card_bnb(&mut cfg, &raw, &mut changes) {
                Ok(n) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    ("result", JsVal::Number(n)),
                ]),
                Err(e) => throw(&e),
            }
        }
        "derive.deriveFactorPack" => {
            let only_v = input.prop("onlyKeys");
            let only_vec: Option<Vec<String>> = match &only_v {
                JsVal::Array(a) => Some(a.iter().map(|x| x.js_to_string()).collect()),
                _ => None,
            };
            let target = input.prop("targetKey");
            let target_s = if matches!(target, JsVal::Undefined) {
                "v2".to_string()
            } else {
                target.js_to_string()
            };
            match pd::derive_factor_pack(&input.prop("srcDef"), only_vec.as_deref(), &target_s) {
                Ok(v) => v,
                Err(e) => throw(&e),
            }
        }
        "clone.applyGmgnPreBuy" => {
            let mut cfg = cfg_in;
            let mode = input.prop("mode").js_to_string();
            let spec = input.prop("spec").js_to_string();
            let mut changes: Vec<String> = Vec::new();
            match cc::apply_gmgn_prebuy(&mut cfg, &mode, &spec, &mut changes) {
                Ok(res) => JsVal::object_pairs([
                    ("cfg", cfg),
                    (
                        "changes",
                        JsVal::array(changes.into_iter().map(JsVal::String).collect()),
                    ),
                    ("result", res),
                ]),
                Err(e) => throw(&e),
            }
        }
        other => throw(&format!("unknown op {other}")),
    }
}

#[test]
fn strategy_tools_pure_js_oracle_parity() {
    let doc = fixture();
    let ops = doc.prop("ops");
    let arr = ops.as_array().expect("ops array");
    assert_eq!(arr.len(), 60);
    let expected_json: Value =
        serde_json::from_str(&fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../fixtures/analysis/tools/strategy_tools_pure.json"),
        )
        .unwrap())
        .unwrap();
    let exp_ops = expected_json["ops"].as_array().unwrap();
    let opts = CompareOptions {
        max_diffs: 10,
        ..CompareOptions::default()
    };
    for (i, op) in arr.iter().enumerate() {
        let name = op.prop("op").js_to_string();
        let input = op.prop("input");
        let got = run(&name, &input);
        let expect = &exp_ops[i]["expect"];
        let diffs = compare_json(expect, &got.to_fixture_json(), &opts);
        if !diffs.is_empty() {
            panic!(
                "{} {} diffs: {:?}",
                name,
                exp_ops[i]["expectId"],
                diffs
                    .iter()
                    .map(|d| format!("{} {:?}\n  js={:?}\n  rs={:?}", d.path, d.reason, d.js, d.rust))
                    .collect::<Vec<_>>()
            );
        }
    }
}
