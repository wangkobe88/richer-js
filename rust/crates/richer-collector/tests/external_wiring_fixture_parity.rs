//! Engine-wiring fixture parity (88 cases; DIV-M4-001/002 contract cases
//! annotated in fixtures are exercised against the pure contract layer).

mod external_support;

use external_support::wiring::run_engine_op;
use external_support::*;
use serde_json::Value;

#[test]
fn wiring_fixture_parity() {
    let fixture = load_fixture("external-market-wiring.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 88);
    let mut divergence_cases = 0u32;
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        if case.get("divergence").map(|v| !v.is_null()).unwrap_or(false) {
            divergence_cases += 1;
        }
        let actual = run_engine_op(op, &input);
        assert_fixture_case(&case, actual, id);
    }
    assert_eq!(divergence_cases, 14, "explicit DIV-M4-001/002 case count");
}
