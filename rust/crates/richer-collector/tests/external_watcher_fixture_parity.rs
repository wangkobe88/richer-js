//! ExternalMarketWatcher fixture parity (46 cases: 9 ctor + 37 scenarios).

mod external_support;

use external_support::watcher::{run_watcher_ctor, run_watcher_scenario};
use external_support::*;
use serde_json::Value;

#[test]
fn watcher_fixture_parity() {
    let fixture = load_fixture("external-market-watcher.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 46);
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual = match op {
            "watcher.ctor" => run_watcher_ctor(&input),
            "watcher.scenario" => run_watcher_scenario(&input),
            other => Err(format!("unsupported op {other}")),
        };
        assert_fixture_case(&case, actual, id);
    }

}

#[test]
fn watcher_falsy_address_truthiness_matches_js() {
    use external_support::watcher::run_watcher_scenario;
    use serde_json::json;
    let fixture = load_fixture("external-market-watcher.json");
    let base_case = fixture
        .get("cases")
        .and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|c| c.get("id").and_then(|i| i.as_str()) == Some("emw.foreign_stale_unknown_malformed_logs")))
        .cloned()
        .unwrap();
    let base_input = base_case.get("input").cloned().unwrap();
    let first_steps: Vec<Value> = base_input
        .get("steps")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().take(2).cloned().collect())
        .unwrap_or_default();
    for (address, expected_dropped) in [
        (json!(0), 0u64),
        (json!(false), 0u64),
        (json!(""), 0u64),
        (Value::Null, 0u64),
        (json!([]), 1u64),
        (json!({}), 1u64),
    ] {
        let mut input = base_input.clone();
        let mut steps = first_steps.clone();
        steps.push(json!({
            "op": "emitNotification",
            "name": "pool:0x3333333333333333333333333333333333333333",
            "log": {
                "address": address,
                "blockNumber": "0x65",
                "logIndex": "0x1",
                "transactionHash": "0xf1",
                "topics": ["0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1"],
                "data": "0x00",
            }
        }));
        input.as_object_mut().unwrap().insert("steps".to_string(), Value::Array(steps));
        let res = run_watcher_scenario(&input).expect("scenario");
        let dropped = res.pointer("/final/getStats/droppedForeignLogs").and_then(|v| v.as_u64()).unwrap();
        let received = res.pointer("/final/getStats/logsReceived").and_then(|v| v.as_u64()).unwrap();
        assert_eq!(dropped, expected_dropped, "address={address}");
        assert_eq!(received, 0, "address={address}");
    }
}
