//! Fixture parity for pure external-market modules:
//! chain-configs (21), swap-decoder (96), trailing-exit (90), T322 replay (1).

mod external_support;

use external_support::*;
use richer_core::decimal::{Decimal, DECIMAL60};
use serde_json::{json, Value};

#[test]
fn chain_config_fixture_parity() {
    let fixture = load_fixture("external-market-chain-config.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 21);
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual: Result<Value, String> = match op {
            "js.getExports" => {
                let names: Vec<String> = input
                    .get("names")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                    .unwrap_or_default();
                chain_configs_exports(&names)
            }
            "js.callExport" => {
                let fn_name = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
                let args: Vec<Value> = input.get("args").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                call_chain_config(fn_name, &args, input.get("env"))
            }
            "source.traderDrift" => run_trader_drift(&input),
            other => Err(format!("unsupported op {other}")),
        };
        assert_fixture_case(&case, actual, id);
    }
    // Explicit drift lock assertions (R6): trader 10 items, SOURCES 9 without WBNB.
    let drift_case = fixture
        .get("cases")
        .and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|c| c.get("id").and_then(|i| i.as_str()) == Some("cc.trader_drift_lock")))
        .cloned()
        .unwrap_or(Value::Null);
    let exp = drift_case.get("expected").cloned().unwrap_or(Value::Null);
    assert_eq!(exp.pointer("/comparisons/quoteCandidatesLength").and_then(|v| v.as_u64()), Some(10));
    assert_eq!(exp.pointer("/comparisons/sourcesQuoteCandidatesLength").and_then(|v| v.as_u64()), Some(9));
    assert_eq!(exp.pointer("/comparisons/quoteFirstIsWbnb").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(exp.pointer("/comparisons/quoteTailEqualsSources").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(exp.pointer("/comparisons/sourcesHasWbnb").and_then(|v| v.as_bool()), Some(false));
}

#[test]
fn swap_decoder_fixture_parity() {
    let fixture = load_fixture("external-market-swap-decode.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 96);
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual: Result<Value, String> = match op {
            "js.callExport" => {
                let fn_name = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
                let args: Vec<Value> = input.get("args").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                call_swap_decoder(fn_name, &args)
            }
            "decimal.steps" => run_decimal_steps(&input),
            "source.scan" => run_source_scan(&input),
            other => Err(format!("unsupported op {other}")),
        };
        assert_fixture_case(&case, actual, id);
    }
}

#[test]
fn trailing_exit_fixture_parity() {
    let fixture = load_fixture("external-trailing-exit.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 90);
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let op = case.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual: Result<Value, String> = match op {
            "js.callExport" => {
                let fn_name = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
                let args: Vec<Value> = input.get("args").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                call_trailing_export(fn_name, &args)
            }
            "js.getExports" => {
                let names: Vec<String> = input
                    .get("names")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                    .unwrap_or_default();
                chain_configs_exports(&names)
            }
            "decimal.steps" => run_decimal_steps(&input),
            "source.scan" => run_source_scan(&input),
            other => Err(format!("unsupported op {other}")),
        };
        assert_fixture_case(&case, actual, id);
    }
}

#[test]
fn t322_replay_fixture_parity() {
    let fixture = load_fixture("external-market-t322-replay.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    assert_eq!(cases.len(), 1);
    let case = &cases[0];
    let rate_str = case
        .pointer("/input/rateStr")
        .and_then(|v| v.as_str())
        .unwrap_or("0.07326169797");
    // Replicates harness runT322Replay:
    // spot = spotFromReserves(pool, 10^25, 1092950000000000000n)
    let pool = richer_collector::external_market::PoolInfo {
        token: "0x00000000000000000000000000000000000000a1".to_string(),
        quote: "0x00000000000000000000000000000000000000b2".to_string(),
        token0: "0x00000000000000000000000000000000000000a1".to_string(),
        token1: "0x00000000000000000000000000000000000000b2".to_string(),
        decimals0: 18,
        decimals1: 18,
        ..Default::default()
    };
    let r0 = richer_collector::external_market::U256::from_dec_str("10000000000000000000000000").unwrap();
    let r1 = richer_collector::external_market::U256::from_dec_str("1092950000000000000").unwrap();
    let spot = richer_collector::external_market::swap_decoder::spot_from_reserves(&pool, &r0, &r1)
        .unwrap_or_else(|| Decimal::nan(DECIMAL60));
    let rate = Decimal::from_str_with(DECIMAL60, rate_str).unwrap_or_else(|_| Decimal::nan(DECIMAL60));
    let price_bnb = spot.times(&rate);
    let actual = Ok(json!({
        "chain": "bsc",
        "priceQuote": enc_dec(&spot),
        "quoteRateBnb": enc_dec(&rate),
        "priceBnb": enc_dec(&price_bnb),
        "priceBnbStr": price_bnb.to_string(),
    }));
    assert_fixture_case(case, actual, "t322");
}
