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

use richer_backtest::config::parse_backtest_config;
use richer_backtest::data_sources::MetadataQueryClient;
use richer_backtest::determinism::{Clock, ClockError, ClockSite, IdGenerator, IdKind};
use richer_backtest::init::TpaProfileSource;
use richer_backtest::js_json;
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::prod::{
    init_fa_rosters_and_fresh_profile, FaRosterInit, PostgrestBacktestClient, ProdReplaySink,
};
use richer_backtest::replay::RichFa;
use richer_backtest::replay::{ReplaySink, StatsWriteSummary};
use richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS;
use richer_backtest::tick_cache::sidecar::{GraduationSource, TokenCreateSource};
use richer_backtest::tick_source::{
    build_count_fetch_queries, build_keyset_query, build_probe_queries, TickQueryClient,
};
use richer_cli::backtest::{
    BacktestApp, BacktestArgs, BacktestEngineRun, ExperimentRepository,
    PostgrestExperimentRepository,
};
use richer_strategy::PackRow;
use richer_cli::instance_lock::{LockFs, LockProcess, LockWriteError};
use richer_cli::logger::{FileLogger, LogClock, LogOutput};
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PostgrestStore, RawHttpResponse, RawHttpTransport, SafeCurlTransport,
    SupabaseConfig,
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
    /// `"METHOD table"` -> `(status, message)` error injection.
    fail_requests: BTreeMap<String, (u16, String)>,
    /// `"METHOD table"` -> `(url_substring, status, message)` conditional error injection.
    fail_urls: BTreeMap<String, (String, u16, String)>,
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
    fn fail_request(&self, method: &str, table: &str, status: u16, message: &str) {
        self.with(|s| {
            s.fail_requests.insert(
                format!("{} {}", method.to_ascii_uppercase(), table),
                (status, message.to_string()),
            );
        });
    }
    fn fail_request_matching_url(
        &self,
        method: &str,
        table: &str,
        url_substring: &str,
        status: u16,
        message: &str,
    ) {
        self.with(|s| {
            s.fail_urls.insert(
                format!("{} {}", method.to_ascii_uppercase(), table),
                (url_substring.to_string(), status, message.to_string()),
            );
        });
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
    if let Some((status, message)) = state
        .fail_requests
        .get(&format!("{} {}", method, table))
        .cloned()
    {
        let body = serde_json::to_string(&json!({"message": message}))
            .unwrap_or_else(|_| "{\"message\":\"error\"}".to_string());
        return RawHttpResponse {
            status,
            headers: vec![],
            body: body.into_bytes(),
        };
    }
    if let Some((sub, status, message)) = state
        .fail_urls
        .get(&format!("{} {}", method, table))
        .cloned()
    {
        if req.url.contains(&sub) {
            let body = serde_json::to_string(&json!({"message": message}))
                .unwrap_or_else(|_| "{\"message\":\"error\"}".to_string());
            return RawHttpResponse {
                status,
                headers: vec![],
                body: body.into_bytes(),
            };
        }
    }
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
    repo: &'a dyn richer_cli::backtest::ExperimentRepository,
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

fn build_engine_with_roster(
    db: &FakeDb,
    cache_dir: PathBuf,
    logger: Arc<dyn richer_backtest::logging::Logger>,
    roster_dir: PathBuf,
) -> richer_cli::backtest_prod::ProdBacktestEngine {
    build_engine(db, cache_dir, logger).with_roster_dir(roster_dir)
}

/// Clock recording every consumed `ClockSite`, with a distinct timestamp for
/// `ExperimentConfigUpdatedAt` so tests can prove the writeback reads it.
struct RecordingClock {
    sites: Mutex<Vec<ClockSite>>,
    config_updated_ms: i64,
}

impl RecordingClock {
    fn new() -> Self {
        Self {
            sites: Mutex::new(Vec::new()),
            config_updated_ms: 1_700_000_111_000,
        }
    }
    fn sites(&self) -> Vec<ClockSite> {
        self.sites.lock().unwrap().clone()
    }
    fn count(&self, site: ClockSite) -> usize {
        self.sites().into_iter().filter(|s| *s == site).count()
    }
}

impl Clock for RecordingClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        self.sites.lock().unwrap().push(site);
        if site == ClockSite::ExperimentConfigUpdatedAt {
            Ok(self.config_updated_ms)
        } else {
            Ok(1_700_000_000_000)
        }
    }
}

fn pack_with_buy_condition(condition: &str) -> Value {
    json!({
        "id": "pack1",
        "name": "test-pack",
        "version": 1,
        "definition": {
            "modules": {},
            "buyLegs": [
                {"id": "b0", "priority": 1, "buyPhase": "first", "condition": condition}
            ],
            "sellLegs": [
                {"id": "s0", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true}
            ]
        }
    })
}

fn write_roster(dir: &std::path::Path, file: &str, content: &str) {
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(dir.join(file), content);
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
    assert!(
        prof_req.url.contains("token_address%2Ccategory%2Cprofile%2Cclassified_at%2Ccategory_visible_at")
            || prof_req.url.contains("token_address,category,profile,classified_at,category_visible_at"),
        "N1: JS 5-column select: {}",
        prof_req.url
    );
    assert!(!prof_req.url.contains("limit="), "N1: JS has no limit on token_profiles chunk: {}", prof_req.url);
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
    assert!(
        reqs.iter().all(|r| r.method == "GET"
            && (r.url.contains("/rest/v1/experiments?")
                || r.url.contains("/rest/v1/strategy_library?"))),
        "dry-run should only read experiment+pack: {:?}",
        reqs.iter()
            .map(|r| (r.method.clone(), r.url.clone()))
            .collect::<Vec<_>>()
    );
    assert!(
        !reqs.iter().any(|r| r.url.contains("wss_price_ticks")
            || r.url.contains("wss_events")
            || r.url.contains("experiment_tokens")
            || r.url.contains("token_profiles")
            || r.url.contains("strategy_signals")
            || r.url.contains("trades")
            || r.url.contains("gmgn_wallet_profiles")
            || r.url.contains("/wallets?")),
        "dry-run must not read ticks/metadata/rosters: {:?}",
        reqs.iter()
            .map(|r| (r.method.clone(), r.url.clone()))
            .collect::<Vec<_>>()
    );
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
    assert!(
        reqs.iter().all(|r| r.method == "GET"
            && (r.url.contains("/rest/v1/experiments?")
                || r.url.contains("/rest/v1/strategy_library?"))),
        "no writes / no ticks/metadata/roster reads in dry-run: {:?}",
        reqs.iter()
            .map(|r| (r.method.clone(), r.url.clone()))
            .collect::<Vec<_>>()
    );
    assert!(!reqs.iter().any(|r| r.url.contains("wss_price_ticks")
        || r.url.contains("wss_events")
        || r.url.contains("experiment_tokens")
        || r.url.contains("token_profiles")
        || r.url.contains("strategy_signals")
        || r.url.contains("trades")
        || r.url.contains("gmgn_wallet_profiles")
        || r.url.contains("/wallets?")));
    let lock_fs = richer_cli::instance_lock::StdLockFs;
    let p = richer_cli::instance_lock::lock_file_path(&lock_fs, "expdry");
    let _ = std::fs::remove_file(p);
    let _ = std::fs::remove_dir_all(&work);
    drop(server);
}

// ───────────────────────────── B1: FA rosters / fresh wallet profiles in prod init ─────────────────────────────

fn famous_tick(id: i64, token: &str, ts: &str, block: i64, wallet: &str, price: f64) -> Value {
    json!({
        "id": id,
        "token_address": token,
        "trade_type": "buy",
        "trader_address": wallet,
        "sender_address": wallet,
        "price_bnb": price,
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

fn run_famous_case(with_roster: bool) -> (Vec<Value>, Vec<Value>, String) {
    let famous = "0xfamous0000000000000000000000000000000001";
    let db = FakeDb::new();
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
    db.set_rows("strategy_library", vec![pack_with_buy_condition("famousHoldSharePct > 0")]);
    db.set_rows("experiment_tokens", vec![token_meta_row("0xtok")]);
    db.set_rows(
        "wss_price_ticks",
        vec![
            famous_tick(1, "0xtok", "2023-11-14T22:13:20.000Z", 100, famous, 0.5),
            famous_tick(2, "0xtok", "2023-11-14T22:13:21.000Z", 101, famous, 0.6),
        ],
    );
    let roster_dir = tmp_dir(if with_roster { "rosters-famous" } else { "rosters-empty" });
    if with_roster {
        write_roster(
            &roster_dir,
            "famous-copy-wallets.json",
            &format!(r#"{{"wallets":["{}"]}}"#, famous),
        );
    }
    let cache_dir = tmp_dir(if with_roster { "e2e-famous" } else { "e2e-nofamous" });
    let (logger, capture) = make_logger(&tmp_dir("logs-famous").display().to_string());
    let engine = build_engine_with_roster(&db, cache_dir, logger.clone(), roster_dir);
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9101);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let logs = capture.all_log_text();
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
    (db.rows("strategy_signals"), db.rows("trades"), logs)
}

#[test]
fn prod_engine_loads_famous_roster_for_factors() {
    let (signals_with, trades_with, logs_with) = run_famous_case(true);
    // Tamper-style lock: deleting the roster-loading step from initialize makes
    // this arm behave like the control below (zero buy signals).
    assert!(
        signals_with
            .iter()
            .any(|s| s["action"] == "buy" && s["token_address"] == "0xtok"),
        "expected famousHoldSharePct>0 buy signal with famous roster; signals={:?}\nlogs={}",
        signals_with,
        logs_with
    );
    assert!(
        trades_with.iter().any(|t| t["trade_direction"] == "buy"),
        "expected buy trade with famous roster; trades={:?}\nlogs={}",
        trades_with,
        logs_with
    );
    assert!(
        logs_with.contains("加载极著名钱包名单: 1 个"),
        "roster loaded log missing: {}",
        logs_with
    );

    // Control: identical ticks/pack with an empty roster dir => no famous
    // holders => famousHoldSharePct == 0 => no buy signal/trade.
    let (signals_without, trades_without, logs_without) = run_famous_case(false);
    assert!(
        !signals_without
            .iter()
            .any(|s| s["action"] == "buy" && s["token_address"] == "0xtok"),
        "expected zero famous buy signal without roster; signals={:?}\nlogs={}",
        signals_without,
        logs_without
    );
    assert!(
        !trades_without.iter().any(|t| t["trade_direction"] == "buy"),
        "expected zero buy trades without roster; trades={:?}",
        trades_without
    );
}

#[test]
fn prod_engine_fresh_wallet_profiles_loaded_and_failure_fail_fast() {
    // Success path: the fresh-wallet DB query is issued during initialize.
    let db = FakeDb::new();
    seed_source_db(&db);
    db.set_rows(
        "gmgn_wallet_profiles",
        vec![
            json!({"address": "0xwatched", "winrate": 0.5}),
            json!({"address": "0xzero", "winrate": 0}),
        ],
    );
    let cache_dir = tmp_dir("e2e-fresh-ok");
    let (logger, capture) = make_logger(&tmp_dir("logs-fresh-ok").display().to_string());
    let engine = build_engine(&db, cache_dir, logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9102);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let reqs = db.requests();
    let fresh_req = reqs
        .iter()
        .find(|r| r.url.contains("/rest/v1/gmgn_wallet_profiles?"))
        .unwrap_or_else(|| panic!("no gmgn_wallet_profiles request: {:?}", reqs.iter().map(|r| r.url.clone()).collect::<Vec<_>>()));
    assert_eq!(fresh_req.method, "GET");
    assert!(fresh_req.url.contains("select=address"), "{}", fresh_req.url);
    assert!(fresh_req.url.contains("order=address.asc"), "{}", fresh_req.url);
    assert!(fresh_req.url.contains("limit=1000"), "{}", fresh_req.url);

    // Failure path: fresh profile load failure is startup fail-fast (throw).
    let db_fail = FakeDb::new();
    seed_source_db(&db_fail);
    db_fail.fail_request("GET", "gmgn_wallet_profiles", 500, "fresh db down");
    let cache_dir_fail = tmp_dir("e2e-fresh-fail");
    let (logger_fail, capture_fail) = make_logger(&tmp_dir("logs-fresh-fail").display().to_string());
    let engine_fail = build_engine(&db_fail, cache_dir_fail, logger_fail.clone());
    let repo_fail = PostgrestExperimentRepository { store: make_store(&db_fail) };
    let lock_fs_fail = FakeLockFs::new();
    let lock_proc_fail = FakeLockProc::new(9103);
    let app_fail = build_app(
        &repo_fail,
        &engine_fail,
        &lock_fs_fail,
        &lock_proc_fail,
        &*logger_fail,
        &capture_fail,
        FixedClock(1_700_000_000_000),
    );
    let rc_fail = app_fail.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc_fail, 1);
    let err_text = capture_fail.stderr();
    assert!(
        err_text.contains(
            "新钱包画像集注入失败（freshWalletHoldPct 依赖）: gmgn_wallet_profiles 加载失败: fresh db down"
        ),
        "stderr={}",
        err_text
    );
    let exp_fail = db_fail
        .rows("experiments")
        .into_iter()
        .find(|r| r["id"] == "exp1")
        .unwrap();
    assert_eq!(exp_fail["status"], "failed");
    assert!(exp_fail.get("stopped_at").is_some());
    assert!(db_fail.rows("strategy_signals").is_empty());
    assert!(db_fail.rows("trades").is_empty());
}

// ───────────────────────────── B2: config.strategyResolved writeback ─────────────────────────────

#[test]
fn prod_engine_config_writeback_exists_then_patch_with_clock_updated_at() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let cache_dir = tmp_dir("e2e-b2");
    let (logger, capture) = make_logger(&tmp_dir("logs-b2").display().to_string());
    let clock = Arc::new(RecordingClock::new());
    let client = PostgrestBacktestClient::new(make_store(&db));
    let engine = richer_cli::backtest_prod::ProdBacktestEngine::new(
        clock.clone(),
        Arc::new(SeqIds::new()),
        None,
        false,
        cache_dir,
        logger.clone(),
        client,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9201);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());

    let reqs = db.requests();
    let exists_idx = reqs
        .iter()
        .enumerate()
        .find(|(_, r)| {
            r.method == "GET"
                && r.url.contains("/rest/v1/experiments?")
                && r.url.contains("select=id")
                && r.url.contains("id=eq.exp1")
        })
        .map(|(i, _)| i)
        .unwrap_or_else(|| {
            panic!(
                "missing exists() GET before PATCH: {:?}",
                reqs.iter()
                    .map(|r| (r.method.clone(), r.url.clone(), r.body.clone()))
                    .collect::<Vec<_>>()
            )
        });
    let (wb_idx, wb_req) = reqs
        .iter()
        .enumerate()
        .find(|(_, r)| {
            r.method == "PATCH"
                && r.url.contains("/rest/v1/experiments?")
                && r.body
                    .as_deref()
                    .map(|b| b.contains("strategyResolved"))
                    .unwrap_or(false)
        })
        .unwrap_or_else(|| panic!("missing strategyResolved PATCH"));
    assert!(
        exists_idx < wb_idx,
        "exists GET must precede PATCH (exists_idx={exists_idx}, wb_idx={wb_idx})"
    );
    let body: Value = serde_json::from_str(wb_req.body.as_deref().unwrap_or("{}")).unwrap();
    let obj = body.as_object().expect("PATCH body object");
    assert_eq!(obj.len(), 2, "JS updateConfig patch keys must be exactly config+updated_at: {body}");
    assert!(obj.contains_key("config"));
    assert!(obj.get("config").and_then(|c| c.get("strategyResolved")).is_some());
    // RecordingClock uses a distinct ms for ExperimentConfigUpdatedAt.
    assert_eq!(
        obj.get("updated_at").and_then(|v| v.as_str()),
        Some("2023-11-14T22:15:11.000Z")
    );
    assert_eq!(clock.count(ClockSite::ExperimentConfigUpdatedAt), 1);
    assert_eq!(clock.count(ClockSite::StrategyResolvedAt), 1);
}

struct DeleteExpBeforeWriteback<'a> {
    inner: &'a PostgrestExperimentRepository,
    db: FakeDb,
    exp_id: String,
}

impl richer_cli::backtest::ExperimentRepository for DeleteExpBeforeWriteback<'_> {
    fn load_experiment(
        &self,
        id: &str,
    ) -> Result<Option<richer_cli::backtest::ExperimentRecord>, String> {
        self.inner.load_experiment(id)
    }
    fn update_status(
        &self,
        id: &str,
        update: &richer_cli::backtest::StatusUpdate,
    ) -> Result<(), String> {
        self.inner.update_status(id, update)
    }
    fn load_strategy_pack(
        &self,
        strategy_id: &str,
    ) -> Result<Option<PackRow>, String> {
        self.inner.load_strategy_pack(strategy_id)
    }
    fn update_config(
        &self,
        id: &str,
        config: &Value,
        clock: &dyn Clock,
    ) -> Result<(), String> {
        let exp_id = self.exp_id.clone();
        self.db.with(|s| {
            if let Some(rows) = s.tables.get_mut("experiments") {
                rows.retain(|r| r.get("id").and_then(|v| v.as_str()) != Some(exp_id.as_str()));
            }
        });
        self.inner.update_config(id, config, clock)
    }
}

#[test]
fn prod_config_writeback_exists_missing_and_clock_not_consumed() {
    // Direct repo: existing row => exists GET then PATCH with Clock updated_at.
    let db = FakeDb::new();
    db.set_rows("experiments", vec![exp_row("exp1", json!({}))]);
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let clock = RecordingClock::new();
    assert_eq!(
        repo.update_config("exp1", &json!({"x": 1}), &clock),
        Ok(())
    );
    let sites = clock.sites();
    assert_eq!(sites, vec![ClockSite::ExperimentConfigUpdatedAt]);
    let reqs = db.requests();
    assert_eq!(reqs.len(), 2, "exists GET + PATCH: {:?}", reqs.iter().map(|r| (r.method.clone(), r.url.clone())).collect::<Vec<_>>());
    assert_eq!(reqs[0].method, "GET");
    assert_eq!(reqs[1].method, "PATCH");
    let patch: Value = serde_json::from_str(reqs[1].body.as_deref().unwrap_or("{}")).unwrap();
    assert_eq!(
        patch,
        json!({
            "config": {"x": 1},
            "updated_at": "2023-11-14T22:15:11.000Z"
        })
    );
    let row = db.rows("experiments").into_iter().find(|r| r["id"] == "exp1").unwrap();
    assert_eq!(row["updated_at"], "2023-11-14T22:15:11.000Z");
    assert_eq!(row["config"]["x"], 1);

    // Missing experiment => Err("实验不存在"), no PATCH, Clock not consumed.
    db.clear_requests();
    let clock_missing = RecordingClock::new();
    assert_eq!(
        repo.update_config("missing", &json!({"x": 1}), &clock_missing),
        Err("实验不存在".to_string())
    );
    assert_eq!(clock_missing.sites(), Vec::new());
    let reqs_missing = db.requests();
    assert_eq!(reqs_missing.len(), 1);
    assert_eq!(reqs_missing[0].method, "GET");
    assert!(reqs_missing[0].url.contains("select=id"), "{}", reqs_missing[0].url);

    // exists() query error => JS `exists` swallows error to false => 实验不存在,
    // no PATCH, no Clock consumption.
    let db_err = FakeDb::new();
    db_err.set_rows("experiments", vec![exp_row("exp1", json!({}))]);
    db_err.fail_request("GET", "experiments", 500, "exists boom");
    let repo_err = PostgrestExperimentRepository { store: make_store(&db_err) };
    let clock_err = RecordingClock::new();
    assert_eq!(
        repo_err.update_config("exp1", &json!({"x": 1}), &clock_err),
        Err("实验不存在".to_string())
    );
    assert_eq!(clock_err.sites(), Vec::new());
    let reqs_err = db_err.requests();
    assert_eq!(reqs_err.len(), 1);
    assert_eq!(reqs_err[0].method, "GET");

    // Engine best-effort path: `实验不存在` warns but startup continues (exit 0,
    // no strategyResolved PATCH, Clock site not consumed).
    let db_run = FakeDb::new();
    seed_source_db(&db_run);
    let cache_dir = tmp_dir("e2e-b2-missing");
    let (logger, capture) = make_logger(&tmp_dir("logs-b2-missing").display().to_string());
    let clock_run = Arc::new(RecordingClock::new());
    let client = PostgrestBacktestClient::new(make_store(&db_run));
    let engine = richer_cli::backtest_prod::ProdBacktestEngine::new(
        clock_run.clone(),
        Arc::new(SeqIds::new()),
        None,
        false,
        cache_dir,
        logger.clone(),
        client,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    let inner_repo = PostgrestExperimentRepository { store: make_store(&db_run) };
    let wrapper = DeleteExpBeforeWriteback {
        inner: &inner_repo,
        db: db_run.clone(),
        exp_id: "exp1".to_string(),
    };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9202);
    let app = build_app(&wrapper, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let logs = capture.all_log_text();
    assert!(
        logs.contains("strategyResolved 审计写回失败（不影响启动）: 实验不存在"),
        "logs={}",
        logs
    );
    assert_eq!(clock_run.count(ClockSite::ExperimentConfigUpdatedAt), 0);
    assert!(
        !db_run.requests().iter().any(|r| r.method == "PATCH"
            && r.body
                .as_deref()
                .map(|b| b.contains("strategyResolved"))
                .unwrap_or(false)),
        "missing experiment must not PATCH strategyResolved"
    );
}

#[test]
fn prod_engine_gang_meta_e1_recheck_precedes_config_writeback() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let mut gang_meta = token_meta_row("0xgangtok");
    gang_meta["platform"] = json!("gang");
    db.set_rows("experiment_tokens", vec![gang_meta]);
    let cache_dir = tmp_dir("e2e-gang-e1");
    let (logger, capture) = make_logger(&tmp_dir("logs-gang-e1").display().to_string());
    let engine = build_engine(&db, cache_dir, logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9203);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 1);
    assert!(capture.stderr().contains("gang"), "stderr={}", capture.stderr());
    let reqs = db.requests();
    assert!(
        !reqs.iter().any(|r| r.method == "GET"
            && r.url.contains("/rest/v1/experiments?")
            && r.url.contains("select=id")),
        "exists GET should not run after E1 gang recheck failure"
    );
    assert!(
        !reqs.iter().any(|r| r.method == "PATCH"
            && r.body
                .as_deref()
                .map(|b| b.contains("strategyResolved"))
                .unwrap_or(false)),
        "E1 gang recheck failure must precede strategyResolved PATCH"
    );
    let exp = db.rows("experiments").into_iter().find(|r| r["id"] == "exp1").unwrap();
    assert_eq!(exp["status"], "failed");
    assert!(exp.get("stopped_at").is_some());
}

// ───────────────────────────── B1 roster loader semantics / boundaries ─────────────────────────────

fn init_rich_fa_for_test(
    db: &FakeDb,
    roster_dir: &std::path::Path,
    config_json: &str,
    logger: &RecordingLogger,
    sleeper: &dyn richer_backtest::runtime::Sleeper,
) -> Result<RichFa, String> {
    let cfg_js = js_json::parse_json(config_json).expect("config json");
    let cfg = parse_backtest_config(&cfg_js, None, false).expect("parse config");
    let fa = RichFa::from_backtest(&cfg, &cfg.ws_config);
    let store = make_store(db);
    let init = FaRosterInit {
        roster_dir,
        store: &store,
        ws_config: &cfg.ws_config,
        logger,
        experiment_id: Some("exp1"),
        sleeper,
    };
    init_fa_rosters_and_fresh_profile(&fa, &init)?;
    Ok(fa)
}

const ROSTER_TEST_CONFIG: &str = r#"{"platform":"fourmeme","strategyId":"p","tradeAmount":0.1,"backtest":{"sourceExperimentId":"src1"}}"#;

#[test]
fn prod_fa_roster_init_semantics_and_boundaries() {
    // ── Scenario A: all loaders in JS order + merged semantics ──
    let db = FakeDb::new();
    db.set_rows(
        "gmgn_wallet_profiles",
        vec![
            json!({"address": "0xFreshLower", "winrate": "0.25"}),
            json!({"address": "0xZeroWr", "winrate": 0}),
            json!({"address": "0xBadWr", "winrate": "abc"}),
        ],
    );
    db.set_rows(
        "wallets",
        vec![
            json!({"id": 1, "address": "0xSmartBotA", "chain": "bsc", "category": "smart_bot", "token_count": 10}),
            json!({"id": 2, "address": "0xSmartBotB", "chain": "bsc", "category": "other", "token_count": 10}),
            json!({"id": 3, "address": "0xSmartBotC", "chain": "bsc", "category": "smart_bot", "token_count": 10}),
            json!({"id": 4, "address": "0xSniperHi", "chain": "bsc", "category": "other", "token_count": 50}),
            json!({"id": 5, "address": "0xSniperLo", "chain": "bsc", "category": "other", "token_count": 49}),
        ],
    );
    let dir_a = tmp_dir("roster-a");
    write_roster(&dir_a, "copy-wallet-roster.json", r#"{"wallets":[{"address":"0xCopy"}],"generatedAt":"t"}"#);
    write_roster(
        &dir_a,
        "famous-copy-wallets.json",
        r#"{"wallets":["0xFamous1","0xFamous2",""],"behavior":{"0xfamous1":"swing","0xfamous2":"unknown","0xghost":"scalper"}}"#,
    );
    write_roster(&dir_a, "notorious-wallets.json", r#"{"wallets":["0xNoto"]}"#);
    write_roster(&dir_a, "smartmoney-accum.json", r#"{"sources":{"smartmoney":{"0xSmart":{"k":1}}},"snapshots":3}"#);
    write_roster(&dir_a, "machine-wallets.json", r#"{"wallets":["0xMachine"],"version":2}"#);
    write_roster(&dir_a, "gmgn-profiled-wallets.json", r#"{"wallets":[{"address":"0xProfiled"}]}"#);
    write_roster(&dir_a, "sybil-clusters.json", r#"{"wallets":["0xSybilMain"]}"#);
    write_roster(&dir_a, "sybil-clusters-manual.json", r#"{"wallets":["0xSybilManual"]}"#);
    write_roster(&dir_a, "cheat-crew-wallets.json", r#"{"wallets":["0xCheatStr",{"address":"0xCheatObj","role":"notes"}]}"#);

    let logger_a = RecordingLogger::new();
    let sleeper_a = richer_backtest::runtime::NoopSleeper;
    let fa_a = init_rich_fa_for_test(&db, &dir_a, ROSTER_TEST_CONFIG, &logger_a, &sleeper_a).unwrap();
    {
        let handle = fa_a.inner().shared_handle();
        let g = handle.lock().unwrap();
        assert!(g.fresh_profiles_injected);
        let wr = |k: &str| g.fresh_wallet_winrates.get(k).copied();
        assert_eq!(wr("0xfreshlower"), Some(0.25));
        assert_eq!(wr("0xzerowr"), Some(0.0));
        assert_eq!(wr("0xbadwr"), Some(0.0));
        let sb = g.smart_bot_wallets.as_ref().expect("smartBot loaded");
        assert!(sb.contains("0xSmartBotA") && !sb.contains("0xSmartBotB") && sb.contains("0xSmartBotC"));
        let sn = g.sniper_wallets.as_ref().expect("sniper loaded");
        assert!(sn.contains("0xSniperHi") && !sn.contains("0xSniperLo"));
        assert_eq!(
            g.copy_wallets.as_ref().map(|s| s.iter().cloned().collect::<Vec<_>>()),
            Some(vec!["0xcopy".to_string()])
        );
        assert_eq!(
            g.famous_copy_wallets.as_ref().map(|s| s.iter().cloned().collect::<Vec<_>>()),
            Some(vec!["0xfamous1".to_string(), "0xfamous2".to_string()])
        );
        assert_eq!(
            g.famous_behavior_groups.as_ref().map(|m| m.get("0xfamous1").cloned()),
            Some(Some("swing".to_string()))
        );
        assert_eq!(
            g.famous_behavior_groups.as_ref().map(|m| m.len()),
            Some(1),
            "unknown group skipped + out-of-roster ignored"
        );
        assert_eq!(g.notorious_wallets.as_ref().map(|s| s.len()), Some(1));
        assert_eq!(
            g.smart_money_wallets.as_ref().map(|s| s.iter().cloned().collect::<Vec<_>>()),
            Some(vec!["0xsmart".to_string()])
        );
        assert_eq!(
            g.machine_wallets.as_ref().map(|s| s.iter().cloned().collect::<Vec<_>>()),
            Some(vec!["0xmachine".to_string()])
        );
        assert_eq!(
            g.gmgn_profiled_wallets.as_ref().map(|s| s.iter().cloned().collect::<Vec<_>>()),
            Some(vec!["0xprofiled".to_string()])
        );
        let sybil: Vec<String> = g
            .sybil_cluster_wallets
            .as_ref()
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        assert!(sybil.contains(&"0xsybilmain".to_string()));
        assert!(sybil.contains(&"0xsybilmanual".to_string()));
        let cheat: Vec<String> = g
            .cheat_crew_wallets
            .as_ref()
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        assert!(cheat.contains(&"0xcheatstr".to_string()));
        assert!(cheat.contains(&"0xcheatobj".to_string()));
    }
    let msgs_a: Vec<String> = logger_a.messages().into_iter().map(|(_, m)| m).collect();
    assert!(msgs_a.iter().any(|m| m.contains("加载极著名钱包名单: 2 个")), "{:?}", msgs_a);
    assert!(msgs_a.iter().any(|m| m.contains("加载 famous 行为分组: 1 个钱包")), "{:?}", msgs_a);
    assert!(
        msgs_a
            .iter()
            .any(|m| m.contains("0xghost") && m.contains("不在名单 wallets 里（忽略）")),
        "{:?}",
        msgs_a
    );
    assert!(logger_a.entries().iter().all(|(lvl, _, _, _)| *lvl != LogLevel::Error));

    let reqs_a = db.requests();
    let sb_req = reqs_a
        .iter()
        .find(|r| r.url.contains("/rest/v1/wallets?") && r.url.contains("category=eq.smart_bot"))
        .expect("smart_bot wallets query");
    assert!(sb_req.url.contains("chain=eq.bsc"), "{}", sb_req.url);
    assert!(sb_req.url.contains("id=gt.0") && sb_req.url.contains("order=id.asc") && sb_req.url.contains("limit=1000"), "{}", sb_req.url);
    assert!(sb_req.url.contains("select=id%2Caddress"), "{}", sb_req.url);
    let sn_req = reqs_a
        .iter()
        .find(|r| r.url.contains("/rest/v1/wallets?") && r.url.contains("token_count=gte.50"))
        .expect("sniper wallets query");
    assert!(sn_req.url.contains("chain=eq.bsc"), "{}", sn_req.url);
    assert!(sn_req.url.contains("category=") == false, "{}", sn_req.url);

    // ── Scenario B: illegal behavior group id => loader throws, helper warns
    // fail-open and leaves behavior groups unset (JS semantics). ──
    let dir_b = tmp_dir("roster-b");
    write_roster(
        &dir_b,
        "famous-copy-wallets.json",
        r#"{"wallets":["0xa"],"behavior":{"0xa":"badgroup"}}"#,
    );
    let logger_b = RecordingLogger::new();
    let fa_b = init_rich_fa_for_test(&db, &dir_b, ROSTER_TEST_CONFIG, &logger_b, &sleeper_a).unwrap();
    {
        let handle = fa_b.inner().shared_handle();
        let g = handle.lock().unwrap();
        assert!(g.famous_copy_wallets.as_ref().map(|s| s.contains("0xa")).unwrap_or(false));
        assert!(g.famous_behavior_groups.is_none(), "failed loader must not set groups");
    }
    let text_b: String = logger_b.entries().into_iter().map(|(_, _, _, m)| m).collect::<Vec<_>>().join("\n");
    assert!(text_b.contains("famous 行为分组加载失败(fail-open, 分组命中因子恒 0 / null):"), "{}", text_b);
    assert!(text_b.contains("不在定义里"), "{}", text_b);

    // ── Scenario C: missing files => famous/... Some(empty) fail-open;
    // copy-wallet-roster missing => None fail-closed. ──
    let dir_c = tmp_dir("roster-c");
    let logger_c = RecordingLogger::new();
    let db_c = FakeDb::new();
    let fa_c = init_rich_fa_for_test(&db_c, &dir_c, ROSTER_TEST_CONFIG, &logger_c, &sleeper_a).unwrap();
    {
        let handle = fa_c.inner().shared_handle();
        let g = handle.lock().unwrap();
        assert!(g.copy_wallets.is_none(), "copy roster missing => fail-closed None");
        assert!(g.famous_copy_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
        assert!(g.famous_behavior_groups.as_ref().map(|m| m.is_empty()).unwrap_or(false));
        assert!(g.notorious_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
        assert!(g.smart_money_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
        assert!(g.machine_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
        assert!(g.sybil_cluster_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
        assert!(g.cheat_crew_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
        assert!(g.sniper_wallets.as_ref().map(|s| s.is_empty()).unwrap_or(false));
    }
    let text_c: String = logger_c.entries().into_iter().map(|(_, _, _, m)| m).collect::<Vec<_>>().join("\n");
    assert!(text_c.contains("跟单簇名单加载失败(fail-closed, maxCopyWalletHolderCircPct 将恒 null=门拦)"), "{}", text_c);

    // ── Scenario D: malformed sybil manual leaves main roster assigned before
    // throwing (JS order), helper warns fail-open. ──
    let dir_d = tmp_dir("roster-d");
    write_roster(&dir_d, "sybil-clusters.json", r#"{"wallets":["0xMainOnly"]}"#);
    write_roster(&dir_d, "sybil-clusters-manual.json", r#"{"wallets":"bad"}"#);
    let logger_d = RecordingLogger::new();
    let fa_d = init_rich_fa_for_test(&db, &dir_d, ROSTER_TEST_CONFIG, &logger_d, &sleeper_a).unwrap();
    {
        let handle = fa_d.inner().shared_handle();
        let g = handle.lock().unwrap();
        let sybil: Vec<String> = g
            .sybil_cluster_wallets
            .as_ref()
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        assert_eq!(sybil, vec!["0xmainonly".to_string()]);
    }
    let text_d: String = logger_d.entries().into_iter().map(|(_, _, _, m)| m).collect::<Vec<_>>().join("\n");
    assert!(text_d.contains("sybil 大簇名单加载失败(fail-open, sybilClusterHolderCircPct 恒 0=裸比较放行):"), "{}", text_d);
    assert!(text_d.contains("manual 名单 schema 不符"), "{}", text_d);

    // ── Scenario E: DB failure + retry (4 attempts, 2s/4s/6s sleeps) =>
    // fail-open warn, rosters stay unset (null semantics). ──
    let db_e = FakeDb::new();
    db_e.fail_request("GET", "wallets", 500, "wallets down");
    let logger_e = RecordingLogger::new();
    let sleeper_e = richer_backtest::runtime::RecordingSleeper::new();
    let fa_e = init_rich_fa_for_test(&db_e, &dir_c, ROSTER_TEST_CONFIG, &logger_e, &sleeper_e).unwrap();
    {
        let handle = fa_e.inner().shared_handle();
        let g = handle.lock().unwrap();
        assert!(g.smart_bot_wallets.is_none());
        assert!(g.sniper_wallets.is_none());
        assert!(g.fresh_profiles_injected, "fresh profiles still loaded before rosters");
    }
    assert_eq!(
        sleeper_e.recorded(),
        vec![2000, 4000, 6000, 2000, 4000, 6000],
        "3 retries per loader (smart_bot then sniper), 2s/4s/6s"
    );
    let text_e: String = logger_e.entries().into_iter().map(|(_, _, _, m)| m).collect::<Vec<_>>().join("\n");
    assert!(text_e.contains("smart_bot 名单分页查询失败 1/4: wallets down，重试..."), "{}", text_e);
    assert!(text_e.contains("smart_bot 名单加载失败(fail-open): wallets down"), "{}", text_e);
    assert!(text_e.contains("sniper 名单加载失败(fail-open, sniperHolderShare 将恒 null): wallets down"), "{}", text_e);

    // ── Scenario F: fresh wallet load error is fail-fast Err (exact JS wrap). ──
    let db_f = FakeDb::new();
    db_f.fail_request("GET", "gmgn_wallet_profiles", 500, "fresh down");
    let logger_f = RecordingLogger::new();
    let err = match init_rich_fa_for_test(&db_f, &dir_c, ROSTER_TEST_CONFIG, &logger_f, &sleeper_a) {
        Ok(_) => panic!("fresh profile load failure must fail-fast"),
        Err(e) => e,
    };
    assert_eq!(
        err,
        "新钱包画像集注入失败（freshWalletHoldPct 依赖）: gmgn_wallet_profiles 加载失败: fresh down"
    );
    assert_eq!(db_f.requests().len(), 1, "fail-fast before roster DB queries");

    // ── Scenario G: smartBotCategory override from wsConfig.factorParams. ──
    let db_g = FakeDb::new();
    db_g.set_rows(
        "wallets",
        vec![json!({"id": 7, "address": "0xCustomBot", "chain": "bsc", "category": "custom_cat", "token_count": 1})],
    );
    let logger_g = RecordingLogger::new();
    let config_g = r#"{"platform":"fourmeme","strategyId":"p","tradeAmount":0.1,"backtest":{"sourceExperimentId":"src1"},"fourmemeWs":{"factorParams":{"smartBotCategory":"custom_cat"}}}"#;
    let fa_g = init_rich_fa_for_test(&db_g, &dir_c, config_g, &logger_g, &sleeper_a).unwrap();
    {
        let handle = fa_g.inner().shared_handle();
        let g = handle.lock().unwrap();
        assert!(g.smart_bot_wallets.as_ref().map(|s| s.contains("0xCustomBot")).unwrap_or(false));
    }
    assert!(
        db_g.requests()
            .iter()
            .any(|r| r.url.contains("category=eq.custom_cat")),
        "{:?}",
        db_g.requests().iter().map(|r| r.url.clone()).collect::<Vec<_>>()
    );
}

// ───────────────────────────── N2: direct write (buffer off) log semantics ─────────────────────────────

#[test]
fn prod_replay_sink_direct_write_failure_logs_match_js() {
    let db = FakeDb::new();
    let client = PostgrestBacktestClient::new(make_store(&db));
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, capture) = make_logger(&tmp_dir("logs-n2").display().to_string());
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock,
        logger,
        client,
        false,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );

    // Snapshot failure => JS `创建投资组合快照失败` (not `快照保存失败`).
    db.fail_request("POST", "portfolio_snapshots", 500, "snapshot down");
    sink.record_portfolio_snapshot(json!({"experiment_id": "exp1"}), false);

    // Signal insert failures when buffer off mirror JS caller contexts.
    db.fail_request("POST", "strategy_signals", 500, "signals down");
    sink.add_signal_insert(json!({
        "action": "buy", "signal_type": "BUY", "token_symbol": "TOK",
        "token_address": "0xabc", "metadata": {"strategyId": "b0"}
    }));
    sink.add_signal_insert(json!({
        "action": "sell", "signal_type": "SELL", "token_symbol": "TOK2",
        "token_address": "0xdef", "metadata": {"strategyId": "s0"}
    }));
    sink.add_signal_insert(json!({
        "action": "sell", "signal_type": "SELL", "token_symbol": "SYM",
        "token_address": "0xforceaddr", "reason": "回放结束强平",
        "metadata": {"strategyId": "force_sell", "strategyName": "回放结束强平"}
    }));
    // Factor-sell-filter blocked row direct insert failure => WARN swallowed.
    sink.direct_signal_insert(json!({
        "action": "sell", "signal_type": "SELL", "token_symbol": "BL",
        "token_address": "0xblocked", "metadata": {"execution_status": "blocked"}
    }));

    // Token INSERT failure (non-23505) => swallowed (WARN on DataService tag,
    // no [ERROR] / 回放代币落库失败 marker).
    db.fail_request("POST", "experiment_tokens", 500, "tokboom");
    assert!(sink.insert_token_row(json!({
        "experiment_id": "exp1", "token_address": "0xA"
    })).is_ok());
    // Token status UPDATE failure => WARN on DataService tag (not ERROR).
    db.fail_request("PATCH", "experiment_tokens", 500, "statusboom");
    sink.add_token_status_update("0xA", "bought", "");

    let logs = capture.all_log_text();
    assert!(logs.contains("创建投资组合快照失败 | snapshot down"), "{}", logs);
    assert!(!logs.contains("快照保存失败"), "{}", logs);
    assert!(
        logs.contains("[BuyEval]") && logs.contains("信号保存失败 | TOK 保存信号失败: signals down"),
        "{}",
        logs
    );
    assert!(
        logs.contains("[SellEval]") && logs.contains("信号保存失败 | TOK2 保存信号失败: signals down"),
        "{}",
        logs
    );
    assert!(
        logs.contains("[BacktestEngine]") && logs.contains("强平信号保存失败 | 0xforceaddr 保存信号失败: signals down"),
        "{}",
        logs
    );
    assert!(!logs.contains("强平信号保存失败 | TOK"), "buy signal must not use force label: {}", logs);
    assert!(
        logs.contains("[WARN][SellEval]") && logs.contains("因子卖出过滤拦截行落库失败（已吞） | BL 保存信号失败: signals down"),
        "{}",
        logs
    );
    assert!(
        logs.contains("[WARN][DataService]") && logs.contains("保存代币失败: tokboom"),
        "{}",
        logs
    );
    assert!(!logs.contains("回放代币落库失败"), "{}", logs);
    assert!(
        logs.contains("[WARN][DataService]") && logs.contains("更新代币状态失败: 0xA → bought: statusboom"),
        "{}",
        logs
    );
    assert!(!logs.contains("token status UPDATE 失败"), "{}", logs);
}

// ───────────────────────────── N4: strategy pack parse log segments ─────────────────────────────

#[test]
fn prod_engine_pack_log_disabled_legs_and_sell_point_types() {
    let db = FakeDb::new();
    seed_source_db(&db);
    let mut pack = pack_row();
    pack["definition"]["modules"] = json!({"pointType": "v1"});
    pack["definition"]["buyLegs"] = json!([
        {"id": "b0", "priority": 5, "buyPhase": "first", "condition": "currentPrice > 0"},
        {"id": "p26", "priority": 26, "buyPhase": "first", "pointType": "market_maker_regular_pit", "condition": "currentPrice > 0"}
    ]);
    db.set_rows("strategy_library", vec![pack]);
    let exp = db
        .rows("experiments")
        .into_iter()
        .find(|r| r["id"] == "exp1")
        .unwrap();
    let mut cfg = exp["config"].clone();
    cfg["pointTypes"] = json!({"active": {"market_maker_regular_pit": false}});
    cfg["sellPointTypes"] = json!({"active": {"normal": true, "low_cap": false}});
    let rows = db
        .rows("experiments")
        .into_iter()
        .map(|mut r| {
            if r["id"] == "exp1" {
                r["config"] = cfg.clone();
            }
            r
        })
        .collect();
    db.set_rows("experiments", rows);

    let cache_dir = tmp_dir("e2e-log-pack");
    let (logger, capture) = make_logger(&tmp_dir("logs-log-pack").display().to_string());
    let engine = build_engine(&db, cache_dir, logger.clone());
    let repo = PostgrestExperimentRepository { store: make_store(&db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9301);
    let app = build_app(&repo, &engine, &lock_fs, &lock_proc, &*logger, &capture, FixedClock(1_700_000_000_000));
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    assert_eq!(rc, 0, "stderr={}", capture.stderr());
    let logs = capture.all_log_text();
    assert!(
        logs.contains("策略包解析 | test-pack v1 | 买1/1 腿（包 2 买腿，专属腿停用 P26） | burstCooldown="),
        "logs={}",
        logs
    );
    assert!(
        logs.contains("卖出点位类型 SPT8（实验级覆盖）：激活 "),
        "logs={}",
        logs
    );
    assert!(logs.contains(" 停用 low_cap"), "logs={}", logs);
}

// ───────────────────────────── TPA active E2E (test-registry parameterization) ─────────────────────────────

use richer_strategy::strategy::PointTypeEntry;
use richer_strategy::JsVal as StrategyJsVal;

const TPA_BASE_MS: i64 = 1_700_000_000_000;

fn tpa_probe_type(id: &str, tpa_active: bool) -> PointTypeEntry {
    let mut policy = serde_json::Map::new();
    policy.insert("factorCheckArms".into(), json!("skip"));
    policy.insert("actFront".into(), json!("pass"));
    policy.insert("cheatCheck".into(), json!("skip"));
    policy.insert("buyPoint".into(), json!("skip"));
    if tpa_active {
        policy.insert("tpaCheck".into(), json!("active"));
    }
    PointTypeEntry::new(
        id,
        true,
        "TPA生产E2E测试类型",
        Some("currentPrice > 0".to_string()),
        StrategyJsVal::from_json_value(&Value::Object(policy)),
        None,
    )
}

fn tpa_probe_registry(probes: Vec<PointTypeEntry>) -> Vec<PointTypeEntry> {
    let mut entries = richer_strategy::strategy::point_types().to_vec();
    let normal_idx = entries
        .iter()
        .position(|t| t.id == "normal")
        .unwrap_or(entries.len());
    for (i, p) in probes.into_iter().enumerate() {
        entries.insert(normal_idx + i, p);
    }
    entries
}

fn tpa_e2e_pack() -> Value {
    json!({
        "id": "pack1",
        "name": "test-pack-tpa",
        "version": 1,
        "definition": {
            "modules": {
                "pointType": "v1",
                "cheatCheck": "v2",
                "actFrontGate": "v2",
                "buyPointCheck": "v2",
                "factorCheck": "v1"
            },
            "buyLegs": [
                {
                    "id": "b0",
                    "priority": 1,
                    "buyPhase": "first",
                    "condition": "tokenAgeSec >= 20",
                    "signalGate": {"maxTriggers": 1}
                }
            ],
            "sellLegs": [
                {
                    "id": "s0",
                    "priority": 1,
                    "condition": "profitPercent > 100",
                    "bypassDebounce": true
                }
            ]
        }
    })
}

fn tpa_exp_row(id: &str, config: Value) -> Value {
    exp_row(id, config)
}

fn tpa_exp_config(extra: Option<Value>) -> Value {
    let mut cfg = json!({
        "strategyId": "pack1",
        "platform": "fourmeme",
        "tradeAmount": 0.1,
        "backtest": {
            "sourceExperimentId": "src1",
            "blockClock": false,
            "signalGateReal": true
        },
        "fourmemeWs": {
            "cheatCheck": {"enabled": true},
            "buyPointCheck": {"enabled": true, "minTicks": 1}
        },
        "tpaGate": {}
    });
    if let Some(Value::Object(extra_map)) = extra {
        if let Some(Value::Object(bt)) = cfg.get_mut("backtest") {
            for (k, v) in extra_map {
                bt.insert(k, v);
            }
        }
    }
    cfg
}

fn tpa_tick_row(
    id: i64,
    token: &str,
    wallet: &str,
    side: &str,
    bnb: f64,
    tokens: f64,
    ts_ms: i64,
    block: i64,
    price_usd: f64,
    price_bnb: f64,
) -> Value {
    let bt = richer_backtest::time_iso::to_iso_string(ts_ms as f64).unwrap();
    json!({
        "id": id,
        "token_address": token,
        "trade_type": side,
        "trader_address": "0xtrader",
        "sender_address": wallet,
        "price_bnb": price_bnb,
        "price_usd": price_usd,
        "bnb_amount": bnb,
        "token_amount": tokens,
        "block_number": block,
        "block_time": bt,
        "tx_hash": format!("0x{:064x}", id),
        "log_index": 0,
        "price_outlier": false,
        "platform": "fourmeme",
        "quote_token": null
    })
}

fn tpa_token_meta_row(addr: &str, symbol: &str, created_at_ms: i64) -> Value {
    let created = richer_backtest::time_iso::to_iso_string(created_at_ms as f64).unwrap();
    json!({
        "experiment_id": "src1",
        "token_address": addr,
        "token_symbol": symbol,
        "created_at": created,
        "raw_api_data": {
            "name": symbol,
            "totalSupply": 1000000,
            "creator": "0xcreator",
            "txHash": "0xcreate"
        },
        "creator_address": "0xcreator",
        "platform": "fourmeme",
        "launch_price_bnb": 0.000001
    })
}

fn tpa_profile_row(addr: &str, category: &str, visible_ms: i64) -> Value {
    let iso = richer_backtest::time_iso::to_iso_string(visible_ms as f64).unwrap();
    json!({
        "token_address": addr,
        "category": category,
        "profile": {"first_tick_time": iso, "flash_crash_period": null, "violent_crash_blocks": []},
        "classified_at": iso,
        "category_visible_at": iso
    })
}

const W_A: &str = "0xaaaa111111111111111111111111111111111111";
const W_B: &str = "0xbbbb222222222222222222222222222222222222";
const W_C: &str = "0xcccc333333333333333333333333333333333333";
const W_D: &str = "0xdddd444444444444444444444444444444444444";
const W_E: &str = "0xeeee555555555555555555555555555555555555";

fn seed_tpa_hit_db(db: &FakeDb) {
    db.set_rows(
        "experiments",
        vec![
            exp_row("src1", json!({})),
            tpa_exp_row("exp1", tpa_exp_config(None)),
        ],
    );
    db.set_rows("strategy_library", vec![tpa_e2e_pack()]);
    db.set_rows(
        "experiment_tokens",
        vec![
            tpa_token_meta_row("0xtok", "TOK", TPA_BASE_MS),
            tpa_token_meta_row("0xhist", "HIS", TPA_BASE_MS + 22_000),
        ],
    );
    db.set_rows(
        "wss_price_ticks",
        vec![
            tpa_tick_row(1, "0xtok", W_A, "buy", 0.5, 1000.0, TPA_BASE_MS + 2_000, 100, 1.0, 0.0005),
            tpa_tick_row(2, "0xtok", W_A, "sell", 0.2, 250.0, TPA_BASE_MS + 3_000, 101, 1.0, 0.0005),
            tpa_tick_row(3, "0xtok", W_B, "buy", 0.3, 600.0, TPA_BASE_MS + 4_000, 102, 1.0, 0.0005),
            tpa_tick_row(4, "0xtok", W_C, "buy", 0.2, 400.0, TPA_BASE_MS + 5_000, 103, 1.0, 0.0005),
            // Historical token ticks (for walletHistory; never triggers the buy leg age gate).
            tpa_tick_row(5, "0xhist", W_A, "buy", 0.1, 100.0, TPA_BASE_MS + 23_000, 200, 1.0, 0.001),
            tpa_tick_row(6, "0xhist", W_E, "buy", 0.5, 100.0, TPA_BASE_MS + 24_000, 201, 5.0, 0.005),
            // Trigger tick: tokenAgeSec = 25 (>= 20), net tokens complete above.
            tpa_tick_row(7, "0xtok", W_D, "buy", 0.001, 10.0, TPA_BASE_MS + 25_000, 300, 1.0, 0.0005),
        ],
    );
    db.set_rows(
        "token_profiles",
        vec![
            tpa_profile_row("0xtok", "normal", TPA_BASE_MS - 1000),
            tpa_profile_row("0xhist", "wash", TPA_BASE_MS + 24_500),
        ],
    );
}

fn run_tpa_e2e_engine(
    db: &FakeDb,
    registry: Vec<PointTypeEntry>,
    cache_name: &str,
) -> (i32, String, FakeDb) {
    let cache_dir = tmp_dir(cache_name);
    let (logger, capture) = make_logger(&tmp_dir(&format!("{}-logs", cache_name)).display().to_string());
    let engine = build_engine(db, cache_dir.clone(), logger.clone())
        .with_point_type_registry(registry);
    let repo = PostgrestExperimentRepository { store: make_store(db) };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9101);
    let app = build_app(
        &repo,
        &engine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(TPA_BASE_MS),
    );
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    let logs = capture.all_log_text();
    let _ = std::fs::remove_dir_all(&cache_dir);
    (rc, logs, db.clone())
}


fn tpa_oracle_expect(id: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/tpa-sell/tpa-active-oracle.json");
    let text = std::fs::read_to_string(&path).expect("read tpa-active-oracle.json");
    let root: Value = serde_json::from_str(&text).expect("parse tpa-active-oracle.json");
    root["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("oracle case {} missing", id))["expect"]
        .clone()
}

fn buy_signal_for(tables: &BTreeMap<String, Vec<Value>>, token: &str) -> Option<Value> {
    tables.get("strategy_signals").and_then(|rows| {
        rows.iter()
            .find(|r| r["action"] == "buy" && r["token_address"] == token)
            .cloned()
    })
}

#[test]
fn prod_engine_tpa_active_hit_e2e() {
    let db = FakeDb::new();
    seed_tpa_hit_db(&db);
    let registry = tpa_probe_registry(vec![tpa_probe_type("tpa_e2e_probe", true)]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry, "e2e-tpa-hit");
    assert_eq!(rc, 0, "stderr/logs:\n{}", logs);
    let tables = db.snapshot_tables();
    let sig = buy_signal_for(&tables, "0xtok").expect("buy signal row");
    let md = &sig["metadata"];
    assert_eq!(md["pointType"]["type"], "tpa_e2e_probe", "md={}", md);
    assert_eq!(md["gateLayer"]["pass"], false, "md={}", md);
    assert_eq!(md["gateLayer"]["primary"]["gate"], "tpa", "md={}", md);
    assert_eq!(md["gateLayer"]["primary"]["code"], "tpa_gate_zhuang_dumped");
    assert_eq!(md["tpaGate"]["status"], "assessed", "md={}", md);
    assert_eq!(md["tpaGate"]["hit"], true);
    assert_eq!(md["tpaGate"]["code"], "zhuang_dumped");
    // Gate-layer projection intentionally omits conviction detail fields (spec §3.2.5).
    assert!(md["tpaGate"].get("zhuangStrength").is_none(), "md={}", md);
    assert!(md["tpaGate"].get("conviction").is_none(), "md={}", md);
    let gates = md["factorCheck"]["gates"].as_array().expect("factorCheck.gates");
    let tpa_row = gates
        .iter()
        .find(|r| r["id"] == "tpa_position")
        .expect("tpa_position row");
    assert_eq!(tpa_row["activated"], true);
    assert_eq!(tpa_row["hit"], true);
    assert_eq!(tpa_row["blocked"], true);
    assert_eq!(tpa_row["code"], "zhuang_dumped");
    assert_eq!(
        tpa_row["value"],
        "庄强度 68.1 / 散户意愿 78.0 / 综合 73.1 / 最大持仓留存 0.75 / holders 4"
    );
    let tf = &md["tpaFactors"];
    assert_eq!(tf["TPAPre_convictionModel"], "conviction-v1", "tf={}", tf);
    assert_eq!(tf["TPAPre_zhuangStrength"], 68.1);
    assert_eq!(tf["TPAPre_retailWillingness"], 78.0);
    assert_eq!(tf["TPAPre_convictionScore"], 73.1);
    assert_eq!(tf["TPAPre_zhuangHoldRetentionPct"], 86.1);
    assert_eq!(tf["TPAPre_top1HoldFrac"], 0.75);
    assert_eq!(tf["TPAPre_retailHoldRetentionPct"], 100.0);
    assert_eq!(tf["TPAPre_retailHolders"], 1);
    assert_eq!(tf["TPAPre_retailSellRatioPct"], 16.7);
    let js_wh_agg = tpa_oracle_expect("e2e_hit_profiles_wash_wallet_history_agg");
    assert_eq!(tf["TPAPre_walletHistoryScore"], js_wh_agg["score"]);
    assert_eq!(tf["TPAPre_walletHistoryTop3Score"], js_wh_agg["top3Score"]);
    assert_eq!(tf["TPAPre_walletHistoryHolders"], js_wh_agg["holdersWithHistory"]);
    assert_eq!(tf["TPAPre_walletHistoryScore"], 0);
    assert_eq!(tf["TPAPre_walletHistoryTop3Score"], 0);
    assert_eq!(tf["TPAPre_walletHistoryHolders"], 0);
    assert_eq!(tf["TPAAnalyzed"], 1);
    // Exact JS-oracle comparison of production metadata (fixture generated from
    // real tpa-conviction.js/tpa-gate.js; legacy scorer inputs fixed to observed).
    assert_eq!(md["tpaFactors"], tpa_oracle_expect("e2e_hit_tpa_snapshot"), "tpaFactors vs JS oracle");
    assert_eq!(tpa_row, &tpa_oracle_expect("e2e_hit_tpa_row"), "tpa row vs JS oracle");
    let js_eval = tpa_oracle_expect("e2e_hit_tpa_evaluate");
    for key in [
        "status", "pass", "hit", "code", "score", "ratio", "ratioInfinite",
        "zhuangScore", "retailScore", "newWalletScore", "neutralScore", "minZR",
        "gapZR", "zhuangPct", "newWalletPct", "retailPct", "neutralPct",
        "zhuangHolderCount", "walletHoldingPct", "gmgnUserPct", "gmgnExempt",
        "holdersAnalyzed", "durationMs", "asOfMs", "lines",
    ] {
        assert_eq!(md["tpaGate"][key], js_eval[key], "tpaGate.{} vs JS oracle", key);
    }
    let js_conv = tpa_oracle_expect("e2e_hit_conviction");
    assert_eq!(tf["TPAPre_zhuangStrength"], js_conv["zhuangStrength"]);
    assert_eq!(tf["TPAPre_retailWillingness"], js_conv["retailWillingness"]);
    assert_eq!(tf["TPAPre_convictionScore"], js_conv["convictionScore"]);
    // TPA rejection => signal failed, no buy trade.
    assert_eq!(md["execution_status"], "failed", "md={}", md);
    assert!(
        md["execution_reason"]
            .as_str()
            .unwrap_or("")
            .contains("tpa_gate_zhuang_dumped"),
        "md={}",
        md
    );
    let trades = tables.get("trades").cloned().unwrap_or_default();
    assert!(trades.is_empty(), "TPA reject must not execute: {:?}", trades);

    // Production load-pipeline logs + token_profiles query shape.
    assert!(logs.contains("TPA 门 token 分类预载: 2 token → cache 2"), "{}", logs);
    assert!(
        logs.contains("TPA 门钱包索引注入: 7 笔 → 5 wallets（补 block_time 7 笔）"),
        "{}",
        logs
    );
    let prof_reqs: Vec<_> = db
        .requests()
        .into_iter()
        .filter(|r| r.url.contains("/rest/v1/token_profiles?"))
        .collect();
    assert_eq!(prof_reqs.len(), 1, "{:?}", prof_reqs);
    let url = &prof_reqs[0].url;
    assert!(
        url.contains("token_address%2Ccategory%2Cprofile%2Cclassified_at%2Ccategory_visible_at")
            || url.contains("token_address,category,profile,classified_at,category_visible_at"),
        "5-col select: {}",
        url
    );
    assert!(!url.contains("limit="), "no limit on token_profiles: {}", url);
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
}

fn patch_exp_config(db: &FakeDb, patch: Value) {
    let rows: Vec<Value> = db
        .rows("experiments")
        .into_iter()
        .map(|mut r| {
            if r["id"] == "exp1" {
                if let (Some(c), Some(p)) = (r["config"].as_object_mut(), patch.as_object()) {
                    for (k, v) in p {
                        c.insert(k.clone(), v.clone());
                    }
                }
            }
            r
        })
        .collect();
    db.set_rows("experiments", rows);
}

fn seed_tpa_custom(
    db: &FakeDb,
    exp_config: Value,
    meta_rows: Vec<Value>,
    ticks: Vec<Value>,
    profiles: Vec<Value>,
) {
    db.set_rows(
        "experiments",
        vec![exp_row("src1", json!({})), tpa_exp_row("exp1", exp_config)],
    );
    db.set_rows("strategy_library", vec![tpa_e2e_pack()]);
    db.set_rows("experiment_tokens", meta_rows);
    db.set_rows("wss_price_ticks", ticks);
    db.set_rows("token_profiles", profiles);
}

fn seed_tpa_pass_db(db: &FakeDb) {
    seed_tpa_custom(
        db,
        tpa_exp_config(None),
        vec![tpa_token_meta_row("0xtok", "TOK", TPA_BASE_MS)],
        vec![
            tpa_tick_row(1, "0xtok", W_A, "buy", 0.8, 1000.0, TPA_BASE_MS + 2_000, 100, 1.0, 0.0005),
            tpa_tick_row(2, "0xtok", W_B, "buy", 0.7, 600.0, TPA_BASE_MS + 3_000, 101, 1.0, 0.0005),
            tpa_tick_row(3, "0xtok", W_C, "buy", 0.5, 400.0, TPA_BASE_MS + 4_000, 102, 1.0, 0.0005),
            tpa_tick_row(4, "0xtok", W_D, "buy", 0.01, 10.0, TPA_BASE_MS + 25_000, 300, 1.0, 0.0005),
        ],
        vec![tpa_profile_row("0xtok", "normal", TPA_BASE_MS - 1000)],
    );
}

#[test]
fn prod_engine_tpa_active_pass_e2e() {
    let db = FakeDb::new();
    seed_tpa_pass_db(&db);
    let registry = tpa_probe_registry(vec![tpa_probe_type("tpa_e2e_probe", true)]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry, "e2e-tpa-pass");
    assert_eq!(rc, 0, "logs:\n{}", logs);
    let tables = db.snapshot_tables();
    let sig = buy_signal_for(&tables, "0xtok").expect("buy signal row");
    let md = &sig["metadata"];
    assert_eq!(md["pointType"]["type"], "tpa_e2e_probe", "md={}", md);
    assert_eq!(md["gateLayer"]["pass"], true, "md={}", md);
    assert_eq!(md["gateLayer"]["primary"], Value::Null, "md={}", md);
    assert_eq!(md["tpaGate"]["status"], "assessed", "md={}", md);
    assert_eq!(md["tpaGate"]["pass"], true);
    assert_eq!(md["tpaGate"]["hit"], false);
    assert_eq!(md["tpaGate"]["code"], Value::Null);
    let gates = md["factorCheck"]["gates"].as_array().expect("gates");
    let tpa_row = gates.iter().find(|r| r["id"] == "tpa_position").expect("tpa_position row");
    assert_eq!(tpa_row["activated"], true);
    assert_eq!(tpa_row["hit"], false);
    assert_eq!(tpa_row["blocked"], false);
    assert_eq!(tpa_row["code"], Value::Null);
    assert_eq!(
        tpa_row["value"],
        "庄强度 100.0 / 散户意愿 81.3 / 综合 90.7 / 最大持仓留存 1.00 / holders 4"
    );
    let tf = &md["tpaFactors"];
    assert_eq!(tf["TPAPre_convictionModel"], "conviction-v1");
    assert_eq!(tf["TPAPre_zhuangStrength"], 100.0);
    assert_eq!(tf["TPAPre_retailWillingness"], 81.3);
    assert_eq!(tf["TPAPre_convictionScore"], 90.7);
    assert_eq!(tf["TPAPre_zhuangHoldRetentionPct"], 100.0);
    assert_eq!(tf["TPAPre_zhuangCommitBnb"], 2.0);
    assert_eq!(tf["TPAPre_top1HoldFrac"], 1.0);
    assert_eq!(tf["TPAPre_retailHoldRetentionPct"], 100.0);
    assert_eq!(tf["TPAPre_retailSellRatioPct"], 0.0);
    assert_eq!(tf["TPAPre_walletHistoryScore"], 0);
    assert_eq!(tf["TPAPre_walletHistoryHolders"], 0);
    let js_pass_conv = tpa_oracle_expect("e2e_pass_conviction");
    assert_eq!(tf["TPAPre_zhuangStrength"], js_pass_conv["zhuangStrength"]);
    assert_eq!(tf["TPAPre_retailWillingness"], js_pass_conv["retailWillingness"]);
    assert_eq!(tf["TPAPre_convictionScore"], js_pass_conv["convictionScore"]);
    assert_eq!(tf["TPAPre_zhuangHoldRetentionPct"], 100.0);
    assert_eq!(tf["TPAPre_top1HoldFrac"], js_pass_conv["zhuang"]["top1HoldFrac"]);
    assert_eq!(md["execution_status"], "executed", "md={}", md);
    let trades = tables.get("trades").cloned().unwrap_or_default();
    assert!(
        trades.iter().any(|t| t["trade_direction"] == "buy" && t["token_address"] == "0xtok"),
        "buy trade expected: {:?}",
        trades
    );
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
}

#[test]
fn prod_engine_tpa_activation_pruning_and_skip_e2e() {
    // Registry: probe_skip (first) has all gates skip (no tpaCheck); probe_tpa
    // (second) has tpaCheck active. Classification picks probe_skip -> TPA must
    // not be invoked (no tpa row, no tpaFactors) even though TPA load gate is on
    // because *some* active type has tpaCheck active. Hit-shaped ticks would
    // reject if TPA were wrongly called -> gate passes/executes proves pruning.
    let db = FakeDb::new();
    seed_tpa_hit_db(&db);
    let registry = tpa_probe_registry(vec![
        tpa_probe_type("tpa_e2e_skip", false),
        tpa_probe_type("tpa_e2e_probe", true),
    ]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry.clone(), "e2e-tpa-multi-active");
    assert_eq!(rc, 0, "logs:\n{}", logs);
    let tables = db.snapshot_tables();
    let sig = buy_signal_for(&tables, "0xtok").expect("buy signal row");
    let md = &sig["metadata"];
    assert_eq!(md["pointType"]["type"], "tpa_e2e_skip", "md={}", md);
    assert_eq!(md["tpaGate"]["status"], "policy_pass", "md={}", md);
    assert_eq!(md["tpaGate"]["policy"], "tpaCheck:skip");
    assert!(md.get("tpaFactors").is_none(), "md={}", md);
    let gates = md["factorCheck"]["gates"].as_array().expect("gates");
    assert!(
        !gates.iter().any(|r| r["id"] == "tpa_position"),
        "unactivated TPA must not emit row: {:?}",
        gates
    );
    assert_eq!(md["gateLayer"]["activation"]["tpa"], "skip");
    assert_eq!(md["gateLayer"]["pass"], true);
    assert_eq!(md["execution_status"], "executed", "md={}", md);
    assert!(logs.contains("TPA 门 token 分类预载: 2 token → cache 2"), "{}", logs);
    assert!(logs.contains("TPA 门钱包索引注入: 7 笔 → 5 wallets（补 block_time 7 笔）"), "{}", logs);
    let trades = tables.get("trades").cloned().unwrap_or_default();
    assert!(trades.iter().any(|t| t["trade_direction"] == "buy"), "trades={:?}", trades);
    let prof_reqs = db
        .requests()
        .into_iter()
        .filter(|r| r.url.contains("/rest/v1/token_profiles?"))
        .count();
    assert_eq!(prof_reqs, 1, "multi-active registry still loads profiles");

    // Experiment-level pointTypes.active disables the only tpaCheck type:
    // TPA load gate turns off (no preload query / no wallet index log) and the
    // skip-classified signal still passes without TPA.
    let db2 = FakeDb::new();
    seed_tpa_hit_db(&db2);
    patch_exp_config(
        &db2,
        json!({"pointTypes": {"active": {"normal": true, "tpa_e2e_skip": true, "tpa_e2e_probe": false}}}),
    );
    let (rc2, logs2, _) = run_tpa_e2e_engine(&db2, registry, "e2e-tpa-disabled");
    assert_eq!(rc2, 0, "logs:\n{}", logs2);
    assert!(
        logs2.contains("🧹 跳过 TPA 门预载与钱包索引（无激活点位类型 tpaCheck=active）"),
        "{}",
        logs2
    );
    assert!(!logs2.contains("TPA 门 token 分类预载"), "{}", logs2);
    assert!(!logs2.contains("TPA 门钱包索引注入"), "{}", logs2);
    let reqs = db2.requests();
    assert!(
        !reqs.iter().any(|r| r.url.contains("/rest/v1/token_profiles?")),
        "no token_profiles query when TPA load gate off: {:?}",
        reqs.iter().map(|r| r.url.clone()).collect::<Vec<_>>()
    );
    let tables2 = db2.snapshot_tables();
    let sig2 = buy_signal_for(&tables2, "0xtok").expect("buy signal row");
    let md2 = &sig2["metadata"];
    assert_eq!(md2["tpaGate"]["status"], "policy_pass", "md={}", md2);
    assert!(md2.get("tpaFactors").is_none());
    assert_eq!(md2["execution_status"], "executed", "md={}", md2);
}

#[test]
fn prod_engine_tpa_insufficient_data_and_fail_open_e2e() {
    // insufficient_data: net tokens for all wallets <= 0 => no positive holders.
    let db = FakeDb::new();
    seed_tpa_custom(
        &db,
        tpa_exp_config(None),
        vec![tpa_token_meta_row("0xtok", "TOK", TPA_BASE_MS)],
        vec![
            tpa_tick_row(1, "0xtok", W_A, "buy", 0.1, 100.0, TPA_BASE_MS + 2_000, 100, 1.0, 0.0005),
            tpa_tick_row(2, "0xtok", W_A, "sell", 0.1, 100.0, TPA_BASE_MS + 25_000, 300, 1.0, 0.0005),
        ],
        vec![tpa_profile_row("0xtok", "normal", TPA_BASE_MS - 1000)],
    );
    let registry = tpa_probe_registry(vec![tpa_probe_type("tpa_e2e_probe", true)]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry.clone(), "e2e-tpa-insufficient");
    assert_eq!(rc, 0, "logs:\n{}", logs);
    let tables = db.snapshot_tables();
    let sig = buy_signal_for(&tables, "0xtok").expect("buy signal row");
    let md = &sig["metadata"];
    assert_eq!(md["tpaGate"]["status"], "insufficient_data", "md={}", md);
    assert_eq!(md["tpaGate"]["pass"], true);
    assert_eq!(md["tpaGate"]["reason"], "no_positive_holders");
    let gates = md["factorCheck"]["gates"].as_array().expect("gates");
    let tpa_row = gates.iter().find(|r| r["id"] == "tpa_position").expect("tpa row");
    assert_eq!(tpa_row["value"], "数据不足（fail-open 放行）");
    assert_eq!(tpa_row["code"], "insufficient_data");
    assert_eq!(tpa_row["hit"], false);
    assert_eq!(tpa_row["blocked"], false);
    assert!(md.get("tpaFactors").is_none(), "non-assessed must not emit snapshot");
    assert_eq!(md["execution_status"], "executed", "md={}", md);
    let trades = tables.get("trades").cloned().unwrap_or_default();
    assert!(trades.iter().any(|t| t["trade_direction"] == "buy"), "trades={:?}", trades);

    // fail-open: walletScore null => wallet scorer TypeError => status fail,
    // pass=true, row code fail, no snapshot, buy still executes.
    let db2 = FakeDb::new();
    seed_tpa_hit_db(&db2);
    patch_exp_config(&db2, json!({"tpaGate": {"walletScore": null}}));
    let (rc2, logs2, _) = run_tpa_e2e_engine(&db2, registry, "e2e-tpa-fail-open");
    assert_eq!(rc2, 0, "logs:\n{}", logs2);
    let tables2 = db2.snapshot_tables();
    let sig2 = buy_signal_for(&tables2, "0xtok").expect("buy signal row");
    let md2 = &sig2["metadata"];
    assert_eq!(md2["tpaGate"]["status"], "fail", "md={}", md2);
    assert_eq!(md2["tpaGate"]["pass"], true);
    assert_eq!(
        md2["tpaGate"]["reason"],
        "Cannot read properties of null (reading 'strategy')"
    );
    let gates2 = md2["factorCheck"]["gates"].as_array().expect("gates");
    let tpa_row2 = gates2.iter().find(|r| r["id"] == "tpa_position").expect("tpa row");
    assert_eq!(tpa_row2["value"], "计算失败（fail-open 放行）");
    assert_eq!(tpa_row2["code"], "fail");
    assert_eq!(tpa_row2["hit"], false);
    assert_eq!(tpa_row2["blocked"], false);
    assert!(md2.get("tpaFactors").is_none());
    assert_eq!(md2["execution_status"], "executed", "md={}", md2);
    let trades2 = tables2.get("trades").cloned().unwrap_or_default();
    assert!(trades2.iter().any(|t| t["trade_direction"] == "buy"), "trades={:?}", trades2);
}

#[test]
fn prod_engine_tpa_empty_profiles_and_wallet_history_e2e() {
    // Empty token_profiles table => preload writes null for every token
    // (fail-open, no query error), cache count = token count. Historical token
    // `0xhist` is then unclassified (category null) => walletHistory counts A's
    // 5x trade (JS oracle: score 2.322 => weighted 0.989 / top3 0.995 / holders 1).
    let db = FakeDb::new();
    db.set_rows(
        "experiments",
        vec![
            exp_row("src1", json!({})),
            tpa_exp_row("exp1", tpa_exp_config(None)),
        ],
    );
    db.set_rows("strategy_library", vec![tpa_e2e_pack()]);
    db.set_rows(
        "experiment_tokens",
        vec![
            tpa_token_meta_row("0xtok", "TOK", TPA_BASE_MS),
            tpa_token_meta_row("0xhist", "HIS", TPA_BASE_MS + 22_000),
        ],
    );
    db.set_rows(
        "wss_price_ticks",
        vec![
            tpa_tick_row(1, "0xtok", W_A, "buy", 0.5, 1000.0, TPA_BASE_MS + 2_000, 100, 1.0, 0.0005),
            tpa_tick_row(2, "0xtok", W_A, "sell", 0.2, 250.0, TPA_BASE_MS + 3_000, 101, 1.0, 0.0005),
            tpa_tick_row(3, "0xtok", W_B, "buy", 0.3, 600.0, TPA_BASE_MS + 4_000, 102, 1.0, 0.0005),
            tpa_tick_row(4, "0xtok", W_C, "buy", 0.2, 400.0, TPA_BASE_MS + 5_000, 103, 1.0, 0.0005),
            tpa_tick_row(5, "0xhist", W_A, "buy", 0.1, 100.0, TPA_BASE_MS + 23_000, 200, 1.0, 0.001),
            tpa_tick_row(6, "0xhist", W_E, "buy", 0.5, 100.0, TPA_BASE_MS + 24_000, 201, 5.0, 0.005),
            tpa_tick_row(7, "0xtok", W_D, "buy", 0.001, 10.0, TPA_BASE_MS + 25_000, 300, 1.0, 0.0005),
        ],
    );
    db.set_rows("token_profiles", vec![]);
    let registry = tpa_probe_registry(vec![tpa_probe_type("tpa_e2e_probe", true)]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry, "e2e-tpa-empty-profiles");
    assert_eq!(rc, 0, "logs:\n{}", logs);
    assert!(logs.contains("TPA 门 token 分类预载: 2 token → cache 2"), "{}", logs);
    let tables = db.snapshot_tables();
    let sig = buy_signal_for(&tables, "0xtok").expect("buy signal row");
    let md = &sig["metadata"];
    assert_eq!(md["tpaGate"]["code"], "zhuang_dumped", "md={}", md);
    let tf = &md["tpaFactors"];
    let js_agg = tpa_oracle_expect("e2e_empty_profiles_wallet_history_agg");
    assert_eq!(tf["TPAPre_walletHistoryScore"], js_agg["score"], "tf={}", tf);
    assert_eq!(tf["TPAPre_walletHistoryTop3Score"], js_agg["top3Score"]);
    assert_eq!(tf["TPAPre_walletHistoryHolders"], js_agg["holdersWithHistory"]);
    assert_eq!(tf["TPAPre_walletHistoryScore"], 0.989);
    assert_eq!(tf["TPAPre_walletHistoryTop3Score"], 0.995);
    assert_eq!(tf["TPAPre_walletHistoryHolders"], 1);
    let js_conv = tpa_oracle_expect("e2e_hit_conviction");
    assert_eq!(tf["TPAPre_zhuangStrength"], js_conv["zhuangStrength"]);
    assert_eq!(tf["TPAPre_retailWillingness"], js_conv["retailWillingness"]);
    assert_eq!(tf["TPAPre_convictionScore"], js_conv["convictionScore"]);
    assert_eq!(md["execution_status"], "failed");
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
}

#[test]
fn prod_engine_tpa_preload_chunk_failure_warn_e2e() {
    // 150 tokens => 2 token_profiles chunks (100 + 50). First chunk request fails
    // (warn + skip cache for that chunk); second chunk succeeds => cache 50 and
    // the run still completes (fail-open).
    let db = FakeDb::new();
    let mut meta_rows = Vec::new();
    for i in 0..149 {
        let addr = if i == 0 {
            "0xchunkfail0000000000000000000000000000000".to_string()
        } else {
            format!("0x{:040x}", i + 1)
        };
        meta_rows.push(tpa_token_meta_row(&addr, "Z", TPA_BASE_MS - 2000 + i as i64));
    }
    // Main token last (second chunk) with created_at = base for the age gate.
    meta_rows.push(tpa_token_meta_row("0xtok", "TOK", TPA_BASE_MS));
    assert_eq!(meta_rows.len(), 150);
    seed_tpa_custom(
        &db,
        tpa_exp_config(None),
        meta_rows,
        vec![tpa_tick_row(
            1,
            "0xtok",
            W_A,
            "buy",
            0.8,
            1000.0,
            TPA_BASE_MS + 25_000,
            300,
            1.0,
            0.0005,
        )],
        vec![tpa_profile_row("0xtok", "normal", TPA_BASE_MS - 1000)],
    );
    db.fail_request_matching_url(
        "GET",
        "token_profiles",
        "0xchunkfail",
        500,
        "chunk boom",
    );
    let registry = tpa_probe_registry(vec![tpa_probe_type("tpa_e2e_probe", true)]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry, "e2e-tpa-preload-fail");
    assert_eq!(rc, 0, "logs:\n{}", logs);
    assert!(logs.contains("token_profiles 批量查询失败（100 token）: chunk boom"), "{}", logs);
    assert!(logs.contains("TPA 门 token 分类预载: 150 token → cache 50"), "{}", logs);
    assert!(logs.contains("TPA 门钱包索引注入: 1 笔 → 1 wallets（补 block_time 1 笔）"), "{}", logs);
    let reqs: Vec<_> = db
        .requests()
        .into_iter()
        .filter(|r| r.url.contains("/rest/v1/token_profiles?"))
        .collect();
    assert_eq!(reqs.len(), 2, "{:?}", reqs.iter().map(|r| r.url.clone()).collect::<Vec<_>>());
    assert!(reqs[0].url.contains("0xchunkfail"));
    assert!(!reqs[1].url.contains("0xchunkfail"));
    for r in &reqs {
        assert!(
            r.url.contains("token_address%2Ccategory%2Cprofile%2Cclassified_at%2Ccategory_visible_at")
                || r.url.contains("token_address,category,profile,classified_at,category_visible_at"),
            "{}",
            r.url
        );
        assert!(!r.url.contains("limit="), "{}", r.url);
    }
    let tables = db.snapshot_tables();
    let exp = tables
        .get("experiments")
        .unwrap()
        .iter()
        .find(|r| r["id"] == "exp1")
        .unwrap();
    assert_eq!(exp["status"], "completed");
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
}

#[test]
fn prod_engine_tpa_preload_multi_chunk_cumulative_cache_e2e() {
    // QA N-2: 250 tokens => 3 token_profiles chunks (100+100+50). With the
    // middle chunk failing, cumulative cache = 150 (old `cache +=` would log
    // 250); with all chunks succeeding, cache = 250 (old `cache +=` => 550).
    let seed_250 = |db: &FakeDb| {
        let mut meta_rows = Vec::new();
        for i in 0..249 {
            let addr = if i == 120 {
                "0xchunkfailmid000000000000000000000000000".to_string()
            } else {
                format!("0x{:040x}", i + 1)
            };
            meta_rows.push(tpa_token_meta_row(&addr, "Z", TPA_BASE_MS - 2000 + i as i64));
        }
        // Main token last (third chunk) with created_at = base for the age gate.
        meta_rows.push(tpa_token_meta_row("0xtok", "TOK", TPA_BASE_MS));
        assert_eq!(meta_rows.len(), 250);
        seed_tpa_custom(
            db,
            tpa_exp_config(None),
            meta_rows,
            vec![tpa_tick_row(
                1,
                "0xtok",
                W_A,
                "buy",
                0.8,
                1000.0,
                TPA_BASE_MS + 25_000,
                300,
                1.0,
                0.0005,
            )],
            vec![tpa_profile_row("0xtok", "normal", TPA_BASE_MS - 1000)],
        );
    };

    // (a) Middle chunk fails: first (100) + third (50) succeed => cache 150.
    let db = FakeDb::new();
    seed_250(&db);
    db.fail_request_matching_url(
        "GET",
        "token_profiles",
        "0xchunkfailmid",
        500,
        "chunk boom mid",
    );
    let registry = tpa_probe_registry(vec![tpa_probe_type("tpa_e2e_probe", true)]);
    let (rc, logs, _) = run_tpa_e2e_engine(&db, registry.clone(), "e2e-tpa-preload-mid-fail");
    assert_eq!(rc, 0, "logs:\n{}", logs);
    assert!(
        logs.contains("token_profiles 批量查询失败（100 token）: chunk boom mid"),
        "{}",
        logs
    );
    assert!(
        logs.contains("TPA 门 token 分类预载: 250 token → cache 150"),
        "{}",
        logs
    );
    assert!(
        !logs.contains("TPA 门 token 分类预载: 250 token → cache 250"),
        "failed middle chunk must not be counted: {}",
        logs
    );
    let reqs: Vec<_> = db
        .requests()
        .into_iter()
        .filter(|r| r.url.contains("/rest/v1/token_profiles?"))
        .collect();
    assert_eq!(
        reqs.len(),
        3,
        "{:?}",
        reqs.iter().map(|r| r.url.clone()).collect::<Vec<_>>()
    );
    assert!(!reqs[0].url.contains("0xchunkfailmid"));
    assert!(
        reqs[1].url.contains("0xchunkfailmid"),
        "middle chunk must carry marker: {}",
        reqs[1].url
    );
    assert!(!reqs[2].url.contains("0xchunkfailmid"));
    for r in &reqs {
        assert!(
            r.url.contains("token_address%2Ccategory%2Cprofile%2Cclassified_at%2Ccategory_visible_at")
                || r.url.contains("token_address,category,profile,classified_at,category_visible_at"),
            "{}",
            r.url
        );
        assert!(!r.url.contains("limit="), "{}", r.url);
    }
    let tables = db.snapshot_tables();
    let exp = tables
        .get("experiments")
        .unwrap()
        .iter()
        .find(|r| r["id"] == "exp1")
        .unwrap();
    assert_eq!(exp["status"], "completed");
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);

    // (b) All three chunks succeed: cumulative cache 250 (not 100+200+250).
    let db2 = FakeDb::new();
    seed_250(&db2);
    let (rc2, logs2, _) = run_tpa_e2e_engine(&db2, registry, "e2e-tpa-preload-all-ok");
    assert_eq!(rc2, 0, "logs:\n{}", logs2);
    assert!(
        logs2.contains("TPA 门 token 分类预载: 250 token → cache 250"),
        "{}",
        logs2
    );
    assert!(
        !logs2.contains("cache 550"),
        "per-chunk sizes must not be summed: {}",
        logs2
    );
    assert!(
        !logs2.contains("token_profiles 批量查询失败"),
        "{}",
        logs2
    );
    let reqs2: Vec<_> = db2
        .requests()
        .into_iter()
        .filter(|r| r.url.contains("/rest/v1/token_profiles?"))
        .collect();
    assert_eq!(
        reqs2.len(),
        3,
        "{:?}",
        reqs2.iter().map(|r| r.url.clone()).collect::<Vec<_>>()
    );
    assert!(
        reqs2[1].url.contains("0xchunkfailmid"),
        "middle chunk must carry marker: {}",
        reqs2[1].url
    );
    let tables2 = db2.snapshot_tables();
    let exp2 = tables2
        .get("experiments")
        .unwrap()
        .iter()
        .find(|r| r["id"] == "exp1")
        .unwrap();
    assert_eq!(exp2["status"], "completed");
    assert!(!logs2.contains("[ERROR]"), "logs={}", logs2);
}


#[test]
fn prod_engine_tpa_active_loopback_http_e2e() {
    // Same production assembly as the fake-transport E2E, but every PostgREST
    // request goes over real HTTP (curl) to the loopback fake server.
    let db = FakeDb::new();
    seed_tpa_hit_db(&db);
    let server = LoopbackServer::start(db.clone());
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: server.addr.clone(),
            service_key: "loopback-service-key".to_string(),
        },
        Box::new(SafeCurlTransport::new().with_timeout_ms(5000)),
    );
    let cache_dir = tmp_dir("e2e-tpa-loopback");
    let (logger, capture) = make_logger(&tmp_dir("e2e-tpa-loopback-logs").display().to_string());
    let engine = richer_cli::backtest_prod::ProdBacktestEngine::new(
        Arc::new(FixedClock(TPA_BASE_MS)),
        Arc::new(SeqIds::new()),
        None,
        false,
        cache_dir.clone(),
        logger.clone(),
        PostgrestBacktestClient::new(store.clone()),
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_point_type_registry(tpa_probe_registry(vec![tpa_probe_type(
        "tpa_e2e_probe",
        true,
    )]));
    let repo = PostgrestExperimentRepository { store };
    let lock_fs = FakeLockFs::new();
    let lock_proc = FakeLockProc::new(9201);
    let app = build_app(
        &repo,
        &engine,
        &lock_fs,
        &lock_proc,
        &*logger,
        &capture,
        FixedClock(TPA_BASE_MS),
    );
    let rc = app.run(&BacktestArgs {
        experiment_id: "exp1".into(),
        force: false,
        dry_run: false,
    });
    let logs = capture.all_log_text();
    assert_eq!(rc, 0, "logs:
{}", logs);
    let tables = server.db.snapshot_tables();
    let sig = buy_signal_for(&tables, "0xtok").expect("buy signal row");
    let md = &sig["metadata"];
    assert_eq!(md["pointType"]["type"], "tpa_e2e_probe", "md={}", md);
    assert_eq!(md["tpaGate"]["code"], "zhuang_dumped", "md={}", md);
    assert_eq!(md["tpaFactors"], tpa_oracle_expect("e2e_hit_tpa_snapshot"));
    assert_eq!(md["execution_status"], "failed");
    assert!(logs.contains("TPA 门 token 分类预载: 2 token → cache 2"), "{}", logs);
    let reqs = server.db.requests();
    assert!(
        reqs.iter().any(|r| r.url.contains("/rest/v1/token_profiles?")),
        "token_profiles over HTTP expected"
    );
    assert!(!logs.contains("[ERROR]"), "logs={}", logs);
    let _ = std::fs::remove_dir_all(&cache_dir);
    drop(server);
}

#[test]
fn prod_replay_sink_async_direct_signal_inserts_drain_and_log_failures() {
    let db = FakeDb::new();
    let client = PostgrestBacktestClient::new(make_store(&db));
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, capture) = make_logger(&tmp_dir("logs-async-direct").display().to_string());
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock,
        logger,
        client,
        false,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_direct_signal_inserts(true);

    // Success path: fire-and-forget insert, then drain joins it; row lands.
    sink.direct_signal_insert(json!({
        "id": "sig-ok", "action": "sell", "signal_type": "SELL",
        "token_symbol": "OK", "token_address": "0xok"
    }));
    sink.drain_direct_writes();
    let rows = db.rows("strategy_signals");
    assert_eq!(rows.len(), 1, "rows={:?}", rows);
    assert_eq!(rows[0]["id"], "sig-ok");
    assert!(
        !capture.all_log_text().contains("因子卖出过滤拦截行落库失败"),
        "{}",
        capture.all_log_text()
    );

    // Failure path: WARN swallowed with exact JS text, emitted from worker.
    db.fail_request("POST", "strategy_signals", 500, "signals down");
    sink.direct_signal_insert(json!({
        "id": "sig-fail", "action": "sell", "signal_type": "SELL",
        "token_symbol": "BL", "token_address": "0xblocked"
    }));
    sink.drain_direct_writes();
    let logs = capture.all_log_text();
    assert!(
        logs.contains("[WARN][SellEval]")
            && logs.contains("因子卖出过滤拦截行落库失败（已吞） | BL 保存信号失败: signals down"),
        "{}",
        logs
    );
    // Reaping keeps the handle list bounded; further sync-like calls still work.
    sink.direct_signal_insert(json!({
        "id": "sig-fail2", "action": "sell", "signal_type": "SELL",
        "token_symbol": "BL2", "token_address": "0xblocked2"
    }));
    drop(sink); // Drop also drains outstanding handles.
    let rows = db.rows("strategy_signals");
    assert_eq!(rows.len(), 1, "failed inserts must not be added: {:?}", rows);
}

#[test]
fn prod_replay_sink_async_direct_insert_returns_before_http_and_drain_waits() {
    struct SlowTransport {
        db: FakeDb,
        delay_ms: u64,
    }
    impl RawHttpTransport for SlowTransport {
        fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
            std::thread::sleep(std::time::Duration::from_millis(self.delay_ms));
            Ok(self.db.with(|s| handle_request(s, req)))
        }
    }
    let db = FakeDb::new();
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db.clone(),
            delay_ms: 400,
        }),
    );
    let client = PostgrestBacktestClient::new(store);
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, capture) = make_logger(&tmp_dir("logs-async-slow").display().to_string());
    // Async opt-in: the call returns while the HTTP insert is still sleeping in
    // the worker; drain waits for the row to land.
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock.clone(),
        logger.clone(),
        client,
        false,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_direct_signal_inserts(true);
    let t0 = std::time::Instant::now();
    sink.direct_signal_insert(json!({
        "id": "sig-slow", "action": "sell", "signal_type": "SELL",
        "token_symbol": "SLOW", "token_address": "0xslow"
    }));
    let call_ms = t0.elapsed().as_millis();
    assert!(
        call_ms < 250,
        "async direct_signal_insert must not block on HTTP (took {}ms)",
        call_ms
    );
    assert!(
        db.rows("strategy_signals").is_empty(),
        "row should still be in flight before drain"
    );
    sink.drain_direct_writes();
    assert!(
        t0.elapsed().as_millis() >= 350,
        "drain must wait for the slow HTTP insert to finish"
    );
    let rows = db.rows("strategy_signals");
    assert_eq!(rows.len(), 1, "rows={:?}", rows);
    assert_eq!(rows[0]["id"], "sig-slow");
    assert!(
        !capture.all_log_text().contains("因子卖出过滤拦截行落库失败"),
        "{}",
        capture.all_log_text()
    );

    // Default constructor path remains synchronous (fixture determinism).
    let db2 = FakeDb::new();
    let store2 = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db2.clone(),
            delay_ms: 150,
        }),
    );
    let mut sync_sink = ProdReplaySink::new(
        "exp1",
        clock,
        logger,
        PostgrestBacktestClient::new(store2),
        false,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    let t1 = std::time::Instant::now();
    sync_sink.direct_signal_insert(json!({
        "id": "sig-sync", "action": "sell", "signal_type": "SELL",
        "token_symbol": "SYNC", "token_address": "0xsync"
    }));
    assert!(
        t1.elapsed().as_millis() >= 120,
        "default direct_signal_insert must stay synchronous"
    );
    assert_eq!(db2.rows("strategy_signals").len(), 1);
}

// ───────────────────── round4: async periodic flush tests ─────────────────────

#[test]
fn prod_replay_sink_async_periodic_flush_nonblocking_order_drain_and_drop() {
    struct SlowTransport {
        db: FakeDb,
        delay_ms: u64,
        on_request: Option<std::sync::mpsc::Sender<()>>,
    }
    impl RawHttpTransport for SlowTransport {
        fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
            if let Some(tx) = &self.on_request {
                let _ = tx.send(());
            }
            std::thread::sleep(std::time::Duration::from_millis(self.delay_ms));
            Ok(self.db.with(|s| handle_request(s, req)))
        }
    }
    let db = FakeDb::new();
    let (start_tx, start_rx) = std::sync::mpsc::channel::<()>();
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db.clone(),
            delay_ms: 300,
            on_request: Some(start_tx),
        }),
    );
    let client = PostgrestBacktestClient::new(store);
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, capture) = make_logger(&tmp_dir("logs-async-flush").display().to_string());
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock.clone(),
        logger.clone(),
        client,
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_periodic_flush(true);

    // Background flush returns immediately even with a 300ms HTTP transport.
    sink.add_trade_insert(json!({"id": "t1"}));
    let t0 = std::time::Instant::now();
    sink.periodic_flush("exp1");
    let call_ms = t0.elapsed().as_millis();
    assert!(
        call_ms < 150,
        "async periodic_flush must not block on HTTP (took {}ms)",
        call_ms
    );
    assert!(
        db.rows("trades").is_empty(),
        "row should still be in flight before drain"
    );
    // Wait until t1's HTTP request is actually in flight before queueing t2;
    // terminal flush() joins the background flush, then writes the remaining
    // batch itself (two sequential ~300ms HTTP calls).
    start_rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .expect("background flush started");
    sink.add_trade_insert(json!({"id": "t2"}));
    sink.flush("exp1").unwrap();
    assert!(
        t0.elapsed().as_millis() >= 550,
        "flush() must wait for background + remaining batches (took {}ms)",
        t0.elapsed().as_millis()
    );
    let ids: Vec<String> = db
        .rows("trades")
        .iter()
        .map(|r| r["id"].as_str().unwrap_or("").to_string())
        .collect();
    assert_eq!(ids, vec!["t1".to_string(), "t2".to_string()]);
    assert!(
        !capture.all_log_text().contains("[ERROR]"),
        "{}",
        capture.all_log_text()
    );

    // drain_background_flushes waits without swapping a new batch.
    let db2 = FakeDb::new();
    let store2 = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db2.clone(),
            delay_ms: 250,
            on_request: None,
        }),
    );
    let mut sink2 = ProdReplaySink::new(
        "exp1",
        clock.clone(),
        logger.clone(),
        PostgrestBacktestClient::new(store2),
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_periodic_flush(true);
    sink2.add_trade_insert(json!({"id": "d1"}));
    sink2.periodic_flush("exp1");
    let t1 = std::time::Instant::now();
    sink2.drain_background_flushes();
    assert!(
        t1.elapsed().as_millis() >= 200,
        "drain_background_flushes must wait for the in-flight HTTP write"
    );
    assert_eq!(db2.rows("trades").len(), 1);
    assert_eq!(db2.rows("trades")[0]["id"], "d1");

    // Drop also joins an in-flight background flush.
    let db3 = FakeDb::new();
    let store3 = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db3.clone(),
            delay_ms: 200,
            on_request: None,
        }),
    );
    let mut sink3 = ProdReplaySink::new(
        "exp1",
        clock,
        logger,
        PostgrestBacktestClient::new(store3),
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_periodic_flush(true);
    sink3.add_trade_insert(json!({"id": "drop1"}));
    sink3.periodic_flush("exp1");
    drop(sink3);
    assert_eq!(db3.rows("trades").len(), 1);
    assert_eq!(db3.rows("trades")[0]["id"], "drop1");
}

#[test]
fn prod_replay_sink_async_periodic_flush_errors_logged_and_default_stays_sync() {
    struct SlowTransport {
        db: FakeDb,
        delay_ms: u64,
    }
    impl RawHttpTransport for SlowTransport {
        fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
            if self.delay_ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(self.delay_ms));
            }
            Ok(self.db.with(|s| handle_request(s, req)))
        }
    }
    let db = FakeDb::new();
    db.fail_request("POST", "trades", 400, "bad trade");
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db.clone(),
            delay_ms: 0,
        }),
    );
    let clock = Arc::new(FixedClock(1_700_000_000_000));
    let (logger, capture) = make_logger(&tmp_dir("logs-async-flush-err").display().to_string());
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock.clone(),
        logger.clone(),
        PostgrestBacktestClient::new(store),
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_periodic_flush(true);
    sink.add_trade_insert(json!({"id": "bad1"}));
    sink.periodic_flush("exp1");
    sink.drain_background_flushes();
    let logs = capture.all_log_text();
    assert!(
        logs.contains("批量插入 trades 失败: bad trade"),
        "background flush error must log exactly like sync: {}",
        logs
    );
    assert!(
        logs.contains("单条插入 trades 失败: bad trade"),
        "deterministic downgrade single-row failure must log: {}",
        logs
    );
    assert!(db.rows("trades").is_empty());

    // Default (async off): periodic_flush stays synchronous and deterministic.
    let db2 = FakeDb::new();
    let store2 = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(SlowTransport {
            db: db2.clone(),
            delay_ms: 150,
        }),
    );
    let mut sync_sink = ProdReplaySink::new(
        "exp1",
        clock,
        logger,
        PostgrestBacktestClient::new(store2),
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    sync_sink.add_trade_insert(json!({"id": "sync1"}));
    let t0 = std::time::Instant::now();
    sync_sink.periodic_flush("exp1");
    assert!(
        t0.elapsed().as_millis() >= 120,
        "default periodic_flush must stay synchronous"
    );
    assert_eq!(db2.rows("trades").len(), 1, "row must land before return");
}
