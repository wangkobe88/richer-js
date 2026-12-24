//! M5-T9 engine fixture families: factor_adapter / pure-slice spot checks.
//!
//! Zero DB / zero network. Cross-checks recorded JS-oracle fixture values against
//! the real Rust engine/strategy/analysis implementations.

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_core::decimal::{Decimal, DECIMAL20};
use richer_engine::factor_adapter::{adapter_for_frame, factor_results_get, factor_results_keys};
use richer_engine::r#abstract::lifecycle::build_factor_values_for_time_series;
use richer_engine::r#abstract::live::adapters::{ChainRpc, FeeData, RpcError, TxReceipt, TxRequest, TxResponse};
use richer_engine::support::observation::{evaluate_core, ObservationConfig, ObservationState, ObservationVerdict};
use richer_engine::traders::abi;
use richer_engine::traders::flap::{evaluate_buy_tax, TaxTokenState};
use richer_engine::traders::gas::{resolve_gas_price, GasPriceParams};
use richer_engine::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use richer_engine::traders::uint::U256;
use richer_engine::traders::util::{hex_encode_0x, hex_encode_lower};
use richer_fa::types::{FactorMap, FactorValue};
use richer_strategy::strategy::value::OrderedMap;
use richer_strategy::strategy::{classify_point_type, classify_sell_point_type};
use richer_strategy::FactorResults;
use serde_json::{json, Value};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."))
}

fn fixture(id: &str) -> Value {
    let p = repo_root().join(format!("rust/fixtures/engine/fixtures/{id}.json"));
    let text = fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {e}", p.display()))
}

fn jsv(v: Value) -> richer_strategy::JsVal {
    richer_strategy::JsVal::from_json_value(&v)
}

fn ordered_from_json(v: &Value) -> OrderedMap {
    let j = jsv(v.clone());
    let mut m = OrderedMap::new();
    for (k, val) in j.own_entries() {
        m.insert(k, val);
    }
    m
}

fn assert_same(expected: &Value, actual: &Value, what: &str) {
    let diffs = compare_json(expected, actual, &CompareOptions::default());
    assert!(
        diffs.is_empty(),
        "{what}: diffs={diffs:?}\nexpected={expected}\nactual={actual}"
    );
}

struct FeeRpc {
    gas_price: Option<U256>,
}

impl ChainRpc for FeeRpc {
    fn get_chain_id(&self) -> Result<U256, RpcError> {
        Ok(U256::from_u64(56))
    }
    fn get_balance(&self, _addr: &str) -> Result<U256, RpcError> {
        Ok(U256::ZERO)
    }
    fn get_code(&self, _addr: &str) -> Result<String, RpcError> {
        Ok("0x".into())
    }
    fn call(&self, _to: &str, _data: &[u8], _block_tag: Option<&str>) -> Result<Vec<u8>, RpcError> {
        Err(RpcError::new("unused"))
    }
    fn get_fee_data(&self) -> Result<FeeData, RpcError> {
        Ok(FeeData {
            gas_price: self.gas_price,
            max_fee_per_gas: None,
            max_priority_fee_per_gas: None,
        })
    }
    fn estimate_gas(&self, _tx: &TxRequest) -> Result<U256, RpcError> {
        Err(RpcError::new("unused"))
    }
    fn get_transaction_count(&self, _addr: &str, _block_tag: &str) -> Result<u64, RpcError> {
        Ok(0)
    }
    fn broadcast_raw_transaction(&self, _raw: &[u8]) -> Result<TxResponse, RpcError> {
        Err(RpcError::new("unused"))
    }
    fn get_transaction(&self, _hash: &str) -> Result<Option<TxResponse>, RpcError> {
        Ok(None)
    }
    fn get_transaction_receipt(&self, _hash: &str) -> Result<Option<TxReceipt>, RpcError> {
        Ok(None)
    }
    fn wait_for_transaction(
        &self,
        _hash: &str,
        _confirmations: u64,
        _timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError> {
        Err(RpcError::new("unused"))
    }
    fn get_block_number(&self) -> Result<u64, RpcError> {
        Ok(0)
    }
}

#[test]
fn m5_t9_factor_adapter_fixture_490_keys_pass_through_and_preserve_and_order() {
    let fx = fixture("eng-key-trend-factors-001");
    let script = fx["script"].as_array().expect("script");
    let args = &script[0]["args"];
    let factors = args["factors"].as_object().expect("factors object");
    assert!(factors.len() >= 490);
    let expected = &fx["expect"]["outputs"]["tf"];

    // 1) Build the real FA FactorMap in the exact fixture key order and convert
    //    through the single factor_adapter implementation.
    let mut map = FactorMap::new();
    let mut expected_keys = Vec::new();
    for (k, v) in factors {
        expected_keys.push(k.clone());
        let val = match v {
            Value::Number(n) => FactorValue::Number(n.as_f64().unwrap_or(f64::NAN)),
            Value::String(s) => FactorValue::StrOwned(s.clone()),
            Value::Bool(b) => FactorValue::Bool(*b),
            Value::Null => FactorValue::Null,
            other => panic!("unexpected factor value kind {other}"),
        };
        map.fields.insert(std::borrow::Cow::Owned(k.clone()), val);
    }
    let results = adapter_for_frame(&map);
    assert_eq!(factor_results_keys(&results), expected_keys);
    for (k, v) in factors {
        let got = factor_results_get(&results, k).expect("adapter dropped key");
        match v {
            Value::Number(n) => {
                let exp = n.as_f64().unwrap();
                match got {
                    richer_strategy::JsValue::Number(x) => {
                        assert!((*x - exp).abs() <= 1e-12 * exp.abs().max(1.0), "{k}")
                    }
                    other => panic!("{k} expected number, got {other:?}"),
                }
            }
            Value::String(s) => assert!(matches!(got, richer_strategy::JsValue::String(x) if x == s), "{k}"),
            Value::Bool(b) => assert!(matches!(got, richer_strategy::JsValue::Bool(x) if x == b), "{k}"),
            Value::Null => assert!(matches!(got, richer_strategy::JsValue::Null), "{k}"),
            _ => unreachable!(),
        }
    }

    // 2) Rust trendFactors builder must emit the same JSON as the JS fixture oracle.
    let built = build_factor_values_for_time_series(&jsv(Value::Object(factors.clone())));
    assert_same(expected, &built, "eng-key-trend-factors-001 trendFactors");
    let built_obj = built.as_object().expect("trendFactors object");
    for k in fx["coverage"]["factorKeys"].as_array().expect("coverage keys") {
        let ks = k.as_str().unwrap();
        assert!(built_obj.contains_key(ks), "trendFactors missing FA key {ks}");
    }

    // 3) Adapter maps special FA values faithfully (NaN/±Inf/-0/Undefined/Null`.
    let mut m2 = FactorMap::new();
    m2.insert_number("nan", f64::NAN);
    m2.insert_number("inf", f64::INFINITY);
    m2.insert_number("ninf", f64::NEG_INFINITY);
    m2.insert_number("negzero", -0.0);
    m2.insert_null("nil");
    m2.insert_undefined("undef");
    m2.insert_string("str", "x".to_string());
    let r2 = adapter_for_frame(&m2);
    assert!(matches!(factor_results_get(&r2, "nan"), Some(richer_strategy::JsValue::Number(n)) if n.is_nan()));
    assert!(matches!(factor_results_get(&r2, "inf"), Some(richer_strategy::JsValue::Number(n)) if *n == f64::INFINITY));
    assert!(matches!(factor_results_get(&r2, "ninf"), Some(richer_strategy::JsValue::Number(n)) if *n == f64::NEG_INFINITY));
    match factor_results_get(&r2, "negzero") {
        Some(richer_strategy::JsValue::Number(n)) => assert!(n == &0.0 && n.is_sign_negative()),
        other => panic!("negzero: {other:?}"),
    }
    assert!(matches!(factor_results_get(&r2, "nil"), Some(richer_strategy::JsValue::Null)));
    assert!(matches!(factor_results_get(&r2, "undef"), Some(richer_strategy::JsValue::Undefined)));
    assert!(matches!(factor_results_get(&r2, "str"), Some(richer_strategy::JsValue::String(s)) if s == "x"));
}

#[test]
fn m5_t9_pure_fixtures_match_rust_implementations() {
    // pre-trade check: every recorded case matches assert_min_out.
    let ptc = fixture("eng-live-pre-trade-check-001");
    for op in ptc["script"].as_array().unwrap() {
        let id = op["id"].as_str().unwrap();
        let args = &op["args"];
        let to_arg = |v: Option<&Value>| match v {
            None => AssertArg::Missing,
            Some(Value::Null) => AssertArg::Null,
            Some(Value::Number(n)) => AssertArg::Number(n.as_f64().unwrap()),
            Some(Value::String(s)) => AssertArg::Str(s.clone()),
            Some(other) => panic!("bad arg {other}"),
        };
        let ok = assert_min_out(
            &to_arg(args.get("expectedOut")),
            &to_arg(args.get("decimals")),
            &QuoteOutRaw::Str(args["quoteOutRaw"].as_str().unwrap().to_string()),
            &to_arg(args.get("minOutRatio")),
            args.get("context").and_then(Value::as_str).unwrap_or(""),
        );
        let actual = match ok {
            Ok(r) => json!({"ok": true, "ratio": r.ratio, "quoteOutUi": r.quote_out_ui}),
            Err(e) => json!({"ok": false, "error": e}),
        };
        assert_same(&ptc["expect"]["outputs"][id], &actual, &format!("pre-trade {id}"));
    }

    // gas resolve_price: compare all resolve_gas_price recorded cases.
    let gas = fixture("eng-live-gas-bid-001");
    for op in gas["script"].as_array().unwrap() {
        if op["target"] != "traders.resolve_gas_price" {
            continue;
        }
        let id = op["id"].as_str().unwrap();
        let args = &op["args"];
        let rpc = FeeRpc {
            gas_price: match args.get("feeDataGasPriceWei") {
                Some(Value::String(s)) => Some(U256::from_dec_str(s).unwrap()),
                _ => None,
            },
        };
        let params = GasPriceParams {
            class_name: "T".into(),
            gas_strategy: args["gasStrategy"].as_str().unwrap().into(),
            gas_bid_multiplier: args["multiplier"].as_f64().unwrap(),
            gas_bid_min_gwei: args["minGwei"].as_f64().unwrap(),
            trading_max_gas_price: args["tradingMaxGwei"].as_f64().unwrap(),
        };
        let wei = resolve_gas_price(
            &rpc,
            &params,
            args.get("maxArgGwei").and_then(Value::as_f64),
            &mut |_, _| {},
        )
        .unwrap();
        assert_same(
            &gas["expect"]["outputs"][id],
            &json!({"wei": wei.to_dec_string()}),
            &format!("gas {id}"),
        );
    }

    // flap tax: every recorded case matches evaluate_buy_tax.
    let tax = fixture("eng-live-flap-tax-quote-001");
    for op in tax["script"].as_array().unwrap() {
        if op["target"] != "traders.evaluate_buy_tax" {
            continue;
        }
        let id = op["id"].as_str().unwrap();
        let args = &op["args"];
        let state = match args.get("tokenState") {
            Some(Value::Object(m)) => TaxTokenState::from_fields(
                m.get("buyTaxRate"),
                m.get("sellTaxRate"),
                m.get("12"),
                m.get("13"),
            ),
            _ => TaxTokenState::Null,
        };
        let r = evaluate_buy_tax(
            args["tokenAddress"].as_str().unwrap(),
            &state,
            args["maxTaxBps"].as_f64().unwrap(),
        );
        let mut actual = serde_json::Map::new();
        actual.insert("allowed".into(), json!(r.allowed));
        if let Some(v) = r.buy_tax_rate {
            actual.insert("buyTaxRate".into(), json!(v));
        }
        if let Some(v) = r.sell_tax_rate {
            actual.insert("sellTaxRate".into(), json!(v));
        }
        if let Some(e) = r.error {
            actual.insert("error".into(), json!(e));
        }
        assert_same(
            &tax["expect"]["outputs"][id],
            &Value::Object(actual),
            &format!("flap tax {id}"),
        );
    }

    // observation evaluateCore truth table.
    let obs = fixture("eng-live-observation-001");
    for op in obs["script"].as_array().unwrap() {
        let id = op["id"].as_str().unwrap();
        let a = &op["args"];
        let state = ObservationState {
            count: a["state"]["count"].as_i64().unwrap(),
            last_at: a["state"]["lastAt"].as_f64().unwrap(),
        };
        let cfg = ObservationConfig {
            max_per_token: a["cfg"]["maxPerToken"].as_i64().unwrap(),
            interval_ms: a["cfg"]["intervalMs"].as_i64().unwrap(),
            market_cap_threshold: a["cfg"]["marketCapThreshold"].as_i64().unwrap(),
        };
        let actual = match evaluate_core(
            &a["factors"],
            &state,
            &cfg,
            a["nowMs"].as_f64().unwrap(),
            a["alreadyBought"].as_bool().unwrap(),
        ) {
            ObservationVerdict::Skip { reason } => json!({"shouldRecord": false, "reason": reason}),
            ObservationVerdict::Record {
                trigger,
                rating,
                market_cap,
                index,
            } => {
                let mut o = serde_json::Map::new();
                o.insert("shouldRecord".into(), json!(true));
                o.insert("trigger".into(), json!(trigger));
                o.insert("rating".into(), match rating { Some(r) => json!(r), None => Value::Null });
                if let Some(mc) = market_cap {
                    o.insert("marketCap".into(), json!(mc));
                }
                o.insert("index".into(), json!(index));
                Value::Object(o)
            }
        };
        assert_same(&obs["expect"]["outputs"][id], &actual, &format!("observation {id}"));
    }

    // FourMeme ABI selectors + calldata.
    let abi_fx = fixture("eng-live-fourmeme-abi-001");
    for op in abi_fx["script"].as_array().unwrap() {
        let id = op["id"].as_str().unwrap();
        let target = op["target"].as_str().unwrap();
        let a = &op["args"];
        let actual = match target {
            "traders.abi_selectors" => json!({"selectors": {
                "buyTokenAMAP": format!("0x{}", hex_encode_lower(&abi::selector_buy_token_amap())),
                "buyToken": format!("0x{}", hex_encode_lower(&abi::selector_buy_token())),
                "sellToken4": format!("0x{}", hex_encode_lower(&abi::selector_sell_token_4())),
                "sellToken7": format!("0x{}", hex_encode_lower(&abi::selector_sell_token_7())),
                "approve": format!("0x{}", hex_encode_lower(&abi::selector_approve())),
                "balanceOf": format!("0x{}", hex_encode_lower(&abi::selector_balance_of())),
                "allowance": format!("0x{}", hex_encode_lower(&abi::selector_allowance())),
                "decimals": format!("0x{}", hex_encode_lower(&abi::selector_decimals())),
                "quoteExactInput": format!("0x{}", hex_encode_lower(&abi::selector_quote_exact_input())),
                "swapExactInput": format!("0x{}", hex_encode_lower(&abi::selector_swap_exact_input())),
                "getTokenV8Safe": format!("0x{}", hex_encode_lower(&abi::selector_get_token_v8_safe())),
                "getAmountsOut": format!("0x{}", hex_encode_lower(&abi::selector_get_amounts_out())),
            }}),
            "traders.abi_encode_buy_token_amap" => json!({"data": hex_encode_0x(
                &abi::encode_buy_token_amap(
                    a["token"].as_str().unwrap(),
                    &U256::from_dec_str(a["funds"].as_str().unwrap()).unwrap(),
                    &U256::from_dec_str(a["minAmount"].as_str().unwrap()).unwrap(),
                )
                .unwrap(),
            )}),
            "traders.abi_encode_sell_token_4" => json!({"data": hex_encode_0x(
                &abi::encode_sell_token_4(
                    &U256::from_dec_str(a["origin"].as_str().unwrap()).unwrap(),
                    a["token"].as_str().unwrap(),
                    &U256::from_dec_str(a["amount"].as_str().unwrap()).unwrap(),
                    &U256::from_dec_str(a["minFunds"].as_str().unwrap()).unwrap(),
                )
                .unwrap(),
            )}),
            _ => continue,
        };
        assert_same(&abi_fx["expect"]["outputs"][id], &actual, &format!("abi {id}"));
    }

    // decimal parity: selected expressions.
    let dec = fixture("eng-live-decimal-parity-001");
    for op in dec["script"].as_array().unwrap() {
        let id = op["id"].as_str().unwrap();
        let target = op["target"].as_str().unwrap();
        let a = &op["args"];
        let actual = match target {
            "core.decimal_to_string" => json!({"value": Decimal::from_str_default(a["a"].as_str().unwrap()).unwrap().to_string()}),
            "core.decimal_to_fixed" => json!({"value": Decimal::from_str_default(a["a"].as_str().unwrap()).unwrap().to_fixed(a["dp"].as_i64().unwrap() as i32)}),
            "core.decimal_mul_to_number" => {
                let da = Decimal::from_str_default(a["a"].as_str().unwrap()).unwrap();
                let db = Decimal::from_f64_with(DECIMAL20, a["b"].as_f64().unwrap());
                json!({"value": da.times(&db).to_number()})
            }
            "core.decimal_expected_out_raw" => {
                let ex = Decimal::from_str_default(a["expectedOut"].as_str().unwrap()).unwrap();
                let one = Decimal::from_f64_with(DECIMAL20, 1e18);
                let fixed = ex.times(&one).to_fixed(0);
                json!({"raw": U256::from_dec_str(&fixed).unwrap().to_dec_string()})
            }
            _ => continue,
        };
        assert_same(&dec["expect"]["outputs"][id], &actual, &format!("decimal {id}"));
    }
}

#[test]
fn m5_t9_classify_and_arm_fixtures_match_rust_registries() {
    // Spot-check all 29 pointType fixtures and 7 sellPointType fixtures against
    // the richer-strategy classifiers (real registries, no JS at runtime).
    let dir = repo_root().join("rust/fixtures/engine/fixtures");
    let mut pt_checked = 0;
    for entry in fs::read_dir(&dir).expect("fixtures dir") {
        let path = entry.unwrap().path();
        let fname = path.file_name().unwrap().to_string_lossy().to_string();
        if !fname.ends_with(".json") {
            continue;
        }
        let doc: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        match doc.get("kind").and_then(Value::as_str) {
            Some("point_type_classify") => {
                let op = &doc["script"][0];
                let fr = FactorResults::from_fixture_json(&op["factors"]).unwrap();
                let active = ordered_from_json(&op["active_by_id"]);
                let info = classify_point_type(&fr, Some(&active)).expect("normal fallback");
                let actual = richer_engine::r#abstract::lifecycle::jsval_to_json(&info.to_js_val());
                assert_same(&doc["expect"]["outputs"]["pt"], &actual, &doc["id"].as_str().unwrap());
                pt_checked += 1;
            }
            Some("sell_point_type_classify") => {
                let op = &doc["script"][0];
                let fr = FactorResults::from_fixture_json(&op["factors"]).unwrap();
                let info = classify_sell_point_type(&fr, None, None).expect("normal fallback");
                let actual = richer_engine::r#abstract::lifecycle::jsval_to_json(&info.to_js_val());
                assert_same(&doc["expect"]["outputs"]["spt"], &actual, &doc["id"].as_str().unwrap());
            }
            Some("arm_evaluate") => {
                let op = &doc["script"][0];
                let res = richer_analysis::factor_checks::eval::evaluate_factor_pre_buy(
                    &jsv(op["snapshot"].clone()),
                    &jsv(op["opts"].clone()),
                )
                .unwrap();
                let r = richer_engine::r#abstract::lifecycle::jsval_to_json(&res);
                let mut gate_ids: Vec<String> = Vec::new();
                for g in r["gates"].as_array().cloned().unwrap_or_default() {
                    if let Some(id) = g.get("id").and_then(Value::as_str) {
                        if !gate_ids.iter().any(|x| x == id) {
                            gate_ids.push(id.to_string());
                        }
                    }
                }
                let actual = json!({
                    "pass": r["pass"].as_bool().unwrap_or(false),
                    "reason": match r.get("reason") { Some(Value::String(s)) => json!(s), _ => Value::Null },
                    "arms": r["arms"].clone(),
                    "rawHits": r["rawHits"].clone(),
                    "gateIds": gate_ids,
                });
                assert_same(&doc["expect"]["outputs"]["arm"], &actual, &doc["id"].as_str().unwrap());
            }
            _ => {}
        }
    }
    assert_eq!(pt_checked, 29, "all 29 pointType fixtures checked");
}
