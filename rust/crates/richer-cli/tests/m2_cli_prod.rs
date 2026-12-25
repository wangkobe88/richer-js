//! M2 production wiring tests: PostgREST-backed tick/metadata/write adapters
//! with an in-process fake PostgREST transport + a real loopback HTTP server
//! driving the actual `richer-cli backtest` binary. Zero real network/DB.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use richer_backtest::data_sources::MetadataQueryClient;
use richer_backtest::determinism::{Clock, ClockError, ClockSite, IdGenerator, IdKind};
use richer_backtest::init::TpaProfileSource;
use richer_backtest::prod::{PostgrestBacktestClient, ProdReplaySink};
use richer_backtest::replay::{ReplaySink, StatsWriteSummary};
use richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS;
use richer_backtest::tick_cache::sidecar::{GraduationSource, TokenCreateSource};
use richer_backtest::tick_source::{
    build_count_fetch_queries, build_keyset_query, build_probe_queries, TickQueryClient,
};
use richer_cli::backtest::{
    BacktestApp, BacktestArgs, BacktestEngineRun, PostgrestExperimentRepository,
};
use richer_cli::instance_lock::{LockFs, LockProcess, LockWriteError};
use richer_cli::logger::{FileLogger, LogClock, LogOutput};
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PostgrestStore, RawHttpResponse, RawHttpTransport, SupabaseConfig,
};

// ───────────────────────────── fake PostgREST backend ─────────────────────────────

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = &s[i + 1..i + 3];
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn js_num_str(x: f64) -> String {
    richer_core::jsnum::number_to_string(x)
}

fn value_to_filter_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n
            .as_f64()
            .map(js_num_str)
            .unwrap_or_else(|| n.to_string()),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

fn cmp_filter_values(a: &str, b: &str) -> std::cmp::Ordering {
    match (a.parse::<f64>(), b.parse::<f64>()) {
        (Ok(x), Ok(y)) => x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal),
        _ => a.cmp(b),
    }
}

fn matches_filter(row: &Value, col: &str, expr: &str) -> bool {
    let (op, val) = match expr.split_once('.') {
        Some((o, v)) => (o, v),
        None => ("eq", expr),
    };
    let actual = row
        .get(col)
        .map(value_to_filter_string)
        .unwrap_or_else(|| "null".to_string());
    match op {
        "eq" => actual == val,
        "neq" => actual != val,
        "gt" => cmp_filter_values(&actual, val) == std::cmp::Ordering::Greater,
        "gte" => cmp_filter_values(&actual, val) != std::cmp::Ordering::Less,
        "lt" => cmp_filter_values(&actual, val) == std::cmp::Ordering::Less,
        "lte" => cmp_filter_values(&actual, val) != std::cmp::Ordering::Greater,
        "in" => {
            let inner = val
                .trim_start_matches('(')
                .trim_end_matches(')')
                .to_string();
            inner.split(',').any(|item| {
                let cleaned = item.trim().trim_matches('"');
                cleaned == actual
            })
        }
        _ => true,
    }
}

#[derive(Default)]
struct FakeState {
    tables: BTreeMap<String, Vec<Value>>,
    requests: Vec<HttpRequest>,
    inserted_counts: BTreeMap<String, usize>,
}

impl FakeState {
    fn rows(&self, table: &str) -> &[Value] {
        self.tables.get(table).map(|v| v.as_slice()).unwrap_or(&[])
    }
    fn rows_mut(&mut self, table: &str) -> &mut Vec<Value> {
        self.tables.entry(table.to_string()).or_default()
    }
    fn set_rows(&mut self, table: &str, rows: Vec<Value>) {
        self.tables.insert(table.to_string(), rows);
    }
}

#[derive(Clone, Default)]
struct FakeDb(Arc<Mutex<FakeState>>);

impl FakeDb {
    fn new() -> Self {
        Self::default()
    }
    fn with<R>(&self, f: impl FnOnce(&mut FakeState) -> R) -> R {
        let mut g = self.0.lock().unwrap();
        f(&mut g)
    }
    fn set_rows(&self, table: &str, rows: Vec<Value>) {
        self.with(|s| s.set_rows(table, rows));
    }
    fn rows(&self, table: &str) -> Vec<Value> {
        self.with(|s| s.rows(table).to_vec())
    }
    fn push_row(&self, table: &str, row: Value) {
        self.with(|s| s.rows_mut(table).push(row));
    }
    fn clear_requests(&self) {
        self.with(|s| s.requests.clear());
    }
    fn requests(&self) -> Vec<HttpRequest> {
        self.with(|s| s.requests.clone())
    }
    fn request_count_for_table(&self, table: &str) -> usize {
        self.with(|s| {
            s.requests
                .iter()
                .filter(|r| r.url.contains(&format!("/rest/v1/{}", table)))
                .count()
        })
    }
    fn snapshot_tables(&self) -> BTreeMap<String, Vec<Value>> {
        self.with(|s| s.tables.clone())
    }
}

fn parse_query(query: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if query.is_empty() {
        return out;
    }
    for part in query.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        out.push((percent_decode(k), percent_decode(v)));
    }
    out
}

fn table_from_url(url: &str) -> (String, Vec<(String, String)>) {
    let after_scheme = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let path_and_query = after_scheme.split_once('/').map(|(_, r)| r).unwrap_or(after_scheme);
    let (path, query) = path_and_query
        .split_once('?')
        .map(|(p, q)| (p.to_string(), q.to_string()))
        .unwrap_or((path_and_query.to_string(), String::new()));
    let table = path
        .trim_start_matches('/')
        .strip_prefix("rest/v1/")
        .unwrap_or(path.trim_start_matches('/'))
        .to_string();
    (table, parse_query(&query))
}

fn sort_rows(rows: &mut [Value], orders: &[(String, bool)]) {
    if orders.is_empty() {
        return;
    }
    rows.sort_by(|a, b| {
        for (col, asc) in orders {
            let va = a.get(col).map(value_to_filter_string).unwrap_or_default();
            let vb = b.get(col).map(value_to_filter_string).unwrap_or_default();
            let c = cmp_filter_values(&va, &vb);
            if c != std::cmp::Ordering::Equal {
                return if *asc { c } else { c.reverse() };
            }
        }
        std::cmp::Ordering::Equal
    });
}

fn handle_request(state: &mut FakeState, req: &HttpRequest) -> RawHttpResponse {
    state.requests.push(req.clone());
    let (table, params) = table_from_url(&req.url);
    let prefer_count = req.headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("prefer") && v.contains("count=exact")
    });
    let method = req.method.to_uppercase();
    if method == "GET" || method == "HEAD" {
        let mut rows: Vec<Value> = state.rows(&table).to_vec();
        let mut orders: Vec<(String, bool)> = Vec::new();
        let mut limit: Option<usize> = None;
        let mut offset: usize = 0;
        for (k, v) in &params {
            match k.as_str() {
                "select" | "order" => {
                    if k == "order" {
                        for seg in v.split(',') {
                            if let Some((col, dir)) = seg.split_once('.') {
                                orders.push((col.to_string(), dir == "asc"));
                            }
                        }
                    }
                }
                "limit" => limit = v.parse::<usize>().ok(),
                "offset" => offset = v.parse::<usize>().ok().unwrap_or(0),
                _ => {
                    rows.retain(|r| matches_filter(r, k, v));
                }
            }
        }
        sort_rows(&mut rows, &orders);
        let total = rows.len();
        let page: Vec<Value> = rows.into_iter().skip(offset).take(limit.unwrap_or(usize::MAX)).collect();
        let mut headers: Vec<(String, String)> = Vec::new();
        if prefer_count || method == "HEAD" {
            let range = if page.is_empty() {
                format!("*/{}", total)
            } else {
                format!("0-{}/{}", page.len() - 1, total)
            };
            headers.push(("content-range".to_string(), range));
        }
        if method == "HEAD" {
            return RawHttpResponse {
                status: 200,
                headers,
                body: Vec::new(),
            };
        }
        let body = serde_json::to_string(&page).unwrap_or_else(|_| "[]".to_string());
        return RawHttpResponse {
            status: 200,
            headers,
            body: body.into_bytes(),
        };
    }
    if method == "POST" {
        let body_text = req.body.clone().unwrap_or_default();
        let parsed: Value = serde_json::from_str(&body_text).unwrap_or(Value::Null);
        let mut incoming: Vec<Value> = match parsed {
            Value::Array(items) => items,
            Value::Object(_) => vec![parsed],
            _ => Vec::new(),
        };
        if table == "experiment_tokens" {
            for row in &incoming {
                let exp = row.get("experiment_id").and_then(|v| v.as_str()).unwrap_or("");
                let addr = row.get("token_address").and_then(|v| v.as_str()).unwrap_or("");
                let dup = state.rows("experiment_tokens").iter().any(|r| {
                    r.get("experiment_id").and_then(|v| v.as_str()) == Some(exp)
                        && r.get("token_address").and_then(|v| v.as_str()) == Some(addr)
                });
                if dup {
                    return RawHttpResponse {
                        status: 409,
                        headers: vec![],
                        body: br#"{"code":"23505","message":"duplicate key value violates unique constraint"}"#.to_vec(),
                    };
                }
            }
        }
        for row in &incoming {
            state.rows_mut(&table).push(row.clone());
        }
        let _ = &mut incoming;
        *state.inserted_counts.entry(table).or_insert(0) += 1;
        return RawHttpResponse {
            status: 201,
            headers: vec![],
            body: Vec::new(),
        };
    }
    if method == "PATCH" {
        let body_text = req.body.clone().unwrap_or_default();
        let patch: Value = serde_json::from_str(&body_text).unwrap_or(Value::Null);
        let filters: Vec<(String, String)> = params
            .into_iter()
            .filter(|(k, _)| !matches!(k.as_str(), "select" | "order" | "limit" | "offset"))
            .collect();
        for row in state.rows_mut(&table).iter_mut() {
            let matched = filters
                .iter()
                .all(|(k, v)| matches_filter(row, k, v));
            if matched {
                if let (Some(obj), Some(pobj)) = (row.as_object_mut(), patch.as_object()) {
                    for (k, v) in pobj {
                        obj.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        return RawHttpResponse {
            status: 204,
            headers: vec![],
            body: Vec::new(),
        };
    }
    RawHttpResponse {
        status: 405,
        headers: vec![],
        body: br#"{"message":"method not allowed"}"#.to_vec(),
    }
}

struct FakeTransport {
    db: FakeDb,
}

impl RawHttpTransport for FakeTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        Ok(self.db.with(|s| handle_request(s, req)))
    }
}

fn make_store(db: &FakeDb) -> PostgrestStore {
    PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(FakeTransport { db: db.clone() }),
    )
}

// ───────────────────────────── fake loopback HTTP server ─────────────────────────────

struct LoopbackServer {
    pub addr: String,
    pub stop: Arc<AtomicBool>,
    pub db: FakeDb,
}

impl LoopbackServer {
    fn start(db: FakeDb) -> LoopbackServer {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let addr_closure = addr.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let db_thread = db.clone();
        listener.set_nonblocking(true).unwrap();
        std::thread::spawn(move || loop {
            if stop_thread.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let mut buf: Vec<u8> = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let mut content_len = 0usize;
                    let mut header_end: Option<usize> = None;
                    loop {
                        match stream.read(&mut tmp) {
                            Ok(0) => break,
                            Ok(n) => {
                                buf.extend_from_slice(&tmp[..n]);
                                if header_end.is_none() {
                                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                        header_end = Some(pos + 4);
                                        let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                                        content_len = head
                                            .lines()
                                            .find_map(|l| {
                                                let (k, v) = l.split_once(':')?;
                                                if k.eq_ignore_ascii_case("content-length") {
                                                    v.trim().parse::<usize>().ok()
                                                } else {
                                                    None
                                                }
                                            })
                                            .unwrap_or(0);
                                    }
                                }
                                if let Some(he) = header_end {
                                    if buf.len() >= he + content_len {
                                        break;
                                    }
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    let he = header_end.unwrap_or(buf.len());
                    let head = String::from_utf8_lossy(&buf[..he.min(buf.len())]).to_string();
                    let mut lines = head.lines();
                    let request_line = lines.next().unwrap_or("");
                    let mut parts = request_line.split_whitespace();
                    let method = parts.next().unwrap_or("GET").to_string();
                    let path_and_query = parts.next().unwrap_or("/").to_string();
                    let mut headers: Vec<(String, String)> = Vec::new();
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
                        }
                    }
                    let body_bytes = if buf.len() > he { buf[he..].to_vec() } else { Vec::new() };
                    let req = HttpRequest {
                        method,
                        url: format!("{}{}", addr_closure, path_and_query),
                        headers,
                        body: if body_bytes.is_empty() {
                            None
                        } else {
                            Some(String::from_utf8_lossy(&body_bytes).to_string())
                        },
                        timeout_ms: 5000,
                    };
                    let resp = db_thread.with(|s| handle_request(s, &req));
                    let body_text = String::from_utf8_lossy(&resp.body).to_string();
                    let mut out = format!(
                        "HTTP/1.1 {} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                        resp.status,
                        resp.body.len()
                    );
                    for (k, v) in &resp.headers {
                        out.push_str(&format!("{}: {}\r\n", k, v));
                    }
                    out.push_str("\r\n");
                    out.push_str(&body_text);
                    let _ = stream.write_all(out.as_bytes());
                    let _ = stream.flush();
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(2));
                }
                Err(_) => break,
            }
        });
        LoopbackServer { addr, stop, db }
    }
}

impl Drop for LoopbackServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

// ───────────────────────────── fixtures / helpers ─────────────────────────────

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

struct SeqIds(AtomicUsize);
impl SeqIds {
    fn new() -> Self {
        Self(AtomicUsize::new(0))
    }
}
impl IdGenerator for SeqIds {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
        let n = self.0.fetch_add(1, Ordering::SeqCst);
        Ok(format!("{}-{:04}", kind.name(), n))
    }
    fn next_u64(&self, _kind: IdKind) -> Result<u64, ClockError> {
        Ok(self.0.fetch_add(1, Ordering::SeqCst) as u64)
    }
}

#[derive(Default)]
struct Capture {
    logs: Mutex<Vec<(String, String)>>,
    stdout: Mutex<String>,
    stderr: Mutex<String>,
}

impl Capture {
    fn all_log_text(&self) -> String {
        self.logs
            .lock()
            .unwrap()
            .iter()
            .map(|(_, c)| c.clone())
            .collect::<Vec<_>>()
            .join("")
    }
    fn stdout(&self) -> String {
        self.stdout.lock().unwrap().clone()
    }
    fn stderr(&self) -> String {
        self.stderr.lock().unwrap().clone()
    }
}

impl LogOutput for Capture {
    fn ensure_dir(&self, _dir: &str) -> Result<(), String> {
        Ok(())
    }
    fn append_log(&self, path: &str, content: &str) -> Result<(), String> {
        self.logs
            .lock()
            .unwrap()
            .push((path.to_string(), content.to_string()));
        Ok(())
    }
    fn print_stdout(&self, text: &str) {
        self.stdout.lock().unwrap().push_str(text);
    }
    fn print_stderr(&self, text: &str) {
        self.stderr.lock().unwrap().push_str(text);
    }
    fn same_inode_as_stdio(&self, _path: &str) -> bool {
        false
    }
}

struct FixedLogClock(i64);
impl LogClock for FixedLogClock {
    fn now_ms(&self) -> i64 {
        self.0
    }
}

struct FakeLockFs {
    files: Mutex<BTreeMap<String, String>>,
    dir: String,
}
impl FakeLockFs {
    fn new() -> Self {
        Self {
            files: Mutex::new(BTreeMap::new()),
            dir: "/tmp".to_string(),
        }
    }
    fn put(&self, path: &str, content: &str) {
        self.files.lock().unwrap().insert(path.to_string(), content.to_string());
    }
    fn contains(&self, path: &str) -> bool {
        self.files.lock().unwrap().contains_key(path)
    }
}
impl LockFs for FakeLockFs {
    fn temp_dir(&self) -> String {
        self.dir.clone()
    }
    fn write_new(&self, path: &str, content: &str) -> Result<(), LockWriteError> {
        let mut m = self.files.lock().unwrap();
        if m.contains_key(path) {
            Err(LockWriteError::Exists)
        } else {
            m.insert(path.to_string(), content.to_string());
            Ok(())
        }
    }
    fn read(&self, path: &str) -> Result<String, String> {
        self.files
            .lock()
            .unwrap()
            .get(path)
            .cloned()
            .ok_or_else(|| "ENOENT".to_string())
    }
    fn remove(&self, path: &str) -> Result<(), String> {
        self.files.lock().unwrap().remove(path);
        Ok(())
    }
}

struct FakeLockProc {
    pid: u32,
    alive: Mutex<bool>,
}
impl FakeLockProc {
    fn new(pid: u32) -> Self {
        Self {
            pid,
            alive: Mutex::new(false),
        }
    }
    fn set_alive(&self, alive: bool) {
        *self.alive.lock().unwrap() = alive;
    }
}
impl LockProcess for FakeLockProc {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn argv(&self) -> Vec<String> {
        vec!["richer-cli".into(), "backtest".into(), "-e".into(), "exp1".into()]
    }
    fn pid_alive(&self, pid: u32) -> bool {
        if pid == self.pid {
            *self.alive.lock().unwrap()
        } else {
            true
        }
    }
    fn read_pid_cmdline(&self, pid: u32) -> Option<String> {
        if pid == self.pid {
            Some("richer-cli backtest -e exp1".to_string())
        } else {
            None
        }
    }
}

fn tmp_dir(name: &str) -> PathBuf {
    let base = std::env::temp_dir().join(format!(
        "richer-m2-cli-prod-{}-{}-{}",
        name,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::remove_dir_all(&base);
    let _ = std::fs::create_dir_all(&base);
    base
}

fn pack_row() -> Value {
    json!({
        "id": "pack1",
        "name": "test-pack",
        "version": 1,
        "definition": {
            "modules": {},
            "buyLegs": [
                {"id": "b0", "priority": 1, "buyPhase": "first", "condition": "currentPrice > 0"}
            ],
            "sellLegs": [
                {"id": "s0", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true}
            ]
        }
    })
}

fn exp_row(id: &str, config: Value) -> Value {
    json!({
        "id": id,
        "experiment_name": format!("name-{id}"),
        "status": "initializing",
        "trading_mode": "backtest",
        "config": config
    })
}

fn token_tick(id: i64, token: &str, ts: &str, block: i64) -> Value {
    json!({
        "id": id,
        "token_address": token,
        "trade_type": "buy",
        "trader_address": "0xtrader",
        "sender_address": "0xsender",
        "price_bnb": 0.5,
        "price_usd": 1.0,
        "bnb_amount": 0.1,
        "token_amount": 0.2,
        "block_number": block,
        "block_time": ts,
        "tx_hash": format!("0x{:064x}", id),
        "log_index": 0,
        "price_outlier": false,
        "platform": "fourmeme",
        "quote_token": null
    })
}

fn token_meta_row(addr: &str) -> Value {
    json!({
        "experiment_id": "src1",
        "token_address": addr,
        "token_symbol": "TOK",
        "created_at": "2023-11-14T22:13:20.000Z",
        "raw_api_data": {
            "name": "Tok",
            "totalSupply": 1000000,
            "creator": "0xcreator",
            "txHash": "0xcreate",
            "gradAmtBnb": 20
        },
        "creator_address": "0xcreator",
        "platform": "fourmeme",
        "launch_price_bnb": 0.000001
    })
}

fn seed_source_db(db: &FakeDb) {
    db.set_rows(
        "experiments",
        vec![
            exp_row("src1", json!({})),
            exp_row(
                "exp1",
                json!({
                    "strategyId": "pack1",
                    "platform": "fourmeme",
                    "tradeAmount": 0.1,
                    "backtest": {"sourceExperimentId": "src1", "blockClock": false}
                }),
            ),
        ],
    );
    db.set_rows("strategy_library", vec![pack_row()]);
    db.set_rows("experiment_tokens", vec![token_meta_row("0xtok")]);
    let ticks = vec![
        token_tick(1, "0xtok", "2023-11-14T22:13:20.000Z", 100),
        token_tick(2, "0xtok", "2023-11-14T22:13:21.000Z", 101),
    ];
    db.set_rows("wss_price_ticks", ticks);
}

fn build_app<'a>(
    repo: &'a PostgrestExperimentRepository,
    engine: &'a dyn BacktestEngineRun,
    lock_fs: &'a FakeLockFs,
    lock_proc: &'a FakeLockProc,
    logger: &'a dyn richer_backtest::logging::Logger,
    capture: &'a Capture,
    clock: FixedClock,
) -> BacktestApp<'a> {
    BacktestApp {
        repo,
        engine,
        lock_fs,
        lock_process: lock_proc,
        clock: Box::leak(Box::new(clock)),
        logger,
        output: capture,
        base_config: None,
        env_frozen: false,
    }
}

fn build_engine(
    db: &FakeDb,
    cache_dir: PathBuf,
    logger: Arc<dyn richer_backtest::logging::Logger>,
) -> richer_cli::backtest_prod::ProdBacktestEngine {
    let client = PostgrestBacktestClient::new(make_store(db));
    richer_cli::backtest_prod::ProdBacktestEngine::new(
        Arc::new(FixedClock(1_700_000_000_000)),
        Arc::new(SeqIds::new()),
        None,
        false,
        cache_dir,
        logger,
        client,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
}

fn make_logger(dir: &str) -> (Arc<FileLogger<'static>>, Arc<Capture>) {
    let capture = Arc::new(Capture::default());
    let logger = Arc::new(
        FileLogger::new_owned(
            dir,
            "exp1",
            Arc::new(FixedLogClock(1_700_000_000_000)),
            capture.clone() as Arc<dyn LogOutput>,
        )
        .unwrap(),
    );
    (logger, capture)
}

// ───────────────────────────── adapter query-shape tests ─────────────────────────────

#[test]
fn prod_tick_query_client_shapes_source_and_case() {
    let db = FakeDb::new();
    db.set_rows(
        "wss_price_ticks",
        vec![
            token_tick(10, "0xA", "2023-11-14T22:13:20.000Z", 100),
            token_tick(11, "0xA", "2023-11-14T22:13:21.000Z", 101),
        ],
    );
    db.set_rows(
        "case_ticks",
        vec![json!({
            "id": 5, "collection_id": "case-1", "token_address": "0xA",
            "trade_type": "buy", "trader_address": "0xt", "sender_address": "0xs",
            "price_bnb": 0.5, "price_usd": 1.0, "bnb_amount": 0.1, "token_amount": 0.2,
            "block_number": 100, "block_time": "2023-11-14T22:13:20.000Z",
            "tx_hash": "0x5", "log_index": 0, "price_outlier": false,
            "platform": "fourmeme", "quote_token": null
        })],
    );
    let mut c = PostgrestBacktestClient::new(make_store(&db));
    assert_eq!(c.head_id(None).unwrap(), Some(11.0));
    let probe = build_probe_queries(&["0xA".to_string()], "fourmeme", 10.0);
    let ids = c.probe_chunk(None, "fourmeme", &probe[0]).unwrap();
    assert_eq!(ids, vec![11.0]);
    assert!(c.anchor_exists(None, 10.0).unwrap());
    assert!(!c.anchor_exists(None, 999.0).unwrap());
    let cf = build_count_fetch_queries(&["0xA".to_string()], "fourmeme", 0.0, 11.0);
    let page = c.count_fetch_chunk(None, &cf[0]).unwrap();
    assert_eq!(page.count, Some(2.0));
    assert_eq!(page.data.len(), 2);
    let keyset = build_keyset_query("0xA", "fourmeme", 0.0, 11.0);
    let rows = c.keyset_page(None, &keyset).unwrap();
    assert_eq!(rows.len(), 2);
    // Case table routing + collection_id scope.
    assert_eq!(c.head_id(Some("case-1")).unwrap(), Some(5.0));
    assert!(c.anchor_exists(Some("case-1"), 5.0).unwrap());

    let reqs = db.requests();
    let head = &reqs[0];
    assert!(head.url.contains("wss_price_ticks?"), "{}", head.url);
    assert!(head.url.contains("select=id"), "{}", head.url);
    assert!(head.url.contains("order=id.desc"), "{}", head.url);
    assert!(head.url.contains("limit=1"), "{}", head.url);
    let probe_req = &reqs[1];
    assert!(probe_req.url.contains("platform=eq.fourmeme"), "{}", probe_req.url);
    assert!(!probe_req.url.contains("platform=in."), "{}", probe_req.url);
    assert!(probe_req.url.contains("id=gt.10"), "{}", probe_req.url);
    assert!(!probe_req.url.contains("order="), "{}", probe_req.url);
    let count_req = &reqs[4];
    assert!(count_req.url.contains(&format!("select={}", TICK_SELECT_COLUMNS.replace(", ", "%2C").replace(',', "%2C"))), "{}", count_req.url);
    assert!(count_req.headers.iter().any(|(k, v)| k == "Prefer" && v == "count=exact"), "{:?}", count_req.headers);
    assert!(count_req.url.contains("limit=1000") && !count_req.url.contains("order="), "{}", count_req.url);
    let keyset_req = &reqs[5];
    assert!(keyset_req.url.contains("order=id.asc"), "{}", keyset_req.url);
    assert!(keyset_req.url.contains("limit=500"), "{}", keyset_req.url);
    let case_head = &reqs[6];
    assert!(case_head.url.contains("case_ticks?"), "{}", case_head.url);
    assert!(case_head.url.contains("collection_id=eq.case-1"), "{}", case_head.url);
}

#[test]
fn prod_metadata_window_graduation_tpa_adapters_shapes() {
    let db = FakeDb::new();
    db.set_rows(
        "experiment_tokens",
        vec![json!({"experiment_id":"src1","token_address":"0xA","token_symbol":"A","created_at":"2023-11-14T22:13:20.000Z","raw_api_data":{"totalSupply":1},"creator_address":"0xc","platform":"fourmeme","launch_price_bnb":0.1})],
    );
    db.set_rows("case_collections", vec![json!({"id":"case-1","name":"C1"})]);
    db.set_rows(
        "case_collection_tokens",
        vec![json!({"id":"m1","collection_id":"case-1","token_address":"0xA","platform":"fourmeme","sync_state":"synced","token_meta":{"platform":"fourmeme","blockTimeIso":"2023-11-14T22:13:20.000Z","payload":{"symbol":"A"}}})],
    );
    db.set_rows(
        "wss_events",
        vec![json!({"id":1,"kind":"token_create","platform":"fourmeme","token_address":"0xB","payload":{"symbol":"B"},"block_time":"2023-11-14T22:13:20.000Z"})],
    );
    db.set_rows(
        "case_events",
        vec![json!({"id":2,"collection_id":"case-1","kind":"graduation","platform":"fourmeme","token_address":"0xA","payload":{"blockTimeMs":1700000000000u64,"fundsBnb":20,"quoteToken":null},"block_time":null})],
    );
    db.set_rows("token_profiles", vec![json!({"token_address":"0xA","category":"wash"})]);

    let mut c = PostgrestBacktestClient::new(make_store(&db));
    let src = c.source_experiment_tokens_page("src1", 0, 500).unwrap();
    assert_eq!(src.len(), 1);
    let col = c.case_collection("case-1").unwrap().unwrap();
    assert_eq!(col.get("name").and_then(|v| v.as_str()), Some("C1"));
    let pre = c.case_member_precheck("case-1", 1000).unwrap();
    assert_eq!(pre.len(), 1);
    assert_eq!(c.case_member_count("case-1").unwrap(), Some(1.0));
    let page = c.case_member_page("case-1", 0, 500).unwrap();
    assert_eq!(page.len(), 1);
    let win = c.fetch_window("fourmeme", 1_700_000_000_000.0, 1_700_000_100_000.0).unwrap();
    assert_eq!(win.count, Some(1.0));
    assert_eq!(win.data.len(), 1);
    let grads = c.fetch_batch(Some("case-1"), &["0xA".to_string()]).unwrap();
    assert_eq!(grads.len(), 1);
    let profiles = c.load_token_profiles(&["0xA".to_string()]).unwrap();
    assert_eq!(profiles.len(), 1);

    let reqs = db.requests();
    let src_req = reqs.iter().find(|r| r.url.contains("/rest/v1/experiment_tokens?")).unwrap();
    assert!(src_req.url.contains("experiment_id=eq.src1"), "{}", src_req.url);
    assert!(src_req.url.contains("order=created_at.asc"), "{}", src_req.url);
    assert!(src_req.url.contains("offset=0") && src_req.url.contains("limit=500"), "{}", src_req.url);
    let pre_req = reqs
        .iter()
        .filter(|r| r.url.contains("/rest/v1/case_collection_tokens?"))
        .find(|r| r.url.contains("select=token_address"))
        .unwrap();
    assert!(pre_req.url.contains("collection_id=eq.case-1"), "{}", pre_req.url);
    assert!(pre_req.url.contains("limit=1000") && !pre_req.url.contains("order="), "{}", pre_req.url);
    let count_req = reqs.iter().find(|r| r.method == "HEAD" && r.url.contains("case_collection_tokens")).unwrap();
    assert!(count_req.headers.iter().any(|(k, v)| k == "Prefer" && v == "count=exact"), "{:?}", count_req.headers);
    let page_req = reqs
        .iter()
        .filter(|r| r.url.contains("/rest/v1/case_collection_tokens?"))
        .find(|r| r.url.contains("select=token_address"))
        .map(|r| r)
        .unwrap();
    let _ = page_req;
    let page_req2 = reqs
        .iter()
        .filter(|r| r.url.contains("/rest/v1/case_collection_tokens?"))
        .find(|r| r.url.contains("select=token_address%2Cplatform%2Ctoken_meta"))
        .unwrap();
    assert!(page_req2.url.contains("order=id.asc"), "{}", page_req2.url);
    assert!(page_req2.url.contains("offset=0") && page_req2.url.contains("limit=500"), "{}", page_req2.url);
    let win_req = reqs.iter().find(|r| r.url.contains("/rest/v1/wss_events?")).unwrap();
    assert!(win_req.url.contains("kind=eq.token_create"), "{}", win_req.url);
    assert!(win_req.url.contains("platform=eq.fourmeme"), "{}", win_req.url);
    assert!(win_req.url.contains("block_time=gte."), "{}", win_req.url);
    assert!(win_req.url.contains("block_time=lte."), "{}", win_req.url);
    assert!(win_req.url.contains("limit=1000") && !win_req.url.contains("order="), "{}", win_req.url);
    assert!(win_req.headers.iter().any(|(k, v)| k == "Prefer" && v == "count=exact"), "{:?}", win_req.headers);
    let grad_req = reqs.iter().find(|r| r.url.contains("/rest/v1/case_events?")).unwrap();
    assert!(grad_req.url.contains("collection_id=eq.case-1"), "{}", grad_req.url);
    assert!(grad_req.url.contains("kind=eq.graduation"), "{}", grad_req.url);
    assert!(grad_req.url.contains("token_address=in."), "{}", grad_req.url);
    let prof_req = reqs.iter().find(|r| r.url.contains("/rest/v1/token_profiles?")).unwrap();
    assert!(prof_req.url.contains("token_address=in."), "{}", prof_req.url);
}

#[test]
fn prod_write_sink_and_replay_sink_smoke() {
    let db = FakeDb::new();
    db.set_rows(
        "testsink",
        vec![],
    );
    let store = make_store(&db);
    let client = PostgrestBacktestClient::new(store);
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, _cap) = make_logger("/tmp/richer-m2-prod-unused");
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock.clone(),
        logger,
        client.clone(),
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    // buffered signal insert + update merged into single INSERT on flush.
    let sig = json!({"id":"s1","experiment_id":"exp1","token_address":"0xA","metadata":{"a":1}});
    sink.add_signal_insert(sig);
    sink.add_signal_update(json!("s1"), json!({"executed": true, "metadata": {"a": 2}}));
    assert_eq!(sink.pending_flush_count(), 2);
    sink.flush("exp1").unwrap();
    let sigs = db.rows("strategy_signals");
    assert_eq!(sigs.len(), 1);
    assert_eq!(sigs[0]["executed"], true);
    assert_eq!(sigs[0]["metadata"]["a"], 2);
    // direct token insert duplicate -> 23505 swallowed as success.
    db.set_rows(
        "experiment_tokens",
        vec![json!({"experiment_id":"exp1","token_address":"0xA"})],
    );
    assert!(sink.insert_token_row(json!({"experiment_id":"exp1","token_address":"0xA"})).is_ok());
    // write stats + status payloads.
    sink.update_experiment_status("completed", json!({"status":"completed"})).unwrap();
    sink.write_stats("exp1", json!({"tokenCount":0})).unwrap();
    // stats reads DB trades ordered created_at/id.
    db.set_rows(
        "trades",
        vec![json!({
            "id":"t1","experiment_id":"exp1","token_address":"0xA","trade_direction":"sell",
            "trade_status":"success","input_amount":"0.2","output_amount":"0.1",
            "unit_price":"0.5","created_at":"2023-11-14T22:13:22.000Z",
            "executed_at":"2023-11-14T22:13:22.000Z"
        })],
    );
    let summary: StatsWriteSummary = sink.calculate_stats("exp1").unwrap();
    assert!(summary.stats_json.get("calculatedAt").is_some());
    assert_eq!(summary.stats_json.as_object().unwrap().len(), 9);
    let trade_req = db
        .requests()
        .into_iter()
        .find(|r| r.url.contains("/rest/v1/trades?"))
        .unwrap();
    assert!(trade_req.url.contains("experiment_id=eq.exp1"), "{}", trade_req.url);
    assert!(trade_req.url.contains("order=created_at.asc%2Cid.asc"), "{}", trade_req.url);
    assert!(trade_req.url.contains("offset=0") && trade_req.url.contains("limit=1000"), "{}", trade_req.url);
}

#[test]
fn prod_replay_sink_direct_paths_when_buffer_off() {
    let db = FakeDb::new();
    db.set_rows("experiments", vec![json!({"id":"exp1","status":"initializing"})]);
    let store = make_store(&db);
    let client = PostgrestBacktestClient::new(store);
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, _cap) = make_logger("/tmp/richer-m2-prod-unused");
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock,
        logger,
        client,
        false,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    sink.add_signal_insert(json!({"id":"s1","experiment_id":"exp1","metadata":{"a":1}}));
    sink.add_signal_update(json!("s1"), json!({"executed":true,"metadata":{"a":2}}));
    sink.add_trade_insert(json!({"id":"t1","experiment_id":"exp1"}));
    sink.record_portfolio_snapshot(json!({"experiment_id":"exp1","snapshot_time":"2023-11-14T22:13:20.000Z"}), true);
    sink.add_token_status_update_direct("0xA", "bought");
    sink.flush("exp1").unwrap();
    let signals = db.rows("strategy_signals");
    assert_eq!(signals.len(), 1);
    // Q-WB-OFF: signal updates are silently dropped when buffer disabled.
    assert!(signals[0].get("executed").is_none(), "signals={:?}", signals);
    assert_eq!(db.rows("trades").len(), 1);
    assert_eq!(db.rows("portfolio_snapshots").len(), 1);
    let patches: Vec<String> = db
        .requests()
        .into_iter()
        .filter(|r| r.method == "PATCH" && r.url.contains("experiment_tokens"))
        .map(|r| r.body.unwrap_or_default())
        .collect();
    assert!(patches.iter().any(|b| b.contains("\"bought\"")), "patches={:?}", patches);
    // Direct insert_token_row 23505 swallowed.
    db.set_rows("experiment_tokens", vec![json!({"experiment_id":"exp1","token_address":"0xA"})]);
    assert!(sink.insert_token_row(json!({"experiment_id":"exp1","token_address":"0xA"})).is_ok());
}

// ───────────────────────────── production engine E2E (in-process fake) ─────────────────────────────

#[test]
fn prod_engine_source_experiment_end_to_end() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let cache_dir = tmp_dir("e2e-source");
    let (logger, capture) = make_logger(&tmp_dir("logs-source").display().to_string());
    let engine = build_engine(&db, cache_dir.clone(), logger.clone());
    let repo = PostgrestExperimentRepository {
        store: make_store(&db),
    };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(5555);
    let app = build_app(
        &repo,
        &engine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(1_700_000_000_000),
    );
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());

    let tables = db.snapshot_tables();
    let exp = tables
        .get("experiments")
        .unwrap()
        .iter()
        .find(|r| r["id"] == "exp1")
        .unwrap()
        .clone();
    assert_eq!(exp["status"], "completed");
    let stats = exp.get("stats").expect("stats written");
    let stats_obj = stats.as_object().expect("stats object");
    assert_eq!(stats_obj.len(), 9, "stats={}", stats);
    assert!(stats_obj.contains_key("calculatedAt"));
    assert_eq!(stats_obj["tokenCount"], 1);
    assert!(exp["config"].get("strategyResolved").is_some());

    let signals = tables.get("strategy_signals").cloned().unwrap_or_default();
    assert!(signals.iter().any(|s| s["action"] == "buy"), "signals={:?}", signals);
    assert!(signals.iter().any(|s| s["action"] == "sell"), "signals={:?}\nlogs={}\ntrades={:?}", signals, capture.all_log_text(), tables.get("trades"));
    let trades = tables.get("trades").cloned().unwrap_or_default();
    assert!(trades.iter().any(|t| t["trade_direction"] == "buy"), "trades={:?}", trades);
    assert!(trades.iter().any(|t| t["trade_direction"] == "sell"), "trades={:?}", trades);
    let snapshots = tables.get("portfolio_snapshots").cloned().unwrap_or_default();
    assert!(!snapshots.is_empty(), "snapshots missing");
    let token_rows = tables.get("experiment_tokens").cloned().unwrap_or_default();
    assert!(token_rows.iter().any(|r| r["experiment_id"] == "exp1" && r["token_address"] == "0xtok"), "tokens={:?}", token_rows);

    // Log anchors for runner parity / integrity.
    let logs = capture.all_log_text();
    assert!(logs.contains("策略包解析 | test-pack v1"), "logs={}", logs);
    assert!(logs.contains("📊 回放数据就绪: 2 笔 tick"), "logs={}", logs);
    assert!(logs.contains("✅ 回放完成"), "logs={}", logs);
    assert!(logs.contains("📊 收益统计已写入"), "logs={}", logs);
    assert!(logs.contains("实验终态: completed"), "logs={}", logs);
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
    assert!(!logs.contains("落库失败"), "logs={}", logs);
    assert!(!logs.contains("因子门异常"), "logs={}", logs);

    // Request-sequence assertions: running was written by BacktestApp, final
    // completed/stats by the production sink, no double terminal write.
    let exp_patches: Vec<String> = db
        .requests()
        .into_iter()
        .filter(|r| r.method == "PATCH" && r.url.contains("/rest/v1/experiments?"))
        .map(|r| r.body.unwrap_or_default())
        .collect();
    let running_n = exp_patches.iter().filter(|b| b.contains("\"status\":\"running\"")).count();
    let completed_n = exp_patches.iter().filter(|b| b.contains("\"status\":\"completed\"")).count();
    assert_eq!(running_n, 1, "patches={:?}", exp_patches);
    assert_eq!(completed_n, 1, "patches={:?}", exp_patches);
    assert!(exp_patches.iter().any(|b| b.contains("\"stats\"")), "patches={:?}", exp_patches);
    assert!(exp_patches.iter().any(|b| b.contains("strategyResolved")), "patches={:?}", exp_patches);
    // completed payload has stopped_at; running explicitly nulls stopped_at.
    assert!(exp_patches.iter().any(|b| b.contains("\"status\":\"running\"") && b.contains("\"stopped_at\":null")), "{:?}", exp_patches);
    assert!(exp_patches.iter().any(|b| b.contains("\"status\":\"completed\"") && b.contains("\"stopped_at\"")), "{:?}", exp_patches);
    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn prod_engine_window_channel_end_to_end() {
    let db = FakeDb::new();
    db.set_rows(
        "experiments",
        vec![exp_row(
            "expw",
            json!({
                "strategyId": "pack1",
                "platform": "fourmeme",
                "tradeAmount": 0.1,
                "backtest": {
                    "startTime": "2023-11-14T22:13:00.000Z",
                    "endTime": "2023-11-14T22:14:00.000Z",
                    "cacheEnabled": false,
                    "blockClock": false
                }
            }),
        )],
    );
    db.set_rows("strategy_library", vec![pack_row()]);
    db.set_rows(
        "wss_events",
        vec![json!({
            "id": 7, "kind": "token_create", "platform": "fourmeme",
            "token_address": "0xwin", "block_time": "2023-11-14T22:13:10.000Z",
            "payload": {
                "symbol": "WIN", "name": "Win", "totalSupply": 1000000,
                "creator": "0xcreator", "txHash": "0xcreate", "gradAmtBnb": 20
            }
        })],
    );
    db.set_rows(
        "wss_price_ticks",
        vec![
            token_tick(1, "0xwin", "2023-11-14T22:13:20.000Z", 100),
            token_tick(2, "0xwin", "2023-11-14T22:13:21.000Z", 101),
        ],
    );
    let cache_dir = tmp_dir("e2e-window");
    let (logger, capture) = make_logger(&tmp_dir("logs-window").display().to_string());
    let engine = build_engine(&db, cache_dir.clone(), logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(6001);
    let app = build_app(
        &repo,
        &engine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(1_700_000_000_000),
    );
    let rc = app.run(&BacktestArgs {
        experiment_id: "expw".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let tables = db.snapshot_tables();
    let exp = tables.get("experiments").unwrap().iter().find(|r| r["id"] == "expw").unwrap();
    assert_eq!(exp["status"], "completed");
    assert!(tables.get("trades").cloned().unwrap_or_default().len() >= 2);
    let logs = capture.all_log_text();
    assert!(logs.contains("时间范围通道 token 集 (fourmeme): 窗口 token_create 1 票"), "{}", logs);
    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn prod_engine_case_collection_end_to_end() {
    let db = FakeDb::new();
    db.set_rows(
        "experiments",
        vec![exp_row(
            "expc",
            json!({
                "strategyId": "pack1",
                "platform": "fourmeme",
                "tradeAmount": 0.1,
                "backtest": {"caseCollectionId": "case-1", "blockClock": false}
            }),
        )],
    );
    db.set_rows("strategy_library", vec![pack_row()]);
    db.set_rows("case_collections", vec![json!({"id": "case-1", "name": "C1"})]);
    db.set_rows(
        "case_collection_tokens",
        vec![json!({
            "id": "m1", "collection_id": "case-1", "token_address": "0xcase",
            "platform": "fourmeme", "sync_state": "synced",
            "token_meta": {
                "platform": "fourmeme",
                "blockTimeIso": "2023-11-14T22:13:10.000Z",
                "payload": {
                    "symbol": "CASE", "name": "Case", "totalSupply": 1000000,
                    "creator": "0xcreator", "txHash": "0xcreate", "gradAmtBnb": 20
                }
            }
        })],
    );
    db.set_rows(
        "case_ticks",
        vec![
            json!({
                "id": 1, "collection_id": "case-1", "token_address": "0xcase",
                "trade_type": "buy", "trader_address": "0xtrader", "sender_address": "0xsender",
                "price_bnb": 0.5, "price_usd": 1.0, "bnb_amount": 0.1, "token_amount": 0.2,
                "block_number": 100, "block_time": "2023-11-14T22:13:20.000Z",
                "tx_hash": "0xcase1", "log_index": 0, "price_outlier": false,
                "platform": "fourmeme", "quote_token": null
            }),
            json!({
                "id": 2, "collection_id": "case-1", "token_address": "0xcase",
                "trade_type": "buy", "trader_address": "0xtrader", "sender_address": "0xsender",
                "price_bnb": 0.5, "price_usd": 1.0, "bnb_amount": 0.1, "token_amount": 0.2,
                "block_number": 101, "block_time": "2023-11-14T22:13:21.000Z",
                "tx_hash": "0xcase2", "log_index": 0, "price_outlier": false,
                "platform": "fourmeme", "quote_token": null
            }),
        ],
    );
    db.set_rows("case_events", vec![]);
    let cache_dir = tmp_dir("e2e-case");
    let (logger, capture) = make_logger(&tmp_dir("logs-case").display().to_string());
    let engine = build_engine(&db, cache_dir.clone(), logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(7001);
    let app = build_app(
        &repo,
        &engine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(1_700_000_000_000),
    );
    let rc = app.run(&BacktestArgs {
        experiment_id: "expc".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let tables = db.snapshot_tables();
    let exp = tables.get("experiments").unwrap().iter().find(|r| r["id"] == "expc").unwrap();
    assert_eq!(exp["status"], "completed");
    assert!(tables.get("trades").cloned().unwrap_or_default().len() >= 2);
    assert!(capture.all_log_text().contains("Case 集合通道: C1"));
    // case_ticks channel used; wss_price_ticks never touched.
    assert_eq!(db.request_count_for_table("wss_price_ticks"), 0);
    assert!(db.request_count_for_table("case_ticks") > 0);
    for r in db.requests() {
        if r.url.contains("/rest/v1/case_ticks?") {
            assert!(r.url.contains("collection_id=eq.case-1"), "{}", r.url);
        }
    }
    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn prod_engine_frozen_tick_cache_read_only() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let cache_dir = tmp_dir("frozen-cache");
    let log_dir = tmp_dir("logs-frozen");

    // Warm run (exp1) populates the tick cache for source scope src1.
    let (logger1, cap1) = make_logger(&log_dir.display().to_string());
    let engine1 = build_engine(&db, cache_dir.clone(), logger1.clone());
    let repo1 = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs1 = FakeLockFs::new();
    let lock_proc1 = FakeLockProc::new(8001);
    let app1 = build_app(&repo1, &engine1, &lock_fs1, &lock_proc1, &*logger1, &cap1, FixedClock(1_700_000_000_000));
    assert_eq!(
        app1.run(&BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }),
        0,
        "{}",
        cap1.stderr()
    );
    assert!(db.request_count_for_table("wss_price_ticks") > 0);

    // Second experiment shares source scope, frozen mode, ticks emptied in DB.
    db.push_row(
        "experiments",
        exp_row(
            "expfrozen",
            json!({
                "strategyId": "pack1",
                "platform": "fourmeme",
                "tradeAmount": 0.1,
                "backtest": {
                    "sourceExperimentId": "src1",
                    "frozenTickCache": true,
                    "blockClock": false
                }
            }),
        ),
    );
    db.set_rows("wss_price_ticks", vec![]);
    db.clear_requests();
    let (logger2, cap2) = make_logger(&log_dir.display().to_string());
    let engine2 = build_engine(&db, cache_dir.clone(), logger2.clone());
    let repo2 = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs2 = FakeLockFs::new();
    let lock_proc2 = FakeLockProc::new(8002);
    let app2 = build_app(&repo2, &engine2, &lock_fs2, &lock_proc2, &*logger2, &cap2, FixedClock(1_700_000_000_000));
    let rc = app2.run(&BacktestArgs { experiment_id: "expfrozen".into(), force: false, dry_run: false });
    assert_eq!(rc, 0, "stderr={}", cap2.stderr());
    assert_eq!(db.request_count_for_table("wss_price_ticks"), 0, "frozen run must not query DB ticks");
    let exp = db
        .rows("experiments")
        .into_iter()
        .find(|r| r["id"] == "expfrozen")
        .unwrap();
    assert_eq!(exp["status"], "completed");
    assert!(db.rows("trades").iter().any(|t| t["experiment_id"] == "expfrozen"));
    assert!(cap2.all_log_text().contains("source=frozen"), "{}", cap2.all_log_text());
    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn prod_engine_dry_run_no_writes_and_failures() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let cache_dir = tmp_dir("dry");
    let log_dir = tmp_dir("logs-dry");
    let (logger, capture) = make_logger(&log_dir.display().to_string());
    let engine = build_engine(&db, cache_dir.clone(), logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9001);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: true });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let reqs = db.requests();
    assert!(reqs.iter().all(|r| r.method == "GET" && r.url.contains("strategy_library") || r.url.contains("/experiments?")), "dry-run should only read experiment+pack: {:?}", reqs.iter().map(|r| (r.method.clone(), r.url.clone())).collect::<Vec<_>>());
    assert!(capture.stdout().contains("\"dryRun\":true"), "{}", capture.stdout());
    assert!(db.rows("strategy_signals").is_empty());
    assert!(!lock_fs.contains("/tmp/richer-js-exp-exp1.lock"), "dry-run releases lock");
    let exp = db.rows("experiments").into_iter().find(|r| r["id"] == "exp1").unwrap();
    assert_eq!(exp["status"], "initializing");
    assert!(exp.get("stats").is_none());

    // Invalid config (Gate 0) in dry-run => exit 1, no status write.
    db.push_row("experiments", exp_row("expbad", json!({"preBuyCheck": {"x": 1}})));
    let (logger_b, cap_b) = make_logger(&log_dir.display().to_string());
    let engine_b = build_engine(&db, cache_dir.clone(), logger_b.clone());
    let lock_fs_b = FakeLockFs::new();
    let app_b = build_app(&repo, &engine_b, &lock_fs_b, &lock_proc, &*logger_b, &cap_b, FixedClock(1_700_000_000_000));
    let rc = app_b.run(&BacktestArgs { experiment_id: "expbad".into(), force: false, dry_run: true });
    assert_eq!(rc, 1);
    assert!(cap_b.stderr().contains("启动失败:"), "{}", cap_b.stderr());
    assert!(cap_b.stderr().contains("BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY"), "{}", cap_b.stderr());
    assert!(!lock_fs_b.contains("/tmp/richer-js-exp-expbad.lock"));
    let bad = db.rows("experiments").into_iter().find(|r| r["id"] == "expbad").unwrap();
    assert_eq!(bad["status"], "initializing");
    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn prod_engine_lock_conflict_missing_exp_and_invalid_pack_exit_codes() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let cache_dir = tmp_dir("gate");
    let log_dir = tmp_dir("logs-gate");
    let (logger, capture) = make_logger(&log_dir.display().to_string());
    let engine = build_engine(&db, cache_dir.clone(), logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };

    // Lock conflict: exit 1, no status write / DB mutation.
    let lock_fs = FakeLockFs::new();
    lock_fs.put("/tmp/richer-js-exp-exp1.lock", "{\"pid\":5555,\"cmd\":\"richer-cli backtest -e exp1\"}");
    let lock_proc = FakeLockProc::new(5555);
    lock_proc.set_alive(true);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false });
    assert_eq!(rc, 1);
    assert!(capture.stderr().contains("实验已有活进程在跑（PID 5555）"), "{}", capture.stderr());
    assert_eq!(db.rows("experiments").into_iter().find(|r| r["id"] == "exp1").unwrap()["status"], "initializing");
    assert!(lock_fs.contains("/tmp/richer-js-exp-exp1.lock"));

    // Missing experiment => exit 1 + startup failed payload {status, stopped_at}.
    let lock_fs2 = FakeLockFs::new();
    let proc2 = FakeLockProc::new(5556);
    let app2 = build_app(&repo, &engine, &lock_fs2, &proc2, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc2 = app2.run(&BacktestArgs { experiment_id: "nope".into(), force: false, dry_run: false });
    assert_eq!(rc2, 1);
    let nope = db.rows("experiments").into_iter().find(|r| r["id"] == "nope");
    assert!(nope.is_none(), "missing experiment row must not be created");

    // Invalid pack (missing pack row) => exit 1 + status failed (startup failed payload).
    db.push_row(
        "experiments",
        exp_row("expbadpack", json!({"strategyId": "missing", "backtest": {"sourceExperimentId": "src1"}})),
    );
    let lock_fs3 = FakeLockFs::new();
    let proc3 = FakeLockProc::new(5557);
    let (logger3, cap3) = make_logger(&log_dir.display().to_string());
    let engine3 = build_engine(&db, cache_dir.clone(), logger3.clone());
    let app3 = build_app(&repo, &engine3, &lock_fs3, &proc3, &*logger3, &cap3, FixedClock(1_700_000_000_000));
    let rc3 = app3.run(&BacktestArgs { experiment_id: "expbadpack".into(), force: false, dry_run: false });
    assert_eq!(rc3, 1);
    assert!(cap3.stderr().contains("策略包解析失败（strategyId=missing）"), "{}", cap3.stderr());
    let bad = db.rows("experiments").into_iter().find(|r| r["id"] == "expbadpack").unwrap();
    assert_eq!(bad["status"], "failed");
    assert!(bad.get("stopped_at").is_some());
    assert!(!lock_fs3.contains("/tmp/richer-js-exp-expbadpack.lock"));

    // Non-backtest mode => exit 1, no DB writes.
    db.push_row("experiments", json!({"id": "expvirt", "status": "initializing", "trading_mode": "virtual", "config": {}}));
    let lock_fs4 = FakeLockFs::new();
    let proc4 = FakeLockProc::new(5558);
    let app4 = build_app(&repo, &engine, &lock_fs4, &proc4, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc4 = app4.run(&BacktestArgs { experiment_id: "expvirt".into(), force: false, dry_run: false });
    assert_eq!(rc4, 1);
    assert!(capture.stderr().contains("不是 backtest 模式"));
    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn prod_engine_point_type_anchor_logged() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let mut pack = pack_row();
    pack["definition"]["modules"] = json!({"pointType": "v1"});
    db.set_rows("strategy_library", vec![pack]);
    let cache_dir = tmp_dir("pointtype");
    let (logger, capture) = make_logger(&tmp_dir("logs-pointtype").display().to_string());
    let engine = build_engine(&db, cache_dir.clone(), logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(7777);
    let app = build_app(
        &repo,
        &engine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(1_700_000_000_000),
    );
    let rc = app.run(&BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let logs = capture.all_log_text();
    assert!(logs.contains("策略包解析 | test-pack v1"), "{}", logs);
    assert!(logs.contains("pointType 模块启用 | PT333"), "{}", logs);
    let _ = std::fs::remove_dir_all(&cache_dir);
}

struct FailEngine;
impl BacktestEngineRun for FailEngine {
    fn initialize(&self, _ctx: &richer_cli::backtest::EngineInitContext) -> Result<(), richer_cli::backtest::EngineStartError> {
        Ok(())
    }
    fn start(&self) -> Result<richer_cli::backtest::StartOutcome, richer_cli::backtest::EngineStartError> {
        Ok(richer_cli::backtest::StartOutcome::ReplayFailed("boom".into()))
    }
    fn terminal_status_handled_by_engine(&self) -> bool {
        true
    }
}

#[test]
fn prod_engine_replay_failed_terminal_handled_exit0() {
    let db = FakeDb::new();
    db.set_rows(
        "experiments",
        vec![exp_row("expfail", json!({"strategyId": "pack1"}))],
    );
    let (logger, capture) = make_logger(&tmp_dir("logs-fail").display().to_string());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(8888);
    let app = build_app(
        &repo,
        &FailEngine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(1_700_000_000_000),
    );
    let rc = app.run(&BacktestArgs { experiment_id: "expfail".into(), force: false, dry_run: false });
    // JS parity: replay-internal failure exits 0; sink already wrote terminal status.
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let exp = db.rows("experiments").into_iter().find(|r| r["id"] == "expfail").unwrap();
    assert_eq!(exp["status"], "running", "terminal status owned by engine sink, not BacktestApp");
    assert!(db.rows("strategy_signals").is_empty());
    assert!(db.rows("portfolio_snapshots").is_empty());
}

// ───────────────────────────── real CLI binary over loopback HTTP ─────────────────────────────

#[test]
fn cli_binary_loopback_postgrest_end_to_end() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let server = LoopbackServer::start(db.clone());
    let work = tmp_dir("binary");
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["backtest", "-e", "exp1"])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", "loopback-service-key")
        .output()
        .expect("spawn richer-cli");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={}\nstderr={}", stdout, stderr);

    // Fake PostgREST received real curl requests; writes landed.
    let tables = server.db.snapshot_tables();
    let exp = tables.get("experiments").unwrap().iter().find(|r| r["id"] == "exp1").unwrap();
    assert_eq!(exp["status"], "completed");
    assert_eq!(exp["stats"].as_object().unwrap().len(), 9);
    assert!(tables.get("strategy_signals").cloned().unwrap_or_default().len() >= 2);
    assert!(tables.get("trades").cloned().unwrap_or_default().len() >= 2);
    assert!(!tables.get("portfolio_snapshots").cloned().unwrap_or_default().is_empty());
    // Log file anchors in temp cwd.
    let log_dir = work.join("logs");
    let mut log_text = String::new();
    if let Ok(entries) = std::fs::read_dir(&log_dir) {
        for e in entries.flatten() {
            if let Ok(c) = std::fs::read_to_string(e.path()) {
                log_text.push_str(&c);
            }
        }
    }
    assert!(log_text.contains("策略包解析 | test-pack v1"), "{}", log_text);
    assert!(log_text.contains("收益统计已写入"), "{}", log_text);
    assert!(log_text.contains("实验终态: completed"), "{}", log_text);
    assert!(!log_text.contains("[ERROR]"), "{}", log_text);
    let reqs = server.db.requests();
    assert!(reqs.iter().any(|r| r.url.contains("/rest/v1/experiments?") && r.method == "GET"));
    assert!(reqs.iter().any(|r| r.url.contains("/rest/v1/wss_price_ticks?") && r.url.contains("platform=eq.fourmeme")));
    // Clean up the real lock file (success leaves it for pid-death self-heal).
    let lock_fs = richer_cli::instance_lock::StdLockFs;
    let p = richer_cli::instance_lock::lock_file_path(&lock_fs, "exp1");
    let _ = std::fs::remove_file(p);
    let _ = std::fs::remove_dir_all(&work);
    drop(server);
}

#[test]
fn cli_binary_dry_run_no_writes_loopback() {
    let db = FakeDb::new();
    seed_source_db(&db);
    db.push_row(
        "experiments",
        exp_row(
            "expdry",
            json!({
                "strategyId": "pack1",
                "platform": "fourmeme",
                "tradeAmount": 0.1,
                "backtest": {"sourceExperimentId": "src1", "blockClock": false}
            }),
        ),
    );
    let server = LoopbackServer::start(db.clone());
    let work = tmp_dir("binary-dry");
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["backtest", "-e", "expdry", "--dry-run"])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", "loopback-service-key")
        .output()
        .expect("spawn richer-cli");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={}\nstderr={}", stdout, stderr);
    assert!(stdout.contains("\"dryRun\":true"), "{}", stdout);
    let tables = server.db.snapshot_tables();
    let exp = tables.get("experiments").unwrap().iter().find(|r| r["id"] == "expdry").unwrap();
    assert_eq!(exp["status"], "initializing");
    assert!(exp.get("stats").is_none());
    assert!(tables.get("strategy_signals").cloned().unwrap_or_default().is_empty());
    assert!(tables.get("trades").cloned().unwrap_or_default().is_empty());
    let reqs = server.db.requests();
    assert!(reqs.iter().all(|r| r.method == "GET"), "no writes in dry-run: {:?}", reqs.iter().map(|r| (r.method.clone(), r.url.clone())).collect::<Vec<_>>());
    let lock_fs = richer_cli::instance_lock::StdLockFs;
    let p = richer_cli::instance_lock::lock_file_path(&lock_fs, "expdry");
    let _ = std::fs::remove_file(p);
    let _ = std::fs::remove_dir_all(&work);
    drop(server);
}
