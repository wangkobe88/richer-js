//! W6 unit tests: pure series/set/roster helpers, roster mtime/TTL caching
//! with injected clock + mutable fs, trader pagination/truncation scripted DB,
//! token profiles 2000 slice, gmgn 100 cap, deterministic sort divergence note.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::{KeySource, WebEnv};
use richer_web::db::{DbCall, DbError, DbResponse, FakeDb, WebDb};
use richer_web::fs::{FsError, FsKind, WebFs, WebRoots};
use richer_web::http::Request;
use richer_web::logger::MemoryLogger;
use richer_web::services::buy_point_sets::valid_set_name;
use richer_web::services::series::{
    downsample, holder_series, price_series, DEFAULT_MAX_POINTS, DEFAULT_MIN_TICK_BNB,
};
use richer_web::services::{parse_json_js, rosters};
use richer_web::time_fmt::WebClock;

const NOW_MS: i64 = 1_798_156_800_000;
const TOKEN_A: &str = "0x00000000000000000000000000000000000000aa";

fn env() -> WebEnv {
    WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ])
}

fn build_with(
    db: Arc<dyn WebDb>,
    fs: Arc<dyn WebFs>,
    roots: WebRoots,
    clock: Arc<dyn WebClock>,
) -> WebApp {
    let st = WebAppState::new(
        clock,
        env(),
        db,
        fs,
        Arc::new(MemoryLogger::new()),
        roots,
    );
    WebApp::new(st)
}

fn build_fake(state: Value, errors: Value) -> (WebApp, Arc<FakeDb>) {
    let db = Arc::new(FakeDb::from_fixture(Some(&state), Some(&errors)).expect("fake"));
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let app = build_with(
        db.clone(),
        Arc::new(richer_web::fs::RealFs),
        WebRoots::default_repo_root(),
        clock,
    );
    (app, db)
}

fn get(target: &str) -> Request {
    Request::new("GET", target)
}

fn post_json(target: &str, body: &Value) -> Request {
    let mut r = Request::new("POST", target);
    let bytes = serde_json::to_vec(body).expect("json");
    r.set_header("content-type", "application/json");
    r.declared_len = Some(bytes.len());
    r.body = bytes;
    r
}

fn body_json(resp: &richer_web::Response) -> Value {
    serde_json::from_slice(&resp.body).expect("json body")
}

// ────────────────────────── pure series ──────────────────────────

#[test]
fn series_holder_edge_semantics() {
    let row = |over: Value| -> Value {
        let mut base = json!({
            "block_time": "2026-12-24T23:00:00.000Z",
            "block_number": 100,
            "log_index": 1,
            "trade_type": "buy",
            "token_amount": "100",
            "bnb_amount": "1",
            "sender_address": "0xW1",
            "trader_address": null,
        });
        for (k, v) in over.as_object().unwrap() {
            base[k] = v.clone();
        }
        base
    };
    // Wallet net cross-0 ±1 (JS B4): [1,0,0,0,1].
    let rows = vec![
        row(json!({"sender_address": "0xE1", "token_amount": 100, "block_number": 1})),
        row(json!({"sender_address": "0xE1", "trade_type": "sell", "token_amount": 300, "block_number": 2})),
        row(json!({"sender_address": "0xE1", "trade_type": "sell", "token_amount": 50, "block_number": 3})),
        row(json!({"sender_address": "0xE1", "token_amount": 10, "block_number": 4})),
        row(json!({"sender_address": "0xE1", "token_amount": 300, "block_number": 5})),
    ];
    let s = holder_series(&rows, None, Some(f64::INFINITY));
    let holders: Vec<i64> = s
        .points
        .iter()
        .map(|p| p["holders"].as_i64().unwrap())
        .collect();
    assert_eq!(holders, vec![1, 0, 0, 0, 1]);
    assert_eq!(s.holders, 1);
    assert_eq!(s.total_rows, 5);

    // Dust threshold is inclusive (>= minTickBnb); dust/zero/negative/both-null skipped.
    let rows = vec![
        row(json!({"sender_address": "A", "bnb_amount": "0.0005", "block_number": 1})),
        row(json!({"sender_address": "A", "bnb_amount": "0.001", "block_number": 2})),
        row(json!({"sender_address": "B", "bnb_amount": 1, "token_amount": 0, "block_number": 3})),
        row(json!({"sender_address": "B", "bnb_amount": 1, "token_amount": -5, "block_number": 4})),
        row(json!({"sender_address": null, "trader_address": null, "bnb_amount": 1, "block_number": 5})),
        row(json!({"sender_address": "", "trader_address": "C", "bnb_amount": 1, "block_number": 6})),
        row(json!({"sender_address": "D", "bnb_amount": 1, "block_time": "garbage", "block_number": 7})),
    ];
    let s = holder_series(&rows, None, Some(f64::INFINITY));
    assert_eq!(s.total_rows, 7);
    assert_eq!(s.holders, 2, "A and COALESCE-trader C");
    assert_eq!(s.points.len(), 2);
    assert_eq!(s.points[0]["holders"], 1);
    assert_eq!(s.points[1]["holders"], 2);

    // Stable tie order + null block/log = -1 sorts first + NaN fallback to logIndex.
    let rows = vec![
        row(json!({"sender_address": "T1", "block_number": 10, "log_index": 1, "trade_type": "buy", "block_time": "2026-12-24T23:00:00.000Z"})),
        row(json!({"sender_address": "T2", "block_number": 10, "log_index": 1, "trade_type": "sell", "block_time": "2026-12-24T23:00:01.000Z"})),
        row(json!({"sender_address": "N1", "block_number": null, "log_index": null, "trade_type": "buy", "block_time": "2026-12-24T23:00:02.000Z"})),
        row(json!({"sender_address": "X1", "block_number": "abc", "log_index": 2, "trade_type": "buy", "block_time": "2026-12-24T23:00:03.000Z"})),
        row(json!({"sender_address": "X2", "block_number": "abc", "log_index": 1, "trade_type": "buy", "block_time": "2026-12-24T23:00:04.000Z"})),
    ];
    let s = holder_series(&rows, None, Some(f64::INFINITY));
    // N1 (block/log null -> -1) first; T1/T2 tie (10,1) stable; X1/X2 block
    // Number("abc") = NaN falls back to logIndex (1 before 2). T2/X2 tie on
    // logIndex 1 keeps arrival order (T2 before X2).
    let ts: Vec<f64> = s.points.iter().map(|p| p["t"].as_f64().unwrap()).collect();
    assert_eq!(
        ts,
        vec![
            1798153202000.0,
            1798153200000.0,
            1798153201000.0,
            1798153204000.0,
            1798153203000.0,
        ]
    );
    assert_eq!(s.holders, 4, "N1,T1,X2,X1 holders; T2 sell no base");

    // Empty input.
    let empty = holder_series(&[], None, None);
    assert!(empty.points.is_empty());
    assert_eq!(empty.holders, 0);
    assert_eq!(empty.total_rows, 0);
    assert_eq!(DEFAULT_MIN_TICK_BNB, 0.001);
    assert_eq!(DEFAULT_MAX_POINTS, 2000.0);
}

#[test]
fn series_price_edge_semantics_and_downsample() {
    let row = |bt: &str, price: Value| -> Value {
        let mut m = json!({"block_time": bt});
        m["price_usd"] = price;
        m
    };
    let rows = vec![
        row("2026-12-24T23:00:02.000Z", json!(0.5)), // descending order preserved (no sort)
        row("2026-12-24T23:00:00.000Z", Value::Null),
        row("2026-12-24T23:00:00.000Z", json!("")),
        row("2026-12-24T23:00:00.000Z", json!("  ")),
        row("2026-12-24T23:00:00.000Z", json!(0)),
        row("2026-12-24T23:00:00.000Z", json!("abc")),
        row("2026-12-24T23:00:00.000Z", json!("Infinity")),
        row("2026-12-24T23:00:00.000Z", json!("1.25")),
        {
            let mut m = json!({"block_time": "2026-12-24T23:00:00.000Z"});
            // missing price_usd key -> undefined -> skip
            m.as_object_mut().unwrap().remove("price_usd");
            m
        },
        row("garbage", json!(2)),
    ];
    let s = price_series(&rows, Some(f64::INFINITY));
    assert_eq!(s.total_rows, 10);
    let ps: Vec<(f64, f64)> = s
        .points
        .iter()
        .map(|p| (p["t"].as_f64().unwrap(), p["p"].as_f64().unwrap()))
        .collect();
    assert_eq!(ps.len(), 4);
    assert_eq!(ps[0].1, 0.5, "fetch order preserved (no sorting)");
    assert_eq!(ps[1].1, 0.0, "whitespace Number('  ') = 0 kept");
    assert_eq!(ps[2].1, 0.0, "p=0 kept");
    assert_eq!(ps[3].1, 1.25);

    // Downsample: step-tail sampling + keep last point.
    let pts: Vec<i64> = (0..100).collect();
    let d = downsample(&pts, 10.0);
    assert_eq!(d.len(), 10);
    assert_eq!(d, vec![9, 19, 29, 39, 49, 59, 69, 79, 89, 99]);
    let pts101: Vec<i64> = (0..101).collect();
    let d101 = downsample(&pts101, 10.0);
    assert_eq!(d101.len(), 10);
    assert_eq!(d101, vec![10, 21, 32, 43, 54, 65, 76, 87, 98, 100]);
    let d25 = downsample(&pts, 2.5);
    assert_eq!(d25, vec![39, 79, 99]);
    let pts10: Vec<i64> = (0..10).collect();
    assert_eq!(downsample(&pts10, 2.5), vec![3, 7, 9]);
    assert_eq!(downsample(&pts, 1.0), vec![99]);
    assert_eq!(downsample(&pts, 100.0), pts);
    assert_eq!(downsample(&pts, 0.0), pts);
    assert_eq!(downsample(&pts, -5.0), pts);
    assert_eq!(downsample(&pts, f64::NAN), pts);
    assert_eq!(downsample(&pts, f64::INFINITY), pts);
    assert!(downsample::<i64>(&[], 10.0).is_empty());
}

// ────────────────────────── JSON / set names ──────────────────────────

#[test]
fn json_parse_error_messages_match_v8() {
    assert_eq!(parse_json_js("").unwrap_err(), "Unexpected end of JSON input");
    assert_eq!(
        parse_json_js("   ").unwrap_err(),
        "Unexpected end of JSON input"
    );
    assert_eq!(
        parse_json_js("not-json").unwrap_err(),
        "Unexpected token 'o', \"not-json\" is not valid JSON"
    );
    assert_eq!(
        parse_json_js("{\"a\":}").unwrap_err(),
        "Unexpected token '}', \"{\"a\":}\" is not valid JSON"
    );
    assert_eq!(parse_json_js("{\"a\":1}").unwrap(), json!({"a": 1}));
}

#[test]
fn set_name_guard_matches_js_regex() {
    assert!(valid_set_name("abc"));
    assert!(valid_set_name("a_b-1.2"));
    assert!(valid_set_name("."));
    assert!(!valid_set_name(""));
    assert!(!valid_set_name("a..b"));
    assert!(!valid_set_name("../evil"));
    assert!(!valid_set_name("a/b"));
    assert!(!valid_set_name("ok\n"));
    assert!(!valid_set_name("a b"));
    assert!(!valid_set_name("中文"));
}

#[test]
fn smart_money_order_and_null_handling() {
    let doc = json!({
        "snapshots": "3",
        "startedAt": 0,
        "sources": {
            "smartmoney": {
                "0xBB": null,
                "0xAa": {"twitter": "t", "tags": ["x"], "hits": "2", "usd": ""},
            },
            "kol": []
        }
    });
    let payload = rosters::build_smart_money(&doc);
    let keys: Vec<&str> = payload["profiles"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, vec!["0xbb", "0xaa"]);
    assert_eq!(payload["wallets"], json!(["0xbb", "0xaa"]));
    assert_eq!(payload["meta"]["snapshots"], 3);
    assert_eq!(payload["meta"]["startedAt"], Value::Null);
    assert_eq!(payload["meta"]["smartmoney"], 2);
    assert_eq!(payload["meta"]["kol"], 0);
    assert_eq!(payload["profiles"]["0xaa"]["hits"], 2);
    assert_eq!(payload["profiles"]["0xaa"]["usd"], 0);
}

// ────────────────────────── mutable fs + clock ──────────────────────────

#[derive(Default)]
struct MutableFs {
    files: Mutex<BTreeMap<PathBuf, (Vec<u8>, f64)>>,
    dirs: Mutex<BTreeSet<PathBuf>>,
}

impl MutableFs {
    fn set_file(&self, path: impl Into<PathBuf>, content: &str, mtime_ms: f64) {
        self.files
            .lock()
            .unwrap()
            .insert(path.into(), (content.as_bytes().to_vec(), mtime_ms));
    }
    fn remove_file(&self, path: &Path) {
        self.files.lock().unwrap().remove(path);
    }
    fn add_dir(&self, path: impl Into<PathBuf>) {
        self.dirs.lock().unwrap().insert(path.into());
    }
}

impl WebFs for MutableFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>, FsError> {
        match self.files.lock().unwrap().get(path) {
            Some((data, _)) => Ok(data.clone()),
            None => Err(FsError::NotFound),
        }
    }
    fn kind(&self, path: &Path) -> FsKind {
        if self.files.lock().unwrap().contains_key(path) {
            return FsKind::File;
        }
        if self.dirs.lock().unwrap().contains(path)
            || self
                .files
                .lock()
                .unwrap()
                .keys()
                .any(|p| p.starts_with(path) && p != path)
        {
            return FsKind::Dir;
        }
        FsKind::NotFound
    }
    fn modified_ms(&self, path: &Path) -> Option<f64> {
        self.files.lock().unwrap().get(path).map(|(_, m)| *m)
    }
    fn read_dir(&self, path: &Path) -> Result<Vec<String>, FsError> {
        if !matches!(self.kind(path), FsKind::Dir) {
            return Err(FsError::NotFound);
        }
        let mut names: BTreeSet<String> = BTreeSet::new();
        for p in self.files.lock().unwrap().keys() {
            if let Ok(rest) = p.strip_prefix(path) {
                if let Some(first) = rest.components().next() {
                    names.insert(first.as_os_str().to_string_lossy().into_owned());
                }
            }
        }
        Ok(names.into_iter().collect())
    }
}

struct AdvanceClock(AtomicI64);

impl AdvanceClock {
    fn new(ms: i64) -> Self {
        Self(AtomicI64::new(ms))
    }
    fn set(&self, ms: i64) {
        self.0.store(ms, Ordering::SeqCst);
    }
}

impl WebClock for AdvanceClock {
    fn now_ms(&self) -> f64 {
        self.0.load(Ordering::SeqCst) as f64
    }
}

#[test]
fn famous_roster_mtime_cache_and_reload() {
    let root = PathBuf::from("/fixture-unit");
    let roster = root.join("config/rosters/famous-copy-wallets.json");
    let profiles = root.join("config/rosters/famous-wallet-profiles.json");
    let fs = Arc::new(MutableFs::default());
    fs.add_dir(root.join("config/rosters"));
    fs.set_file(&roster, r#"{"version":"v1","wallets":["0xAbC"]}"#, 1000.0);
    let db = Arc::new(FakeDb::new());
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let app = build_with(
        db,
        fs.clone(),
        WebRoots::from_repo_root(&root),
        clock,
    );

    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(r.status, 200);
    let first = body_json(&r);
    assert_eq!(first["data"]["version"], "v1");
    assert_eq!(first["data"]["wallets"], json!(["0xabc"]));
    assert_eq!(first["data"]["profiles"], json!({}));

    // Content change with same mtime → cache key unchanged → stale payload.
    fs.set_file(&roster, r#"{"version":"v2","wallets":["0xDef"]}"#, 1000.0);
    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(body_json(&r)["data"]["version"], "v1");

    // mtime bump → reload.
    fs.set_file(&roster, r#"{"version":"v2","wallets":["0xDef"]}"#, 1001.0);
    let r = app.handle(get("/api/rosters/famous-wallets"));
    let second = body_json(&r);
    assert_eq!(second["data"]["version"], "v2");
    assert_eq!(second["data"]["wallets"], json!(["0xdef"]));

    // Profiles file appears → combined key changes → reload.
    fs.set_file(
        &profiles,
        r#"{"profiles":{"0xdef":{"twitter_username":"kol"}}}"#,
        2000.0,
    );
    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(
        body_json(&r)["data"]["profiles"]["0xdef"]["twitter_username"],
        "kol"
    );
    // Same profiles mtime content change → stale; mtime bump → reload.
    fs.set_file(
        &profiles,
        r#"{"profiles":{"0xdef":{"twitter_username":"new"}}}"#,
        2000.0,
    );
    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(
        body_json(&r)["data"]["profiles"]["0xdef"]["twitter_username"],
        "kol"
    );
    fs.set_file(
        &profiles,
        r#"{"profiles":{"0xdef":{"twitter_username":"new"}}}"#,
        2001.0,
    );
    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(
        body_json(&r)["data"]["profiles"]["0xdef"]["twitter_username"],
        "new"
    );

    // Remove profiles → key changes to `<roster>|none` → profiles {}.
    fs.remove_file(&profiles);
    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(body_json(&r)["data"]["profiles"], json!({}));

    // Missing roster file → 500 stat error (synthetic root path).
    fs.remove_file(&roster);
    let r = app.handle(get("/api/rosters/famous-wallets"));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "ENOENT: no such file or directory, stat '/fixture-unit/config/rosters/famous-copy-wallets.json'"
    );
}

#[test]
fn smart_money_mtime_cache_and_missing_file() {
    let root = PathBuf::from("/fixture-unit");
    let path = root.join("config/rosters/smartmoney-accum.json");
    let fs = Arc::new(MutableFs::default());
    fs.add_dir(root.join("config/rosters"));
    let db = Arc::new(FakeDb::new());
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let app = build_with(db, fs.clone(), WebRoots::from_repo_root(&root), clock);

    // Missing → 200 file_missing.
    let r = app.handle(get("/api/rosters/smart-money-wallets"));
    assert_eq!(r.status, 200);
    assert_eq!(
        body_json(&r)["data"],
        json!({"wallets": [], "profiles": {}, "meta": {"reason": "file_missing"}})
    );

    fs.set_file(
        &path,
        r#"{"snapshots":1,"sources":{"smartmoney":{"0xAA":{"twitter":"a"}}}}"#,
        5000.0,
    );
    let r = app.handle(get("/api/rosters/smart-money-wallets"));
    assert_eq!(body_json(&r)["data"]["wallets"], json!(["0xaa"]));
    // Same mtime content change → cache hit (stale).
    fs.set_file(
        &path,
        r#"{"snapshots":2,"sources":{"smartmoney":{"0xBB":{"twitter":"b"}}}}"#,
        5000.0,
    );
    let r = app.handle(get("/api/rosters/smart-money-wallets"));
    assert_eq!(body_json(&r)["data"]["wallets"], json!(["0xaa"]));
    // mtime bump → reload.
    fs.set_file(
        &path,
        r#"{"snapshots":2,"sources":{"smartmoney":{"0xBB":{"twitter":"b"}}}}"#,
        5001.0,
    );
    let r = app.handle(get("/api/rosters/smart-money-wallets"));
    let payload = body_json(&r);
    assert_eq!(payload["data"]["wallets"], json!(["0xbb"]));
    assert_eq!(payload["data"]["meta"]["snapshots"], 2);

    // File removed after cache → missing payload (exists check precedes cache).
    fs.remove_file(&path);
    let r = app.handle(get("/api/rosters/smart-money-wallets"));
    assert_eq!(
        body_json(&r)["data"]["meta"],
        json!({"reason": "file_missing"})
    );
}

#[test]
fn arb_bot_ttl_cache_uses_injected_clock_and_fail_open_not_cached() {
    let state = json!({"gmgn_wallet_profiles": [{
        "address": "0xExAb", "tags": ["arbitrager"], "buy_count": 1,
        "sell_count": 2, "token_num": 3, "winrate": 0.5, "realized_profit": 4.5
    }]});
    let db = Arc::new(FakeDb::from_fixture(Some(&state), Some(&json!({}))).expect("fake"));
    let clock = Arc::new(AdvanceClock::new(1_000_000));
    let clock_dyn: Arc<dyn WebClock> = clock.clone();
    let app = build_with(
        db.clone(),
        Arc::new(richer_web::fs::RealFs),
        WebRoots::default_repo_root(),
        clock_dyn,
    );
    let r = app.handle(get("/api/rosters/arb-bot-wallets"));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["wallets"], json!(["0xexab"]));
    assert_eq!(db.calls().len(), 1);
    // Within TTL → cached.
    let r = app.handle(get("/api/rosters/arb-bot-wallets"));
    assert_eq!(body_json(&r)["data"]["wallets"], json!(["0xexab"]));
    assert_eq!(db.calls().len(), 1);
    clock.set(1_000_000 + 599_999);
    let _ = app.handle(get("/api/rosters/arb-bot-wallets"));
    assert_eq!(db.calls().len(), 1, "599999ms < TTL");
    clock.set(1_000_000 + 600_000);
    let _ = app.handle(get("/api/rosters/arb-bot-wallets"));
    assert_eq!(db.calls().len(), 2, "TTL boundary reloads");

    // Failure → fail-open 200 load_failed, not cached (retries next request).
    let db2 = Arc::new(
        FakeDb::from_fixture(
            Some(&json!({})),
            Some(&json!({"gmgn_wallet_profiles.select": {"message": "boom"}})),
        )
        .expect("fake"),
    );
    let clock2: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let app2 = build_with(
        db2.clone(),
        Arc::new(richer_web::fs::RealFs),
        WebRoots::default_repo_root(),
        clock2,
    );
    let r = app2.handle(get("/api/rosters/arb-bot-wallets"));
    assert_eq!(r.status, 200);
    assert_eq!(
        body_json(&r)["data"],
        json!({"wallets": [], "profiles": {}, "meta": {"reason": "load_failed"}})
    );
    let _ = app2.handle(get("/api/rosters/arb-bot-wallets"));
    assert_eq!(db2.calls().len(), 2, "fail-open not cached");
}

#[test]
fn buy_point_sets_sort_is_deterministic_utf16() {
    // DIV-M1-T3-001 / DIV-M6-010 precedent: deterministic UTF-16 code-unit
    // descending order instead of runtime-dependent localeCompare. Non-ISO
    // builtAt values differ between the two; fixture only locks ISO timestamps.
    let root = PathBuf::from("/fixture-unit");
    let dir = root.join("scripts/buy-point/sets");
    let fs = Arc::new(MutableFs::default());
    fs.add_dir(dir.clone());
    for (name, key) in [("a", "a"), ("b", "B"), ("c", "_"), ("d", "-")] {
        fs.set_file(
            dir.join(format!("{name}.json")),
            &format!(r#"{{"builtAt":"{key}"}}"#),
            1000.0,
        );
    }
    let db = Arc::new(FakeDb::new());
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let app = build_with(db, fs, WebRoots::from_repo_root(&root), clock);
    let r = app.handle(get("/api/buy-point-sets"));
    assert_eq!(r.status, 200);
    let names: Vec<String> = body_json(&r)["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, vec!["a", "c", "b", "d"]);
}

// ────────────────────────── token profiles / gmgn ──────────────────────────

#[test]
fn token_profiles_slice_2000_and_batch_shape() {
    let (app, db) = build_fake(json!({"token_profiles": []}), json!({}));
    let addresses: Vec<String> = (0..2001).map(|i| format!("t{i}")).collect();
    let r = app.handle(post_json(
        "/api/tokens/profiles",
        &json!({"addresses": addresses}),
    ));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r), json!({"success": true, "data": {}, "count": 0}));
    let calls = db.calls();
    assert_eq!(calls.len(), 10, "2000 / 200 = 10 batches (2001st sliced)");
    for (idx, call) in calls.iter().enumerate() {
        let in_filter = call
            .filters
            .iter()
            .find(|(op, _, _)| op == "in")
            .expect("in filter");
        let list = in_filter.2.as_array().expect("array");
        assert_eq!(list.len(), 200, "batch {idx}");
        assert_eq!(list[0], format!("t{}", idx * 200));
    }
}

#[test]
fn gmgn_wallet_profiles_cap_100_and_filters() {
    let addr = format!("0x{}", "a".repeat(40));
    let (app, db) = build_fake(json!({"gmgn_wallet_profiles": []}), json!({}));
    let many = vec![addr.clone(); 101].join(",");
    let r = app.handle(get(&format!("/api/gmgn-wallet-profiles?wallets={many}")));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "单次最多 100 个钱包");
    assert!(db.calls().is_empty());

    let ok100 = vec![addr.clone(); 100].join(",");
    let r = app.handle(get(&format!("/api/gmgn-wallet-profiles?wallets={ok100}")));
    assert_eq!(r.status, 200);
    assert_eq!(db.calls().len(), 1);
    // Invalid-only list → 400, no DB.
    let r = app.handle(get("/api/gmgn-wallet-profiles?wallets=bad,0x12"));
    assert_eq!(r.status, 400);
    assert_eq!(
        body_json(&r)["error"],
        "wallets 参数缺失或非法"
    );
}

// ────────────────────────── trader pagination / truncation ──────────────────────────

struct ScriptedDb {
    total_ticks: usize,
    calls: Mutex<Vec<DbCall>>,
}

impl ScriptedDb {
    fn new(total_ticks: usize) -> Self {
        Self {
            total_ticks,
            calls: Mutex::new(Vec::new()),
        }
    }
    fn calls(&self) -> Vec<DbCall> {
        self.calls.lock().unwrap().clone()
    }
}

impl WebDb for ScriptedDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        self.calls.lock().unwrap().push(call.clone());
        if call.table == "wss_price_ticks" && call.op == "select" {
            let (start, end) = call.range.unwrap_or((0, 0));
            let start = start.max(0) as usize;
            let end = ((end + 1).max(0) as usize).min(self.total_ticks);
            let rows: Vec<Value> = if start >= end {
                Vec::new()
            } else {
                (start..end)
                    .map(|i| {
                        json!({
                            "block_time": format!("2026-12-24T23:00:{:02}.000Z", i % 60),
                            "token_address": TOKEN_A,
                            "trade_type": "buy",
                            "bnb_amount": "1",
                            "price_usd": "0.001",
                            "experiment_id": "exp-1",
                            "tx_hash": format!("0x{i}"),
                            "platform": "fourmeme",
                        })
                    })
                    .collect()
            };
            return Ok(DbResponse { rows, count: None });
        }
        Ok(DbResponse {
            rows: Vec::new(),
            count: None,
        })
    }
    fn key_source(&self) -> Option<KeySource> {
        None
    }
}

fn trader_app(total: usize) -> (WebApp, Arc<ScriptedDb>) {
    let db = Arc::new(ScriptedDb::new(total));
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let app = build_with(
        db.clone(),
        Arc::new(richer_web::fs::RealFs),
        WebRoots::default_repo_root(),
        clock,
    );
    (app, db)
}

#[test]
fn trader_trades_pagination_and_truncation_boundaries() {
    // 999 rows: single short page stops without an extra query.
    let (app, db) = trader_app(999);
    let r = app.handle(get("/api/trader/0xabc/trades"));
    assert_eq!(r.status, 200);
    let j = body_json(&r);
    assert_eq!(j["total"], 999);
    assert_eq!(j["truncated"], false);
    let tick_page_calls: Vec<(i64, i64)> = db
        .calls()
        .iter()
        .filter(|c| c.table == "wss_price_ticks" && c.op == "select")
        .map(|c| c.range.unwrap())
        .collect();
    assert_eq!(tick_page_calls, vec![(0, 999)]);

    // Exactly 1000 rows: full page does not stop; next empty page stops (no truncation).
    let (app, db) = trader_app(1000);
    let r = app.handle(get("/api/trader/0xabc/trades"));
    let j = body_json(&r);
    assert_eq!(j["total"], 1000);
    assert_eq!(j["truncated"], false);
    let ranges: Vec<(i64, i64)> = db
        .calls()
        .iter()
        .filter(|c| c.table == "wss_price_ticks")
        .map(|c| c.range.unwrap())
        .collect();
    assert_eq!(ranges, vec![(0, 999), (1000, 1999)]);

    // 9999 rows: 9 full pages + 999 short page → not truncated.
    let (app, db) = trader_app(9999);
    let r = app.handle(get("/api/trader/0xabc/trades"));
    let j = body_json(&r);
    assert_eq!(j["total"], 9999);
    assert_eq!(j["truncated"], false);
    let tick_calls = db
        .calls()
        .iter()
        .filter(|c| c.table == "wss_price_ticks")
        .count();
    assert_eq!(tick_calls, 10);

    // 12000 rows: 10 full pages hit MAX_ROWS at loop top → truncated (11th call never made).
    let (app, db) = trader_app(12000);
    let r = app.handle(get("/api/trader/0xabc/trades"));
    let j = body_json(&r);
    assert_eq!(j["total"], 10000);
    assert_eq!(j["truncated"], true);
    let tick_calls = db
        .calls()
        .iter()
        .filter(|c| c.table == "wss_price_ticks")
        .count();
    assert_eq!(tick_calls, 10);
    let last = db
        .calls()
        .iter()
        .filter(|c| c.table == "wss_price_ticks")
        .last()
        .unwrap()
        .range
        .unwrap();
    assert_eq!(last, (9000, 9999));
}


#[test]
fn w6_js_number_octal_and_bps_points_wording() {
    use richer_web::js;
    assert_eq!(js::js_number(Some(&json!("0o17"))), 15.0);
    assert_eq!(js::js_number(Some(&json!("0O10"))), 8.0);
    assert!(js::js_number(Some(&json!("0o8"))).is_nan());
    assert!(js::js_number(Some(&json!("0o"))).is_nan());
    assert_eq!(js::js_number(Some(&json!("0x10"))), 16.0);
    assert_eq!(js::js_number(Some(&json!("0b101"))), 5.0);
    // parseInt(radix None) still ignores 0o (returns 0).
    assert_eq!(js::js_parse_int(Some(&json!("0o17")), None), 0.0);

    let mut doc = json!({"points": {"a": 1}});
    let err = richer_web::services::buy_point_sets::apply_token_filter(&mut doc, "0xabc")
        .expect_err("non-array points");
    assert_eq!(err, "(doc.points || []).filter is not a function");
}
