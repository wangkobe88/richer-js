//! M3-T7 participant-profile pure JS oracle parity (`participant_profile.json`,
//! 17 ops: selectTopBuyers / aggregateParticipantProfile). Zero DB/network.

use std::fs;
use std::path::PathBuf;

use richer_analysis::jsutil::{as_map_entries, decode_fixture, jval, prop};
use richer_analysis::participant_profile::{
    aggregate_participant_profile, select_top_buyers, BOT_TAGS, PARTICIPANT_PROFILE_VERSION,
};
use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => (**a).clone(),
        _ => Vec::new(),
    }
}

#[test]
fn participant_profile_fixture_parity() {
    assert_eq!(PARTICIPANT_PROFILE_VERSION, "PP1");
    assert_eq!(BOT_TAGS, ["gmgn", "gmgn_go", "arbitrager"]);
    let text = fs::read_to_string(tools_dir().join("participant_profile.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let ops = doc["ops"].as_array().unwrap();
    assert_eq!(ops.len(), 17);
    let cmp = CompareOptions { max_diffs: 10, ..CompareOptions::default() };
    for op in ops {
        let op_name = op["op"].as_str().unwrap();
        let expect_id = op["expectId"].as_str().unwrap();
        let input = decode_fixture(&op["input"]).unwrap();
        let expected = decode_fixture(&op["expect"]).unwrap();
        let got: JsVal = match op_name {
            "pp.selectTopBuyers" => {
                let rows = as_array(&prop(&input, "rows"));
                let opts = prop(&input, "opts");
                let top_n = match prop(&opts, "topN") {
                    JsVal::Undefined | JsVal::Null => None,
                    v => Some(v.js_to_number()),
                };
                let min_bnb = match prop(&opts, "minBuyBnb") {
                    JsVal::Undefined | JsVal::Null => None,
                    v => Some(v.js_to_number()),
                };
                select_top_buyers(&rows, top_n, min_bnb)
            }
            "pp.aggregateParticipantProfile" => {
                let top = as_array(&prop(&input, "top"));
                let prof_v = prop(&input, "prof");
                let mut profiles: Vec<(String, JsVal)> = Vec::new();
                if let Some(entries) = as_map_entries(&prof_v) {
                    for (k, v) in entries {
                        profiles.push((k.js_to_string(), v));
                    }
                } else if let JsVal::Object(entries) = &prof_v {
                    for (k, v) in entries.iter() {
                        profiles.push((k.clone(), v.clone()));
                    }
                }
                let opts = prop(&input, "opts");
                let now_sec = match prop(&opts, "nowSec") {
                    JsVal::Undefined | JsVal::Null => None,
                    v => Some(v.js_to_number()),
                };
                aggregate_participant_profile(&top, &profiles, now_sec)
            }
            other => panic!("unknown op {other}"),
        };
        let diffs = compare_json(&jval(&expected), &jval(&got), &cmp);
        if !diffs.is_empty() {
            let mut msg = format!("{expect_id} ({op_name}) diffs:");
            for d in diffs.iter().take(6) {
                msg.push_str(&format!(
                    "\n  path={} reason={} js={} rust={}",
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
