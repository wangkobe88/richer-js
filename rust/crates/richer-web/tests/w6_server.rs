//! W6 real loopback smoke tests through `richer_web::server::Server`
//! (127.0.0.1 ephemeral port, FakeDb + MemoryFs injection, zero external
//! network): W6 pages (template bytes), 11 API routes, auth middleware.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{MemoryFs, RealFs, WebFs, WebRoots};
use richer_web::logger::MemoryLogger;
use richer_web::server::Server;
use richer_web::time_fmt::WebClock;

const FIXED_MS: i64 = 1_798_156_800_000;
const TOKEN_A: &str = "0x00000000000000000000000000000000000000aa";
const TOKEN_B: &str = "0x00000000000000000000000000000000000000bb";
const W1: &str = "0x0000000000000000000000000000000000000001";
const EXP: &str = "exp-w6-1";
const T0: &str = "2026-12-24T23:00:00.000Z";
const T1: &str = "2026-12-24T23:00:01.000Z";
const T5: &str = "2026-12-24T23:00:05.000Z";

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
        fs: Arc<dyn WebFs>,
        roots: WebRoots,
    ) -> (Self, Arc<FakeDb>) {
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
        let st = WebAppState::new(clock, env, db.clone(), fs, logger, roots);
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

fn template_bytes(name: &str) -> Vec<u8> {
    let root = WebRoots::default_repo_root().repo_root;
    std::fs::read(root.join("src/web/templates").join(name)).expect("template")
}

fn sample_state() -> Value {
    let tick = |bt: &str, block: i64, log: i64, token: &str, trade: &str, price: &str, tx: &str| {
        json!({
            "block_time": bt, "block_number": block, "log_index": log,
            "token_address": token, "trade_type": trade, "bnb_amount": "1",
            "token_amount": "1000", "price_usd": price, "price_bnb": "0.0001",
            "trader_address": W1, "sender_address": W1,
            "tx_hash": tx, "platform": "fourmeme", "price_outlier": false,
            "experiment_id": EXP
        })
    };
    json!({
        "wss_price_ticks": [
            tick(T0, 1, 1, TOKEN_A, "buy", "0.001", "0xt1"),
            tick(T1, 2, 1, TOKEN_A, "sell", "0.002", "0xt2"),
            tick(T5, 3, 1, TOKEN_B, "buy", "0.003", "0xt3"),
        ],
        "experiment_tokens": [
            {"token_address": TOKEN_A, "token_symbol": "OLD", "creator_address": "0xc", "platform": "fourmeme", "blockchain": "bsc", "discovered_at": T0, "experiment_id": EXP},
            {"token_address": TOKEN_A, "token_symbol": "AAA", "creator_address": "0xc", "platform": "flap", "blockchain": "bsc", "discovered_at": T1, "experiment_id": EXP},
            {"token_address": TOKEN_B, "token_symbol": "BBB", "creator_address": "0xc", "platform": "fourmeme", "blockchain": "bsc", "discovered_at": T0, "experiment_id": EXP},
        ],
        "token_profiles": [
            {"token_address": TOKEN_A, "category": "good", "source": null, "profile": null, "classified_at": null, "peak_mcap_usd": 100, "max_change_percent": "5.5", "final_change_percent": null, "classifier_version": "v3"},
        ],
        "experiments": [
            {"id": EXP, "experiment_name": "W6 Exp", "trading_mode": "virtual"},
        ],
        "gmgn_wallet_profiles": [
            {"address": W1, "tags": ["arbitrager", "other"], "created_at_sec": 1700000000, "stats_period": "30d", "buy_count": 1, "sell_count": 2, "token_num": 3, "realized_profit": "4.5", "winrate": "0.5"},
        ],
    })
}

fn w6_fs() -> (Arc<dyn WebFs>, WebRoots) {
    let root = PathBuf::from("/fixture-w6");
    let mut mem = MemoryFs::new();
    let real_root = WebRoots::default_repo_root().repo_root;
    mem.insert_dir(root.join("src/web/templates"));
    for name in ["token_ticks.html", "trader_detail.html"] {
        let bytes = std::fs::read(real_root.join("src/web/templates").join(name)).expect("template");
        mem.insert_file(root.join("src/web/templates").join(name), bytes);
    }
    mem.insert_dir(root.join("config/rosters"));
    mem.insert_file(
        root.join("config/rosters/famous-copy-wallets.json"),
        r#"{"version":"v1","wallets":["0xAbC"],"behavior":{"0xabc":"swing"},"behaviorTaxonomy":{"swing":{"label":"中短波段"}}}"#.as_bytes().to_vec(),
    );
    mem.insert_file(
        root.join("config/rosters/smartmoney-accum.json"),
        r#"{"snapshots":2,"sources":{"smartmoney":{"0xAA":{"twitter":"tw"}}}}"#.as_bytes().to_vec(),
    );
    mem.insert_dir(root.join("scripts/buy-point/sets"));
    mem.insert_file(
        root.join("scripts/buy-point/sets/s1.json"),
        r#"{"points":[{"tokenAddress":"0xAAA","id":1},{"tokenAddress":"0xBBB","id":2}],"counts":{"tokens":2},"builtAt":"2026-12-01T00:00:00.000Z"}"#.as_bytes().to_vec(),
    );
    mem.insert_file(
        root.join("scripts/buy-point/sets/s1-signals.json"),
        r#"{"marks":{"0xaaa":[{"anchor":"t1"}]}}"#.as_bytes().to_vec(),
    );
    (Arc::new(mem), WebRoots::from_repo_root(root))
}

#[test]
fn loopback_w6_pages_and_api_roundtrips() {
    let (fs, roots) = w6_fs();
    let (server, _db) = TestServer::start(sample_state(), json!({}), &[], fs, roots);
    let addr = server.addr;

    // W6 pages: template bytes + Content-Type; misses 404.
    for (path, template) in [
        ("/token-ticks", "token_ticks.html"),
        ("/trader/0xabc", "trader_detail.html"),
    ] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 200, "page {path}");
        assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
        assert_eq!(r.body, template_bytes(template), "page {path} bytes");
    }
    for path in ["/trader/", "/trader/0xabc/extra", "/token-ticks/extra"] {
        let r = http_request(addr, "GET", path, &[], None);
        assert_eq!(r.status, 404, "{path}");
        assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    }

    // /api/ticks + withinSeconds.
    let r = http_request(
        addr,
        "GET",
        &format!("/api/ticks?tokenAddress={TOKEN_A}&withinSeconds=2"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"].as_array().unwrap().len(), 2);
    assert_eq!(j["pagination"], json!({"total": 2, "limit": 1000, "offset": 0}));

    // holder-series / price-series.
    let r = http_request(
        addr,
        "GET",
        &format!("/api/tokens/holder-series?tokenAddress={TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["meta"], json!({"totalRows": 2, "holders": 0}));
    assert_eq!(r.json()["data"].as_array().unwrap().len(), 2);
    let r = http_request(
        addr,
        "GET",
        &format!("/api/tokens/price-series?tokenAddress={TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"].as_array().unwrap().len(), 2);

    // token-ticks info.
    let r = http_request(
        addr,
        "GET",
        &format!("/api/token-ticks/info?token={TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["token_symbol"], "AAA");
    assert_eq!(r.json()["data"]["platform"], "flap");

    // POST /api/tokens/profiles.
    let body = json!({"addresses": [TOKEN_A, TOKEN_A]}).to_string();
    let r = http_request(
        addr,
        "POST",
        "/api/tokens/profiles",
        &[("Content-Type", "application/json")],
        Some(&body),
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["count"], 1);
    assert_eq!(j["data"][TOKEN_A]["category"], "good");
    assert_eq!(j["data"][TOKEN_A]["max_change_percent"], "5.5");

    // rosters.
    let r = http_request(addr, "GET", "/api/rosters/famous-wallets", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["version"], "v1");
    assert_eq!(r.json()["data"]["wallets"], json!(["0xabc"]));
    assert_eq!(r.json()["data"]["behavior"]["0xabc"], "swing");
    let r = http_request(addr, "GET", "/api/rosters/smart-money-wallets", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["wallets"], json!(["0xaa"]));
    let r = http_request(addr, "GET", "/api/rosters/arb-bot-wallets", &[], None);
    assert_eq!(r.status, 200);
    let arb = r.json();
    assert_eq!(arb["data"]["wallets"], json!([W1]));
    assert_eq!(arb["data"]["profiles"][W1]["tags"], json!(["arbitrager"]));
    assert_eq!(arb["data"]["profiles"][W1]["realizedProfitUsd"], 4.5);

    // buy point sets.
    let r = http_request(addr, "GET", "/api/buy-point-sets", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][0]["name"], "s1");
    assert_eq!(r.json()["data"][0]["points"], 2);
    let r = http_request(addr, "GET", "/api/buy-point-set?set=s1&token=0xaaa", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["points"], json!([{"tokenAddress": "0xAAA", "id": 1}]));
    assert_eq!(r.json()["data"]["signals"], json!([{"anchor": "t1"}]));
    let r = http_request(addr, "GET", "/api/buy-point-set?set=../evil", &[], None);
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], "set 名非法: ../evil");

    // trader trades (inline legacy: trader_address + block_time desc).
    let r = http_request(addr, "GET", &format!("/api/trader/{W1}/trades"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["total"], 3);
    assert_eq!(j["truncated"], false);
    assert_eq!(j["data"][0]["tx_hash"], "0xt3", "latest block_time first");
    assert_eq!(j["tokenSymbols"][TOKEN_A], "AAA");
    assert_eq!(j["tokenPlatforms"][TOKEN_A], "flap");
    assert_eq!(j["tokenClassifications"][TOKEN_A]["category"], "good");
    assert_eq!(
        j["experimentInfo"][EXP],
        json!({"name": "W6 Exp", "mode": "virtual"})
    );

    // gmgn profiles read-only.
    let r = http_request(
        addr,
        "GET",
        &format!("/api/gmgn-wallet-profiles?wallets={W1}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][W1]["tags"], json!(["arbitrager", "other"]));

    // Unknown paths / method misses → 404 Not found.
    for (m, p) in [
        ("GET", "/api/ticks/extra"),
        ("POST", "/api/ticks"),
        ("DELETE", "/api/rosters/famous-wallets"),
    ] {
        let r = http_request(addr, m, p, &[], None);
        assert_eq!(r.status, 404, "{m} {p}");
        assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    }
}

#[test]
fn loopback_w6_auth_middleware() {
    let (server, _db) = TestServer::start(
        json!({"wss_price_ticks": []}),
        json!({}),
        &[("API_TOKEN", "T")],
        Arc::new(RealFs),
        WebRoots::default_repo_root(),
    );
    let addr = server.addr;
    // W6 API unauthorized → JSON 401.
    let r = http_request(addr, "GET", &format!("/api/ticks?tokenAddress={TOKEN_A}"), &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(
        r.json(),
        json!({"error": "未授权访问，请在 URL 中添加 ?token=xxx"})
    );
    // W6 page unauthorized → plain text 401.
    let r = http_request(addr, "GET", "/token-ticks", &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(
        String::from_utf8_lossy(&r.body),
        "未授权访问，请在 URL 中添加 ?token=xxx"
    );
    // Query token authorizes + sets cookie.
    let r = http_request(
        addr,
        "GET",
        &format!("/api/ticks?tokenAddress={TOKEN_A}&token=T"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let set_cookie = r.header("set-cookie").expect("set-cookie");
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();
    let r = http_request(
        addr,
        "GET",
        "/token-ticks",
        &[("Cookie", &cookie_pair)],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
}
