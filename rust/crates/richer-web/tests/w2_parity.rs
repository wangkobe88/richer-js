mod support;

use std::path::Path;

#[test]
fn w2_all_fixtures() {
    let dir = support::fixtures_dir_slice("w2");
    if !dir.is_dir() {
        panic!("missing W2 fixtures dir {}", dir.display());
    }
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("read fixtures dir {}: {e}", dir.display()))
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no W2 fixtures found in {}", dir.display());
    let mut total_pass = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for file in &files {
        let spec = support::load_spec(file);
        for case in &spec.cases {
            if case.clock.now_ms <= 0 {
                failures.push(format!("{}: clock missing", case.id));
            }
            if case.expect.db_calls.is_none() && case.expect.db_calls_prefix.is_none() {
                failures.push(format!("{}: db_calls expectation missing", case.id));
            }
        }
        let (passed, mut fails) = support::run_spec_file(file);
        total_pass += passed;
        failures.append(&mut fails);
        if let Some(name) = file.file_name().and_then(|n| n.to_str()) {
            if !fails.is_empty() {
                failures.push(format!("--- {name} failures above ---"));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "W2 parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
    assert!(
        total_pass >= 282,
        "expected >= 282 W2 fixture cases, ran {total_pass}"
    );
}

#[test]
fn w2_fixture_structure_and_divergence_assertions() {
    let dir = support::fixtures_dir_slice("w2");
    let expected = [
        "create_experiment_validation.json",
        "data_read.json",
        "delete_guard.json",
        "experiment_crud.json",
        "kline_refresh.json",
        "position_analysis.json",
    ];
    let mut total = 0usize;
    let mut ids = std::collections::BTreeSet::new();
    let mut divergence_count = 0usize;
    for name in expected {
        let path = dir.join(name);
        assert!(path.is_file(), "missing fixture {}", path.display());
        let spec = support::load_spec(&path);
        assert_eq!(spec.slice, "w2");
        for case in &spec.cases {
            total += 1;
            assert!(ids.insert(case.id.clone()), "duplicate id {}", case.id);
            assert!(case.clock.now_ms > 0, "clock missing {}", case.id);
            assert!(
                case.expect.db_calls.is_some(),
                "db_calls missing {}",
                case.id
            );
            if case.divergence.is_some() {
                divergence_count += 1;
                assert!(
                    case.js_baseline.is_some(),
                    "{} divergence lacks js_baseline",
                    case.id
                );
            }
            if name == "delete_guard.json" {
                let calls = case.expect.db_calls.as_ref().expect("calls");
                let deletes = calls
                    .iter()
                    .filter(|c| {
                        c.get("table").and_then(|v| v.as_str()) == Some("experiments")
                            && c.get("op").and_then(|v| v.as_str()) == Some("delete")
                    })
                    .count();
                if case.expect.status == 409 || case.expect.status == 500 {
                    let allowed = if case.id == "w2-clear-all-delete-fail-abort" {
                        1
                    } else {
                        0
                    };
                    assert_eq!(
                        deletes, allowed,
                        "DIV-M6-001 rejected case {} delete count",
                        case.id
                    );
                    assert_eq!(
                        case.divergence.as_deref(),
                        Some("DIV-M6-001"),
                        "{}",
                        case.id
                    );
                } else {
                    assert_eq!(case.expect.status, 200, "{} unexpected", case.id);
                    assert!(deletes <= 1, "{} delete count {deletes}", case.id);
                }
            }
            if case.id == "w2-create-platform-gang" {
                assert_eq!(case.expect.status, 400);
                assert_eq!(case.expect.db_calls.as_ref().map(Vec::len), Some(0));
                assert_eq!(case.divergence.as_deref(), Some("DIV-M6-003"));
            }
            // B1: case-channel fixtures must exercise the real case path, not
            // fall into "Case 集合为空" or "无 tick 数据".
            if case.id == "w2-create-backtest-case-unsynced" {
                assert_eq!(case.expect.status, 400);
                let err = case.expect.json.as_ref().and_then(|j| j["error"].as_str()).unwrap_or("");
                assert!(
                    err.starts_with("Case 集合含 2 个未同步成员（0xa, 0xc）"),
                    "unexpected error: {err}"
                );
                let calls = case.expect.db_calls.as_ref().expect("calls");
                assert!(!calls.iter().any(|c| c["table"] == "experiments" && c["op"] == "upsert"));
            }
            if case.id == "w2-create-backtest-case-partial-ok" {
                assert_eq!(case.expect.status, 200);
                let data = &case.expect.json.as_ref().expect("json")["data"];
                assert_eq!(data["config"]["platform"], "both");
                assert_eq!(data["config"]["backtest"]["caseCollectionId"], "col-1");
                assert_eq!(data["config"]["backtest"]["initialBalance"], 55);
                assert_eq!(data["config"]["backtest"]["ignoreLaunchPriceBnb"], true);
                let calls = case.expect.db_calls.as_ref().expect("calls");
                assert!(calls.iter().any(|c| c["table"] == "experiments" && c["op"] == "upsert"));
            }
            if case.id == "w2-create-backtest-case-time-order" {
                assert_eq!(case.expect.status, 400);
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("backtest.startTime 必须早于 endTime")
                );
            }
            if case.id == "w2-create-case-start-invalid-end-valid"
                || case.id == "w2-create-backtest-case-bad-time-ignored"
            {
                assert_eq!(case.expect.status, 200);
                let bt = &case.expect.json.as_ref().expect("json")["data"]["config"]["backtest"];
                assert!(bt["startTime"].is_null(), "invalid start must be ignored");
                assert!(
                    bt["ignoreLaunchPriceBnb"].is_null(),
                    "invalid ignoreLaunchPriceBnb must be ignored"
                );
                if case.id == "w2-create-case-start-invalid-end-valid" {
                    assert_eq!(bt["endTime"], "2026-12-02T00:00:00.000Z");
                }
            }
            if case.id == "w2-create-case-unsynced-many" {
                assert_eq!(case.expect.status, 400);
                let err = case.expect.json.as_ref().and_then(|j| j["error"].as_str()).unwrap_or("");
                assert!(
                    err.contains("6 个未同步成员（0x1, 0x2, 0x3, 0x4, 0x5 …）"),
                    "unexpected error: {err}"
                );
            }
            if case.id == "w2-refresh-prices-update-failed-count" {
                assert_eq!(case.expect.status, 200);
                let json = case.expect.json.as_ref().expect("json");
                assert_eq!(json["updated"], 0);
                assert_eq!(json["failed"], 2);
                assert_eq!(json["message"], "成功更新 0 个代币价格");
                let calls = case.expect.db_calls.as_ref().expect("calls");
                assert_eq!(
                    calls.iter().filter(|c| c["table"] == "experiment_tokens" && c["op"] == "update").count(),
                    2
                );
            }
            if case.id == "w2-refresh-prices-nan-price-skips" {
                assert_eq!(case.expect.status, 200);
                let json = case.expect.json.as_ref().expect("json");
                assert_eq!(json["updated"], 0);
                assert_eq!(json["failed"], 0);
                let calls = case.expect.db_calls.as_ref().expect("calls");
                assert!(!calls.iter().any(|c| c["op"] == "update"));
            }
            // B2: a failed page is an empty page; surviving concurrent pages stay.
            if case.id == "w2-tokens-page2-error-retains-page1" {
                assert_eq!(case.expect.status, 200);
                let json = case.expect.json.as_ref().expect("json");
                let tokens = json["tokens"].as_array().expect("tokens");
                assert_eq!(tokens.len(), 1000);
                assert_eq!(json["count"], 1000);
                assert_eq!(tokens[0]["token_address"], "0xt0000");
            }
            if case.id == "w2-tokens-page1-error-retains-page2" {
                assert_eq!(case.expect.status, 200);
                let json = case.expect.json.as_ref().expect("json");
                let tokens = json["tokens"].as_array().expect("tokens");
                assert_eq!(tokens.len(), 1);
                assert_eq!(tokens[0]["token_address"], "0xt1000");
                assert_eq!(json["count"], 1);
            }
            // B3: TradeSignal created_at falsy/absent + Trade trade_status only.
            if case.id == "w2-signals-created-at-falsy" {
                let json = case.expect.json.as_ref().expect("json");
                let by_id = |id: &str| {
                    json["signals"]
                        .as_array()
                        .expect("signals")
                        .iter()
                        .find(|s| s["id"] == id)
                        .cloned()
                        .unwrap_or(serde_json::Value::Null)
                };
                assert_eq!(by_id("s-null")["created_at"], "1970-01-01T00:00:00.000Z");
                assert_eq!(by_id("s-missing")["created_at"], serde_json::Value::Null);
                assert!(by_id("s-missing").get("created_at").is_some());
                assert_eq!(by_id("s-zero")["created_at"], "1970-01-01T00:00:00.000Z");
            }
            if case.id == "w2-trades-status-only-trade_status" {
                for row in case.expect.json.as_ref().expect("json")["data"]
                    .as_array()
                    .expect("data")
                {
                    assert_eq!(row["trade_status"], "pending");
                    assert_eq!(row["status"], "pending");
                }
            }
            // B4: holder-blacklist-stats non-string wallet address → 500 TypeError.
            if case.id == "w2-holder-blacklist-stats-whitelist-address-null"
                || case.id == "w2-holder-blacklist-stats-blacklist-address-null"
                || case.id == "w2-holder-blacklist-stats-blacklist-address-missing"
            {
                assert_eq!(case.expect.status, 500);
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("Cannot read properties of null (reading 'toLowerCase')")
                );
            }
            // B7: W2 brotli body boundary is explicit and tracked.
            if case.id == "w2-create-body-br-valid" {
                assert_eq!(case.divergence.as_deref(), Some("DIV-M6-007"));
                assert_eq!(case.expect.status, 500);
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("unsupported content encoding \"br\"")
                );
                let js = case.js_baseline.as_ref().expect("js_baseline");
                assert_eq!(js["status"], 200);
            }
            // B5: genuine JSON 1e400 (`Infinity`) keeps JS truthiness/coercion
            // through W2 create (name/description/trading_mode/kline/initial_balance).
            if case.id == "w2-create-inf-name" {
                assert_eq!(case.expect.status, 200);
                let data = &case.expect.json.as_ref().expect("json")["data"];
                assert_eq!(data["experimentName"], serde_json::Value::Null);
                assert_eq!(data["config"]["name"], serde_json::Value::Null);
                assert_eq!(data["experimentDescription"], "Fourmeme virtual trading experiment");
            }
            if case.id == "w2-create-inf-description" {
                let data = &case.expect.json.as_ref().expect("json")["data"];
                assert_eq!(data["experimentDescription"], serde_json::Value::Null);
                assert_eq!(data["config"]["description"], serde_json::Value::Null);
            }
            if case.id == "w2-create-inf-trading-mode-name" {
                assert_eq!(case.expect.status, 500);
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("实验数据验证失败: tradingMode must be one of: virtual, live, backtest")
                );
                assert_eq!(case.expect.db_calls.as_ref().map(Vec::len), Some(1));
            }
            if case.id == "w2-create-inf-trading-mode-no-name" {
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("tradingMode.charAt is not a function")
                );
            }
            if case.id == "w2-create-inf-kline-type" {
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("实验数据验证失败: klineType must be one of: 1m, 5m, 15m, 30m, 1h, 4h, 1d")
                );
            }
            if case.id == "w2-create-inf-initial-balance" {
                let calls = case.expect.db_calls.as_ref().expect("calls");
                let upsert = calls
                    .iter()
                    .find(|c| c["table"] == "experiments" && c["op"] == "upsert")
                    .expect("upsert");
                assert_eq!(upsert["body"]["config"]["virtual"]["initialBalance"], serde_json::Value::Null);
            }
            // QA reverify3 §6: W2 checked ToPrimitive residuals (own non-callable
            // toString → JS outer-catch 500, JS call order preserved).
            if let Some(want_calls) = match case.id.as_str() {
                "w2-create-platform-tostring"
                | "w2-create-tradeamount-tostring"
                | "w2-create-initialbalance-tostring"
                | "w2-create-backtest-start-tostring" => Some(0usize),
                "w2-create-tradingmode-tostring"
                | "w2-create-percard-tostring"
                | "w2-create-executorid-tostring"
                | "w2-create-reuseid-tostring" => Some(1usize),
                _ => None,
            } {
                assert_eq!(case.expect.status, 500, "{}", case.id);
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("Cannot convert object to primitive value"),
                    "{}",
                    case.id
                );
                assert_eq!(
                    case.expect.db_calls.as_ref().map(Vec::len),
                    Some(want_calls),
                    "{}",
                    case.id
                );
                assert!(
                    !case
                        .expect
                        .db_calls
                        .as_ref()
                        .expect("calls")
                        .iter()
                        .any(|c| c["table"] == "experiments" && c["op"] == "upsert"),
                    "{}: must not write experiments",
                    case.id
                );
            }
            // B6: validatePack TypeError propagates as JS 500 message, zero DB
            // beyond the single strategy_library select.
            if case.id == "w2-create-pack-validate-thrown-500" {
                assert_eq!(case.expect.status, 500);
                assert_eq!(
                    case.expect.json.as_ref().and_then(|j| j["error"].as_str()),
                    Some("Cannot convert object to primitive value")
                );
                let calls = case.expect.db_calls.as_ref().expect("calls");
                assert_eq!(calls.len(), 1, "B6: only strategy_library.select before 500");
                assert_eq!(calls[0]["table"], "strategy_library");
                assert_eq!(calls[0]["op"], "select");
            }
            // B5: marker-shaped user objects survive W2 create/update/GET.
            if case.id == "w2-create-b5-marker-objects" {
                assert_eq!(case.expect.status, 200);
                let calls = case.expect.db_calls.as_ref().expect("calls");
                let upsert = calls
                    .iter()
                    .find(|c| c["table"] == "experiments" && c["op"] == "upsert")
                    .expect("upsert");
                assert_eq!(
                    upsert["body"]["experiment_description"],
                    serde_json::json!({"$jsUndefined": true})
                );
                assert_eq!(
                    upsert["body"]["config"]["fourmemeWs"]["observationSignals"]["marker"],
                    serde_json::json!({"$jsNonFiniteNumber": "Infinity"})
                );
                assert_eq!(
                    upsert["body"]["config"]["fourmemeWs"]["observationSignals"]["undef"],
                    serde_json::json!({"$jsUndefined": true})
                );
            }
            if case.id == "w2-experiment-get-b5-marker-row" {
                let data = &case.expect.json.as_ref().expect("json")["data"];
                assert_eq!(
                    data["experimentDescription"],
                    serde_json::json!({"$jsNonFiniteNumber": "Infinity"})
                );
                assert_eq!(data["config"]["undef"], serde_json::json!({"$jsUndefined": true}));
            }
            if case.id == "w2-put-experiment-b5-marker-description" {
                let calls = case.expect.db_calls.as_ref().expect("calls");
                let upd = calls.iter().find(|c| c["op"] == "update").expect("update");
                assert_eq!(
                    upd["body"]["experiment_description"],
                    serde_json::json!({"$jsNonFiniteNumber": "Infinity"})
                );
            }
            if case.id == "w2-trades-b3-four-keys-omitted" {
                let json = case.expect.json.as_ref().expect("json");
                let row = &json["data"][0];
                for k in ["error_message", "tx_hash", "gas_used", "gas_price"] {
                    assert!(row.get(k).is_none(), "B3 key {k} present in fixture");
                }
                assert!(row.get("status").is_some());
                assert!(row.get("direction").is_some());
            }
        }
    }
    assert_eq!(total, 282, "W2 fixture case total drifted");
    assert_eq!(
        divergence_count, 18,
        "expected 18 divergence cases, got {divergence_count}"
    );
    let _ = Path::new(".");
}
