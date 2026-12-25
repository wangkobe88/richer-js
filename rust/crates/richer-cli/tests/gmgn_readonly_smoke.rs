//! M3 GMGN read-only `wallet_stats` smoke diagnostic tests (zero external
//! network): request shape, response summarization/redaction, production
//! rate-limit retry semantics, loopback `CurlGmgnTransport` E2E, and CLI
//! help/missing-key/argument validation (zero HTTP).

mod support;

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;

use richer_cli::gmgn_client::{
    CurlGmgnTransport, FixedUuid, GmgnClient, GmgnHttpRequest, GmgnHttpResponse,
    GmgnHttpTransport, Sleeper, WALLET_STATS_PATH,
};
use richer_cli::gmgn_readonly_smoke::{
    base_host, is_evm_address, is_uuid_v4_shape, mask_address, parse_smoke_args,
    run_smoke_cli_with, run_wallet_stats_smoke, summarize_response_body, RecordingGmgnTransport,
    TransportCall, DEFAULT_PERIOD, DEFAULT_TIMEOUT_MS, EXPECTED_QUERY_KEYS,
};
use richer_core::FixedClock;
use serde_json::{json, Value};
use support::{FakePostgrest as FakeHttpServer, ServerResponse};

const FIXTURE_ADDR: &str = "0x1111111111111111111111111111111111111111";
const FIXTURE_UUID: &str = "11111111-2222-4333-8444-000000000001";
const SAMPLE_JSON: &str = r#"{"code":0,"data":{"buy":7,"sell":3,"realized_profit":-12.5,"last_timestamp":1760000000,"native_balance_bnb":0.25,"common":{"tags":["gmgn","kol"],"created_at":1700000000,"fund_from_address":"0xabcdef1234567890abcdef1234567890abcdef12"},"pnl_stat":{"token_num":4,"winrate":0.5}}}"#;

struct RecSleeper {
    sleeps: Rc<RefCell<Vec<f64>>>,
}

impl Sleeper for RecSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        self.sleeps.borrow_mut().push(ms);
    }
}

struct ScriptedTransport {
    responses: VecDeque<Result<GmgnHttpResponse, String>>,
    seen: Rc<RefCell<Vec<GmgnHttpRequest>>>,
}

impl GmgnHttpTransport for ScriptedTransport {
    fn request(&mut self, req: &GmgnHttpRequest) -> Result<GmgnHttpResponse, String> {
        self.seen.borrow_mut().push(req.clone());
        self.responses
            .pop_front()
            .unwrap_or_else(|| Err("scripted transport exhausted".to_string()))
    }
}

fn make_client(
    base: &str,
    key: &str,
    timeout_ms: u64,
    transport: Box<dyn GmgnHttpTransport>,
    now_ms: f64,
    sleeps: Rc<RefCell<Vec<f64>>>,
) -> GmgnClient {
    GmgnClient::new(
        base,
        key,
        timeout_ms,
        transport,
        Rc::new(FixedClock::from_i64(now_ms as i64)),
        Box::new(RecSleeper { sleeps }),
        Box::new(FixedUuid::new(FIXTURE_UUID)),
    )
}

fn run_scripted(
    base: &str,
    key: &str,
    timeout_ms: u64,
    now_ms: f64,
    responses: Vec<Result<GmgnHttpResponse, String>>,
) -> (Value, Vec<f64>, Vec<GmgnHttpRequest>) {
    let sleeps = Rc::new(RefCell::new(Vec::new()));
    let seen = Rc::new(RefCell::new(Vec::new()));
    let transport = ScriptedTransport {
        responses: responses.into_iter().collect(),
        seen: seen.clone(),
    };
    let calls = Rc::new(RefCell::new(Vec::<TransportCall>::new()));
    let wrapped = RecordingGmgnTransport::wrap(transport, calls.clone());
    let mut client = make_client(
        base,
        key,
        timeout_ms,
        Box::new(wrapped),
        now_ms,
        sleeps.clone(),
    );
    let report = run_wallet_stats_smoke(&mut client, &calls, "bsc", FIXTURE_ADDR, "30d");
    let seen_v = seen.borrow().clone();
    let sleeps_v = sleeps.borrow().clone();
    (report, sleeps_v, seen_v)
}

fn ok_response(status: u16, body: &str) -> Result<GmgnHttpResponse, String> {
    Ok(GmgnHttpResponse {
        status,
        headers: Vec::new(),
        body: body.to_string(),
    })
}

fn string_array(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

// ───────────────────────── request shape + success summary ─────────────────────────

#[test]
fn request_shape_and_success_summary_with_recorded_transport() {
    let key = "loopback-api-key-do-not-log";
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai/",
        key,
        15_000,
        1_767_225_600_123.0,
        vec![ok_response(200, SAMPLE_JSON)],
    );
    assert!(sleeps.is_empty());
    assert_eq!(seen.len(), 1);
    let req = &seen[0];
    assert_eq!(req.method, "GET");
    assert_eq!(req.path, WALLET_STATS_PATH);
    assert_eq!(
        req.headers,
        vec![("X-APIKEY".to_string(), key.to_string())]
    );
    assert_eq!(req.timeout_ms, 15_000);
    let expected_url = format!(
        "https://openapi.gmgn.ai/v1/user/wallet_stats?chain=bsc&wallet_address={}&period=30d&timestamp=1767225600&client_id={}",
        FIXTURE_ADDR, FIXTURE_UUID
    );
    assert_eq!(req.url, expected_url);
    assert!(!req.url.contains(key));

    assert_eq!(report["ok"], json!(true));
    assert_eq!(report["tool"], json!("gmgn_readonly_smoke"));
    assert_eq!(report["endpoint"], json!("GET /v1/user/wallet_stats"));
    assert_eq!(report["base_host"], json!("openapi.gmgn.ai"));
    assert_eq!(report["chain"], json!("bsc"));
    assert_eq!(report["period"], json!("30d"));
    assert_eq!(report["timeout_ms"], json!(15_000));
    assert_eq!(report["wallet_masked"], json!("0x111111…1111"));
    assert_eq!(report["error"], Value::Null);

    let r = &report["request"];
    assert_eq!(r["method"], json!("GET"));
    assert_eq!(r["path"], json!(WALLET_STATS_PATH));
    assert_eq!(
        string_array(&r["query_keys"]),
        EXPECTED_QUERY_KEYS.to_vec()
    );
    assert_eq!(r["query_key_order_matches"], json!(true));
    assert_eq!(r["has_apikey_header"], json!(true));
    assert_eq!(string_array(&r["header_names"]), vec!["X-APIKEY"]);
    assert_eq!(r["apikey_in_url"], json!(false));
    assert_eq!(r["query_contains_apikey_param"], json!(false));
    assert_eq!(r["chain_matches"], json!(true));
    assert_eq!(r["wallet_matches"], json!(true));
    assert_eq!(r["period_matches"], json!(true));
    assert_eq!(r["timestamp_sec"].as_u64(), Some(1_767_225_600));
    assert_eq!(r["timestamp_is_integer_seconds"], json!(true));
    assert_eq!(r["client_id_uuid_v4_shape"], json!(true));
    assert_eq!(r["timeout_ms"], json!(15_000));

    assert_eq!(report["http"]["attempts"], json!(1));
    assert_eq!(report["http"]["status"].as_u64(), Some(200));
    assert_eq!(report["http"]["statuses"], json!([200]));
    assert!(report["http"]["elapsed_ms"].as_f64().unwrap_or(-1.0) >= 0.0);

    let resp = &report["response"];
    assert_eq!(resp["json_parse_ok"], json!(true));
    assert_eq!(resp["top_level_keys"], json!(["code", "data"]));
    assert_eq!(resp["code_present"], json!(true));
    assert_eq!(resp["code_is_zero"], json!(true));
    assert_eq!(resp["code_kind"], json!("number"));
    assert_eq!(resp["code_value"].as_f64(), Some(0.0));
    assert_eq!(resp["data_present"], json!(true));
    assert_eq!(resp["data_type"], json!("object"));
    assert_eq!(
        string_array(&resp["data_top_keys"]),
        vec![
            "buy",
            "sell",
            "realized_profit",
            "last_timestamp",
            "native_balance_bnb",
            "common",
            "pnl_stat"
        ]
    );
    assert_eq!(
        string_array(&resp["nested_object_keys"]["common"]),
        vec!["tags", "created_at", "fund_from_address"]
    );
    assert_eq!(
        string_array(&resp["nested_object_keys"]["pnl_stat"]),
        vec!["token_num", "winrate"]
    );
    let summary = &resp["data_summary"];
    assert_eq!(summary["buy"].as_f64(), Some(7.0));
    assert_eq!(summary["sell"].as_f64(), Some(3.0));
    assert_eq!(summary["realized_profit"].as_f64(), Some(-12.5));
    assert_eq!(summary["last_timestamp"].as_f64(), Some(1_760_000_000.0));
    assert_eq!(summary["native_balance_bnb"].as_f64(), Some(0.25));
    assert_eq!(summary["pnl_stat.token_num"].as_f64(), Some(4.0));
    assert_eq!(summary["pnl_stat.winrate"].as_f64(), Some(0.5));
    assert_eq!(summary["common.created_at"].as_f64(), Some(1_700_000_000.0));
    assert_eq!(
        summary["common.fund_from_address_masked"],
        json!("0xabcdef…ef12")
    );
    assert_eq!(summary["common.tags_count"].as_u64(), Some(2));
    assert_eq!(
        string_array(&summary["common.tags"]),
        vec!["gmgn", "kol"]
    );
    let text = serde_json::to_string(&report).expect("serialize report");
    assert!(!text.contains(key));
}

// ───────────────────────── response summarization / redaction ─────────────────────────

#[test]
fn summarize_response_handles_shapes_and_redacts_echoed_secret() {
    let secret = "super-secret-key-xyz";
    let r = summarize_response_body(SAMPLE_JSON, secret);
    assert_eq!(r["json_parse_ok"], json!(true));
    assert_eq!(r["code_is_zero"], json!(true));
    assert_eq!(r["data_type"], json!("object"));
    assert_eq!(r["data_summary"]["buy"].as_f64(), Some(7.0));
    assert_eq!(
        string_array(&r["data_summary"]["common.tags"]),
        vec!["gmgn", "kol"]
    );

    let bad = summarize_response_body(&format!("not-json {}", secret), secret);
    assert_eq!(bad["json_parse_ok"], json!(false));
    assert_eq!(bad["body_len"].as_u64(), Some(("not-json ".len() + secret.len()) as u64));
    assert!(!serde_json::to_string(&bad).expect("serialize").contains(secret));
    assert!(!serde_json::to_string(&bad).expect("serialize").contains("not-json"));

    let null_body = summarize_response_body("null", secret);
    assert_eq!(null_body["json_parse_ok"], json!(true));
    assert_eq!(null_body["json_is_null"], json!(true));

    let arr = summarize_response_body("[]", secret);
    assert_eq!(arr["json_parse_ok"], json!(true));
    assert_eq!(arr["top_level_type"], json!("array"));

    let str_zero = summarize_response_body(r#"{"code":"0","data":null}"#, secret);
    assert_eq!(str_zero["code_is_zero"], json!(true));
    assert_eq!(str_zero["code_kind"], json!("string"));
    assert_eq!(str_zero["code_value"], json!("0"));
    assert_eq!(str_zero["data_present"], json!(true));
    assert_eq!(str_zero["data_type"], json!("null"));

    let nonzero = summarize_response_body(
        r#"{"code":false,"error":"E","message":"m","data":{"x":1}}"#,
        secret,
    );
    assert_eq!(nonzero["code_is_zero"], json!(false));
    assert_eq!(nonzero["code_kind"], json!("boolean"));
    assert_eq!(nonzero["code_value"], json!(false));
    assert_eq!(
        nonzero["data_summary"].as_object().map(|m| m.len()),
        Some(0)
    );

    // Unknown field values are never emitted; known strings (tags) are
    // redacted; nested keys still expose the field names.
    let leaky = summarize_response_body(
        &format!(
            r#"{{"code":0,"data":{{"buy":1,"weird":"{}","common":{{"tags":["ok","{}"]}}}}}}"#,
            secret, secret
        ),
        secret,
    );
    let leaky_text = serde_json::to_string(&leaky).expect("serialize leaky");
    assert!(!leaky_text.contains(secret));
    assert!(string_array(&leaky["data_top_keys"]).contains(&"weird".to_string()));
    assert_eq!(
        string_array(&leaky["data_summary"]["common.tags"]),
        vec!["ok", "[REDACTED]"]
    );
    assert_eq!(leaky["data_summary"]["weird"], Value::Null);
}

#[test]
fn helper_masking_validation_and_base_host() {
    assert_eq!(mask_address(FIXTURE_ADDR), "0x111111…1111");
    assert_eq!(
        mask_address("0xabcdef1234567890abcdef1234567890abcdef12"),
        "0xabcdef…ef12"
    );
    assert_eq!(mask_address("short"), "***");
    assert!(is_evm_address(FIXTURE_ADDR));
    assert!(is_evm_address(
        "0xABCDEF1234567890ABCDEF1234567890ABCDEF12"
    ));
    assert!(!is_evm_address("0x123"));
    assert!(!is_evm_address(
        "1111111111111111111111111111111111111111"
    ));
    assert!(is_uuid_v4_shape("11111111-2222-4333-8444-000000000001"));
    assert!(!is_uuid_v4_shape("11111111-2222-3333-8444-000000000001"));
    assert!(!is_uuid_v4_shape("not-a-uuid"));
    assert_eq!(base_host("https://openapi.gmgn.ai"), "openapi.gmgn.ai");
    assert_eq!(base_host("https://openapi.gmgn.ai/"), "openapi.gmgn.ai");
    assert_eq!(base_host("http://127.0.0.1:8080/base"), "127.0.0.1");
    assert_eq!(
        base_host("https://user:pass@host.example:443/x"),
        "host.example"
    );
    assert_eq!(base_host("http://[::1]:9000"), "[::1]");
    assert_eq!(base_host(""), "unknown");
}

// ───────────────────────── rate-limit retry + error classification ─────────────────────────

#[test]
fn rate_limit_retry_semantics_preserved_across_attempts() {
    let key = "loopback-secret-key-do-not-echo";
    let body_429 = format!(
        r#"{{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow {}"}}"#,
        key
    );
    let sleep_resp = GmgnHttpResponse {
        status: 429,
        headers: vec![("x-ratelimit-reset".to_string(), "1767225602".to_string())],
        body: body_429,
    };
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![Ok(sleep_resp), ok_response(200, SAMPLE_JSON)],
    );
    assert_eq!(sleeps, vec![3000.0]);
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].url, seen[1].url);
    assert_eq!(seen[0].headers, seen[1].headers);
    assert_eq!(report["ok"], json!(true));
    assert_eq!(report["http"]["attempts"], json!(2));
    assert_eq!(report["http"]["status"].as_u64(), Some(200));
    assert_eq!(report["http"]["statuses"], json!([429, 200]));
    assert_eq!(report["response"]["code_is_zero"], json!(true));
    let text = serde_json::to_string(&report).expect("serialize report");
    assert!(!text.contains(key));
    assert!(!text.contains("slow"));
}

#[test]
fn error_classification_and_redaction_on_failures() {
    let key = "loopback-secret-key-do-not-echo";

    // 429 with reset too far in the future: no retry, rate_limited.
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![Ok(GmgnHttpResponse {
            status: 429,
            headers: vec![("x-ratelimit-reset".to_string(), "1767225610".to_string())],
            body: format!(
                r#"{{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow {}"}}"#,
                key
            ),
        })],
    );
    assert!(sleeps.is_empty());
    assert_eq!(seen.len(), 1);
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["http"]["attempts"], json!(1));
    assert_eq!(report["http"]["status"].as_u64(), Some(429));
    assert_eq!(report["error"]["category"], json!("rate_limited"));
    assert_eq!(report["error"]["http_status"].as_u64(), Some(429));
    assert_eq!(report["error"]["api_error"], json!("RATE_LIMIT_EXCEEDED"));
    let msg = report["error"]["message"].as_str().unwrap_or("");
    assert!(msg.contains("Rate limit resets in ~10s"));
    assert!(msg.contains("[REDACTED]"));
    assert!(!msg.contains(key));
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));

    // 401 JSON echoing the key: auth_error, single attempt, redacted.
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![ok_response(
            401,
            &format!(
                r#"{{"code":401,"error":"UNAUTHORIZED","message":"invalid api key {}"}}"#,
                key
            ),
        )],
    );
    assert!(sleeps.is_empty());
    assert_eq!(seen.len(), 1);
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["error"]["category"], json!("auth_error"));
    assert_eq!(report["error"]["http_status"].as_u64(), Some(401));
    assert_eq!(report["error"]["api_code"].as_f64(), Some(401.0));
    assert_eq!(
        report["error"]["message"],
        json!(
            "GET /v1/user/wallet_stats failed: HTTP 401 code=401 error=UNAUTHORIZED message=invalid api key [REDACTED]"
        )
    );
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));

    // 403 non-JSON HTML echoing the key: auth_error, body never echoed.
    let (report, sleeps, _seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![ok_response(403, &format!("<html>forbidden {}</html>", key))],
    );
    assert!(sleeps.is_empty());
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["error"]["category"], json!("auth_error"));
    assert_eq!(report["error"]["http_status"].as_u64(), Some(403));
    let msg = report["error"]["message"].as_str().unwrap_or("");
    assert!(msg.contains("(non-JSON response)"));
    assert!(!msg.contains(key));
    assert!(!msg.contains("forbidden"));
    assert_eq!(report["response"]["json_parse_ok"], json!(false));
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));

    // 503 JSON: api_error, no retry.
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![ok_response(
            503,
            &format!(
                r#"{{"code":503,"error":"INTERNAL","message":"down {}"}}"#,
                key
            ),
        )],
    );
    assert!(sleeps.is_empty());
    assert_eq!(seen.len(), 1);
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["error"]["category"], json!("api_error"));
    assert_eq!(report["error"]["http_status"].as_u64(), Some(503));
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));

    // Transport error: transport_error, redacted, no status.
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![Err(format!("curl boom {}", key))],
    );
    assert!(sleeps.is_empty());
    assert_eq!(seen.len(), 1);
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["http"]["attempts"], json!(1));
    assert_eq!(report["http"]["status"], Value::Null);
    assert_eq!(report["error"]["category"], json!("transport_error"));
    assert_eq!(report["error"]["http_status"], Value::Null);
    assert_eq!(report["error"]["message"], json!("curl boom [REDACTED]"));
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));

    // JSON null body: parse_error (mirrors JS TypeError).
    let (report, sleeps, seen) = run_scripted(
        "https://openapi.gmgn.ai",
        key,
        15_000,
        1_767_225_600_000.0,
        vec![ok_response(200, "null")],
    );
    assert!(sleeps.is_empty());
    assert_eq!(seen.len(), 1);
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["error"]["category"], json!("parse_error"));
    assert_eq!(report["error"]["http_status"].as_u64(), Some(200));
    assert_eq!(
        report["error"]["message"],
        json!("Cannot read properties of null (reading 'code')")
    );
}

// ───────────────────────── loopback real curl transport ─────────────────────────

#[test]
fn loopback_curl_transport_success_shape_and_no_secret_leak() {
    let key = "loopback-api-key-do-not-log";
    let server = FakeHttpServer::start(move |_req| ServerResponse::json(200, SAMPLE_JSON));
    let calls = Rc::new(RefCell::new(Vec::<TransportCall>::new()));
    let sleeps = Rc::new(RefCell::new(Vec::new()));
    let transport = RecordingGmgnTransport::wrap(CurlGmgnTransport::new(), calls.clone());
    let mut client = make_client(
        &server.addr,
        key,
        8_000,
        Box::new(transport),
        1_767_225_600_000.0,
        sleeps.clone(),
    );
    let report = run_wallet_stats_smoke(&mut client, &calls, "bsc", FIXTURE_ADDR, "30d");
    assert_eq!(report["ok"], json!(true));
    assert_eq!(report["http"]["attempts"], json!(1));
    assert_eq!(report["http"]["status"].as_u64(), Some(200));
    assert_eq!(report["response"]["data_summary"]["buy"].as_f64(), Some(7.0));
    assert_eq!(report["request"]["query_key_order_matches"], json!(true));
    assert_eq!(report["request"]["has_apikey_header"], json!(true));
    assert_eq!(report["request"]["apikey_in_url"], json!(false));
    assert_eq!(report["request"]["timeout_ms"], json!(8_000));
    assert_eq!(report["base_host"], json!("127.0.0.1"));
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));

    let reqs = server.requests();
    assert_eq!(reqs.len(), 1);
    let req = &reqs[0];
    assert_eq!(req.method, "GET");
    assert_eq!(req.path, WALLET_STATS_PATH);
    let qkeys: Vec<&str> = req.query.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(qkeys, EXPECTED_QUERY_KEYS.to_vec());
    assert_eq!(req.query_get("chain"), Some("bsc"));
    assert_eq!(req.query_get("wallet_address"), Some(FIXTURE_ADDR));
    assert_eq!(req.query_get("period"), Some("30d"));
    assert_eq!(req.query_get("timestamp"), Some("1767225600"));
    assert_eq!(req.query_get("client_id"), Some(FIXTURE_UUID));
    assert_eq!(req.header("x-apikey"), Some(key));
    assert_eq!(req.body, None);
    assert!(!req.path.contains(key));
    assert!(req
        .query
        .iter()
        .all(|(k, v)| !k.contains(key) && !v.contains(key)));
}

#[test]
fn loopback_curl_transport_auth_error_redacts_echoed_key() {
    let key = "loopback-secret-key-do-not-echo";
    let server_key = key.to_string();
    let server = FakeHttpServer::start(move |_req| {
        ServerResponse::json(
            401,
            format!(
                r#"{{"code":401,"error":"UNAUTHORIZED","message":"invalid api key {}"}}"#,
                server_key
            ),
        )
    });
    let calls = Rc::new(RefCell::new(Vec::<TransportCall>::new()));
    let sleeps = Rc::new(RefCell::new(Vec::new()));
    let transport = RecordingGmgnTransport::wrap(CurlGmgnTransport::new(), calls.clone());
    let mut client = make_client(
        &server.addr,
        key,
        8_000,
        Box::new(transport),
        1_767_225_600_000.0,
        sleeps,
    );
    let report = run_wallet_stats_smoke(&mut client, &calls, "bsc", FIXTURE_ADDR, "30d");
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["http"]["attempts"], json!(1));
    assert_eq!(report["http"]["status"].as_u64(), Some(401));
    assert_eq!(report["error"]["category"], json!("auth_error"));
    assert_eq!(report["error"]["http_status"].as_u64(), Some(401));
    assert_eq!(report["error"]["api_error"], json!("UNAUTHORIZED"));
    let msg = report["error"]["message"].as_str().unwrap_or("");
    assert!(msg.contains("[REDACTED]"));
    assert!(!msg.contains(key));
    assert!(!serde_json::to_string(&report).expect("serialize").contains(key));
}

// ───────────────────────── CLI wrapper: help / missing key / loopback ─────────────────────────

#[test]
fn cli_help_missing_key_and_argument_errors_make_zero_http() {
    let server = FakeHttpServer::start(|_req| ServerResponse::json(200, SAMPLE_JSON));
    let valid_args = vec!["--wallet".to_string(), FIXTURE_ADDR.to_string()];

    let parsed = parse_smoke_args(&valid_args).expect("defaults parse");
    assert_eq!(parsed.chain, "bsc");
    assert_eq!(parsed.period, DEFAULT_PERIOD);
    assert_eq!(parsed.timeout_ms, DEFAULT_TIMEOUT_MS);
    assert!(!parsed.json);
    assert!(!parsed.help);
    let parsed7 = parse_smoke_args(&[
        "--wallet".to_string(),
        FIXTURE_ADDR.to_string(),
        "--period".to_string(),
        "7d".to_string(),
        "--timeout-ms".to_string(),
        "8000".to_string(),
        "--json".to_string(),
    ])
    .expect("7d parse");
    assert_eq!(parsed7.period, "7d");
    assert_eq!(parsed7.timeout_ms, 8_000);
    assert!(parsed7.json);

    let help = run_smoke_cli_with(
        &["--help".to_string()],
        None,
        server.addr.clone(),
        CurlGmgnTransport::new,
    );
    assert_eq!(help.exit_code, 0);
    assert!(help.stdout.contains("用法: gmgn_readonly_smoke"));
    assert!(help.stdout.contains("--wallet"));
    assert!(help.stdout.contains("--period"));
    assert!(help.stdout.contains("--timeout-ms"));
    assert!(help.stderr.is_empty());

    for key_opt in [None, Some(String::new())] {
        let out = run_smoke_cli_with(
            &valid_args,
            key_opt,
            server.addr.clone(),
            CurlGmgnTransport::new,
        );
        assert_eq!(out.exit_code, 1);
        assert!(out.stdout.is_empty());
        assert_eq!(out.stderr, "Error: GMGN_API_KEY 缺失（config/.env）\n");
    }

    let bad_cases: Vec<Vec<String>> = vec![
        vec!["--bogus".to_string()],
        vec![],
        vec!["--wallet".to_string(), "0x123".to_string()],
        vec![
            "--wallet".to_string(),
            FIXTURE_ADDR.to_string(),
            "--period".to_string(),
            "90d".to_string(),
        ],
        vec![
            "--wallet".to_string(),
            FIXTURE_ADDR.to_string(),
            "--chain".to_string(),
            "sol".to_string(),
        ],
        vec![
            "--wallet".to_string(),
            FIXTURE_ADDR.to_string(),
            "--timeout-ms".to_string(),
            "0".to_string(),
        ],
        vec![
            "--wallet".to_string(),
            FIXTURE_ADDR.to_string(),
            "--timeout-ms".to_string(),
            "900001".to_string(),
        ],
        vec!["--wallet".to_string()],
    ];
    for bad in bad_cases {
        let called = Rc::new(Cell::new(false));
        let called_flag = called.clone();
        let out = run_smoke_cli_with(
            &bad,
            Some("should-not-matter".to_string()),
            server.addr.clone(),
            move || {
                called_flag.set(true);
                CurlGmgnTransport::new()
            },
        );
        assert_eq!(out.exit_code, 2, "case {:?}", bad);
        assert!(out.stderr.starts_with("Error: "), "case {:?}", bad);
        assert!(out.stdout.is_empty());
        assert!(!called.get(), "transport must not be built for {:?}", bad);
    }
    assert!(
        server.requests().is_empty(),
        "help / missing key / bad args must make zero HTTP requests"
    );
}

#[test]
fn cli_loopback_json_and_human_outputs_succeed() {
    let key = "loopback-api-key-do-not-log";
    let server = FakeHttpServer::start(|_req| ServerResponse::json(200, SAMPLE_JSON));
    let args = vec![
        "--wallet".to_string(),
        FIXTURE_ADDR.to_string(),
        "--period".to_string(),
        "30d".to_string(),
        "--timeout-ms".to_string(),
        "8000".to_string(),
        "--json".to_string(),
    ];
    let out = run_smoke_cli_with(
        &args,
        Some(key.to_string()),
        server.addr.clone(),
        CurlGmgnTransport::new,
    );
    assert_eq!(out.exit_code, 0, "stderr={}", out.stderr);
    assert!(out.stderr.is_empty());
    assert!(!out.stdout.contains(key));
    let v: Value = serde_json::from_str(&out.stdout).expect("json stdout");
    assert_eq!(v["ok"], json!(true));
    assert_eq!(v["timeout_ms"], json!(8_000));
    assert_eq!(v["request"]["query_key_order_matches"], json!(true));
    assert_eq!(v["request"]["client_id_uuid_v4_shape"], json!(true));
    assert_eq!(v["request"]["timestamp_is_integer_seconds"], json!(true));
    assert_eq!(v["request"]["has_apikey_header"], json!(true));
    assert_eq!(v["request"]["apikey_in_url"], json!(false));
    assert_eq!(v["response"]["data_summary"]["buy"].as_f64(), Some(7.0));
    assert_eq!(server.requests().len(), 1);

    let human_args = vec!["--wallet".to_string(), FIXTURE_ADDR.to_string()];
    let out_h = run_smoke_cli_with(
        &human_args,
        Some(key.to_string()),
        server.addr.clone(),
        CurlGmgnTransport::new,
    );
    assert_eq!(out_h.exit_code, 0);
    assert!(out_h.stdout.contains("ok: true"));
    assert!(out_h.stdout.contains("wallet_masked: 0x111111…1111"));
    assert!(out_h.stdout.contains("query_key_order_matches"));
    assert!(!out_h.stdout.contains(key));
    assert_eq!(server.requests().len(), 2);
}
