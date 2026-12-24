//! Pool-discovery fixture parity (73 cases).

mod external_support;

use external_support::pool::run_pool_op;
use external_support::*;
use serde_json::Value;

#[test]
fn pool_discovery_fixture_parity() {
    let fixture = load_fixture("external-market-pool-discovery.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 73);
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual = run_pool_op(op, &input);
        assert_fixture_case(&case, actual, id);
    }
}

#[test]
fn create_provider_flags() {
    use richer_collector::external_market::chain_configs::BSC;
    use richer_collector::external_market::pool_discovery::create_provider;
    let p = create_provider("http://127.0.0.1:8545", &BSC, None);
    assert_eq!(p.timeout_ms, 8000);
    assert_eq!(p.conn_timeout_ms, 8000);
    assert_eq!(p.batch_max_count, 1);
    assert!(p.static_network);
    let p2 = create_provider("http://127.0.0.1:8545", &BSC, Some(1234.0));
    assert_eq!(p2.timeout_ms, 1234);
}
