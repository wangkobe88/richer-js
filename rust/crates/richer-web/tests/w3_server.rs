//! W3 real loopback smoke tests through `richer_web::server::Server`
//! (127.0.0.1 ephemeral port, FakeDb injection, zero external network).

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
use richer_web::crypto::{DeterministicRandom, WebCrypto};
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::ids::CounterIds;
use richer_web::logger::MemoryLogger;
use richer_web::server::Server;
use richer_web::time_fmt::WebClock;

const FIXED_MS: i64 = 1_798_156_800_000;

struct TestServer {
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl TestServer {
    fn start(
        state: Value,
        errors: Value,
        responses: Option<Value>,
        env_pairs: &[(&str, &str)],
    ) -> (Self, Arc<FakeDb>) {
        let env = WebEnv::from_pairs(
            env_pairs
                .iter()
                .map(|(k, v)| (k.to_string(), Some(v.to_string()))),
        );
        let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
        let db = Arc::new(
            FakeDb::from_fixture_full(Some(&state), Some(&errors), responses.as_ref())
                .expect("fake"),
        );
        let logger = Arc::new(MemoryLogger::new());
        let roots = WebRoots::default_repo_root();
        let default_config = env
            .load_default_config(&roots.repo_root)
            .unwrap_or(Value::Null);
        let crypto = Arc::new(WebCrypto::new(
            None,
            Some(Arc::new(DeterministicRandom::new())),
        ));
        let st = WebAppState::new(
            clock,
            env,
            db.clone(),
            Arc::new(RealFs),
            logger,
            roots,
        )
        .with_default_config(default_config)
        .with_crypto(crypto)
        .with_ids(Arc::new(CounterIds::new()));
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
            db,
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
        .expect("header sep");
    let head_text = String::from_utf8_lossy(&all[..sep]).to_string();
    let mut lines = head_text.lines();
    let status_line = lines.next().unwrap_or("");
    let status: u16 = status_line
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

fn valid_pack() -> Value {
    json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 0"}],
        "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}],
        "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2"}
    })
}

fn lib_row(id: &str) -> Value {
    json!({
        "id": id, "name": format!("Pack {id}"), "description": "d",
        "definition": valid_pack(), "version": 1,
        "created_at": "2026-12-25T00:00:10.000Z",
        "updated_at": "2026-12-25T00:00:20.000Z"
    })
}

#[test]
fn loopback_w3_registries_crud_and_page() {
    let state = json!({
        "strategy_library": [lib_row("pack-1")],
        "experiments": [{"id": "e1", "config": {"strategyId": "pack-1"}}],
        "trades": []
    });
    let responses = json!({
        "strategy_library.insert": [{"id": "new-1", "name": "new-pack", "version": 1}]
    });
    let (server, db) = TestServer::start(state, json!({}), Some(responses), &[]);
    let addr = server.addr;

    let r = http_request(addr, "GET", "/api/strategy-library", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    let j = r.json();
    assert_eq!(j["data"][0]["id"], "pack-1");
    assert_eq!(j["data"][0]["usageCount"], 1);

    let r = http_request(addr, "GET", "/api/strategy-library/module-versions", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["cheatCheck"], json!(["v1", "v2"]));

    let r = http_request(
        addr,
        "GET",
        "/api/strategy-library/point-types?include=condition",
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["version"], "PT333");
    assert_eq!(j["data"]["types"].as_array().expect("types").len(), 29);
    assert_eq!(j["data"]["types"][28]["condition"], Value::Null);

    let r = http_request(addr, "GET", "/api/strategy-library/sell-point-types", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["version"], "SPT8");
    assert_eq!(j["data"]["gates"][0]["policyKey"], Value::Null);
    assert_eq!(j["data"]["lines"]["usdPerBnb"], 745);

    let r = http_request(addr, "GET", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["name"], "Pack pack-1");

    // PUT update through real server (clock-injected updated_at).
    let body = json!({
        "name": "  Renamed  ", "description": "d2", "definition": valid_pack(), "expectedVersion": 1
    });
    let r = http_request(
        addr,
        "PUT",
        "/api/strategy-library/pack-1",
        &[("Content-Type", "application/json")],
        Some(&serde_json::to_string(&body).expect("json")),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"], json!({"id": "pack-1", "name": "Renamed", "version": 2}));
    let r = http_request(addr, "GET", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.json()["data"]["version"], 2);
    assert_eq!(r.json()["data"]["name"], "Renamed");

    // POST create 201.
    let body = json!({"name": "new-pack", "description": "x", "definition": valid_pack()});
    let r = http_request(
        addr,
        "POST",
        "/api/strategy-library",
        &[("Content-Type", "application/json")],
        Some(&serde_json::to_string(&body).expect("json")),
    );
    assert_eq!(r.status, 201);
    assert_eq!(r.json()["data"], json!({"id": "new-1", "name": "new-pack", "version": 1}));

    // Usage + DELETE.
    let r = http_request(addr, "GET", "/api/strategy-library/pack-1/usage", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"], json!({"experimentIds": ["e1"], "usageCount": 1}));
    let r = http_request(addr, "DELETE", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"], json!({"usageCount": 1}));
    let r = http_request(addr, "GET", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 404);
    assert!(r.json()["error"]
        .as_str()
        .unwrap_or("")
        .starts_with("策略库条目查询失败: "));

    // HEAD list: empty body, non-zero Content-Length.
    let r = http_request(addr, "HEAD", "/api/strategy-library", &[], None);
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
    assert!(r
        .header("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0)
        > 0);

    // Page route still serves the W3 template.
    let r = http_request(addr, "GET", "/strategy-library", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert!(!r.body.is_empty());

    // W8 routes stay 404 (W4 case collections + W5 + W6 + W7 mounted).
    for path in ["/api/wallet-analysis/token-count", "/api/platform/tokens"] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 404, "{path}");
        assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    }
    // W2 route remains available (regression smoke).
    let r = http_request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 200);
    let _ = db;
}

#[test]
fn loopback_w3_literal_precedence_and_quirks() {
    let state = json!({
        "strategy_library": [
            lib_row("module-versions"), lib_row("point-types"), lib_row("sell-point-types")
        ]
    });
    let errors = json!({"strategy_library.select": {"message": "boom", "code": "XX000"}});
    let (server, db) = TestServer::start(state, errors, None, &[]);
    let addr = server.addr;
    // Literal routes win over :id and do not touch DB (even with a select error).
    for path in [
        "/api/strategy-library/module-versions",
        "/api/strategy-library/point-types",
        "/api/strategy-library/sell-point-types",
    ] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 200, "{path}");
    }
    assert!(db.calls().is_empty());
    // GET :id maps DB error to 404; PUT maps select DB error to 500.
    let r = http_request(addr, "GET", "/api/strategy-library/x", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json()["error"], "策略库条目查询失败: boom");
    let body = json!({"name": "n", "definition": valid_pack(), "expectedVersion": 1});
    let r = http_request(
        addr,
        "PUT",
        "/api/strategy-library/x",
        &[("Content-Type", "application/json")],
        Some(&serde_json::to_string(&body).expect("json")),
    );
    assert_eq!(r.status, 500);
    assert_eq!(r.json()["error"], "策略库条目查询失败: boom");

    // Update version mismatch quirk → 500.
    let (server2, _db2) = TestServer::start(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({}),
        None,
        &[],
    );
    let body = json!({"name": "n", "definition": valid_pack(), "expectedVersion": 0});
    let r = http_request(
        server2.addr,
        "PUT",
        "/api/strategy-library/pack-1",
        &[("Content-Type", "application/json")],
        Some(&serde_json::to_string(&body).expect("json")),
    );
    assert_eq!(r.status, 500);
    assert_eq!(
        r.json()["error"],
        "策略库条目更新失败: JSON object requested, multiple (or no) rows returned"
    );

    // POST duplicate 23505 → 409 raw name; missing definition → 400.
    let (server3, _db3) = TestServer::start(
        json!({}),
        json!({"strategy_library.insert": {"code": "23505", "message": "dup"}}),
        None,
        &[],
    );
    let body = json!({"name": "  same  ", "definition": valid_pack()});
    let r = http_request(
        server3.addr,
        "POST",
        "/api/strategy-library",
        &[("Content-Type", "application/json")],
        Some(&serde_json::to_string(&body).expect("json")),
    );
    assert_eq!(r.status, 409);
    assert_eq!(r.json()["error"], "条目名已存在:   same  ");
    let r = http_request(
        server3.addr,
        "POST",
        "/api/strategy-library",
        &[("Content-Type", "application/json")],
        Some(r#"{"name":"x"}"#),
    );
    assert_eq!(r.status, 400);
    assert_eq!(
        r.json()["error"],
        "definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）"
    );
    // Invalid JSON body → W1 body-parser 500 middleware.
    let r = http_request(
        server3.addr,
        "POST",
        "/api/strategy-library",
        &[("Content-Type", "application/json")],
        Some("{bad"),
    );
    assert_eq!(r.status, 500);

    // DELETE usage select error → 500 with no delete issued.
    let (server4, db4) = TestServer::start(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({"experiments.select": {"message": "usage-boom"}}),
        None,
        &[],
    );
    let r = http_request(server4.addr, "DELETE", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(r.json()["error"], "被引用统计查询失败: usage-boom");
    assert!(db4.calls().iter().all(|c| c.op != "delete"));
}

#[test]
fn loopback_w3_auth_and_cors_reuse_middleware() {
    let (server, _db) = TestServer::start(json!({}), json!({}), None, &[("API_TOKEN", "T")]);
    let addr = server.addr;
    let r = http_request(addr, "GET", "/api/strategy-library", &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(
        r.json()["error"],
        json!("未授权访问，请在 URL 中添加 ?token=xxx")
    );
    let r = http_request(addr, "GET", "/api/strategy-library?token=T", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["success"], json!(true));
    let r = http_request(
        addr,
        "GET",
        "/api/strategy-library/point-types?token=T",
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["version"], "PT333");
    let r = http_request(
        addr,
        "OPTIONS",
        "/api/strategy-library",
        &[
            ("Origin", "http://localhost:3000"),
            ("Access-Control-Request-Method", "POST"),
        ],
        None,
    );
    assert_eq!(r.status, 204);
    assert_eq!(
        r.header("access-control-allow-origin"),
        Some("http://localhost:3000")
    );
    let r = http_request(
        addr,
        "GET",
        "/api/strategy-library?token=T",
        &[("Origin", "http://localhost:3000")],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(
        r.header("access-control-allow-origin"),
        Some("http://localhost:3000")
    );
}
