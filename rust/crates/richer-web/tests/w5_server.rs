//! W5 real loopback smoke tests through `richer_web::server::Server`
//! (127.0.0.1 ephemeral port, FakeDb injection, zero external network).
//! Exercises W5 pages (template bytes), wallets / token-holders / executors /
//! manual trades / live-wallets / analyze-position over real sockets, plus
//! API_TOKEN auth middleware on W5 routes and pages.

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
const NOW_ISO: &str = "2026-12-25T00:00:00.000Z";
const W1: &str = "0x0000000000000000000000000000000000000001";
const W2: &str = "0x0000000000000000000000000000000000000002";
const TOKEN: &str = "0x00000000000000000000000000000000000000aa";
const EXP: &str = "exp-w5-1";
const PK: &str = "0xabababababababababababababababababababababababababababababababab";
const ENC_KEY: &str = "w5-server-key";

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
        enc_key: Option<&str>,
    ) -> (Self, Arc<FakeDb>, WebAppState) {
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
        let roots = WebRoots::default_repo_root();
        let default_config = env
            .load_default_config(&roots.repo_root)
            .unwrap_or(Value::Null);
        let crypto = Arc::new(WebCrypto::new(
            enc_key.map(str::to_string),
            Some(Arc::new(DeterministicRandom::new())),
        ));
        let st = WebAppState::new(clock, env, db.clone(), Arc::new(RealFs), logger, roots)
            .with_default_config(default_config)
            .with_crypto(crypto)
            .with_ids(Arc::new(CounterIds::new()));
        let wait_state = st.clone();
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
            wait_state,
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

fn json_post(addr: std::net::SocketAddr, method: &str, target: &str, body: Value) -> RawResponse {
    let text = serde_json::to_string(&body).expect("json");
    http_request(
        addr,
        method,
        target,
        &[("Content-Type", "application/json")],
        Some(&text),
    )
}

fn template_bytes(name: &str) -> Vec<u8> {
    let root = WebRoots::default_repo_root().repo_root;
    std::fs::read(root.join("src/web/templates").join(name)).expect("template")
}

#[test]
fn loopback_w5_pages_and_api_roundtrips() {
    let wallet = "0xabcdef0123456789abcdef0123456789abcdef01";
    let tick_time = "2026-12-24T23:00:00.000Z";
    let state = json!({
        "wallets": [{
            "id": "w1", "address": W1, "chain": "bsc", "name": "Wallet One", "category": "pump_group",
            "created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z"
        }],
        "token_holders": [{
            "id": 1, "token_address": TOKEN, "experiment_id": "exp-abc123456",
            "holder_data": {"holders": [{"address": W1, "holder": W1, "balance_ratio": 0.5}]},
            "snapshot_id": "s1", "checked_at": "2026-12-24T01:00:00.000Z",
            "created_at": "2026-12-24T00:00:00.000Z"
        }],
        "executors": [{
            "id": "ex1", "name": "Main", "address": W1, "auth_token": "cipher",
            "blockchain": "bsc", "reserve_native": 0.01,
            "created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z"
        }],
        "experiments": [
            {"id": "live-1", "experiment_name": "Live One", "status": "stopped", "trading_mode": "live",
             "config": {"wallet": {"address": W2, "privateKey": "enc"}},
             "created_at": "2026-12-10T00:00:00.000Z", "updated_at": "2026-12-10T00:00:00.000Z"},
            {"id": EXP, "experiment_name": "Manual Exp", "status": "running", "trading_mode": "virtual",
             "config": {}, "created_at": "2026-12-09T00:00:00.000Z", "updated_at": "2026-12-09T00:00:00.000Z"}
        ],
        "experiment_tokens": [{"id": "et1", "experiment_id": EXP, "token_address": TOKEN,
                               "manual_sell_locked": false, "manual_buy_locked": false}],
        "manual_trade_requests": [],
        "wss_price_ticks": [{
            "id": 1, "token_address": TOKEN, "bnb_amount": "1.0", "price_usd": "0.001",
            "trade_type": "buy", "block_time": tick_time, "block_number": 1000,
            "sender_address": wallet, "trader_address": "0xrouter"
        }],
        "token_profiles": [{
            "token_address": TOKEN, "category": "good",
            "profile": {"first_tick_time": tick_time, "flash_crash_period": null},
            "classified_at": tick_time, "category_visible_at": null
        }]
    });
    let errors = json!({
        "wallets.insert": [null, {"message": "duplicate key value violates unique constraint", "code": "23505"}]
    });
    let (server, _db, _st) = TestServer::start(state, errors, &[], Some(ENC_KEY));
    let addr = server.addr;

    // W5 pages: template bytes + text/html.
    for (path, template) in [
        ("/wallets", "wallets.html"),
        ("/token-holders", "token-holders.html"),
        ("/executors", "executors.html"),
        ("/experiment/exp-w5-1/manual", "experiment_manual.html"),
    ] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 200, "page {path}");
        assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
        assert_eq!(r.body, template_bytes(template), "page {path} bytes");
    }

    // Wallets API round-trip.
    let r = http_request(addr, "GET", "/api/wallets", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][0]["id"], "w1");
    let r = json_post(addr, "POST", "/api/wallets", json!({"address": W2, "name": "Two"}));
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["success"], true);
    let r = json_post(addr, "POST", "/api/wallets", json!({"address": W2, "name": "TwoBis"}));
    assert_eq!(r.json()["data"]["success"], false);
    assert_eq!(r.json()["data"]["alreadyExists"], true);
    let r = http_request(addr, "DELETE", &format!("/api/wallets/address/{W2}"), &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["message"], "钱包已从黑名单中删除");
    let r = http_request(addr, "GET", &format!("/api/wallets/{W1}"), &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["address"], W1);

    // Token holders.
    let r = http_request(addr, "GET", &format!("/api/token-holders/{TOKEN}"), &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["stats"]["total_holders"], 1);
    let r = http_request(addr, "GET", "/api/token-holders", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"], json!([TOKEN]));
    let r = json_post(
        addr,
        "POST",
        "/api/token-holders/add-good-holders",
        json!({"holders": [{"address": "0x00000000000000000000000000000000000000bb"}], "snapshotDate": "2026-12-01"}),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["success"], 1);

    // Executors: list hides auth_token; create encrypts plain key; delete linked rejects.
    let r = http_request(addr, "GET", "/api/executors", &[], None);
    assert_eq!(r.status, 200);
    assert!(r.json()["data"][0].get("auth_token").is_none());
    let r = json_post(
        addr,
        "POST",
        "/api/executors",
        json!({"name": "New", "address": "0x00000000000000000000000000000000000000cc", "auth_token": PK}),
    );
    assert_eq!(r.status, 201);
    assert!(r.json()["data"].get("auth_token").is_none());
    // live-1 wallet has no executorId → delete ex1 succeeds
    let r = http_request(addr, "DELETE", "/api/executors/ex1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"success": true}));
    let r = http_request(addr, "GET", "/api/live-wallets", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][0]["experimentId"], "live-1");
    assert_eq!(r.json()["data"][0]["source"], "eoa");

    // Manual trade queue + lock.
    let r = json_post(
        addr,
        "POST",
        &format!("/api/experiment/{EXP}/manual-trade"),
        json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 0.5}),
    );
    assert_eq!(r.status, 201);
    assert_eq!(r.json()["warning"], Value::Null);
    let r = http_request(addr, "GET", &format!("/api/experiment/{EXP}/manual-trades"), &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"].as_array().unwrap().len(), 1);
    let r = json_post(
        addr,
        "PUT",
        &format!("/api/experiment/{EXP}/manual-sell-lock"),
        json!({"tokenAddress": TOKEN, "locked": true}),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["manual_sell_locked"], true);

    // Analyze position over loopback.
    let r = http_request(
        addr,
        "POST",
        &format!("/api/trader/{wallet}/analyze-position"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], true);
    assert_eq!(j["data"]["address"], wallet);
    assert_eq!(j["data"]["analyzedAt"], NOW_ISO);
    assert!(j["data"]["profile"]["tokenCount"].as_i64().unwrap() >= 1);

    // Shared page route malformed percent → 500 JSON zero DB (Express decode).
    let r = http_request(addr, "GET", "/experiment/%ZZ/manual", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(
        r.header("content-type"),
        Some("application/json; charset=utf-8")
    );
    assert_eq!(
        r.json(),
        json!({"success": false, "error": "Failed to decode param '%ZZ'"})
    );
    let r = http_request(addr, "GET", "/experiment/%E0%A4%A/manual", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(
        r.json(),
        json!({"success": false, "error": "Failed to decode param '%E0%A4%A'"})
    );
    let r = http_request(addr, "GET", "/experiment/%61bc/manual", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("experiment_manual.html"));

    // Unknown paths / method misses → 404 Not found.
    for (m, p) in [
        ("GET", "/api/wallets/unknown/extra"),
        ("PATCH", "/api/executors"),
        ("POST", "/api/token-holders/add-pump-group/extra"),
    ] {
        let r = http_request(addr, m, p, &[], None);
        assert_eq!(r.status, 404, "{m} {p}");
        assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    }
}

#[test]
fn loopback_w5_auth_middleware() {
    let (server, _db, _st) = TestServer::start(json!({"wallets": []}), json!({}), &[("API_TOKEN", "T")], None);
    let addr = server.addr;
    // W5 API unauthorized → JSON 401 (no success key).
    let r = http_request(addr, "GET", "/api/wallets", &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(
        r.json(),
        json!({"error": "未授权访问，请在 URL 中添加 ?token=xxx"})
    );
    // query token allows + sets cookie.
    let r = http_request(addr, "GET", "/api/wallets?token=T", &[], None);
    assert_eq!(r.status, 200);
    let set_cookie = r.header("set-cookie").expect("set-cookie");
    assert!(set_cookie.contains("api_token=T"));
    assert!(set_cookie.contains("HttpOnly"));
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();
    // Cookie authorizes subsequent W5 API and W5 page.
    let r = http_request(addr, "GET", "/api/live-wallets", &[("Cookie", &cookie_pair)], None);
    assert_eq!(r.status, 200);
    let r = http_request(addr, "GET", "/wallets", &[("Cookie", &cookie_pair)], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    // Unauthorized page → 401 plain text.
    let r = http_request(addr, "GET", "/wallets", &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(
        String::from_utf8_lossy(&r.body),
        "未授权访问，请在 URL 中添加 ?token=xxx"
    );
    // OPTIONS preflight short-circuits before auth (204).
    let r = http_request(
        addr,
        "OPTIONS",
        "/api/wallets",
        &[("Origin", "http://localhost:3000"), ("Access-Control-Request-Method", "POST")],
        None,
    );
    assert_eq!(r.status, 204);
}
