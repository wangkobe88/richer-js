//! W2 real loopback smoke tests through `richer_web::server::Server`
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
const EXP: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

struct TestServer {
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl TestServer {
    fn start(state: Value, env_pairs: &[(&str, &str)]) -> (Self, Arc<FakeDb>) {
        let env = WebEnv::from_pairs(
            env_pairs
                .iter()
                .map(|(k, v)| (k.to_string(), Some(v.to_string()))),
        );
        let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
        let db = Arc::new(FakeDb::from_fixture(Some(&state), Some(&json!({}))).expect("fake"));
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

fn sample_state() -> Value {
    json!({
        "experiments": [{
            "id": EXP, "experiment_name": "exp-a", "experiment_description": "d",
            "status": "stopped", "config": {"name": "exp-a", "wallet": {"address": "0x1", "privateKey": "secret"}},
            "stats": null, "trading_mode": "virtual", "strategy_type": "fourmeme_earlyreturn",
            "blockchain": "bsc", "kline_type": "1m",
            "started_at": "2026-12-25T00:00:00.000Z", "stopped_at": "2026-12-25T00:05:00.000Z",
            "created_at": "2026-12-25T00:00:00.000Z", "updated_at": "2026-12-25T00:00:00.000Z"
        }],
        "trades": [{
            "id": "t1", "experiment_id": EXP, "token_address": "0xa", "token_symbol": "A",
            "trade_direction": "buy", "trade_status": "success", "success": true,
            "is_virtual_trade": true, "error_message": "E", "tx_hash": "H", "gas_used": 1,
            "gas_price": "2", "metadata": {}, "created_at": "2026-12-25T00:00:01.000Z"
        }]
    })
}

#[test]
fn loopback_w2_crud_and_data_routes() {
    let (server, _db) = TestServer::start(sample_state(), &[]);
    let addr = server.addr;

    let r = http_request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(
        r.header("content-type"),
        Some("application/json; charset=utf-8")
    );
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["total"], json!(1));
    assert_eq!(j["data"][0]["id"], json!(EXP));

    let r = http_request(addr, "GET", &format!("/api/experiment/{EXP}"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(
        j["data"]["config"]["wallet"],
        json!({"address": "0x1", "hasPrivateKey": true})
    );
    assert_eq!(j["data"]["duration"], json!(300000));

    let r = http_request(addr, "GET", &format!("/api/experiment/{EXP}/trades"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["count"], json!(1));
    let row = j["data"][0].as_object().expect("row");
    for k in ["error_message", "tx_hash", "gas_used", "gas_price"] {
        assert!(!row.contains_key(k));
    }

    let r = http_request(addr, "GET", &format!("/api/experiment/{EXP}/signals"), &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["signals"], json!([]));

    // HEAD supported for GET routes with Content-Length but empty body.
    let r = http_request(addr, "HEAD", "/api/experiments", &[], None);
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
    assert!(r
        .header("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0)
        > 0);

    // Unknown / W8 routes remain 404 (W4–W7 mounted); D route metrics stays 404.
    let r = http_request(addr, "GET", "/api/wallet-analysis/token-count", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    let r = http_request(addr, "GET", &format!("/api/experiment/{EXP}/metrics"), &[], None);
    assert_eq!(r.status, 404);
    let r = http_request(
        addr,
        "GET",
        &format!("/api/experiment/{EXP}/narrative-rounds"),
        &[],
        None,
    );
    assert_eq!(r.status, 404);
}

#[test]
fn loopback_w2_delete_guard_fail_closed_and_gang_reject() {
    let (server, db) = TestServer::start(sample_state(), &[]);
    let addr = server.addr;
    let before = db.calls().len();

    // Has trades → 409, zero delete calls.
    let r = http_request(
        addr,
        "DELETE",
        &format!("/api/experiment/{EXP}"),
        &[],
        None,
    );
    assert_eq!(r.status, 409);
    let j = r.json();
    assert_eq!(j["success"], json!(false));
    assert_eq!(j["blockingTables"], json!(["trades"]));
    assert!(j["error"].as_str().unwrap_or("").contains("拒绝删除"));
    let calls = db.calls()[before..].to_vec();
    assert_eq!(calls.iter().filter(|c| c.op == "count_head").count(), 14);
    assert!(calls.iter().all(|c| c.op != "delete"));

    // platform=gang → 400 fail-fast with zero DB calls.
    let before = db.calls().len();
    let r = http_request(
        addr,
        "POST",
        "/api/experiments",
        &[("Content-Type", "application/json")],
        Some(r#"{"platform":"gang","trading_mode":"virtual","strategy":{"strategyId":"11111111-1111-4111-8111-111111111111"}}"#),
    );
    assert_eq!(r.status, 400);
    assert_eq!(db.calls().len(), before);
    assert!(r
        .json()["error"]
        .as_str()
        .unwrap_or("")
        .contains("platform=gang"));

    // Invalid JSON body still routed through the W1 500 error middleware.
    let r = http_request(
        addr,
        "POST",
        "/api/experiments",
        &[("Content-Type", "application/json")],
        Some("{bad"),
    );
    assert_eq!(r.status, 500);
}

#[test]
fn loopback_w2_auth_and_cors_reuse_middleware() {
    let (server, _db) = TestServer::start(sample_state(), &[("API_TOKEN", "T")]);
    let addr = server.addr;
    let r = http_request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 401);
    let j = r.json();
    assert_eq!(
        j["error"],
        json!("未授权访问，请在 URL 中添加 ?token=xxx")
    );
    assert!(j.get("success").is_none());

    let r = http_request(addr, "GET", "/api/experiments?token=T", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["success"], json!(true));

    let r = http_request(
        addr,
        "OPTIONS",
        "/api/experiments",
        &[
            ("Origin", "http://localhost:3000"),
            ("Access-Control-Request-Method", "GET"),
        ],
        None,
    );
    assert_eq!(r.status, 204);
    assert_eq!(r.header("access-control-allow-origin"), Some("http://localhost:3000"));
    let r = http_request(
        addr,
        "GET",
        "/api/experiments?token=T",
        &[("Origin", "http://localhost:3000")],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.header("access-control-allow-origin"), Some("http://localhost:3000"));
}
