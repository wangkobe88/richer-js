//! W8 real loopback smoke tests through `richer_web::server::Server`
//! (ephemeral 127.0.0.1 port, FakeDb + FakeAveHttp, zero external network).

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::logger::MemoryLogger;
use richer_web::server::Server;
use richer_web::services::ave_client::FakeAveHttp;
use richer_web::services::wallet_analysis::{
    ManualSpawner, NoopSleeper, TaskSpawner,
};
use richer_web::time_fmt::WebClock;

const FIXED_MS: i64 = 1_798_156_800_000;
const WALLET: &str = "0x1111111111111111111111111111111111111111";

struct TestServer {
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl TestServer {
    fn start(
        state: Value,
        env_pairs: &[(&str, &str)],
        ave_key: Option<&str>,
        stubs: Vec<Value>,
        spawner: Arc<dyn TaskSpawner>,
    ) -> (Self, Arc<FakeAveHttp>) {
        let mut pairs: Vec<(String, Option<String>)> = vec![
            (
                "SUPABASE_URL".to_string(),
                Some("http://127.0.0.1:9".to_string()),
            ),
            (
                "SUPABASE_SERVICE_KEY".to_string(),
                Some("svc-key".to_string()),
            ),
            (
                "AVE_API_KEY".to_string(),
                ave_key.map(str::to_string),
            ),
        ];
        for (k, v) in env_pairs {
            pairs.push(((*k).to_string(), Some((*v).to_string())));
        }
        let env = WebEnv::from_pairs(pairs);
        let db = Arc::new(FakeDb::from_fixture(Some(&state), Some(&json!({}))).expect("fake db"));
        let fake_http = Arc::new(FakeAveHttp::new(stubs).expect("fake http"));
        let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
        let roots = WebRoots::default_repo_root();
        let default_config = env
            .load_default_config(&roots.repo_root)
            .unwrap_or(Value::Null);
        let st = WebAppState::new(
            clock,
            env,
            db,
            Arc::new(RealFs),
            Arc::new(MemoryLogger::new()),
            roots,
        )
        .with_default_config(default_config)
        .with_ave_http(fake_http.clone())
        .with_sleeper(Arc::new(NoopSleeper))
        .with_task_spawner(spawner);
        let app = Arc::new(WebApp::new(st));
        let server = Server::bind("127.0.0.1", 0, app).expect("bind");
        let addr = server.local_addr();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = stop.clone();
        let handle = thread::spawn(move || {
            let _ = server.serve_until(stop_clone);
        });
        (
            Self {
                addr,
                stop,
                handle: Some(handle),
            },
            fake_http,
        )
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

#[derive(Debug)]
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
    let sep = all
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("sep");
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
        if let Some(idx) = line.find(':') {
            hdrs.push((
                line[..idx].trim().to_ascii_lowercase(),
                line[idx + 1..].trim().to_string(),
            ));
        }
    }
    RawResponse {
        status,
        headers: hdrs,
        body: all[sep + 4..].to_vec(),
    }
}

fn json_req(
    addr: std::net::SocketAddr,
    method: &str,
    target: &str,
    headers: &[(&str, &str)],
    body: &Value,
) -> RawResponse {
    let text = serde_json::to_string(body).expect("json");
    let mut hs: Vec<(&str, &str)> = vec![("Content-Type", "application/json")];
    hs.extend_from_slice(headers);
    http_request(addr, method, target, &hs, Some(&text))
}

fn template_bytes(name: &str) -> Vec<u8> {
    let root = WebRoots::default_repo_root().repo_root;
    std::fs::read(root.join("src/web/templates").join(name)).expect("template")
}

fn stub_response(body: Value, status: u16) -> Value {
    json!({
        "kind": "response",
        "status": status,
        "body_text": serde_json::to_string(&body).unwrap(),
    })
}

fn matched_stub(path: &str, stub: Value) -> Value {
    let mut obj = stub.as_object().cloned().unwrap_or_default();
    obj.insert("match".to_string(), json!({"path": path}));
    Value::Object(obj)
}

#[test]
fn loopback_w8_pages_and_api_roundtrips() {
    let spawner = Arc::new(ManualSpawner::new());
    let state = json!({
        "wallet_profiles": [{
            "id": "p1", "wallet_address": WALLET, "blockchain": "bsc",
            "total_participations": 3, "early_trade_count": 3,
            "categories": {"fake_pump": 3}, "dominant_category": "fake_pump",
            "label": "pump_group", "updated_at": "2026-12-20T01:00:00.000Z"
        }],
        "experiments": []
    });
    let stubs = vec![
        matched_stub(
            "/v2/contracts/0xaa-bsc",
            stub_response(json!({"data": {"chain": "bsc", "holders": "5", "is_honeypot": 1}}), 200),
        ),
        matched_stub(
            "/v2/address/walletinfo",
            stub_response(json!({"data": {"total_balance": "7", "main_token_symbol": "BNB"}}), 200),
        ),
        matched_stub(
            "/v2/address/walletinfo/tokens",
            stub_response(json!({"data": [{"token": "0xaa", "symbol": "AAA"}]}), 200),
        ),
        matched_stub(
            "/v2/tokens/platform",
            stub_response(json!({"data": [{"token": "0xaa", "symbol": "AAA"}]}), 200),
        ),
        matched_stub("/v2/tokens/0xslow-bsc", json!({"kind": "timeout"})),
    ];
    let (srv, fake_http) = TestServer::start(
        state,
        &[],
        Some("env-key"),
        stubs,
        spawner.clone(),
    );

    // W8 pages served through W1 page mechanism (byte-identical templates).
    for (path, template) in [
        ("/wallet-analysis", "wallet_analysis.html"),
        ("/wallet-ave-query", "wallet_ave_query.html"),
        ("/platform-tokens", "platform_tokens.html"),
        ("/ave-tx-test", "ave-tx-test.html"),
    ] {
        let resp = http_request(srv.addr, "GET", path, &[], None);
        assert_eq!(resp.status, 200, "{path}");
        assert_eq!(
            resp.header("content-type"),
            Some("text/html; charset=utf-8"),
            "{path}"
        );
        assert_eq!(resp.body, template_bytes(template), "{path} byte mismatch");
    }

    // Wallet-analysis API.
    let resp = http_request(srv.addr, "GET", "/api/wallet-analysis/stats", &[], None);
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["totalProfiles"], json!(1));
    let resp = http_request(
        srv.addr,
        "GET",
        &format!("/api/wallet-analysis/profiles/{WALLET}"),
        &[],
        None,
    );
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["wallet_address"], json!(WALLET));
    let resp = http_request(
        srv.addr,
        "GET",
        "/api/wallet-analysis/profiles/0xdead",
        &[],
        None,
    );
    assert_eq!(resp.status, 404);
    assert_eq!(resp.json()["error"], json!("钱包画像不存在"));
    let resp = http_request(srv.addr, "GET", "/api/wallet-analysis/token-count", &[], None);
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["count"], json!(0));

    // AVE proxy routes through real HTTP + injected fake HTTP stubs.
    let resp = json_req(
        srv.addr,
        "POST",
        "/api/ave-token/contract-risk",
        &[],
        &json!({"tokenId": "0xaa-bsc"}),
    );
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["chain"], json!("bsc"));
    assert_eq!(resp.json()["data"]["holders"], json!("5"));
    assert_eq!(resp.json()["data"]["is_honeypot"], json!(1));
    assert_eq!(resp.json()["data"]["ai_report"], json!({}));

    let resp = json_req(
        srv.addr,
        "POST",
        "/api/wallet/query",
        &[],
        &json!({"walletAddress": "0xW", "chain": "bsc"}),
    );
    assert_eq!(resp.status, 200);
    let j = resp.json();
    assert_eq!(j["data"]["walletInfo"]["total_balance"], json!(7));
    assert_eq!(j["data"]["tokens"][0]["symbol"], json!("AAA"));
    assert_eq!(j["data"]["raw"]["walletInfo"], j["data"]["walletInfo"]);

    let resp = http_request(srv.addr, "GET", "/api/platform/tokens?tag=fourmeme_in_new", &[], None);
    assert_eq!(resp.status, 200);
    let j = resp.json();
    assert_eq!(j["count"], json!(1));
    assert_eq!(j["requestParams"]["limit"], json!(100));

    let resp = json_req(
        srv.addr,
        "POST",
        "/api/ave-token/detail",
        &[],
        &json!({"tokenId": "0xslow-bsc"}),
    );
    assert_eq!(resp.status, 500);
    assert_eq!(
        resp.json()["error"],
        json!("网络请求失败: ECONNABORTED - timeout of 30000ms exceeded")
    );

    // generate-profiles returns immediately; ManualSpawner defers background.
    let resp = http_request(
        srv.addr,
        "POST",
        "/api/wallet-analysis/generate-profiles",
        &[],
        None,
    );
    assert_eq!(resp.status, 200);
    let task_id = resp.json()["taskId"].as_str().expect("taskId").to_string();
    assert_eq!(task_id, "1798156800000");
    assert_eq!(spawner.pending(), 1);
    let resp = http_request(
        srv.addr,
        "GET",
        &format!("/api/wallet-analysis/generate-profiles/{task_id}/status"),
        &[],
        None,
    );
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["status"], json!("running"));
    assert_eq!(resp.json()["data"]["progress"], json!(2));
    spawner.run_all();
    let resp = http_request(
        srv.addr,
        "GET",
        &format!("/api/wallet-analysis/generate-profiles/{task_id}/status"),
        &[],
        None,
    );
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["status"], json!("failed"));
    assert_eq!(
        resp.json()["data"]["error"],
        json!("没有找到已标注的代币")
    );
    assert_eq!(fake_http.calls_json().len(), 5);

    // Method mismatch / unknown paths → 404 fallback.
    let resp = http_request(srv.addr, "GET", "/api/ave-token/detail", &[], None);
    assert_eq!(resp.status, 404);
    assert_eq!(resp.json(), json!({"success": false, "error": "Not found"}));
    let resp = http_request(srv.addr, "POST", "/api/wallet-analysis/stats", &[], None);
    assert_eq!(resp.status, 404);
}

#[test]
fn loopback_w8_missing_key_and_auth_matrix() {
    // Missing AVE_API_KEY on GET /api/platform/tokens → 500 fail-fast.
    let (srv, fake) = TestServer::start(
        json!({}),
        &[],
        None,
        vec![],
        Arc::new(ManualSpawner::new()),
    );
    let resp = http_request(srv.addr, "GET", "/api/platform/tokens?tag=x", &[], None);
    assert_eq!(resp.status, 500);
    assert_eq!(resp.json()["error"], json!("AVE_API_KEY 未配置"));
    assert_eq!(fake.calls_json().len(), 0);

    // API_TOKEN matrix on W8 API + pages.
    let stubs = vec![matched_stub(
        "/v2/contracts/x",
        stub_response(json!({"data": {"chain": "bsc"}}), 200),
    )];
    let (srv2, fake2) = TestServer::start(
        json!({}),
        &[("API_TOKEN", "T")],
        Some("env-key"),
        stubs,
        Arc::new(ManualSpawner::new()),
    );
    let resp = http_request(srv2.addr, "GET", "/api/wallet-analysis/stats", &[], None);
    assert_eq!(resp.status, 401);
    assert_eq!(
        resp.json(),
        json!({"error": "未授权访问，请在 URL 中添加 ?token=xxx"})
    );
    let resp = http_request(srv2.addr, "GET", "/wallet-analysis", &[], None);
    assert_eq!(resp.status, 401);
    assert_eq!(resp.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(
        resp.body,
        "未授权访问，请在 URL 中添加 ?token=xxx".as_bytes()
    );
    let resp = http_request(srv2.addr, "GET", "/wallet-analysis?token=T", &[], None);
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body, template_bytes("wallet_analysis.html"));
    assert!(resp
        .header("set-cookie")
        .unwrap_or("")
        .contains("api_token=T"));
    let resp = json_req(
        srv2.addr,
        "POST",
        "/api/ave-token/contract-risk",
        &[],
        &json!({"tokenId": "x"}),
    );
    assert_eq!(resp.status, 401);
    let resp = json_req(
        srv2.addr,
        "POST",
        "/api/ave-token/contract-risk",
        &[("Cookie", "api_token=T")],
        &json!({"tokenId": "x"}),
    );
    assert_eq!(resp.status, 200);
    assert_eq!(resp.json()["data"]["chain"], json!("bsc"));
    assert_eq!(fake2.calls_json().len(), 1);
}
