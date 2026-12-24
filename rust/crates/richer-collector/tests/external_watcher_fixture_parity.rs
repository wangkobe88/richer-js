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
