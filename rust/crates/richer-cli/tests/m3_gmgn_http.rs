//! M3 GMGN external HTTP transport loopback E2E + security tests.
//!
//! Zero real external network/DB/keys: the production `CurlGmgnTransport`
//! (safe `curl -K` 0600 config, Normal-Auth `X-APIKEY` header) talks to
//! loopback fake GMGN / PostgREST servers. Covers:
//! - request shape (`GET /v1/user/wallet_stats`, query/header, key never in
//!   URL/argv/output), response mapping, error mapping (401/403/429/5xx,
//!   non-JSON/empty/bad JSON/null/array), secret redaction;
//! - JS-parity rate-limit retry (`x-ratelimit-reset`, ≤5s, max 1 retry, same
//!   URL/auth; `Retry-After` ignored like JS; 5xx no retry);
//! - timeout fixed diagnostic; malformed URL / header control char fail-loud;
//! - fake-curl checks: argv has no URL/key/`-L`, config 0600/create_new/Drop,
//!   raw stderr (with secret/URL) never echoed; redirect fail-closed (no
//!   second host request, no key leak);
//! - tool E2E over loopback: `build-gmgn-wallet-profiles --commit` stage 3
//!   exact fixture (`gp_commit_basic_inc`) stdout/sleeps/apiCalls/upserts
//!   parity; `gmgn-token-forensics --fetch-miss` fixture tables + per-wallet
//!   failure/missing-key semantics;
//! - CLI binary loopback E2E (DB + GMGN servers) and missing-key fail-loud;
//! - source lock: production CLI entrypoints wire `CurlGmgnTransport`, not
//!   `UnavailableGmgnTransport`.

mod support;

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_cli::gmgn_client::{
    build_gmgn_curl_args, gmgn_base_url_for, gmgn_curl_config_file, gmgn_http_request,
    redact_secret_text, CurlGmgnTransport, FixedUuid, GmgnClient, GmgnError, GmgnHttpRequest,
    GmgnHttpResponse, GmgnHttpTransport, Sleeper, UuidSource, APIKEY_HEADER, DEFAULT_BASE_URL,
    MISSING_API_KEY_MESSAGE, WALLET_STATS_PATH,
};
use richer_cli::gmgn_token_forensics::{
    run_gmgn_token_forensics, GmgnForensicsEnv, GmgnForensicsGateway,
};
use richer_cli::gmgn_wallet_profiles::{
    run_build_gmgn_wallet_profiles_with_args, GmgnProfilesEnv, GmgnProfilesGateway,
    ProfilesTicksQuery,
};
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::{json, Value};
use support::{assert_service_auth, FakePostgrest as FakeHttpServer, ServerResponse, TEST_SERVICE_KEY};

static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn tmp_dir(tag: &str) -> PathBuf {
    let seq = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let p = std::env::temp_dir().join(format!(
        "richer-m3-gmgn-{}-{}-{}",
        tag,
        std::process::id(),
        seq
    ));
    fs::create_dir_all(&p).expect("create temp dir");
    p
}

struct RecordingSleeper {
    sleeps: Rc<RefCell<Vec<f64>>>,
}

impl Sleeper for RecordingSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        self.sleeps.borrow_mut().push(ms);
    }
}

fn rec_sleeper() -> (RecordingSleeper, Rc<RefCell<Vec<f64>>>) {
    let sleeps = Rc::new(RefCell::new(Vec::new()));
    (
        RecordingSleeper {
            sleeps: sleeps.clone(),
        },
        sleeps,
    )
}

struct SeqUuid {
    n: Rc<RefCell<u32>>,
}

impl SeqUuid {
    fn new() -> Self {
        Self {
            n: Rc::new(RefCell::new(0)),
        }
    }
}

impl UuidSource for SeqUuid {
    fn new_uuid(&mut self) -> String {
        let mut n = self.n.borrow_mut();
        *n += 1;
        format!("11111111-2222-4333-8444-{:012}", *n)
    }
}

fn gmgn_client(
    base: &str,
    key: &str,
    timeout_ms: u64,
    now_ms: f64,
    uuid: Box<dyn UuidSource>,
) -> (GmgnClient, Rc<RefCell<Vec<f64>>>) {
    let (sleeper, sleeps) = rec_sleeper();
    let client = GmgnClient::new(
        base,
        key,
        timeout_ms,
        Box::new(CurlGmgnTransport::new()),
        Rc::new(FixedClock::from_i64(now_ms as i64)),
        Box::new(sleeper),
        uuid,
    );
    (client, sleeps)
}

fn fixture_tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => a.iter().cloned().collect(),
        _ => Vec::new(),
    }
}

fn project(row: &JsVal, cols: &[&str]) -> JsVal {
    JsVal::object_pairs(cols.iter().map(|c| {
        let mut v = prop(row, c);
        if matches!(v, JsVal::Undefined) {
            v = JsVal::Null;
        }
        ((*c).to_string(), v)
    }))
}

fn cmp_f64(a: f64, b: f64) -> std::cmp::Ordering {
    if a < b {
        std::cmp::Ordering::Less
    } else if a > b {
        std::cmp::Ordering::Greater
    } else {
        std::cmp::Ordering::Equal
    }
}

// ───────────────────────── request shape + response mapping ─────────────────────────

#[test]
fn gmgn_http_loopback_request_shape_and_response_mapping() {
    let secret = "loopback-api-key-do-not-log";
    let server = FakeHttpServer::start(move |req| {
        if req.method != "GET" || req.path != WALLET_STATS_PATH {
            return ServerResponse::json(400, r#"{"message":"bad method/path"}"#);
        }
        if req.header("x-apikey") != Some("loopback-api-key-do-not-log") {
            return ServerResponse::json(401, r#"{"code":401,"error":"UNAUTHORIZED"}"#);
        }
        if req.query_get("chain") != Some("bsc")
            || req.query_get("wallet_address") != Some("0xAbC")
            || req.query_get("period") != Some("30d")
            || req.query_get("timestamp") != Some("1767225600")
            || req.query_get("client_id") != Some("11111111-2222-4333-8444-000000000001")
        {
            return ServerResponse::json(400, r#"{"message":"tampered query"}"#);
        }
        if req.query.iter().any(|(k, v)| {
            k.contains("loopback-api-key-do-not-log") || v.contains("loopback-api-key-do-not-log")
        }) {
            return ServerResponse::json(400, r#"{"message":"key leaked into query"}"#);
        }
        if req.body.is_some() {
            return ServerResponse::json(400, r#"{"message":"GET must not send body"}"#);
        }
        ServerResponse::json(
            200,
            r#"{"code":0,"data":{"buy":7,"sell":3,"realized_profit":-12.5,"last_timestamp":1760000000,"native_balance_bnb":0.25,"common":{"tags":["gmgn","kol"],"created_at":1700000000,"fund_from_address":"0xABCDEF"},"pnl_stat":{"token_num":4,"winrate":0.5}}}"#,
        )
    });
    let (mut client, sleeps) = gmgn_client(
        &server.addr,
        secret,
        8000,
        1_767_225_600_123.0,
        Box::new(FixedUuid::new("11111111-2222-4333-8444-000000000001")),
    );
    let data = client.get_wallet_stats("bsc", "0xAbC", "30d").unwrap();
    assert_eq!(prop(&data, "buy").js_to_number(), 7.0);
    assert_eq!(prop(&prop(&data, "common"), "tags").is_nullish(), false);
    assert_eq!(
        prop(&prop(&data, "pnl_stat"), "winrate").js_to_number(),
        0.5
    );
    let reqs = server.requests();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].path, WALLET_STATS_PATH);
    assert_eq!(reqs[0].query_get("chain"), Some("bsc"));
    assert_eq!(reqs[0].query_get("wallet_address"), Some("0xAbC"));
    assert_eq!(reqs[0].query_get("period"), Some("30d"));
    assert_eq!(reqs[0].query_get("timestamp"), Some("1767225600"));
    assert_eq!(
        reqs[0].query_get("client_id"),
        Some("11111111-2222-4333-8444-000000000001")
    );
    assert_eq!(reqs[0].header("x-apikey"), Some(secret));
    assert_eq!(reqs[0].body, None);
    assert!(sleeps.borrow().is_empty());
    assert!(!reqs[0].path.contains(secret));
    assert_eq!(gmgn_base_url_for(None), DEFAULT_BASE_URL);
    assert_eq!(gmgn_base_url_for(Some("   ")), DEFAULT_BASE_URL);
    assert_eq!(
        gmgn_base_url_for(Some(" http://127.0.0.1:9 ")),
        "http://127.0.0.1:9"
    );
    assert_eq!(
        build_gmgn_curl_args(8000, "/tmp/cfg"),
        vec![
            "-sS",
            "--noproxy",
            "*",
            "-m",
            "8",
            "-K",
            "/tmp/cfg",
            "-i",
            "-X",
            "GET"
        ]
    );
    assert_eq!(build_gmgn_curl_args(0, "/tmp/cfg")[4], "72");
    assert_eq!(build_gmgn_curl_args(1, "/tmp/cfg")[4], "1");
    assert_eq!(build_gmgn_curl_args(1001, "/tmp/cfg")[4], "2");
    assert!(!build_gmgn_curl_args(8000, "/tmp/cfg")
        .iter()
        .any(|a| a == "-L"));
}

// ───────────────────────── error mapping + secret redaction ─────────────────────────

#[test]
fn gmgn_http_loopback_error_mapping_and_secret_redaction() {
    let secret = "loopback-secret-key-do-not-echo";
    let srv_secret = secret.to_string();
    let server = FakeHttpServer::start(move |req| match req.query_get("wallet_address").unwrap_or("") {
        "0x401" => ServerResponse::json(
            401,
            format!(
                r#"{{"code":401,"error":"UNAUTHORIZED","message":"invalid api key {}"}}"#,
                srv_secret
            ),
        )
        .with_header("x-ratelimit-reset", "1767225603"),
        "0x403" => ServerResponse::json(403, format!("<html>forbidden {}</html>", srv_secret)),
        "0x429" => ServerResponse::json(
            429,
            format!(
                r#"{{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow {}"}}"#,
                srv_secret
            ),
        ),
        "0x503" => ServerResponse::json(
            503,
            format!(
                r#"{{"code":503,"error":"INTERNAL","message":"down {}"}}"#,
                srv_secret
            ),
        ),
        "0xempty" => ServerResponse::json(200, ""),
        "0xbadjson" => ServerResponse::json(200, format!("not-json {}", srv_secret)),
        "0xnull" => ServerResponse::json(200, "null"),
        "0xarr" => ServerResponse::json(200, "[]"),
        _ => ServerResponse::json(400, r#"{"message":"unknown wallet"}"#),
    });
    let call = |wallet: &str| -> (Result<JsVal, GmgnError>, Vec<f64>) {
        let (mut client, sleeps) = gmgn_client(
            &server.addr,
            secret,
            8000,
            1_767_225_600_000.0,
            Box::new(FixedUuid::new("u-1")),
        );
        let res = client.get_wallet_stats("bsc", wallet, "30d");
        let sleeps_v = sleeps.borrow().clone();
        (res, sleeps_v)
    };

    // 401 JSON: error mapped; reset header parsed but non-rate-limit → no retry;
    // server-echoed secret is redacted.
    let (res, sleeps) = call("0x401");
    let err = res.unwrap_err();
    match &err {
        GmgnError::Api(e) => {
            assert_eq!(e.status, Some(401.0));
            assert_eq!(e.method, "GET");
            assert_eq!(e.path, WALLET_STATS_PATH);
            assert_eq!(e.api_error_str(), Some("UNAUTHORIZED"));
            assert_eq!(e.reset_at_unix, Some(1767225603.0));
        }
        other => panic!("want Api, got {other:?}"),
    }
    assert_eq!(
        err.message(),
        "GET /v1/user/wallet_stats failed: HTTP 401 code=401 error=UNAUTHORIZED message=invalid api key [REDACTED]"
    );
    assert!(!err.message().contains(secret));
    assert!(!err.is_rate_limit());
    assert!(sleeps.is_empty());

    // 403 non-JSON: fixed diagnostic, response body (with secret) never echoed.
    let (res, sleeps) = call("0x403");
    let err = res.unwrap_err();
    assert_eq!(
        err.message(),
        "GET /v1/user/wallet_stats failed: HTTP 403 (non-JSON response)"
    );
    assert!(!err.message().contains(secret));
    assert!(sleeps.is_empty());

    // 429 rate-limit without reset header → no retry; secret redacted.
    let (res, sleeps) = call("0x429");
    let err = res.unwrap_err();
    assert_eq!(
        err.message(),
        "GET /v1/user/wallet_stats failed: HTTP 429 code=429 error=RATE_LIMIT_EXCEEDED message=slow [REDACTED]"
    );
    assert!(err.is_rate_limit());
    assert_eq!(err.api_error(), Some("RATE_LIMIT_EXCEEDED"));
    assert!(sleeps.is_empty());

    // 503 JSON error → no retry (JS auto-retry only for RATE_LIMIT_*), redacted.
    let (res, sleeps) = call("0x503");
    let err = res.unwrap_err();
    assert_eq!(
        err.message(),
        "GET /v1/user/wallet_stats failed: HTTP 503 code=503 error=INTERNAL message=down [REDACTED]"
    );
    assert!(sleeps.is_empty());

    // Empty / malformed JSON → non-JSON diagnostic (body never echoed).
    for wallet in ["0xempty", "0xbadjson"] {
        let (res, _) = call(wallet);
        let err = res.unwrap_err();
        assert_eq!(
            err.message(),
            "GET /v1/user/wallet_stats failed: HTTP 200 (non-JSON response)"
        );
        assert!(!err.message().contains(secret));
    }

    // JSON null → TypeError; array → code undefined Api error HTTP 200.
    let (res, _) = call("0xnull");
    assert_eq!(
        res.unwrap_err(),
        GmgnError::TypeError("Cannot read properties of null (reading 'code')".into())
    );
    let (res, _) = call("0xarr");
    assert_eq!(
        res.unwrap_err().message(),
        "GET /v1/user/wallet_stats failed: HTTP 200"
    );
    assert_eq!(server.requests().len(), 8);

    // Missing/empty key fails loud before HTTP (no request, no config).
    let (mut client, _) = gmgn_client(
        &server.addr,
        "",
        8000,
        1_767_225_600_000.0,
        Box::new(FixedUuid::new("u-2")),
    );
    let err = client.get_wallet_stats("bsc", "0x401", "30d").unwrap_err();
    assert_eq!(err, GmgnError::Transport(MISSING_API_KEY_MESSAGE.into()));
    assert!(!err.message().contains(secret));
    let req_no_key = GmgnHttpRequest {
        method: "GET".to_string(),
        path: WALLET_STATS_PATH.to_string(),
        url: format!("{}{}?chain=bsc", server.addr, WALLET_STATS_PATH),
        headers: Vec::new(),
        timeout_ms: 1000,
    };
    assert_eq!(
        gmgn_http_request(&req_no_key).unwrap_err(),
        MISSING_API_KEY_MESSAGE
    );
    let req_empty_key = GmgnHttpRequest {
        headers: vec![(APIKEY_HEADER.to_string(), String::new())],
        ..req_no_key.clone()
    };
    assert_eq!(
        gmgn_http_request(&req_empty_key).unwrap_err(),
        MISSING_API_KEY_MESSAGE
    );
    let req_post = GmgnHttpRequest {
        method: "POST".to_string(),
        headers: vec![(APIKEY_HEADER.to_string(), secret.to_string())],
        ..req_no_key.clone()
    };
    assert_eq!(
        gmgn_http_request(&req_post).unwrap_err(),
        "gmgn_client: 仅支持 Normal-Auth GET 请求"
    );
    // Control char in header/URL rejected by shared config quote without echo.
    let req_ctrl = GmgnHttpRequest {
        headers: vec![(APIKEY_HEADER.to_string(), format!("{}\r\nX-Injected: 1", secret))],
        ..req_no_key.clone()
    };
    let mut transport = CurlGmgnTransport::new();
    let err = transport.request(&req_ctrl).unwrap_err();
    assert!(err.contains("control character"), "err={err}");
    assert!(!err.contains(secret) && !err.contains("Injected"));
    assert_eq!(server.requests().len(), 8, "no HTTP for rejected requests");

    // Malformed URL / unreachable host: fixed diagnostics, no URL/secret echo.
    for url in [
        format!("http://127.0.0.1:1/v1/SECRET{}?key=SECRET{}", secret, secret),
        format!("http://[::1/v1/SECRET{}", secret),
    ] {
        let bad_req = GmgnHttpRequest {
            method: "GET".to_string(),
            path: WALLET_STATS_PATH.to_string(),
            url,
            headers: vec![(APIKEY_HEADER.to_string(), secret.to_string())],
            timeout_ms: 500,
        };
        let err = transport.request(&bad_req).unwrap_err();
        assert!(err.contains("curl"), "err={err}");
        assert!(!err.contains(secret), "secret leaked: {err}");
        assert!(!err.contains("http://"), "URL leaked: {err}");
        assert!(!err.contains("SECRET"), "url path leaked: {err}");
    }

    // Redaction helper: long secrets replaced anywhere; short test keys only as
    // standalone tokens (preserves JS message parity `bad key` with key `k`).
    assert_eq!(
        redact_secret_text("x secret-token-123 y", "secret-token-123"),
        "x [REDACTED] y"
    );
    assert_eq!(redact_secret_text("message=bad key", "k"), "message=bad key");
    assert_eq!(redact_secret_text("key k, next", "k"), "key [REDACTED], next");
}

// ───────────────────────── 429 / retry / backoff semantics ─────────────────────────

#[test]
fn gmgn_http_loopback_rate_limit_retry_semantics() {
    let counts: Arc<Mutex<Vec<(String, usize)>>> = Arc::new(Mutex::new(Vec::new()));
    let counts_srv = counts.clone();
    let server = FakeHttpServer::start(move |req| {
        let wallet = req.query_get("wallet_address").unwrap_or("").to_string();
        let n = {
            let mut guard = counts_srv.lock().unwrap();
            if let Some(e) = guard.iter_mut().find(|(w, _)| *w == wallet) {
                e.1 += 1;
                e.1
            } else {
                guard.push((wallet.clone(), 1));
                1
            }
        };
        let rl = |api_error: &str, reset: &str| {
            ServerResponse::json(
                429,
                format!(
                    r#"{{"code":429,"error":"{}","message":"slow"}}"#,
                    api_error
                ),
            )
            .with_header("x-ratelimit-reset", reset)
        };
        match wallet.as_str() {
            "0xretry" => {
                if n == 1 {
                    rl("RATE_LIMIT_EXCEEDED", "1767225603") // 3000 + 1000 = 4000ms
                } else {
                    ServerResponse::json(200, r#"{"code":0,"data":{"buy":8}}"#)
                }
            }
            "0xbanned" => {
                if n == 1 {
                    rl("RATE_LIMIT_BANNED", "1767225604") // 4000 + 1000 = 5000ms boundary
                } else {
                    ServerResponse::json(200, r#"{"code":0,"data":{"buy":9}}"#)
                }
            }
            "0xnoretry" => rl("RATE_LIMIT_EXCEEDED", "1767225605"), // 5000 + 1000 = 6000 > 5000
            "0xretryafter" => ServerResponse::json(
                429,
                r#"{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow"}"#,
            )
            .with_header("retry-after", "1"),
            "0xtwice" => {
                if n == 1 {
                    rl("RATE_LIMIT_EXCEEDED", "1767225603")
                } else {
                    rl("RATE_LIMIT_BANNED", "1767225603")
                }
            }
            "0x500rl" => {
                if n == 1 {
                    ServerResponse::json(
                        500,
                        r#"{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow"}"#,
                    )
                    .with_header("x-ratelimit-reset", "1767225602") // 2000 + 1000 = 3000ms
                } else {
                    ServerResponse::json(200, r#"{"code":0,"data":{"buy":10}}"#)
                }
            }
            "0x500plain" => ServerResponse::json(
                500,
                r#"{"code":500,"error":"INTERNAL","message":"boom"}"#,
            ),
            _ => ServerResponse::json(400, r#"{"message":"unknown"}"#),
        }
    });
    let call = |wallet: &str| -> (Result<JsVal, GmgnError>, Vec<f64>, Vec<(String, String)>) {
        let (mut client, sleeps) = gmgn_client(
            &server.addr,
            "test-key",
            8000,
            1_767_225_600_000.0,
            Box::new(FixedUuid::new("u-fixed")),
        );
        let res = client.get_wallet_stats("bsc", wallet, "30d");
        let sleeps_v = sleeps.borrow().clone();
        let reqs = server
            .requests()
            .into_iter()
            .filter(|r| r.query_get("wallet_address") == Some(wallet))
            .map(|r| (r.query_get("chain").unwrap_or("").to_string(), r.query_get("client_id").unwrap_or("").to_string()))
            .collect();
        (res, sleeps_v, reqs)
    };

    let (res, sleeps, reqs) = call("0xretry");
    assert_eq!(prop(&res.unwrap(), "buy").js_to_number(), 8.0);
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0], reqs[1], "retry reuses same URL/auth query");
    assert_eq!(sleeps, vec![4000.0]);

    let (res, sleeps, reqs) = call("0xbanned");
    assert_eq!(prop(&res.unwrap(), "buy").js_to_number(), 9.0);
    assert_eq!(reqs.len(), 2);
    assert_eq!(sleeps, vec![5000.0]);

    let (res, sleeps, reqs) = call("0xnoretry");
    let err = res.unwrap_err();
    assert!(err.is_rate_limit());
    assert!(err.message().contains("Rate limit resets in ~5s."));
    assert_eq!(reqs.len(), 1);
    assert!(sleeps.is_empty());

    let (res, sleeps, reqs) = call("0xretryafter");
    let err = res.unwrap_err();
    assert!(err.is_rate_limit());
    assert_eq!(reqs.len(), 1, "JS base-api ignores Retry-After");
    assert!(sleeps.is_empty());

    let (res, sleeps, reqs) = call("0xtwice");
    let err = match res.unwrap_err() {
        GmgnError::Api(e) => e,
        other => panic!("want Api, got {other:?}"),
    };
    assert_eq!(err.api_error_str(), Some("RATE_LIMIT_BANNED"));
    assert_eq!(reqs.len(), 2, "maxAttempts=2 (one retry)");
    assert_eq!(sleeps, vec![4000.0]);

    let (res, sleeps, reqs) = call("0x500rl");
    assert_eq!(prop(&res.unwrap(), "buy").js_to_number(), 10.0);
    assert_eq!(reqs.len(), 2);
    assert_eq!(sleeps, vec![3000.0]);

    let (res, sleeps, reqs) = call("0x500plain");
    let err = res.unwrap_err();
    assert!(!err.is_rate_limit());
    assert!(err.message().contains("HTTP 500"));
    assert_eq!(reqs.len(), 1);
    assert!(sleeps.is_empty());
}

// ───────────────────────── timeout + redirect hardening ─────────────────────────

#[test]
fn gmgn_http_loopback_timeout_maps_fixed_diagnostic() {
    let secret = "timeout-secret-key";
    let server = FakeHttpServer::start(move |_req| {
        std::thread::sleep(Duration::from_millis(1500));
        ServerResponse::json(200, r#"{"code":0,"data":{}}"#)
    });
    let (mut client, sleeps) = gmgn_client(
        &server.addr,
        secret,
        200,
        1_767_225_600_000.0,
        Box::new(FixedUuid::new("u-timeout")),
    );
    let t0 = Instant::now();
    let err = client.get_wallet_stats("bsc", "0xabc", "30d").unwrap_err();
    assert!(t0.elapsed() < Duration::from_secs(5), "timeout took too long");
    assert_eq!(err.name(), "Error");
    assert!(
        err.message().contains("请求超时") && err.message().contains("0.2"),
        "err={}",
        err.message()
    );
    assert!(!err.message().contains(secret));
    assert!(!err.message().contains(&server.addr));
    assert!(sleeps.borrow().is_empty());
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn gmgn_http_loopback_redirect_not_followed_and_no_key_leak() {
    let target = FakeHttpServer::start(|_req| ServerResponse::json(200, r#"{"code":0,"data":{}}"#));
    let target_addr = target.addr.clone();
    let redirect = FakeHttpServer::start(move |_req| {
        ServerResponse::json(302, "").with_header(
            "Location",
            &format!("{}/redirected", target_addr),
        )
    });
    let secret = "redirect-secret-do-not-leak";
    let (mut client, _) = gmgn_client(
        &redirect.addr,
        secret,
        8000,
        1_767_225_600_000.0,
        Box::new(FixedUuid::new("u-redirect")),
    );
    let err = client.get_wallet_stats("bsc", "0xabc", "30d").unwrap_err();
    assert!(
        err.message().contains("缺少最终 HTTP 响应块"),
        "unexpected redirect error: {}",
        err.message()
    );
    assert!(!err.message().contains(secret));
    assert!(!err.message().contains(&target.addr));
    assert_eq!(redirect.requests().len(), 1);
    assert!(
        target.requests().is_empty(),
        "curl must not follow redirects with X-APIKEY"
    );
}

// ───────────────────────── safe curl config / argv / stderr (fake curl) ─────────────────────────

#[cfg(unix)]
fn write_fake_curl(dir: &Path, stdout_bytes: &[u8], stderr_text: &str, exit_code: i32) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let script = dir.join("fake-curl.sh");
    let script_text = format!(
        r#"#!/bin/sh
dir="{dir}"
printf '===CALL===\n' >> "$dir/argv.txt"
for a in "$@"; do
  printf '%s\n' "$a" >> "$dir/argv.txt"
done
prev=""
cfg=""
for a in "$@"; do
  if [ "$prev" = "-K" ]; then cfg="$a"; fi
  prev="$a"
done
if [ -n "$cfg" ]; then
  printf '===CFG===\n' >> "$dir/argv.txt"
  cat "$cfg" >> "$dir/argv.txt"
  printf '%s\n' "$cfg" >> "$dir/config_paths.txt"
fi
cat "$dir/stdout.bin"
cat "$dir/stderr.txt" >&2
exit "$(cat "$dir/exit_code.txt")"
"#,
        dir = dir.to_string_lossy()
    );
    fs::write(&script, script_text).expect("write fake curl");
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).expect("chmod fake curl");
    fs::write(dir.join("stdout.bin"), stdout_bytes).expect("write stdout");
    fs::write(dir.join("stderr.txt"), stderr_text).expect("write stderr");
    fs::write(dir.join("exit_code.txt"), format!("{}\n", exit_code)).expect("write exit");
    script
}

#[cfg(unix)]
fn fake_request(secret: &str, wallet: &str) -> GmgnHttpRequest {
    GmgnHttpRequest {
        method: "GET".to_string(),
        path: WALLET_STATS_PATH.to_string(),
        url: format!(
            "http://127.0.0.1:9/v1/user/wallet_stats?chain=bsc&wallet_address={}&period=30d",
            wallet
        ),
        headers: vec![(APIKEY_HEADER.to_string(), secret.to_string())],
        timeout_ms: 15000,
    }
}

#[cfg(unix)]
#[test]
fn gmgn_curl_transport_config_argv_and_drop_security() {
    use std::os::unix::fs::PermissionsExt;

    // 0600 + create_new + Drop on the exact GMGN config mapping.
    let req = fake_request("cfg-secret-do-not-log", "0xabc");
    let cfg1 = gmgn_curl_config_file(&req).expect("config 1");
    let cfg2 = gmgn_curl_config_file(&req).expect("config 2");
    assert_ne!(cfg1.path, cfg2.path, "create_new must produce distinct files");
    for cfg in [&cfg1, &cfg2] {
        let mode = fs::metadata(&cfg.path)
            .expect("stat config")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "curl config must be 0600");
        let text = fs::read_to_string(&cfg.path).expect("read config");
        assert!(text.contains(r#"url = "http://127.0.0.1:9/v1/user/wallet_stats?chain=bsc&wallet_address=0xabc&period=30d""#));
        assert!(text.contains(r#"header = "X-APIKEY: cfg-secret-do-not-log""#));
    }
    let path1 = cfg1.path.clone();
    let path2 = cfg2.path.clone();
    drop(cfg1);
    assert!(!path1.exists(), "config 1 not removed on Drop");
    drop(cfg2);
    assert!(!path2.exists(), "config 2 not removed on Drop");

    // Success path through fake curl: argv/config contents + config Drop.
    let dir = tmp_dir("fake-curl-ok");
    let secret = "argv-secret-do-not-log";
    let script = write_fake_curl(
        &dir,
        b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nx-ratelimit-reset: 99\r\n\r\n{\"code\":0,\"data\":{\"buy\":3}}",
        "",
        0,
    );
    let mut transport = CurlGmgnTransport::with_curl_bin(script.to_string_lossy());
    let resp: GmgnHttpResponse = transport.request(&fake_request(secret, "0xabc")).unwrap();
    assert_eq!(resp.status, 200);
    assert!(resp.body.contains(r#""buy":3"#));
    assert!(resp
        .headers
        .iter()
        .any(|(k, v)| k == "x-ratelimit-reset" && v == "99"));
    let argv_log = fs::read_to_string(dir.join("argv.txt")).expect("argv log");
    let argv_part = argv_log.split("===CFG===").next().unwrap_or("");
    for expected in ["-sS", "--noproxy", "*", "-m", "15", "-K", "-i", "-X", "GET"] {
        assert!(
            argv_part.lines().any(|l| l == expected),
            "missing argv {expected}: {argv_part}"
        );
    }
    assert!(
        argv_part
            .lines()
            .any(|l| l.ends_with("richer-curl-") || l.contains("richer-curl-")),
        "config path missing from argv: {argv_part}"
    );
    for bad in ["-L", "-H", "--header", "--data", "http://", secret, "0xabc"] {
        assert!(
            !argv_part.lines().any(|l| l == bad || l.contains(bad)),
            "argv leaked {bad}: {argv_part}"
        );
    }
    let cfg_part = argv_log.split("===CFG===").nth(1).unwrap_or("");
    assert!(cfg_part.contains(secret), "config snapshot should carry header");
    let cfg_paths: Vec<String> = fs::read_to_string(dir.join("config_paths.txt"))
        .expect("config paths")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(cfg_paths.len(), 1);
    assert!(
        !PathBuf::from(&cfg_paths[0]).exists(),
        "transport must drop config after success"
    );

    // Second call: create_new distinct config path, dropped after call.
    let mut transport2 = CurlGmgnTransport::with_curl_bin(script.to_string_lossy());
    let _ = transport2.request(&fake_request(secret, "0xabc")).unwrap();
    let cfg_paths2: Vec<String> = fs::read_to_string(dir.join("config_paths.txt"))
        .expect("config paths 2")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(cfg_paths2.len(), 2);
    assert_ne!(cfg_paths2[0], cfg_paths2[1], "create_new distinct paths");
    for p in &cfg_paths2 {
        assert!(!PathBuf::from(p).exists(), "config not dropped: {p}");
    }

    // Failure path: raw stderr (with secret/URL) is never echoed; fixed text;
    // config still dropped.
    let dir_err = tmp_dir("fake-curl-err");
    let script_err = write_fake_curl(
        &dir_err,
        b"",
        &format!(
            "curl: (3) URL rejected: http://127.0.0.1:9/v1/{}?key={}\n",
            secret, secret
        ),
        3,
    );
    let mut transport_err = CurlGmgnTransport::with_curl_bin(script_err.to_string_lossy());
    let err = transport_err
        .request(&fake_request(secret, "0xabc"))
        .unwrap_err();
    assert_eq!(err, "curl URL 格式非法（请求未发出, exit 3）");
    assert!(!err.contains(secret));
    assert!(!err.contains("http"));
    let err_cfg_paths: Vec<String> = fs::read_to_string(dir_err.join("config_paths.txt"))
        .expect("err config paths")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(err_cfg_paths.len(), 1);
    assert!(
        !PathBuf::from(&err_cfg_paths[0]).exists(),
        "transport must drop config on failure"
    );

    // Missing key: transport fails before spawning curl/config.
    let dir_miss = tmp_dir("fake-curl-missing");
    let script_miss = write_fake_curl(&dir_miss, b"", "", 0);
    let mut transport_miss = CurlGmgnTransport::with_curl_bin(script_miss.to_string_lossy());
    let mut req_miss = fake_request(secret, "0xabc");
    req_miss.headers = vec![(APIKEY_HEADER.to_string(), String::new())];
    let err = transport_miss.request(&req_miss).unwrap_err();
    assert_eq!(err, MISSING_API_KEY_MESSAGE);
    assert!(!dir_miss.join("argv.txt").exists(), "curl must not be spawned");
    assert!(!dir_miss.join("config_paths.txt").exists());
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&dir_err);
    let _ = fs::remove_dir_all(&dir_miss);
}

// ───────────────────────── build-gmgn-wallet-profiles stage 3 fixture parity ─────────────────────────

struct FixtureProfilesGw {
    ticks: Vec<JsVal>,
    profiles: Vec<JsVal>,
    upserts: Rc<RefCell<Vec<JsVal>>>,
}

impl GmgnProfilesGateway for FixtureProfilesGw {
    fn probe_table(&mut self) -> Result<Vec<JsVal>, String> {
        let mut rows = self.profiles.clone();
        rows.truncate(1);
        Ok(rows.iter().map(|r| project(r, &["buy_count"])).collect())
    }

    fn ticks_page(&mut self, q: &ProfilesTicksQuery) -> Result<Vec<JsVal>, String> {
        let mut rows: Vec<JsVal> = self
            .ticks
            .iter()
            .filter(|r| {
                let tt = prop(r, "trade_type");
                let tt_ok = matches!(&tt, JsVal::String(s) if s == "buy" || s == "sell");
                let bnb = prop(r, "bnb_amount").js_to_number();
                let id = prop(r, "id").js_to_number();
                let lower_ok = if q.since_id > 0.0 {
                    id >= q.since_id
                } else {
                    prop(r, "block_time").js_to_string().as_str() > q.since_iso.as_str()
                };
                let after_ok = match q.after_id {
                    Some(a) => id > a,
                    None => true,
                };
                tt_ok && bnb >= q.min_bnb && lower_ok && after_ok
            })
            .cloned()
            .collect();
        rows.sort_by(|a, b| {
            cmp_f64(
                prop(a, "id").js_to_number(),
                prop(b, "id").js_to_number(),
            )
        });
        rows.truncate(q.page_size);
        Ok(rows
            .iter()
            .map(|r| {
                project(
                    r,
                    &[
                        "id",
                        "token_address",
                        "sender_address",
                        "trader_address",
                        "bnb_amount",
                    ],
                )
            })
            .collect())
    }

    fn existing_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        let rows: Vec<JsVal> = self
            .profiles
            .iter()
            .filter(|r| batch.iter().any(|b| *b == prop(r, "address").js_to_string()))
            .cloned()
            .collect();
        Ok(rows
            .iter()
            .map(|r| project(r, &["address", "fetched_at", "fetch_count"]))
            .collect())
    }

    fn upsert_profiles(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.upserts.borrow_mut().extend(batch.iter().cloned());
        Ok(())
    }
}

#[test]
fn build_gmgn_wallet_profiles_stage3_fixture_loopback_parity() {
    let text = fs::read_to_string(fixture_tools_dir().join("gmgn_wallet_profiles.json"))
        .expect("read fixture");
    let doc: Value = serde_json::from_str(&text).expect("fixture json");
    let case = doc["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"] == "gp_commit_basic_inc")
        .expect("gp_commit_basic_inc case");
    let args: Vec<String> = case["args"]
        .as_array()
        .expect("args")
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    let clock_ms = case["clock"].as_f64().expect("clock");
    let tables = decode_fixture(&case["tables"]).expect("decode tables");
    let api_responses = case
        .get("apiResponses")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let responses_srv = api_responses.clone();
    let server = FakeHttpServer::start(move |req| {
        if req.method != "GET"
            || req.path != WALLET_STATS_PATH
            || req.header("x-apikey") != Some("test-key")
            || req.query_get("chain") != Some("bsc")
            || req.query_get("period") != Some("30d")
            || req.query_get("timestamp") != Some("1767225600")
            || req.query_get("client_id").map(|s| s.is_empty()).unwrap_or(true)
        {
            return ServerResponse::json(400, r#"{"message":"tampered stage3 request"}"#);
        }
        let wallet = req.query_get("wallet_address").unwrap_or("");
        let data = match responses_srv.get(wallet) {
            Some(entry) if entry.get("type").and_then(|t| t.as_str()) == Some("data") => {
                entry.get("data").cloned().unwrap_or(Value::Null)
            }
            _ => json!({}),
        };
        ServerResponse::json(200, json!({"code": 0, "data": data}).to_string())
    });

    let (api_sleeper, api_sleeps) = rec_sleeper();
    let api_clock: Rc<dyn Clock> = Rc::new(FixedClock::from_i64(clock_ms as i64));
    let api = GmgnClient::new(
        &server.addr,
        "test-key",
        8000,
        Box::new(CurlGmgnTransport::new()),
        api_clock,
        Box::new(api_sleeper),
        Box::new(SeqUuid::new()),
    );
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FixtureProfilesGw {
        ticks: as_array(&prop(&tables, "wss_price_ticks")),
        profiles: as_array(&prop(&tables, "gmgn_wallet_profiles")),
        upserts: upserts.clone(),
    };
    let (env_sleeper, env_sleeps) = rec_sleeper();
    let mut env = GmgnProfilesEnv {
        clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
        sleeper: Box::new(env_sleeper),
        gateway: Box::new(gw),
        api: Box::new(api),
        gmgn_api_key: Some("test-key".to_string()),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let code = run_build_gmgn_wallet_profiles_with_args(&args, &mut env);
    let expected = &case["expect"];
    assert_eq!(code, expected["exitCode"].as_i64().unwrap_or(-1) as i32);
    assert_eq!(env.stdout, expected["stdout"].as_str().unwrap_or(""));
    assert_eq!(env.stderr, expected["stderr"].as_str().unwrap_or(""));
    let exp_sleeps: Vec<f64> = expected["sleeps"]
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .filter_map(|v| v.as_f64())
        .collect();
    assert_eq!(*env_sleeps.borrow(), exp_sleeps);
    assert!(api_sleeps.borrow().is_empty());
    let got_calls: Value = env
        .api_calls
        .iter()
        .map(|c| json!({"chain": c.chain, "wallet": c.wallet, "period": c.period}))
        .collect::<Vec<_>>()
        .into();
    assert_eq!(got_calls, expected["apiCalls"]);
    let exp_upserts = decode_fixture(&expected["upserts"]).expect("decode expected upserts");
    let got_upserts = JsVal::array(upserts.borrow().clone());
    let diffs = compare_json(
        &jval(&exp_upserts),
        &jval(&got_upserts),
        &CompareOptions {
            max_diffs: 5,
            ..CompareOptions::default()
        },
    );
    assert!(diffs.is_empty(), "upsert diffs: {:?}", diffs);

    let reqs = server.requests();
    let api_calls = env.api_calls.len();
    assert_eq!(api_calls, 55);
    assert_eq!(reqs.len(), api_calls, "one loopback HTTP request per wallet");
    for (r, call) in reqs.iter().zip(env.api_calls.iter()) {
        assert_eq!(r.method, "GET");
        assert_eq!(r.path, WALLET_STATS_PATH);
        assert_eq!(r.query_get("chain"), Some("bsc"));
        assert_eq!(r.query_get("wallet_address"), Some(call.wallet.as_str()));
        assert_eq!(r.query_get("period"), Some("30d"));
        assert_eq!(r.header("x-apikey"), Some("test-key"));
        assert!(!r
            .query
            .iter()
            .any(|(k, v)| k.contains("test-key") || v.contains("test-key")));
    }
    assert!(!env.stdout.contains("test-key"));
    assert!(!env.stderr.contains("test-key"));
}

#[test]
fn build_gmgn_wallet_profiles_dry_run_makes_zero_gmgn_requests() {
    let text = fs::read_to_string(fixture_tools_dir().join("gmgn_wallet_profiles.json"))
        .expect("read fixture");
    let doc: Value = serde_json::from_str(&text).expect("fixture json");
    let case = doc["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"] == "gp_commit_basic_inc")
        .expect("gp_commit_basic_inc case");
    let clock_ms = case["clock"].as_f64().expect("clock");
    let tables = decode_fixture(&case["tables"]).expect("decode tables");
    let server = FakeHttpServer::start(|_req| {
        ServerResponse::json(500, r#"{"code":500,"error":"SHOULD_NOT_CALL"}"#)
    });
    let (api_sleeper, _) = rec_sleeper();
    let api = GmgnClient::new(
        &server.addr,
        "test-key",
        8000,
        Box::new(CurlGmgnTransport::new()),
        Rc::new(FixedClock::from_i64(clock_ms as i64)),
        Box::new(api_sleeper),
        Box::new(SeqUuid::new()),
    );
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FixtureProfilesGw {
        ticks: as_array(&prop(&tables, "wss_price_ticks")),
        profiles: as_array(&prop(&tables, "gmgn_wallet_profiles")),
        upserts: upserts.clone(),
    };
    let (env_sleeper, env_sleeps) = rec_sleeper();
    let mut env = GmgnProfilesEnv {
        clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
        sleeper: Box::new(env_sleeper),
        gateway: Box::new(gw),
        api: Box::new(api),
        gmgn_api_key: Some("test-key".to_string()),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let args: Vec<String> = vec![
        "--days".into(),
        "14".into(),
        "--limit".into(),
        "1".into(),
    ];
    let code = run_build_gmgn_wallet_profiles_with_args(&args, &mut env);
    assert_eq!(code, 0, "stdout={} stderr={}", env.stdout, env.stderr);
    assert!(env.stdout.contains("[dry-run] 到此为止——加 --commit 逐钱包拉 GMGN 并落表"));
    assert!(env.api_calls.is_empty());
    assert!(upserts.borrow().is_empty());
    assert!(server.requests().is_empty(), "dry-run must make zero GMGN HTTP requests");
    assert_eq!(*env_sleeps.borrow(), vec![200.0]);
}

#[test]
fn build_gmgn_wallet_profiles_stage3_rate_limit_pause_max_ban_exit2() {
    let wallet = "0x1111111111111111111111111111111111111111";
    let server = FakeHttpServer::start(move |req| {
        if req.query_get("wallet_address") != Some(wallet)
            || req.path != WALLET_STATS_PATH
            || req.header("x-apikey") != Some("test-key")
        {
            return ServerResponse::json(400, r#"{"message":"tampered"}"#);
        }
        ServerResponse::json(
            429,
            r#"{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow"}"#,
        )
        .with_header("x-ratelimit-reset", "1767225700") // far future → no auto-retry
    });
    let clock_ms = 1_767_225_600_000.0;
    let (api_sleeper, api_sleeps) = rec_sleeper();
    let api = GmgnClient::new(
        &server.addr,
        "test-key",
        8000,
        Box::new(CurlGmgnTransport::new()),
        Rc::new(FixedClock::from_i64(clock_ms as i64)),
        Box::new(api_sleeper),
        Box::new(SeqUuid::new()),
    );
    let ticks = vec![JsVal::object_pairs([
        ("id", JsVal::Number(1.0)),
        ("token_address", JsVal::str("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")),
        ("sender_address", JsVal::str(wallet)),
        ("trader_address", JsVal::Null),
        ("bnb_amount", JsVal::Number(0.5)),
        ("trade_type", JsVal::str("buy")),
        ("block_time", JsVal::str("2025-12-31T23:00:00.000Z")),
    ])];
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FixtureProfilesGw {
        ticks,
        profiles: Vec::new(),
        upserts: upserts.clone(),
    };
    let (env_sleeper, env_sleeps) = rec_sleeper();
    let mut env = GmgnProfilesEnv {
        clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
        sleeper: Box::new(env_sleeper),
        gateway: Box::new(gw),
        api: Box::new(api),
        gmgn_api_key: Some("test-key".to_string()),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let args: Vec<String> = vec![
        "--commit".into(),
        "--interval-ms".into(),
        "50".into(),
        "--max-ban".into(),
        "2".into(),
    ];
    let t0 = Instant::now();
    let code = run_build_gmgn_wallet_profiles_with_args(&args, &mut env);
    assert!(
        t0.elapsed() < Duration::from_secs(10),
        "30s pause must be injected via sleeper, not real sleep"
    );
    assert_eq!(code, 2, "stdout={} stderr={}", env.stdout, env.stderr);
    assert!(env.stdout.contains(
        "[429] 0x1111111111111111111111111111111111111111 RATE_LIMIT_EXCEEDED（第 1/2 轮）→ 暂停 30s"
    ));
    assert!(env
        .stdout
        .contains("[stop] 连续 2 轮限流，停机。已落 0 行（fail=0）"));
    assert_eq!(env.api_calls.len(), 2);
    assert_eq!(server.requests().len(), 2);
    assert_eq!(*env_sleeps.borrow(), vec![200.0, 30000.0]);
    assert!(api_sleeps.borrow().is_empty());
    assert!(upserts.borrow().is_empty());
    assert!(!env.stdout.contains("test-key"));
}

// ───────────────────────── gmgn-token-forensics --fetch-miss ─────────────────────────

struct FixtureForensicsGw {
    events: Vec<JsVal>,
    ticks: Vec<JsVal>,
    profiles: Vec<JsVal>,
    upserts: Rc<RefCell<Vec<JsVal>>>,
}

impl GmgnForensicsGateway for FixtureForensicsGw {
    fn events(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let rows: Vec<JsVal> = self
            .events
            .iter()
            .filter(|r| prop(r, "token_address").js_to_string() == token)
            .take(10)
            .cloned()
            .collect();
        Ok(rows
            .iter()
            .map(|r| project(r, &["kind", "block_time", "payload", "platform"]))
            .collect())
    }

    fn ticks_page(&mut self, token: &str, from: usize, to: usize) -> Result<Vec<JsVal>, String> {
        let mut rows: Vec<JsVal> = self
            .ticks
            .iter()
            .filter(|r| prop(r, "token_address").js_to_string() == token)
            .cloned()
            .collect();
        rows.sort_by(|a, b| {
            prop(a, "block_time")
                .js_to_string()
                .cmp(&prop(b, "block_time").js_to_string())
        });
        if from >= rows.len() {
            return Ok(Vec::new());
        }
        let end = (to + 1).min(rows.len());
        Ok(rows[from..end]
            .iter()
            .map(|r| {
                project(
                    r,
                    &[
                        "block_time",
                        "trade_type",
                        "sender_address",
                        "trader_address",
                        "bnb_amount",
                        "price_bnb",
                    ],
                )
            })
            .collect())
    }

    fn profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        let rows: Vec<JsVal> = self
            .profiles
            .iter()
            .filter(|r| batch.iter().any(|b| *b == prop(r, "address").js_to_string()))
            .cloned()
            .collect();
        Ok(rows
            .iter()
            .map(|r| {
                project(
                    r,
                    &[
                        "address",
                        "tags",
                        "created_at_sec",
                        "token_num",
                        "realized_profit",
                        "winrate",
                        "last_active_sec",
                    ],
                )
            })
            .collect())
    }

    fn upsert_profile(&mut self, row: &JsVal) -> Result<(), String> {
        self.upserts.borrow_mut().push(row.clone());
        Ok(())
    }
}

#[test]
fn gmgn_token_forensics_fetch_miss_fixture_loopback_e2e() {
    let text = fs::read_to_string(fixture_tools_dir().join("gmgn_token_forensics.json"))
        .expect("read fixture");
    let doc: Value = serde_json::from_str(&text).expect("fixture json");
    let case = doc["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"] == "gf_fetch_miss_top20")
        .expect("gf_fetch_miss_top20 case");
    let token = "0xabababababababababababababababababababab";
    let clock_ms = case["clock"].as_f64().expect("clock");
    let tables = decode_fixture(&case["tables"]).expect("decode tables");
    let api_responses = case
        .get("apiResponses")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let responses_srv = api_responses.clone();
    let server = FakeHttpServer::start(move |req| {
        if req.method != "GET"
            || req.path != WALLET_STATS_PATH
            || req.header("x-apikey") != Some("test-key")
            || req.query_get("chain") != Some("bsc")
            || req.query_get("period") != Some("30d")
            || req.query_get("timestamp") != Some("1767225600")
            || req.query_get("client_id").map(|s| s.is_empty()).unwrap_or(true)
        {
            return ServerResponse::json(400, r#"{"message":"tampered fetch-miss request"}"#);
        }
        let wallet = req.query_get("wallet_address").unwrap_or("");
        let data = match responses_srv.get(wallet) {
            Some(entry) if entry.get("type").and_then(|t| t.as_str()) == Some("data") => {
                entry.get("data").cloned().unwrap_or(Value::Null)
            }
            _ => json!({}),
        };
        ServerResponse::json(200, json!({"code": 0, "data": data}).to_string())
    });

    let (api_sleeper, api_sleeps) = rec_sleeper();
    let api_clock: Rc<dyn Clock> = Rc::new(FixedClock::from_i64(clock_ms as i64));
    let api = GmgnClient::new(
        &server.addr,
        "test-key",
        15000,
        Box::new(CurlGmgnTransport::new()),
        api_clock,
        Box::new(api_sleeper),
        Box::new(SeqUuid::new()),
    );
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let gw = FixtureForensicsGw {
        events: as_array(&prop(&tables, "wss_events")),
        ticks: as_array(&prop(&tables, "wss_price_ticks")),
        profiles: as_array(&prop(&tables, "gmgn_wallet_profiles")),
        upserts: upserts.clone(),
    };
    let (env_sleeper, env_sleeps) = rec_sleeper();
    let mut env = GmgnForensicsEnv {
        clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
        sleeper: Box::new(env_sleeper),
        gateway: Box::new(gw),
        api: Box::new(api),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let args = vec![
        "--token".to_string(),
        token.to_string(),
        "--fetch-miss".to_string(),
    ];
    let code = run_gmgn_token_forensics(&args, &mut env);
    assert_eq!(code, 0, "stdout={} stderr={}", env.stdout, env.stderr);
    assert!(env.stderr.is_empty());
    assert!(env.stdout.contains(
        "票：Miss(MISS) flap 创建 2025-12-31T23:50:00.000Z"
    ));
    assert!(env
        .stdout
        .contains("== 盘面 == 22 笔 | 买 22/25.30B 卖 0/0.00B"));
    assert!(env.stdout.contains(
        "== 参与者 == 22 钱包 | 库内命中 0（miss 22——离线库未覆盖，补拉中）"
    ));
    assert!(env
        .stdout
        .contains("[fetch-miss] 补拉 20 个（案内成交额 top20）…"));
    assert!(env.stdout.contains("== 参与者画像（全口径 20 命中）=="));
    assert!(
        env.stdout.contains(
            "0x00000000000000000000000000000000000008fc 案内买2.20B/1 卖0.00B/0 net=2.200 首现23:58:20 | 30d票=12 盈亏=-50$ wr=40% [7/t] last:12-29T09:20"
        ),
        "top15 line missing: {}",
        env.stdout
    );
    assert!(!env.stdout.contains("[fail]"), "{}", env.stdout);
    assert!(!env.stdout.contains("test-key"));
    assert!(!env.stderr.contains("test-key"));

    let expected = &case["expect"];
    let got_calls: Value = env
        .api_calls
        .iter()
        .map(|c| json!({"chain": c.chain, "wallet": c.wallet, "period": c.period}))
        .collect::<Vec<_>>()
        .into();
    assert_eq!(got_calls, expected["apiCalls"]);
    let exp_sleeps: Vec<f64> = expected["sleeps"]
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .filter_map(|v| v.as_f64())
        .collect();
    assert_eq!(*env_sleeps.borrow(), exp_sleeps);
    assert!(api_sleeps.borrow().is_empty());
    assert_eq!(upserts.borrow().len(), 20);
    assert_eq!(server.requests().len(), 20);
    for (r, call) in server.requests().iter().zip(env.api_calls.iter()) {
        assert_eq!(r.method, "GET");
        assert_eq!(r.path, WALLET_STATS_PATH);
        assert_eq!(r.query_get("chain"), Some("bsc"));
        assert_eq!(r.query_get("wallet_address"), Some(call.wallet.as_str()));
        assert_eq!(r.query_get("period"), Some("30d"));
        assert_eq!(r.header("x-apikey"), Some("test-key"));
    }
    // Rows for wallets that succeeded in the JS fixture must match exactly;
    // rows that were fixture errors now succeed with empty-data semantics.
    let exp_upserts = as_array(&decode_fixture(&expected["upserts"]).expect("expected upserts"));
    let got_by_addr: Vec<(String, JsVal)> = upserts
        .borrow()
        .iter()
        .map(|r| (prop(r, "address").js_to_string(), r.clone()))
        .collect();
    let mut checked_exp = 0usize;
    for exp in &exp_upserts {
        let addr = prop(exp, "address").js_to_string();
        let got = got_by_addr
            .iter()
            .find(|(a, _)| *a == addr)
            .map(|(_, r)| r)
            .unwrap_or_else(|| panic!("missing upsert row for {addr}"));
        assert_eq!(
            jval(exp),
            jval(got),
            "row mismatch for fixture-success wallet {addr}"
        );
        checked_exp += 1;
    }
    assert!(checked_exp >= 16, "expected fixture-success rows: {checked_exp}");
    for (addr, row) in &got_by_addr {
        assert_eq!(prop(row, "fetch_count"), JsVal::Number(1.0), "{addr}");
        assert_eq!(prop(row, "stats_period").js_to_string(), "30d");
        assert_eq!(
            prop(row, "fetched_at").js_to_string(),
            "2026-01-01T00:00:00.000Z"
        );
        assert!(!addr.is_empty());
    }
}

#[test]
fn gmgn_token_forensics_fetch_miss_failure_and_missing_key_loopback() {
    let text = fs::read_to_string(fixture_tools_dir().join("gmgn_token_forensics.json"))
        .expect("read fixture");
    let doc: Value = serde_json::from_str(&text).expect("fixture json");
    let case = doc["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"] == "gf_fetch_miss_top20")
        .expect("gf_fetch_miss_top20 case");
    let token = "0xabababababababababababababababababababab";
    let clock_ms = case["clock"].as_f64().expect("clock");
    let tables = decode_fixture(&case["tables"]).expect("decode tables");

    // ── 401 JSON with echoed secret: per-wallet [fail], exit 0, no secret ──
    let secret = "forensics-secret-key-do-not-log";
    let srv_secret = secret.to_string();
    let server = FakeHttpServer::start(move |_req| {
        ServerResponse::json(
            401,
            format!(
                r#"{{"code":401,"error":"UNAUTHORIZED","message":"bad {}"}}"#,
                srv_secret
            ),
        )
    });
    let (api_sleeper, _api_sleeps) = rec_sleeper();
    let api = GmgnClient::new(
        &server.addr,
        secret,
        15000,
        Box::new(CurlGmgnTransport::new()),
        Rc::new(FixedClock::from_i64(clock_ms as i64)),
        Box::new(api_sleeper),
        Box::new(FixedUuid::new("u-fail")),
    );
    let upserts = Rc::new(RefCell::new(Vec::new()));
    let (env_sleeper, env_sleeps) = rec_sleeper();
    let mut env = GmgnForensicsEnv {
        clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
        sleeper: Box::new(env_sleeper),
        gateway: Box::new(FixtureForensicsGw {
            events: as_array(&prop(&tables, "wss_events")),
            ticks: as_array(&prop(&tables, "wss_price_ticks")),
            profiles: as_array(&prop(&tables, "gmgn_wallet_profiles")),
            upserts: upserts.clone(),
        }),
        api: Box::new(api),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let args = vec![
        "--token".to_string(),
        token.to_string(),
        "--fetch-miss".to_string(),
    ];
    let code = run_gmgn_token_forensics(&args, &mut env);
    assert_eq!(code, 0);
    assert_eq!(env.api_calls.len(), 20);
    assert_eq!(server.requests().len(), 20);
    assert_eq!(env_sleeps.borrow().len(), 20);
    assert!(env_sleeps.borrow().iter().all(|s| *s == 400.0));
    assert!(upserts.borrow().is_empty());
    assert!(env.stdout.contains("[fail] 0x0000000000 "), "{}", env.stdout);
    assert!(!env.stdout.contains(secret));
    assert!(!env.stderr.contains(secret));
    assert_eq!(env.stdout.matches("[fail]").count(), 20);

    // ── missing key: transport fails loud per wallet, zero HTTP, exit 0 ──
    let reqs_before = server.requests().len();
    let (api_sleeper2, _) = rec_sleeper();
    let api_missing = GmgnClient::new(
        &server.addr,
        "",
        15000,
        Box::new(CurlGmgnTransport::new()),
        Rc::new(FixedClock::from_i64(clock_ms as i64)),
        Box::new(api_sleeper2),
        Box::new(FixedUuid::new("u-missing")),
    );
    let upserts2 = Rc::new(RefCell::new(Vec::new()));
    let (env_sleeper2, env_sleeps2) = rec_sleeper();
    let mut env2 = GmgnForensicsEnv {
        clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
        sleeper: Box::new(env_sleeper2),
        gateway: Box::new(FixtureForensicsGw {
            events: as_array(&prop(&tables, "wss_events")),
            ticks: as_array(&prop(&tables, "wss_price_ticks")),
            profiles: as_array(&prop(&tables, "gmgn_wallet_profiles")),
            upserts: upserts2.clone(),
        }),
        api: Box::new(api_missing),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let code2 = run_gmgn_token_forensics(&args, &mut env2);
    assert_eq!(code2, 0);
    assert_eq!(server.requests().len(), reqs_before, "no HTTP without key");
    assert_eq!(env_sleeps2.borrow().len(), 20);
    assert!(upserts2.borrow().is_empty());
    assert!(env2.stdout.contains(MISSING_API_KEY_MESSAGE), "{}", env2.stdout);
    assert_eq!(env2.stdout.matches("[fail]").count(), 20);
    assert!(!env2.stdout.contains("test-key"));
}

// ───────────────────────── CLI binary loopback E2E ─────────────────────────

fn clean_env_cmd(work: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_richer-cli"));
    cmd.current_dir(work);
    for key in [
        "GMGN_API_KEY",
        "GMGN_API_BASE_URL",
        "GMGN_SOCKS_PROXY",
        "SUPABASE_URL",
        "SUPABASE_SERVICE_KEY",
        "SUPABASE_ANON_KEY",
        "RJ_ROOT",
    ] {
        cmd.env_remove(key);
    }
    cmd
}

#[test]
fn cli_binary_build_gmgn_wallet_profiles_commit_loopback_e2e() {
    let wallet = "0x1111111111111111111111111111111111111111";
    let gmgn_key = "loopback-gmgn-key-do-not-log";
    let db_server = FakeHttpServer::start(move |req| match req.path.as_str() {
        "/rest/v1/gmgn_wallet_profiles" => {
            if req.method == "POST" {
                if req.query_get("on_conflict") != Some("address")
                    || !req
                        .header("prefer")
                        .unwrap_or("")
                        .contains("resolution=merge-duplicates")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered gmgn upsert"}"#);
                }
                return ServerResponse::json(201, "[]");
            }
            if req.query_get("select") == Some("buy_count") && req.query_get("limit") == Some("1")
            {
                return ServerResponse::rows(&[json!({"buy_count": 1})]);
            }
            if req.query_get("select") == Some("address,fetched_at,fetch_count") {
                let addr = req.query_get("address").unwrap_or("");
                if !addr.starts_with("in.(") || !addr.contains(wallet) {
                    return ServerResponse::json(400, r#"{"message":"tampered existing batch"}"#);
                }
                return ServerResponse::rows(&[]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected profiles query"}"#)
        }
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select")
                != Some("id,token_address,sender_address,trader_address,bnb_amount")
                || req.query_get("trade_type") != Some("in.(buy,sell)")
                || req.query_get("bnb_amount") != Some("gte.0.01")
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("1000")
                || !req
                    .query_get("block_time")
                    .unwrap_or("")
                    .starts_with("gt.")
            {
                return ServerResponse::json(400, r#"{"message":"tampered ticks query"}"#);
            }
            ServerResponse::rows(&[json!({
                "id": 1,
                "token_address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "sender_address": wallet,
                "trader_address": null,
                "bnb_amount": 0.5
            })])
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let gmgn_server = FakeHttpServer::start(move |req| {
        if req.method != "GET" || req.path != WALLET_STATS_PATH {
            return ServerResponse::json(400, r#"{"message":"bad gmgn path"}"#);
        }
        if req.header("x-apikey") != Some(gmgn_key) {
            return ServerResponse::json(401, r#"{"code":401,"error":"UNAUTHORIZED"}"#);
        }
        if req.query_get("chain") != Some("bsc")
            || req.query_get("wallet_address") != Some(wallet)
            || req.query_get("period") != Some("30d")
            || req.query_get("timestamp").map(|s| s.is_empty()).unwrap_or(true)
            || req.query_get("client_id").map(|s| s.is_empty()).unwrap_or(true)
        {
            return ServerResponse::json(400, r#"{"message":"tampered gmgn query"}"#);
        }
        ServerResponse::json(
            200,
            r#"{"code":0,"data":{"common":{"tags":["gmgn","kol"],"created_at":1700000000,"fund_from_address":"0xABCDEF0000000000000000000000000000000001"},"pnl_stat":{"token_num":5,"winrate":0.4},"buy":10,"sell":2,"realized_profit":12.5,"last_timestamp":1760000000,"native_balance_bnb":1.5}}"#,
        )
    });
    let work = tmp_dir("cli-gmgn-profiles");
    let out = clean_env_cmd(&work)
        .args([
            "build-gmgn-wallet-profiles",
            "--days",
            "14",
            "--commit",
            "--interval-ms",
            "1",
            "--limit",
            "1",
        ])
        .env("SUPABASE_URL", &db_server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env("GMGN_API_KEY", gmgn_key)
        .env("GMGN_API_BASE_URL", &gmgn_server.addr)
        .env("RJ_ROOT", &work)
        .output()
        .expect("spawn build-gmgn-wallet-profiles");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("[done]"), "{}", stdout);
    assert!(stdout.contains("ok=1"), "{}", stdout);
    assert!(stdout.contains("fail=0"), "{}", stdout);
    assert!(stderr.is_empty(), "{}", stderr);
    assert!(!stdout.contains(gmgn_key) && !stderr.contains(gmgn_key));
    assert_eq!(gmgn_server.requests().len(), 1);
    let gmgn_req = &gmgn_server.requests()[0];
    assert_eq!(gmgn_req.method, "GET");
    assert_eq!(gmgn_req.path, WALLET_STATS_PATH);
    assert_eq!(gmgn_req.header("x-apikey"), Some(gmgn_key));
    assert!(!gmgn_req
        .query
        .iter()
        .any(|(k, v)| k.contains(gmgn_key) || v.contains(gmgn_key)));
    for r in db_server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
    }
    let post = db_server
        .requests()
        .into_iter()
        .find(|r| r.method == "POST" && r.path == "/rest/v1/gmgn_wallet_profiles")
        .expect("profiles upsert POST");
    let body: Value =
        serde_json::from_str(post.body.as_deref().unwrap_or("null")).expect("upsert json");
    let rows = body.as_array().expect("upsert array");
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row["address"], wallet);
    assert_eq!(row["tags"], json!(["gmgn", "kol"]));
    assert_eq!(row["created_at_sec"], 1700000000);
    assert_eq!(
        row["fund_from_address"],
        "0xabcdef0000000000000000000000000000000001"
    );
    assert_eq!(row["stats_period"], "30d");
    assert_eq!(row["buy_count"], 10);
    assert_eq!(row["sell_count"], 2);
    assert_eq!(row["token_num"], 5);
    assert_eq!(row["realized_profit"], 12.5);
    assert_eq!(row["winrate"], 0.4);
    assert_eq!(row["last_active_sec"], 1760000000);
    assert_eq!(row["native_balance_bnb"], 1.5);
    assert_eq!(row["fetch_count"], 1);
    assert!(row["fetched_at"]
        .as_str()
        .map(|s| s.ends_with('Z'))
        .unwrap_or(false));

    // Missing key: top-level fail-loud exit 1, zero GMGN/DB requests.
    let work_missing = tmp_dir("cli-gmgn-profiles-missing");
    let gmgn_before = gmgn_server.requests().len();
    let db_before = db_server.requests().len();
    let out_missing = clean_env_cmd(&work_missing)
        .args(["build-gmgn-wallet-profiles", "--days", "14"])
        .env("SUPABASE_URL", &db_server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env("GMGN_API_BASE_URL", &gmgn_server.addr)
        .env("RJ_ROOT", &work_missing)
        .output()
        .expect("spawn build-gmgn-wallet-profiles missing key");
    let stdout_m = String::from_utf8_lossy(&out_missing.stdout).to_string();
    let stderr_m = String::from_utf8_lossy(&out_missing.stderr).to_string();
    assert_eq!(out_missing.status.code(), Some(1));
    assert!(
        stderr_m.contains("Error: GMGN_API_KEY 缺失（config/.env）"),
        "stderr={}",
        stderr_m
    );
    assert!(!stdout_m.contains(gmgn_key) && !stderr_m.contains(gmgn_key));
    assert_eq!(gmgn_server.requests().len(), gmgn_before);
    assert_eq!(db_server.requests().len(), db_before);
    let _ = fs::remove_dir_all(&work);
    let _ = fs::remove_dir_all(&work_missing);
}

#[test]
fn cli_binary_gmgn_token_forensics_fetch_miss_loopback_e2e() {
    let token = "0xabababababababababababababababababababab";
    let wallet_hit = "0x1111111111111111111111111111111111111111";
    let wallet_miss = "0x2222222222222222222222222222222222222222";
    let gmgn_key = "loopback-forensics-key-do-not-log";
    let db_server = FakeHttpServer::start(move |req| match req.path.as_str() {
        "/rest/v1/wss_events" => {
            if req.query_get("select") != Some("kind,block_time,payload,platform")
                || req.query_get("token_address") != Some(format!("eq.{}", token).as_str())
                || req.query_get("limit") != Some("10")
            {
                return ServerResponse::json(400, r#"{"message":"tampered forensics events"}"#);
            }
            ServerResponse::rows(&[json!({
                "kind": "token_create",
                "block_time": "2025-12-31T23:50:00.000Z",
                "payload": {"name": "Tok", "symbol": "TOK"},
                "platform": "fourmeme"
            })])
        }
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select")
                != Some("block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb")
                || req.query_get("token_address") != Some(format!("eq.{}", token).as_str())
                || req.query_get("order") != Some("block_time.asc")
                || req.query_get("offset") != Some("0")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered forensics ticks"}"#);
            }
            ServerResponse::rows(&[
                json!({
                    "block_time": "2025-12-31T23:58:20.000Z",
                    "trade_type": "buy",
                    "sender_address": wallet_hit,
                    "trader_address": null,
                    "bnb_amount": 1.0,
                    "price_bnb": 0.01
                }),
                json!({
                    "block_time": "2025-12-31T23:58:21.000Z",
                    "trade_type": "sell",
                    "sender_address": wallet_miss,
                    "trader_address": null,
                    "bnb_amount": 0.5,
                    "price_bnb": 0.011
                }),
            ])
        }
        "/rest/v1/gmgn_wallet_profiles" => {
            if req.method == "POST" {
                if req.query_get("on_conflict") != Some("address") {
                    return ServerResponse::json(400, r#"{"message":"tampered forensics upsert"}"#);
                }
                return ServerResponse::json(201, "[]");
            }
            if req.query_get("select")
                == Some("address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec")
            {
                let expected_in = format!("in.({},{})", wallet_hit, wallet_miss);
                if req.query_get("address") != Some(expected_in.as_str()) {
                    return ServerResponse::json(400, r#"{"message":"tampered profiles batch"}"#);
                }
                return ServerResponse::rows(&[json!({
                    "address": wallet_hit,
                    "tags": ["smart"],
                    "created_at_sec": 1700000000,
                    "token_num": 3,
                    "realized_profit": 0.4,
                    "winrate": 0.66,
                    "last_active_sec": 1767225600
                })]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected profiles query"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let gmgn_server = FakeHttpServer::start(move |req| {
        if req.method != "GET" || req.path != WALLET_STATS_PATH {
            return ServerResponse::json(400, r#"{"message":"bad gmgn path"}"#);
        }
        if req.header("x-apikey") != Some(gmgn_key) {
            return ServerResponse::json(401, r#"{"code":401,"error":"UNAUTHORIZED"}"#);
        }
        if req.query_get("chain") != Some("bsc")
            || req.query_get("wallet_address") != Some(wallet_miss)
            || req.query_get("period") != Some("30d")
            || req.query_get("timestamp").map(|s| s.is_empty()).unwrap_or(true)
            || req.query_get("client_id").map(|s| s.is_empty()).unwrap_or(true)
        {
            return ServerResponse::json(400, r#"{"message":"tampered gmgn query"}"#);
        }
        ServerResponse::json(
            200,
            r#"{"code":0,"data":{"common":{"tags":["gmgn"],"created_at":1700000100,"fund_from_address":"0xAbCd"},"pnl_stat":{"token_num":2,"winrate":0.5},"buy":4,"sell":1,"realized_profit":-3.5,"last_timestamp":1760000000,"native_balance_bnb":0.75}}"#,
        )
    });
    let work = tmp_dir("cli-gmgn-forensics");

    // Without --fetch-miss: DB only, zero GMGN HTTP.
    let out_no_fetch = clean_env_cmd(&work)
        .args(["gmgn-token-forensics", "--token", token])
        .env("SUPABASE_URL", &db_server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env("GMGN_API_KEY", gmgn_key)
        .env("GMGN_API_BASE_URL", &gmgn_server.addr)
        .env("RJ_ROOT", &work)
        .output()
        .expect("spawn forensics no fetch");
    let stdout_nf = String::from_utf8_lossy(&out_no_fetch.stdout).to_string();
    let stderr_nf = String::from_utf8_lossy(&out_no_fetch.stderr).to_string();
    assert_eq!(out_no_fetch.status.code(), Some(0), "stdout={} stderr={}", stdout_nf, stderr_nf);
    assert!(stdout_nf.contains("票：Tok(TOK) fourmeme 创建 2025-12-31T23:50:00.000Z"));
    assert!(stdout_nf.contains(
        "== 参与者 == 2 钱包 | 库内命中 1（miss 1——离线库未覆盖，可 --fetch-miss 补）"
    ));
    assert!(gmgn_server.requests().is_empty());

    // With --fetch-miss: one wallet fetched over loopback HTTP + upsert.
    let out_fetch = clean_env_cmd(&work)
        .args(["gmgn-token-forensics", "--token", token, "--fetch-miss"])
        .env("SUPABASE_URL", &db_server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env("GMGN_API_KEY", gmgn_key)
        .env("GMGN_API_BASE_URL", &gmgn_server.addr)
        .env("RJ_ROOT", &work)
        .output()
        .expect("spawn forensics fetch-miss");
    let stdout_f = String::from_utf8_lossy(&out_fetch.stdout).to_string();
    let stderr_f = String::from_utf8_lossy(&out_fetch.stderr).to_string();
    assert_eq!(out_fetch.status.code(), Some(0), "stdout={} stderr={}", stdout_f, stderr_f);
    assert!(stdout_f.contains("补拉中"));
    assert!(stdout_f.contains("[fetch-miss] 补拉 1 个（案内成交额 top20）…"));
    assert!(!stdout_f.contains("[fail]"), "{}", stdout_f);
    assert!(!stdout_f.contains(gmgn_key) && !stderr_f.contains(gmgn_key));
    assert_eq!(gmgn_server.requests().len(), 1);
    let gmgn_req = &gmgn_server.requests()[0];
    assert_eq!(gmgn_req.method, "GET");
    assert_eq!(gmgn_req.path, WALLET_STATS_PATH);
    assert_eq!(gmgn_req.query_get("chain"), Some("bsc"));
    assert_eq!(gmgn_req.query_get("wallet_address"), Some(wallet_miss));
    assert_eq!(gmgn_req.query_get("period"), Some("30d"));
    assert_eq!(gmgn_req.header("x-apikey"), Some(gmgn_key));
    for r in db_server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
    }
    let post = db_server
        .requests()
        .into_iter()
        .filter(|r| r.method == "POST" && r.path == "/rest/v1/gmgn_wallet_profiles")
        .last()
        .expect("forensics upsert POST");
    let body: Value =
        serde_json::from_str(post.body.as_deref().unwrap_or("null")).expect("upsert json");
    let rows = body.as_array().expect("upsert array");
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row["address"], wallet_miss);
    assert_eq!(row["tags"], json!(["gmgn"]));
    assert_eq!(row["created_at_sec"], 1700000100);
    assert_eq!(row["fund_from_address"], "0xAbCd"); // not lowercased (JS parity)
    assert_eq!(row["stats_period"], "30d");
    assert_eq!(row["buy_count"], 4);
    assert_eq!(row["sell_count"], 1);
    assert_eq!(row["token_num"], 2);
    assert_eq!(row["realized_profit"], -3.5);
    assert_eq!(row["winrate"], 0.5);
    assert_eq!(row["last_active_sec"], 1760000000);
    assert_eq!(row["native_balance_bnb"], 0.75);
    assert_eq!(row["fetch_count"], 1);
    assert!(row["fetched_at"].as_str().map(|s| s.ends_with('Z')).unwrap_or(false));

    // Missing key + --fetch-miss: per-wallet [fail], zero GMGN HTTP, exit 0.
    let gmgn_before = gmgn_server.requests().len();
    let out_missing = clean_env_cmd(&work)
        .args(["gmgn-token-forensics", "--token", token, "--fetch-miss"])
        .env("SUPABASE_URL", &db_server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env("GMGN_API_BASE_URL", &gmgn_server.addr)
        .env("RJ_ROOT", &work)
        .output()
        .expect("spawn forensics missing key");
    let stdout_m = String::from_utf8_lossy(&out_missing.stdout).to_string();
    let stderr_m = String::from_utf8_lossy(&out_missing.stderr).to_string();
    assert_eq!(out_missing.status.code(), Some(0), "stdout={} stderr={}", stdout_m, stderr_m);
    assert!(
        stdout_m.contains("[fail] 0x2222222222 GMGN_API_KEY 缺失（config/.env）"),
        "{}",
        stdout_m
    );
    assert_eq!(gmgn_server.requests().len(), gmgn_before, "no HTTP without key");
    assert!(!stdout_m.contains(TEST_SERVICE_KEY));
    let _ = fs::remove_dir_all(&work);
}

// ───────────────────────── production wiring source lock ─────────────────────────

#[test]
fn production_cli_wires_curl_transport_not_unavailable() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    for rel in [
        "src/gmgn_wallet_profiles.rs",
        "src/gmgn_token_forensics.rs",
    ] {
        let src = fs::read_to_string(root.join(rel)).expect("read production module");
        assert!(
            !src.contains("UnavailableGmgnTransport"),
            "{rel} must not reference UnavailableGmgnTransport"
        );
        assert!(
            src.contains("CurlGmgnTransport::new()"),
            "{rel} must construct CurlGmgnTransport in production CLI"
        );
    }
    let client_src = fs::read_to_string(root.join("src/gmgn_client.rs")).expect("read gmgn_client");
    assert!(client_src.contains("pub struct CurlGmgnTransport"));
    assert!(client_src.contains("pub struct UnavailableGmgnTransport"));
    assert!(client_src.contains("write_curl_config_file"));
    assert!(client_src.contains("curl_failure_message"));
}
