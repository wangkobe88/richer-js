//! W7 real loopback smoke tests through `richer_web::server::Server`
//! (127.0.0.1 ephemeral port, FakeDb + fake HttpFetch injection, zero
//! external network): W7 pages, 6 API routes, auth middleware, cache and
//! negative paths.

mod support;

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{FsError, FsKind, RealFs, WebFs, WebRoots};
use richer_web::logger::MemoryLogger;
use richer_web::server::Server;
use richer_web::time_fmt::WebClock;
use richer_web::w7::api_status::HttpFetch;
use support::{FakeHttpReply, FakeHttpSpec, FixtureHttp};

const FIXED_MS: i64 = 1_798_156_800_000;
const NOW_ISO: &str = "2026-12-25T00:00:00.000Z";

/// RealFs overlay for `src/utils/twitter-validation/new-apis.js` so tests
/// never read the host repository's real key while still serving real
/// templates/static assets.
struct OverlayFs {
    key_content: Option<String>,
}

impl WebFs for OverlayFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>, FsError> {
        if path.to_string_lossy().ends_with("src/utils/twitter-validation/new-apis.js") {
            return match &self.key_content {
                Some(s) => Ok(s.clone().into_bytes()),
                None => Err(FsError::NotFound),
            };
        }
        RealFs.read(path)
    }
    fn kind(&self, path: &Path) -> FsKind {
        if path.to_string_lossy().ends_with("src/utils/twitter-validation/new-apis.js") {
            return if self.key_content.is_some() {
                FsKind::File
            } else {
                FsKind::NotFound
            };
        }
        RealFs.kind(path)
    }
    fn modified_ms(&self, path: &Path) -> Option<f64> {
        RealFs.modified_ms(path)
    }
    fn read_dir(&self, path: &Path) -> Result<Vec<String>, FsError> {
        RealFs.read_dir(path)
    }
}

struct TestServer {
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl TestServer {
    fn start(
        state: Value,
        errors: Value,
        env_pairs: &[(&str, &str)],
        http: Option<Arc<dyn HttpFetch>>,
        fs: Arc<dyn WebFs>,
    ) -> Self {
        let mut pairs: Vec<(String, Option<String>)> = vec![
            ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
            ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
        ];
        for (k, v) in env_pairs {
            pairs.push(((*k).to_string(), Some((*v).to_string())));
        }
        let env = WebEnv::from_pairs(pairs);
        let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
        let db = Arc::new(FakeDb::from_fixture(Some(&state), Some(&errors)).expect("fake"));
        let logger = Arc::new(MemoryLogger::new());
        let mut st = WebAppState::new(
            clock,
            env,
            db,
            fs,
            logger,
            WebRoots::default_repo_root(),
        );
        if let Some(h) = http {
            st = st.with_http_client(h);
        }
        let app = Arc::new(WebApp::new(st));
        let server = Server::bind("127.0.0.1", 0, app).expect("bind");
        let addr = server.local_addr();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = stop.clone();
        let handle = thread::spawn(move || {
            let _ = server.serve_until(stop_clone);
        });
        Self {
            addr,
            stop,
            handle: Some(handle),
        }
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

struct RawResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl RawResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("json body")
    }
}

fn http_request(
    addr: std::net::SocketAddr,
    method: &str,
    target: &str,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> RawResponse {
    let mut stream = TcpStream::connect(addr).expect("connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .expect("timeout");
    let mut head = format!("{method} {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n");
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    if let Some(b) = body {
        head.push_str(&format!("Content-Length: {}\r\n", b.len()));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).expect("write head");
    if let Some(b) = body {
        stream.write_all(b.as_bytes()).expect("write body");
    }
    let mut all = Vec::new();
    stream.read_to_end(&mut all).expect("read");
    let sep = all.windows(4).position(|w| w == b"\r\n\r\n").expect("sep");
    let head_text = String::from_utf8_lossy(&all[..sep]).to_string();
    let mut lines = head_text.lines();
    let status: u16 = lines
        .next()
        .unwrap_or("")
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let mut hdrs = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            hdrs.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    RawResponse {
        status,
        headers: hdrs,
        body: all[sep + 4..].to_vec(),
    }
}

fn w7_state() -> Value {
    json!({
        "experiments": [{
            "id": "exp-w7-1",
            "experiment_name": "W7 Hourly",
            "trading_mode": "virtual",
            "status": "completed",
            "started_at": "2026-11-18T01:00:00Z",
            "stopped_at": "2026-11-18T02:00:00Z",
            "created_at": "2026-11-18T00:30:00Z",
            "config": {"platform": "fourmeme"},
            "blockchain": "fourmeme",
        }],
        "experiment_tokens": [],
        "wss_events": [],
        "experiment_events": [{
            "id": "ev1", "experiment_id": "exp-w7-1", "action": "buy",
            "chain": "legacy", "created_at": "2026-12-24T23:00:00.000Z",
            "summary": "S", "details": {"k": 1},
        }],
        "model_iteration_metrics": [
            {"id": "m1", "iteration_no": 1, "status": "ok"},
            {"id": "mnull", "iteration_no": null, "status": "ok"},
        ],
    })
}

#[test]
fn loopback_w7_pages_routes_and_negatives() {
    let server = TestServer::start(
        w7_state(),
        json!({}),
        &[],
        None,
        Arc::new(OverlayFs { key_content: None }),
    );
    let addr = server.addr;

    // 4 W7 pages + static JS assets.
    for (path, needle) in [
        ("/experiment/exp-w7-1/hourly-stats", "html"),
        ("/monitor", "html"),
        ("/model-metrics", "html"),
        ("/api-status", "html"),
    ] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 200, "{path}");
        assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
        assert!(!r.body.is_empty());
        assert!(String::from_utf8_lossy(&r.body).to_lowercase().contains(needle));
    }
    for asset in [
        "/static/js/experiment_hourly_stats.js",
        "/static/js/model_metrics.js",
        "/static/js/monitor.js",
    ] {
        let r = http_request(addr, "GET", asset, &[], None);
        assert_eq!(r.status, 200, "{asset}");
        assert!(!r.body.is_empty());
    }

    // events + chain correction + purges.
    let r = http_request(addr, "GET", "/api/events", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], true);
    assert_eq!(j["data"][0]["chain"], "fourmeme");
    assert_eq!(j["data"][0]["summary"], "S");
    assert_eq!(j["data"][0]["details"], json!({"k": 1}));
    assert_eq!(j["pagination"], json!({"total": 1, "limit": 50, "offset": 0}));
    let r = http_request(
        addr,
        "DELETE",
        "/api/events/purge",
        &[("Content-Type", "application/json")],
        Some("{\"keepHours\":24}"),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["cutoff"], "2026-12-24T00:00:00.000Z");
    let r = http_request(
        addr,
        "DELETE",
        "/api/events/purge",
        &[("Content-Type", "application/json")],
        Some("{\"purgeAll\":true}"),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"success": true, "deleted": 0}));
    let r = http_request(
        addr,
        "DELETE",
        "/api/events/purge",
        &[("Content-Type", "application/json")],
        Some("{\"keepHours\":0}"),
    );
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], "请提供有效的保留小时数");

    // model-metrics list/detail.
    let r = http_request(addr, "GET", "/api/model-metrics", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][0]["id"], "m1");
    assert_eq!(r.json()["data"][1]["id"], "mnull");
    assert_eq!(r.json()["pagination"], json!({"total": 2, "limit": 50, "offset": 0}));
    let r = http_request(addr, "GET", "/api/model-metrics/m1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["status"], "ok");
    let r = http_request(addr, "GET", "/api/model-metrics/nope", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(
        r.json()["error"],
        "JSON object requested, multiple (or no) rows returned"
    );

    // hourly-stats cache + refresh + 404.
    let r = http_request(addr, "GET", "/api/experiment/exp-w7-1/hourly-stats", &[], None);
    assert_eq!(r.status, 200);
    let first = r.json();
    assert_eq!(first["success"], true);
    assert_eq!(first["fresh"], true);
    assert_eq!(first["cachedAt"], NOW_ISO);
    assert_eq!(first["hours"].as_array().unwrap().len(), 1);
    let r = http_request(addr, "GET", "/api/experiment/exp-w7-1/hourly-stats", &[], None);
    assert_eq!(r.json()["fresh"], false);
    let r = http_request(
        addr,
        "GET",
        "/api/experiment/exp-w7-1/hourly-stats?refresh=true",
        &[],
        None,
    );
    assert_eq!(r.json()["fresh"], true);
    let r = http_request(addr, "GET", "/api/experiment/exp-w7-missing/hourly-stats", &[], None);
    assert_eq!(r.status, 404);
    assert!(r.json()["error"].as_str().unwrap().contains("实验不存在或查询失败"));

    // api-status default env (no key file, no keys): 4 providers, no network.
    let r = http_request(addr, "GET", "/api/api-status?refresh=1", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], true);
    assert_eq!(j["fresh"], true);
    assert_eq!(j["cachedAt"], Value::Null);
    let ps = j["providers"].as_array().unwrap();
    assert_eq!(ps.len(), 4);
    let ids: Vec<&str> = ps.iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["apidance", "ave", "gmgn", "ankr"]);
    assert_eq!(ps[0]["status"], "error");
    assert_eq!(ps[1]["status"], "unconfigured");
    assert_eq!(ps[2]["configured"], false);
    assert_eq!(ps[3]["configured"], false);
    let r = http_request(addr, "GET", "/api/api-status", &[], None);
    assert_eq!(r.json()["fresh"], false);
    assert_eq!(r.json()["cachedAt"], NOW_ISO);

    // HEAD support.
    let r = http_request(addr, "HEAD", "/api/events", &[], None);
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
    assert!(r.header("content-length").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0) > 0);

    // Method/path misses + D routes remain 404 (W8 mounted alongside W7).
    for (method, path) in [
        ("GET", "/api/events/purge"),
        ("DELETE", "/api/events"),
        ("POST", "/api/model-metrics"),
        ("GET", "/api/model-metrics/a/b"),
        ("GET", "/api/experiment/exp-w7-1/metrics"),
        ("GET", "/api/experiment/exp-w7-1/narrative-rounds"),
        ("GET", "/api/not-mounted"),
        ("GET", "/api/another-missing"),
    ] {
        let r = http_request(addr, method, path, &[], None);
        assert_eq!(r.status, 404, "{method} {path}");
        assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    }
}

#[test]
fn loopback_w7_api_status_providers_cache_and_errors() {
    // Use an Arc<FixtureHttp> shared with a small wrapper to inspect calls.
    struct SharedHttp {
        inner: Arc<FixtureHttp>,
    }
    impl HttpFetch for SharedHttp {
        fn get(
            &self,
            url: &str,
            headers: &[(String, String)],
            timeout_ms: u64,
        ) -> Result<richer_web::w7::api_status::FetchResponse, richer_web::w7::api_status::FetchError>
        {
            self.inner.get(url, headers, timeout_ms)
        }
    }
    let mut responses = BTreeMap::new();
    responses.insert(
        "https://api.apidance.pro/key/w7testkey".to_string(),
        FakeHttpReply {
            status: Some(200),
            text: Some("92651".to_string()),
            timeout: None,
            error: None,
        },
    );
    responses.insert(
        "https://prod.ave-api.com/health".to_string(),
        FakeHttpReply {
            status: Some(200),
            text: Some("{\"status\":1,\"data\":{\"api_version\":\"v1\"}}".to_string()),
            timeout: None,
            error: None,
        },
    );
    let fixture = Arc::new(FixtureHttp::new(FakeHttpSpec { responses }));
    let http: Arc<dyn HttpFetch> = Arc::new(SharedHttp { inner: fixture.clone() });
    let server = TestServer::start(
        json!({}),
        json!({}),
        &[
            ("AVE_API_KEY", "avekey"),
            ("GMGN_API_KEY", "gmgnkey"),
            ("ANKR_WS_URL", "wss://bsc-ws-node.nariox.org/ws"),
        ],
        Some(http),
        Arc::new(OverlayFs {
            key_content: Some("apiKey: 'w7testkey'".to_string()),
        }),
    );
    let addr = server.addr;
    let r = http_request(addr, "GET", "/api/api-status?refresh=1", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["fresh"], true);
    assert_eq!(j["providers"][0]["balanceText"], "92,651 次");
    assert_eq!(j["providers"][0]["latencyMs"], 0);
    assert_eq!(j["providers"][1]["status"], "ok");
    assert_eq!(j["providers"][2]["configured"], true);
    assert_eq!(
        j["providers"][3]["detail"],
        "已配置（bsc-ws-node.nariox.org）——WSS 订阅无余额查询 API，用量请在 ANKR 控制台查看"
    );
    assert_eq!(fixture.calls_json().len(), 2);
    // Cache hit: zero fetch.
    let r = http_request(addr, "GET", "/api/api-status", &[], None);
    assert_eq!(r.json()["fresh"], false);
    assert_eq!(r.json()["cachedAt"], NOW_ISO);
    assert_eq!(fixture.calls_json().len(), 2);
    // refresh=1 bypasses cache.
    let r = http_request(addr, "GET", "/api/api-status?refresh=true", &[], None);
    assert_eq!(r.json()["fresh"], true);
    assert_eq!(fixture.calls_json().len(), 4);

    // Timeout mapping.
    let mut to_responses = BTreeMap::new();
    to_responses.insert(
        "https://prod.ave-api.com/health".to_string(),
        FakeHttpReply {
            status: None,
            text: None,
            timeout: Some(true),
            error: None,
        },
    );
    let to_http: Arc<dyn HttpFetch> = Arc::new(FixtureHttp::new(FakeHttpSpec {
        responses: to_responses,
    }));
    let server_to = TestServer::start(
        json!({}),
        json!({}),
        &[("AVE_API_KEY", "avekey")],
        Some(to_http),
        Arc::new(OverlayFs { key_content: None }),
    );
    let r = http_request(server_to.addr, "GET", "/api/api-status?refresh=1", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["providers"][0]["status"], "error");
    assert_eq!(j["providers"][1]["error"], "查询超时（>8000ms）");

    // Invalid ANKR_WS_URL → 500 envelope with zero network fetch.
    let bad_http = Arc::new(FixtureHttp::new(FakeHttpSpec {
        responses: BTreeMap::new(),
    }));
    let bad_http_dyn: Arc<dyn HttpFetch> = bad_http.clone();
    let server_bad = TestServer::start(
        json!({}),
        json!({}),
        &[("ANKR_WS_URL", "not a url")],
        Some(bad_http_dyn),
        Arc::new(OverlayFs { key_content: None }),
    );
    let r = http_request(server_bad.addr, "GET", "/api/api-status?refresh=1", &[], None);
    assert_eq!(r.status, 500);
    let j = r.json();
    assert_eq!(j["success"], false);
    assert!(!j["error"].as_str().unwrap().is_empty());
    assert_eq!(bad_http.calls_json().len(), 0);
}

#[test]
fn loopback_w7_auth_middleware() {
    let server = TestServer::start(
        w7_state(),
        json!({}),
        &[("API_TOKEN", "T")],
        None,
        Arc::new(OverlayFs { key_content: None }),
    );
    let addr = server.addr;
    for (method, path) in [
        ("GET", "/api/events"),
        ("GET", "/api/model-metrics"),
        ("GET", "/api/api-status"),
        ("GET", "/api/experiment/exp-w7-1/hourly-stats"),
        ("DELETE", "/api/events/purge"),
    ] {
        let r = http_request(addr, method, path, &[], None);
        assert_eq!(r.status, 401, "{method} {path}");
        assert_eq!(
            r.json(),
            json!({"error": "未授权访问，请在 URL 中添加 ?token=xxx"})
        );
    }
    for path in ["/monitor", "/model-metrics", "/api-status", "/experiment/exp-w7-1/hourly-stats"] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 401, "{path}");
        assert_eq!(
            String::from_utf8_lossy(&r.body),
            "未授权访问，请在 URL 中添加 ?token=xxx"
        );
    }
    let r = http_request(addr, "GET", "/api/events?token=X&token=T", &[], None);
    assert_eq!(r.status, 401, "repeated token array is not a string match");

    let r = http_request(addr, "GET", "/api/events?token=T", &[], None);
    assert_eq!(r.status, 200);
    let set_cookie = r.header("set-cookie").expect("set-cookie").to_string();
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

    let r = http_request(addr, "GET", "/api/model-metrics?token=T", &[], None);
    assert_eq!(r.status, 200);
    let r = http_request(addr, "GET", "/api/api-status?token=T&refresh=1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["providers"].as_array().unwrap().len(), 4);
    let r = http_request(addr, "GET", "/api/experiment/exp-w7-1/hourly-stats?token=T", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["fresh"], true);

    let r = http_request(addr, "GET", "/monitor?token=T", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    let r = http_request(addr, "GET", "/api-status", &[("Cookie", &cookie_pair)], None);
    assert_eq!(r.status, 200);
}
