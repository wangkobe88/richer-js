//! W8 fixture runners (`ave-client-cases/v1` + `w8-service/v1`).

#![allow(dead_code)]

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;

use richer_web::js;
use richer_web::services::ave_client::{AveClient, AveError, FakeAveHttp};
use richer_strategy::strategy::value::JsVal;

use super::json_equal_ignore_object_order;

fn jsval_from_json(v: &Value) -> JsVal {
    JsVal::from_json_value(v)
}

fn parse_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {e}", path.display()))
}

struct ArgList(Vec<JsVal>);

impl ArgList {
    fn arg(&self, i: usize) -> JsVal {
        self.0.get(i).cloned().unwrap_or(JsVal::Undefined)
    }

    fn opt(&self, i: usize) -> Option<&JsVal> {
        self.0.get(i)
    }
}

fn options_params(obj: &JsVal) -> Vec<(String, JsVal)> {
    let mut out = Vec::new();
    if let Some(entries) = obj.as_object() {
        for (k, v) in entries {
            if k == "params" {
                if let Some(params) = v.as_object() {
                    for (pk, pv) in params {
                        out.push((pk.clone(), pv.clone()));
                    }
                }
            }
        }
    }
    out
}

fn options_data(obj: &JsVal) -> Option<Value> {
    if let Some(entries) = obj.as_object() {
        for (k, v) in entries {
            if k == "data" && !matches!(v, &JsVal::Undefined) {
                return js::jsval_to_value(v);
            }
        }
    }
    None
}

fn call_client(client: &AveClient, class: &str, method: &str, args: &ArgList) -> Result<Value, AveError> {
    match (class, method) {
        ("token", "getPlatformTokens") => {
            let tag = args.arg(0);
            client.get_platform_tokens(&tag, args.opt(1), args.opt(2), args.opt(3))
        }
        ("token", "getTokenDetail") => client.get_token_detail(&args.arg(0)),
        ("token", "getTokenPrices") => {
            let ids = args.arg(0);
            client.get_token_prices(&ids, args.opt(1), args.opt(2))
        }
        ("token", "getTokenTop100Holders") => {
            let id = args.arg(0);
            client.get_token_top100_holders(&id, args.opt(1))
        }
        ("token", "getContractRisk") => client.get_contract_risk(&args.arg(0)),
        ("token", "searchTokens") => {
            let kw = args.arg(0);
            client.search_tokens(&kw, args.opt(1), args.opt(2), args.opt(3))
        }
        ("tx", "getSwapTransactions") => {
            let pair = args.arg(0);
            client.get_swap_transactions(&pair, args.opt(1), args.opt(2), args.opt(3), args.opt(4))
        }
        ("tx", "getLiquidityTransactions") => {
            let pair = args.arg(0);
            client.get_liquidity_transactions(
                &pair,
                args.opt(1),
                args.opt(2),
                args.opt(3),
                args.opt(4),
                args.opt(5),
            )
        }
        ("tx", "getAddressTransactions") => {
            let wallet = args.arg(0);
            let chain = args.arg(1);
            let token = args.arg(2);
            client.get_address_transactions(
                &wallet,
                &chain,
                &token,
                args.opt(3),
                args.opt(4),
                args.opt(5),
                args.opt(6),
            )
        }
        ("kline", "getKlineDataByToken") => {
            let id = args.arg(0);
            client.get_kline_data_by_token(&id, args.opt(1), args.opt(2))
        }
        ("kline", "getLatestPriceByToken") => client.get_latest_price_by_token(&args.arg(0)),
        ("wallet", "getWalletPnL") => {
            let w = args.arg(0);
            let c = args.arg(1);
            let t = args.arg(2);
            client.get_wallet_pnl(
                &w,
                &c,
                &t,
                args.opt(3),
                args.opt(4),
                args.opt(5),
                args.opt(6),
            )
        }
        ("wallet", "getWalletInfo") => {
            let w = args.arg(0);
            let c = args.arg(1);
            client.get_wallet_info(&w, &c)
        }
        ("wallet", "getWalletTokens") => {
            let w = args.arg(0);
            let c = args.arg(1);
            client.get_wallet_tokens(
                &w,
                &c,
                args.opt(2),
                args.opt(3),
                args.opt(4),
                args.opt(5),
                args.opt(6),
                args.opt(7),
            )
        }
        ("wallet", "getSmartWallets") => {
            let c = args.arg(0);
            client.get_smart_wallets(&c, args.opt(1), args.opt(2))
        }
        ("base", "_makeRequest") => {
            let method_val = args.arg(0);
            let path_val = args.arg(1);
            let options = args.arg(2);
            let params = options_params(&options);
            let body = options_data(&options);
            client.raw_request(
                &method_val.js_to_string(),
                &path_val.js_to_string(),
                &params,
                body,
            )
        }
        _ => Err(AveError::plain(format!(
            "unsupported AveClient fixture method {class}.{method}"
        ))),
    }
}

/// Run one `ave-client-cases/v1` document. Returns `(passed, failures)`.
pub fn run_client_doc(path: &Path) -> (usize, Vec<String>) {
    let doc = parse_json(path);
    let schema = doc["schema"].as_str().unwrap_or("");
    if schema != "ave-client-cases/v1" {
        return (
            0,
            vec![format!(
                "{}: unexpected schema {schema}",
                path.display()
            )],
        );
    }
    let mut passed = 0usize;
    let mut failures = Vec::new();
    for case in doc["cases"].as_array().cloned().unwrap_or_default() {
        let id = case["id"].as_str().unwrap_or("<missing-id>").to_string();
        let class = case["class"].as_str().unwrap_or("");
        let method = case["method"].as_str().unwrap_or("");
        let cfg = &case["config"];
        let base_url = cfg["base_url"].as_str().unwrap_or("");
        let timeout_ms = cfg["timeout_ms"].as_u64().unwrap_or(30_000);
        let api_key = cfg["api_key"].as_str().map(str::to_string);
        let stubs: Vec<Value> = match case.get("stub") {
            Some(Value::Null) | None => Vec::new(),
            Some(v) => vec![v.clone()],
        };
        let fake = match FakeAveHttp::new(stubs) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                failures.push(format!("{id}: bad stub: {err}"));
                continue;
            }
        };
        let client = AveClient::new(
            fake.clone(),
            base_url.to_string(),
            timeout_ms,
            api_key,
        );
        let args = ArgList(
            case["args"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(jsval_from_json)
                .collect(),
        );
        let result = call_client(&client, class, method, &args);
        let mut errs: Vec<String> = Vec::new();
        // Request assertion (recorded by the stub adapter).
        let calls = fake.calls_json();
        let expected_req = case.get("expect_request").cloned().unwrap_or(Value::Null);
        if expected_req.is_null() {
            if !calls.is_empty() {
                errs.push(format!(
                    "unexpected HTTP request(s): {} (stub never expected for validation error)",
                    Value::Array(calls.clone())
                ));
            }
        } else if calls.len() != 1 {
            errs.push(format!(
                "expected 1 HTTP request, got {}: {}",
                calls.len(),
                Value::Array(calls.clone())
            ));
        } else if !json_equal_ignore_object_order(&calls[0], &expected_req) {
            errs.push(format!(
                "request mismatch: got {} expected {}",
                calls[0], expected_req
            ));
        }
        // Result / throw assertion.
        if let Some(expected_throw) = case.get("expect_throw") {
            match &result {
                Ok(value) => errs.push(format!("expected throw, got ok {value}")),
                Err(err) => {
                    let js_only = expected_throw
                        .get("js_only")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if !js_only {
                        let want_name = expected_throw["name"].as_str().unwrap_or("");
                        if err.name != want_name {
                            errs.push(format!(
                                "throw name {} != expected {want_name}",
                                err.name
                            ));
                        }
                        let want_message = expected_throw["message"].as_str().unwrap_or("");
                        if err.message != want_message {
                            errs.push(format!(
                                "throw message {:?} != expected {:?}",
                                err.message, want_message
                            ));
                        }
                        match expected_throw.get("code") {
                            Some(Value::Null) => {
                                if !err.has_code || err.code.is_some() {
                                    errs.push(format!(
                                        "throw code {:?} != expected null (has_code={})",
                                        err.code, err.has_code
                                    ));
                                }
                            }
                            Some(Value::Number(n)) => {
                                let want = n.as_i64().unwrap_or(0);
                                if !err.has_code || err.code != Some(want) {
                                    errs.push(format!(
                                        "throw code {:?} != expected {want} (has_code={})",
                                        err.code, err.has_code
                                    ));
                                }
                            }
                            None => {
                                if err.has_code {
                                    errs.push(format!(
                                        "throw unexpectedly has code {:?}",
                                        err.code
                                    ));
                                }
                            }
                            Some(other) => errs.push(format!(
                                "unsupported expected code shape {other}"
                            )),
                        }
                    }
                }
            }
        } else {
            match &result {
                Ok(value) => {
                    if case.get("expect_result_undefined").and_then(Value::as_bool) == Some(true) {
                        // not used by W8 methods
                    } else {
                        let expected = case.get("expect_result").cloned().unwrap_or(Value::Null);
                        if !json_equal_ignore_object_order(value, &expected) {
                            errs.push(format!(
                                "result mismatch: got {} expected {}",
                                value, expected
                            ));
                        }
                    }
                }
                Err(err) => errs.push(format!(
                    "unexpected throw {}: {}",
                    err.name, err.message
                )),
            }
        }
        if errs.is_empty() {
            passed += 1;
        } else {
            failures.push(format!("{id}: {}", errs.join("; ")));
        }
    }
    (passed, failures)
}

// ── w8-service/v1 runner ────────────────────────────────────────────────────

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Mutex;

use richer_web::app::WebAppState;
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::logger::MemoryLogger;
use richer_web::services::wallet_analysis::{
    calculate_label, merged_algorithm_config, ProfileFilters, Sleeper,
    WalletAnalysisService,
};
use richer_web::time_fmt::WebClock;

struct StepClock {
    ms: AtomicI64,
}

impl StepClock {
    fn new(ms: i64) -> Self {
        Self {
            ms: AtomicI64::new(ms),
        }
    }
}

impl WebClock for StepClock {
    fn now_ms(&self) -> f64 {
        self.ms.load(Ordering::SeqCst) as f64
    }
}

struct RecordingSleeper {
    clock: Arc<StepClock>,
    delays: Mutex<Vec<u64>>,
}

impl RecordingSleeper {
    fn new(clock: Arc<StepClock>) -> Self {
        Self {
            clock,
            delays: Mutex::new(Vec::new()),
        }
    }

    fn delays_json(&self) -> Value {
        let list = match self.delays.lock() {
            Ok(g) => g.clone(),
            Err(p) => p.into_inner().clone(),
        };
        Value::Array(list.into_iter().map(|d| Value::from(d)).collect())
    }
}

impl Sleeper for RecordingSleeper {
    fn sleep_ms(&self, ms: u64) {
        match self.delays.lock() {
            Ok(mut g) => g.push(ms),
            Err(p) => p.into_inner().push(ms),
        }
        self.clock.ms.fetch_add(ms as i64, Ordering::SeqCst);
    }
}

fn state_snapshot_json(db: &FakeDb) -> Value {
    let snap: BTreeMap<String, Vec<Value>> = db.state_snapshot();
    let mut map = serde_json::Map::new();
    for (table, rows) in snap {
        map.insert(table, Value::Array(rows));
    }
    Value::Object(map)
}

fn env_from_case(case: &Value) -> WebEnv {
    let mut pairs: Vec<(String, Option<String>)> = Vec::new();
    if let Some(Value::Object(map)) = case.get("env") {
        for (k, v) in map {
            let val = match v {
                Value::Null => None,
                Value::String(s) => Some(s.clone()),
                other => Some(other.to_string()),
            };
            pairs.push((k.clone(), val));
        }
    }
    WebEnv::from_pairs(pairs)
}

/// Run one `w8-service/v1` document. Returns `(passed, failures)`.
pub fn run_service_doc(path: &Path) -> (usize, Vec<String>) {
    let doc = parse_json(path);
    let schema = doc["schema"].as_str().unwrap_or("");
    if schema != "w8-service/v1" {
        return (
            0,
            vec![format!("{}: unexpected schema {schema}", path.display())],
        );
    }
    let mut passed = 0usize;
    let mut failures = Vec::new();
    for case in doc["cases"].as_array().cloned().unwrap_or_default() {
        let id = case["id"].as_str().unwrap_or("<missing-id>").to_string();
        let kind = case["kind"].as_str().unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let clock_ms = case["clock_ms"].as_i64().unwrap_or(1_798_156_800_000);
        let env = env_from_case(&case);
        let fdb = &case["fake_db"];
        let db = match FakeDb::from_fixture_full(
            Some(&fdb["state"]),
            Some(&fdb["errors"]),
            Some(&fdb["responses"]),
        ) {
            Ok(d) => Arc::new(d),
            Err(err) => {
                failures.push(format!("{id}: fake db: {err}"));
                continue;
            }
        };
        let stubs = case["stubs"].as_array().cloned().unwrap_or_default();
        let fake_http = match FakeAveHttp::new(stubs) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                failures.push(format!("{id}: fake_http: {err}"));
                continue;
            }
        };
        let clock = Arc::new(StepClock::new(clock_ms));
        let sleeper = Arc::new(RecordingSleeper::new(clock.clone()));
        let logger = Arc::new(MemoryLogger::new());
        let roots = WebRoots::default_repo_root();
        let default_config = env
            .load_default_config(&roots.repo_root)
            .unwrap_or(Value::Null);
        let state = WebAppState::new(
            clock.clone(),
            env,
            db.clone(),
            Arc::new(RealFs),
            logger,
            roots,
        )
        .with_default_config(default_config)
        .with_ave_http(fake_http.clone())
        .with_sleeper(sleeper.clone());
        let svc = WalletAnalysisService::from_state(&state);

        let mut actual = serde_json::Map::new();
        let mut field = |k: &str, v: Value| {
            actual.insert(k.to_string(), v);
        };

        match kind {
            "label" => {
                let categories = match input.get("categories") {
                    Some(v) => jsval_from_json(v),
                    None => JsVal::Undefined,
                };
                let cfg = match input.get("config") {
                    Some(v) => merged_algorithm_config(Some(&jsval_from_json(v))),
                    None => merged_algorithm_config(None),
                };
                match calculate_label(&categories, &cfg) {
                    Ok(value) => {
                        field("ok", Value::Bool(true));
                        field("result", value);
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
            }
            "sync" => {
                let mode = match input.get("mode") {
                    Some(v) => jsval_from_json(v),
                    None => JsVal::Undefined,
                };
                match svc.sync_to_wallets(&mode) {
                    Ok(v) => {
                        field("ok", Value::Bool(true));
                        field("result", v);
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
                field("final_state", state_snapshot_json(&db));
            }
            "annotated" => {
                let exp_id = match input.get("experimentId") {
                    Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
                    Some(Value::Null) | None => None,
                    Some(Value::String(_)) => None,
                    Some(_) => None,
                };
                match svc.get_annotated_tokens(exp_id.as_deref()) {
                    Ok(tokens) => {
                        field("ok", Value::Bool(true));
                        field("result", Value::Array(tokens));
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
                field("delays", sleeper.delays_json());
            }
            "experiments" => {
                match svc.get_available_experiments() {
                    Ok(rows) => {
                        field("ok", Value::Bool(true));
                        field("result", Value::Array(rows));
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
                field("delays", sleeper.delays_json());
            }
            "profiles" => {
                let filters_val = input.get("filters").cloned().unwrap_or(Value::Null);
                let get = |key: &str| -> Option<Value> {
                    filters_val.as_object().and_then(|m| m.get(key).cloned())
                };
                let filters = ProfileFilters {
                    label: get("label"),
                    dominant_category: get("dominant_category"),
                    search: get("search"),
                    page: get("page").map(|v| js::js_number(Some(&v))),
                    limit: get("limit").map(|v| js::js_number(Some(&v))),
                };
                match svc.get_profiles(&filters) {
                    Ok(v) => {
                        field("ok", Value::Bool(true));
                        field("result", v);
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
            }
            "get_profile" => {
                let wallet = input["wallet"].as_str().unwrap_or("").to_string();
                let blockchain = match input.get("blockchain") {
                    Some(v) => js::jsval_to_value(&jsval_from_json(v)).unwrap_or(Value::Null),
                    None => Value::String("bsc".to_string()),
                };
                let value = svc
                    .get_profile(&wallet, &blockchain)
                    .unwrap_or(Value::Null);
                field("ok", Value::Bool(true));
                field("result", value);
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
            }
            "stats" => {
                match svc.get_stats() {
                    Ok(v) => {
                        field("ok", Value::Bool(true));
                        field("result", v);
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
            }
            "early_traders" => {
                let token = input["token_address"].as_str().unwrap_or("").to_string();
                let chain = match input.get("chain") {
                    None => "bsc".to_string(),
                    Some(v) => js::to_string_js(v),
                };
                let traders = svc.get_early_traders(&token, &chain);
                field(
                    "result",
                    Value::Array(traders.into_iter().map(Value::String).collect()),
                );
                field("ok", Value::Bool(true));
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
            }
            "generate_profiles" => {
                let task_id = input["taskId"].as_str().unwrap_or("").to_string();
                let mut progress: Vec<Value> = Vec::new();
                let result = {
                    let mut cb = |p: &Value| progress.push(p.clone());
                    let cb_dyn: &mut dyn FnMut(&Value) = &mut cb;
                    svc.generate_profiles(&task_id, Some(cb_dyn))
                };
                match result {
                    Ok(v) => {
                        field("ok", Value::Bool(true));
                        field("result", v);
                    }
                    Err(msg) => {
                        field("ok", Value::Bool(false));
                        field("error", Value::String(msg));
                    }
                }
                field("progress", Value::Array(progress));
                field("final_task", svc.get_task_status(&task_id));
                field("db_calls", Value::Array(db.calls_json()));
                field("http_calls", Value::Array(fake_http.calls_json()));
                field("delays", sleeper.delays_json());
            }
            other => failures.push(format!("{id}: unsupported kind {other}")),
        }
        let actual = Value::Object(actual);
        let expected = &case["expect"];
        let mut errs: Vec<String> = Vec::new();
        let keys: &[&str] = &[
            "ok",
            "result",
            "error",
            "db_calls",
            "http_calls",
            "delays",
            "final_state",
            "progress",
            "final_task",
        ];
        for key in keys {
            if let Some(want) = expected.get(*key) {
                let got = actual.get(*key).cloned().unwrap_or(Value::Null);
                if !json_equal_ignore_object_order(&got, want) {
                    errs.push(format!("{key} mismatch: got {got} expected {want}"));
                }
            }
        }
        if errs.is_empty() {
            passed += 1;
        } else {
            let truncated: Vec<String> = errs
                .into_iter()
                .map(|e| if e.len() > 800 { format!("{}…", &e[..800]) } else { e })
                .collect();
            failures.push(format!("{id}: {}", truncated.join("; ")));
        }
    }
    (passed, failures)
}
