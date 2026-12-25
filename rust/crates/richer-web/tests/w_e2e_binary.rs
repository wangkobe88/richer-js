//! Real-binary loopback E2E smoke for `richer-web` (M6 Gate 6 gap closure).
//!
//! Spawns the actual `richer-web` binary (`CARGO_BIN_EXE_richer-web`) bound to
//! an ephemeral loopback port, with:
//! - a temp repo root (templates/static symlinked, config/default.json derived
//!   from the repo with `ave.apiUrl` pointed at loopback),
//! - a loopback fake PostgREST + fake AVE HTTP server implemented with std
//!   `TcpListener` (no external crates, no real network, no real DB),
//! - real production adapters (`PostgrestCurlDb` → system `curl -K`,
//!   `CurlAveHttp` → system `curl`, `CurlHttpFetch` with no keys → no network).
//!
//! Scope: zero-DB/zero-external-network loopback E2E. Real DB / real browser
//! DOM smoke remain Gate 6 pre-182 steps (documented in specs/richer-web).

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

const EXP_ID: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SIGNAL_ID: &str = "11111111-1111-4111-8111-111111111111";
const TOKEN_A: &str = "0x00000000000000000000000000000000000000aa";
const TOKEN_B: &str = "0x00000000000000000000000000000000000000bb";
const W1: &str = "0x0000000000000000000000000000000000000001";
const W2: &str = "0x0000000000000000000000000000000000000002";
const WALLET: &str = "0xabcdef0123456789abcdef0123456789abcdef01";
const T0: &str = "2026-12-24T23:00:00.000Z";
const T1: &str = "2026-12-24T23:00:01.000Z";
const T5: &str = "2026-12-24T23:00:05.000Z";
const SERVICE_KEY: &str = "test-service-key-SECRET-not-real";
const ANON_KEY: &str = "test-anon-key-SECRET-not-real";

const ENV_CLEAR_KEYS: &[&str] = &[
    "SUPABASE_URL",
    "SUPABASE_SERVICE_KEY",
    "SUPABASE_ANON_KEY",
    "WEB_PORT",
    "API_TOKEN",
    "ENCRYPTION_KEY",
    "ALLOWED_ORIGINS",
    "LOG_LEVEL",
    "WEB_BASE_URL",
    "AVE_API_KEY",
    "ANKR_WS_URL",
    "GMGN_API_KEY",
    "GMGN_API_SECRET",
    "GMGN_API_KEY_2",
    "TELEGRAM_BOT_TOKEN",
];

fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn repo_root() -> PathBuf {
    let raw = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..");
    std::fs::canonicalize(&raw).unwrap_or(raw)
}

fn template_bytes(name: &str) -> Vec<u8> {
    std::fs::read(repo_root().join("src/web/templates").join(name)).expect("read template")
}

fn static_bytes(rel: &str) -> Vec<u8> {
    std::fs::read(repo_root().join("src/web/static").join(rel)).expect("read static")
}

// ───────────────────────────── temp root ─────────────────────────────

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempRoot {
    path: PathBuf,
}

impl TempRoot {
    fn new(label: &str) -> Self {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "richer-web-e2e-{}-{}-{}",
            std::process::id(),
            seq,
            label
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create temp root");
        Self { path }
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn write_minimal_config(root: &Path, ave_api_url: &str) {
    let cfg_dir = root.join("config");
    std::fs::create_dir_all(&cfg_dir).expect("create config dir");
    let cfg = json!({"ave": {"apiUrl": ave_api_url, "timeout": 5000}});
    std::fs::write(
        cfg_dir.join("default.json"),
        serde_json::to_string(&cfg).expect("json"),
    )
    .expect("write default.json");
}

fn prepare_repo_root(root: &Path, ave_api_url: &str) {
    let real = repo_root();
    let web_dir = root.join("src/web");
    std::fs::create_dir_all(&web_dir).expect("create src/web");
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(real.join("src/web/templates"), web_dir.join("templates"))
            .expect("symlink templates");
        symlink(real.join("src/web/static"), web_dir.join("static")).expect("symlink static");
    }
    #[cfg(not(unix))]
    {
        panic!("w_e2e_binary helper requires unix symlinks");
    }

    // Full default.json copied from the repo, with ave.apiUrl redirected to
    // loopback so no AVE route can ever reach a real host.
    let raw = std::fs::read_to_string(real.join("config/default.json")).expect("read default.json");
    let mut cfg: Value = serde_json::from_str(&raw).expect("parse default.json");
    if let Some(obj) = cfg.as_object_mut() {
        let ave = obj
            .entry("ave".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if let Some(m) = ave.as_object_mut() {
            m.insert("apiUrl".to_string(), Value::String(ave_api_url.to_string()));
            m.insert("timeout".to_string(), json!(5000));
        }
    }
    let cfg_dir = root.join("config");
    std::fs::create_dir_all(&cfg_dir).expect("create config");
    std::fs::write(
        cfg_dir.join("default.json"),
        serde_json::to_string(&cfg).expect("json"),
    )
    .expect("write default.json");

    let rosters = cfg_dir.join("rosters");
    std::fs::create_dir_all(&rosters).expect("create rosters");
    std::fs::write(
        rosters.join("famous-copy-wallets.json"),
        r#"{"version":"v1","wallets":["0xAbC"],"behavior":{"0xabc":"swing"},"behaviorTaxonomy":{"swing":{"label":"中短波段"}}}"#,
    )
    .expect("write famous roster");
    std::fs::write(
        rosters.join("famous-wallet-profiles.json"),
        r#"{"profiles":{}}"#,
    )
    .expect("write famous profiles");
    std::fs::write(
        rosters.join("smartmoney-accum.json"),
        r#"{"snapshots":2,"sources":{"smartmoney":{"0xAA":{"twitter":"tw","name":"Smart One","tags":["smart"],"hits":3,"usd":100}}}}"#,
    )
    .expect("write smart roster");

    let sets = root.join("scripts/buy-point/sets");
    std::fs::create_dir_all(&sets).expect("create sets dir");
    std::fs::write(
        sets.join("s1.json"),
        r#"{"points":[{"tokenAddress":"0xAAA","id":1},{"tokenAddress":"0xBBB","id":2}],"counts":{"tokens":2},"builtAt":"2026-12-01T00:00:00.000Z","sampleRule":{"source":"trades"}}"#,
    )
    .expect("write set");
    std::fs::write(
        sets.join("s1-signals.json"),
        r#"{"marks":{"0xaaa":[{"anchor":"t1"}]}}"#,
    )
    .expect("write set signals");
}

fn write_env_file(path: &Path, vars: &BTreeMap<String, String>) {
    let mut text = String::new();
    for (k, v) in vars {
        text.push_str(k);
        text.push('=');
        text.push_str(v);
        text.push('\n');
    }
    std::fs::write(path, text).expect("write env file");
}

// ───────────────────────── fake PostgREST/AVE server ─────────────────────────

#[derive(Clone, Debug)]
struct RecordedRequest {
    method: String,
    target: String,
    path: String,
    query: Vec<(String, String)>,
    headers: BTreeMap<String, String>,
    body: String,
}

impl RecordedRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(&name.to_ascii_lowercase()).map(String::as_str)
    }

    fn query_get(&self, key: &str) -> Option<&str> {
        self.query
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

}

#[derive(Clone, Debug)]
struct FakeRoute {
    method: String,
    path: String,
    status: u16,
    body: String,
}

#[derive(Default)]
struct FakeState {
    tables: BTreeMap<String, Vec<Value>>,
    routes: Vec<FakeRoute>,
    requests: Vec<RecordedRequest>,
    failures: BTreeMap<String, (u16, String)>,
    next_id: u64,
}

struct FakeServer {
    addr: SocketAddr,
    state: Arc<Mutex<FakeState>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl FakeServer {
    fn start(tables: Value) -> Self {
        let mut map: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        if let Value::Object(obj) = tables {
            for (k, v) in obj {
                match v {
                    Value::Array(rows) => {
                        map.insert(k, rows);
                    }
                    _ => {
                        map.insert(k, Vec::new());
                    }
                }
            }
        }
        let state = Arc::new(Mutex::new(FakeState {
            tables: map,
            ..FakeState::default()
        }));
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind fake server");
        listener.set_nonblocking(true).expect("fake nonblocking");
        let addr = listener.local_addr().expect("fake addr");
        let stop = Arc::new(AtomicBool::new(false));
        let state_for_thread = state.clone();
        let stop_for_thread = stop.clone();
        let handle = thread::spawn(move || loop {
            if stop_for_thread.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((stream, _peer)) => {
                    // macOS: accepted sockets inherit O_NONBLOCK from a nonblocking
                    // listener. Clear it before any read (mirrors production
                    // richer-web/src/server.rs).
                    let _ = stream.set_nonblocking(false);
                    let st = state_for_thread.clone();
                    let _ = thread::spawn(move || {
                        let _ = handle_fake_connection(stream, st);
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                }
                Err(_) => thread::sleep(Duration::from_millis(2)),
            }
        });
        Self {
            addr,
            state,
            stop,
            handle: Some(handle),
        }
    }

    fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.addr.port())
    }

    fn add_route(&self, method: &str, path: &str, status: u16, body: &str) {
        let mut st = lock_or_recover(&self.state);
        st.routes.push(FakeRoute {
            method: method.to_string(),
            path: path.to_string(),
            status,
            body: body.to_string(),
        });
    }

    fn add_route_json(&self, method: &str, path: &str, status: u16, body: &Value) {
        self.add_route(method, path, status, &serde_json::to_string(body).expect("json"));
    }

    fn set_failure(&self, table: &str, status: u16, message: &str) {
        let mut st = lock_or_recover(&self.state);
        st.failures
            .insert(table.to_string(), (status, message.to_string()));
    }

    fn clear_failure(&self, table: &str) {
        let mut st = lock_or_recover(&self.state);
        st.failures.remove(table);
    }

    fn requests(&self) -> Vec<RecordedRequest> {
        lock_or_recover(&self.state).requests.clone()
    }

    fn clear_requests(&self) {
        lock_or_recover(&self.state).requests.clear();
    }

    fn table_rows(&self, table: &str) -> Vec<Value> {
        lock_or_recover(&self.state)
            .tables
            .get(table)
            .cloned()
            .unwrap_or_default()
    }
}

impl Drop for FakeServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

struct PgOutcome {
    status: u16,
    body: String,
    extra: Vec<(String, String)>,
}

impl PgOutcome {
    fn json(status: u16, body: String) -> Self {
        Self {
            status,
            body,
            extra: Vec::new(),
        }
    }
}

fn json_string(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".to_string())
}

fn handle_fake_connection(mut stream: TcpStream, state: Arc<Mutex<FakeState>>) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(10))).ok();
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let line = request_line.trim_end_matches(['\r', '\n']);
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_ascii_uppercase();
    let target = parts.next().unwrap_or("/").to_string();
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    loop {
        let mut l = String::new();
        if reader.read_line(&mut l)? == 0 {
            break;
        }
        let t = l.trim_end_matches(['\r', '\n']);
        if t.is_empty() {
            break;
        }
        if let Some(idx) = t.find(':') {
            let k = t[..idx].trim().to_ascii_lowercase();
            let v = t[idx + 1..].trim().to_string();
            headers
                .entry(k)
                .and_modify(|e| {
                    e.push_str(", ");
                    e.push_str(&v);
                })
                .or_insert(v);
        }
    }
    if let Some(expect) = headers.get("expect") {
        if expect.to_ascii_lowercase().contains("100-continue") {
            let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
            let _ = stream.flush();
        }
    }
    let mut body_bytes: Vec<u8> = Vec::new();
    if headers
        .get("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false)
    {
        read_chunked_request_body(&mut reader, &mut body_bytes)?;
    } else if let Some(cl) = headers.get("content-length") {
        if let Ok(n) = cl.trim().parse::<usize>() {
            if n <= 4 * 1024 * 1024 {
                body_bytes.resize(n, 0);
                reader.read_exact(&mut body_bytes)?;
            }
        }
    }
    let (path, query_raw) = match target.find('?') {
        Some(idx) => (target[..idx].to_string(), target[idx + 1..].to_string()),
        None => (target.clone(), String::new()),
    };
    let query = parse_query_params(&query_raw);
    let body_text = String::from_utf8_lossy(&body_bytes).into_owned();
    {
        let mut st = lock_or_recover(&state);
        st.requests.push(RecordedRequest {
            method: method.clone(),
            target: target.clone(),
            path: path.clone(),
            query: query.clone(),
            headers: headers.clone(),
            body: body_text.clone(),
        });
    }

    let (status, content_type, extra, resp_body): (u16, String, Vec<(String, String)>, Vec<u8>) =
        if path.starts_with("/rest/v1/") {
            let outcome = handle_postgrest(&state, &method, &path, &query, &headers, &body_text);
            (
                outcome.status,
                "application/json".to_string(),
                outcome.extra,
                outcome.body.into_bytes(),
            )
        } else {
            let route = {
                let st = lock_or_recover(&state);
                st.routes
                    .iter()
                    .find(|r| r.path == path && (r.method == "*" || r.method == method))
                    .cloned()
            };
            match route {
                Some(r) => (r.status, "application/json".to_string(), Vec::new(), r.body.into_bytes()),
                None => (
                    404,
                    "application/json".to_string(),
                    Vec::new(),
                    br#"{"error":"fake route not found"}"#.to_vec(),
                ),
            }
        };
    write_fake_response(&mut stream, &method, status, &content_type, &extra, &resp_body);
    Ok(())
}

fn read_chunked_request_body<R: BufRead>(reader: &mut R, out: &mut Vec<u8>) -> std::io::Result<()> {
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        let size_text = line.trim().split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).unwrap_or(0);
        if size == 0 {
            loop {
                let mut trailer = String::new();
                if reader.read_line(&mut trailer)? == 0 {
                    break;
                }
                if trailer.trim_end_matches(['\r', '\n']).is_empty() {
                    break;
                }
            }
            break;
        }
        let mut chunk = vec![0u8; size];
        reader.read_exact(&mut chunk)?;
        out.extend_from_slice(&chunk);
        let mut crlf = String::new();
        let _ = reader.read_line(&mut crlf);
    }
    Ok(())
}

fn write_fake_response(
    stream: &mut TcpStream,
    method: &str,
    status: u16,
    content_type: &str,
    extra: &[(String, String)],
    body: &[u8],
) {
    let reason = match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        406 => "Not Acceptable",
        409 => "Conflict",
        500 => "Internal Server Error",
        _ => "OK",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    if !method.eq_ignore_ascii_case("HEAD") {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn parse_query_params(raw: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k_raw, v_raw) = match pair.find('=') {
            Some(idx) => (&pair[..idx], &pair[idx + 1..]),
            None => (pair, ""),
        };
        out.push((percent_decode(k_raw), percent_decode(v_raw)));
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_digit(bytes[i + 1]), hex_digit(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        if b == b'+' {
            out.push(b' ');
        } else {
            out.push(b);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

// ───────────────────── fake PostgREST semantics ─────────────────────

fn handle_postgrest(
    state: &Arc<Mutex<FakeState>>,
    method: &str,
    path: &str,
    query: &[(String, String)],
    headers: &BTreeMap<String, String>,
    body: &str,
) -> PgOutcome {
    let table_raw = path.trim_start_matches("/rest/v1/");
    let table = percent_decode(table_raw.trim_end_matches('/'));
    let mut guard = lock_or_recover(state);
    if let Some((status, msg)) = guard.failures.get(&table).cloned() {
        return PgOutcome::json(
            status,
            format!(
                "{{\"code\":\"XX000\",\"message\":{},\"details\":null}}",
                json_string(&Value::String(msg))
            ),
        );
    }
    let param = |key: &str| query.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone());
    let select = param("select");
    let order = param("order");
    let prefer = headers.get("prefer").cloned().unwrap_or_default();
    let accept = headers.get("accept").cloned().unwrap_or_default();
    let single = accept.contains("application/vnd.pgrst.object+json");
    let wants_count = prefer.to_ascii_lowercase().contains("count=exact") || method == "HEAD";
    let return_rep = select.is_some()
        || prefer.to_ascii_lowercase().contains("return=representation");

    let make_single_error = |n: usize| -> PgOutcome {
        PgOutcome::json(
            406,
            format!(
                "{{\"code\":\"PGRST116\",\"message\":\"JSON object requested, multiple (or no) rows returned\",\"details\":{}}}",
                json_string(&Value::String(format!("The result contains {n} rows")))
            ),
        )
    };

    match method {
        "GET" | "HEAD" => {
            let mut rows = guard.tables.get(&table).cloned().unwrap_or_default();
            rows.retain(|r| row_matches(r, query));
            let total = rows.len() as i64;
            apply_order(&mut rows, order.as_deref());
            let start = param("offset")
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0)
                .max(0) as usize;
            let limit = param("limit").and_then(|s| s.parse::<i64>().ok());
            let sliced: Vec<Value> = if start >= rows.len() {
                Vec::new()
            } else {
                let end = match limit {
                    Some(n) if n >= 0 => (start + n as usize).min(rows.len()),
                    _ => rows.len(),
                };
                rows[start..end].to_vec()
            };
            let projected: Vec<Value> = sliced
                .iter()
                .map(|r| project_row(r, select.as_deref()))
                .collect();
            let mut extra = Vec::new();
            if wants_count {
                let range = if projected.is_empty() {
                    format!("*/{total}")
                } else {
                    format!("{}-{}/{}", start, start + projected.len() - 1, total)
                };
                extra.push(("Content-Range".to_string(), range));
            }
            if method == "HEAD" {
                return PgOutcome {
                    status: 200,
                    body: String::new(),
                    extra,
                };
            }
            if single {
                if projected.len() == 1 {
                    return PgOutcome {
                        status: 200,
                        body: json_string(&projected[0]),
                        extra,
                    };
                }
                return make_single_error(projected.len());
            }
            PgOutcome {
                status: 200,
                body: json_string(&Value::Array(projected)),
                extra,
            }
        }
        "POST" => {
            let parsed = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
            let incoming: Vec<Value> = match parsed {
                Value::Array(items) => items,
                Value::Object(_) => vec![parsed],
                _ => Vec::new(),
            };
            let is_upsert = param("on_conflict").is_some();
            let conflict_cols: Vec<String> = param("on_conflict")
                .map(|s| {
                    s.split(',')
                        .map(|c| c.trim().trim_matches('"').to_string())
                        .filter(|c| !c.is_empty())
                        .collect()
                })
                .unwrap_or_else(|| vec!["id".to_string()]);
            let ignore_dups = prefer
                .to_ascii_lowercase()
                .contains("resolution=ignore-duplicates");
            let mut changed: Vec<Value> = Vec::new();
            let mut next_id = guard.next_id;
            {
                let table_rows = guard.tables.entry(table.clone()).or_default();
                for raw in incoming {
                    let mut row = match raw {
                        Value::Object(m) => m,
                        _ => continue,
                    };
                    if !row.contains_key("id") {
                        next_id += 1;
                        row.insert("id".to_string(), Value::String(format!("fake-id-{next_id}")));
                    }
                    match table.as_str() {
                        "strategy_library" => {
                            row.entry("version".to_string()).or_insert_with(|| json!(1));
                        }
                        "case_collections" | "wallets" | "executors" => {
                            row.entry("created_at".to_string())
                                .or_insert_with(|| json!("2026-12-25T00:00:00.000Z"));
                            row.entry("updated_at".to_string())
                                .or_insert_with(|| json!("2026-12-25T00:00:00.000Z"));
                        }
                        _ => {}
                    }
                    let row_obj = Value::Object(row);
                    if is_upsert {
                        let existing_idx = table_rows.iter().position(|existing| {
                            conflict_cols.iter().all(|key| {
                                js_eq_value(
                                    existing.get(key.as_str()),
                                    row_obj.get(key.as_str()),
                                )
                            })
                        });
                        if let Some(idx) = existing_idx {
                            if ignore_dups {
                                continue;
                            }
                            if let (Value::Object(emap), Value::Object(new_map)) =
                                (&mut table_rows[idx], &row_obj)
                            {
                                for (k, v) in new_map {
                                    emap.insert(k.clone(), v.clone());
                                }
                            }
                            changed.push(table_rows[idx].clone());
                        } else {
                            table_rows.push(row_obj.clone());
                            changed.push(row_obj);
                        }
                    } else {
                        table_rows.push(row_obj.clone());
                        changed.push(row_obj);
                    }
                }
            }
            guard.next_id = next_id;
            let projected: Vec<Value> = changed
                .iter()
                .map(|r| project_row(r, select.as_deref()))
                .collect();
            if return_rep {
                if single {
                    if projected.len() == 1 {
                        return PgOutcome::json(201, json_string(&projected[0]));
                    }
                    if projected.is_empty() {
                        return PgOutcome::json(201, "[]".to_string());
                    }
                    return make_single_error(projected.len());
                }
                return PgOutcome::json(201, json_string(&Value::Array(projected)));
            }
            PgOutcome::json(201, String::new())
        }
        "PATCH" => {
            let patch = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
            let patch_obj = patch.as_object().cloned().unwrap_or_default();
            let mut updated: Vec<Value> = Vec::new();
            if let Some(rows) = guard.tables.get_mut(&table) {
                for row in rows.iter_mut() {
                    if row_matches(row, query) {
                        if let Value::Object(m) = row {
                            for (k, v) in &patch_obj {
                                m.insert(k.clone(), v.clone());
                            }
                        }
                        updated.push(row.clone());
                    }
                }
            }
            let projected: Vec<Value> = updated
                .iter()
                .map(|r| project_row(r, select.as_deref()))
                .collect();
            if return_rep {
                if single {
                    if projected.len() == 1 {
                        return PgOutcome::json(200, json_string(&projected[0]));
                    }
                    return make_single_error(projected.len());
                }
                return PgOutcome::json(200, json_string(&Value::Array(projected)));
            }
            PgOutcome::json(200, String::new())
        }
        "DELETE" => {
            let mut removed: Vec<Value> = Vec::new();
            if let Some(rows) = guard.tables.get_mut(&table) {
                let mut kept = Vec::new();
                for row in rows.drain(..) {
                    if row_matches(&row, query) {
                        removed.push(row);
                    } else {
                        kept.push(row);
                    }
                }
                *rows = kept;
            }
            let projected: Vec<Value> = removed
                .iter()
                .map(|r| project_row(r, select.as_deref()))
                .collect();
            if return_rep {
                if single {
                    if projected.len() == 1 {
                        return PgOutcome::json(200, json_string(&projected[0]));
                    }
                    return make_single_error(projected.len());
                }
                return PgOutcome::json(200, json_string(&Value::Array(projected)));
            }
            PgOutcome::json(200, String::new())
        }
        _ => PgOutcome::json(405, "{\"message\":\"Method Not Allowed\"}".to_string()),
    }
}

fn js_eq_value(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Null), None) | (None, Some(Value::Null)) | (Some(Value::Null), Some(Value::Null)) => {
            true
        }
        (Some(x), Some(y)) => scalar_eq_text(&value_text(x), &value_text(y)),
        _ => false,
    }
}

fn value_text(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        other => json_string(other),
    }
}

fn scalar_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    match (a.parse::<f64>(), b.parse::<f64>()) {
        (Ok(x), Ok(y)) if x.is_finite() && y.is_finite() => {
            x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal)
        }
        _ => a.cmp(b),
    }
}

fn scalar_eq_text(a: &str, b: &str) -> bool {
    scalar_cmp(a, b) == std::cmp::Ordering::Equal
}

fn resolve_column<'a>(row: &'a Value, column: &str) -> Option<&'a Value> {
    if let Some(v) = row.get(column) {
        return Some(v);
    }
    if column.contains("->") {
        let normalized = column.replace("->>", "->");
        let mut cur = row;
        for part in normalized.split("->") {
            let key = part.trim_matches('"');
            cur = match cur.get(key) {
                Some(v) => v,
                None => return None,
            };
        }
        return Some(cur);
    }
    None
}

fn row_matches(row: &Value, query: &[(String, String)]) -> bool {
    for (k, raw) in query {
        match k.as_str() {
            "select" | "order" | "offset" | "limit" | "on_conflict" | "columns" => continue,
            "or" => {
                let expr = raw
                    .strip_prefix('(')
                    .and_then(|s| s.strip_suffix(')'))
                    .unwrap_or(raw);
                if !split_top_level(expr, ',')
                    .iter()
                    .any(|clause| eval_or_clause(row, clause.trim()))
                {
                    return false;
                }
            }
            _ => {
                if !apply_filter(row, k, raw) {
                    return false;
                }
            }
        }
    }
    true
}

fn eval_or_clause(row: &Value, clause: &str) -> bool {
    if clause.is_empty() {
        return false;
    }
    if let Some(inner) = clause.strip_prefix("and(").and_then(|s| s.strip_suffix(')')) {
        return split_top_level(inner, ',')
            .iter()
            .all(|c| eval_or_clause(row, c.trim()));
    }
    if let Some(inner) = clause.strip_prefix("or(").and_then(|s| s.strip_suffix(')')) {
        return split_top_level(inner, ',')
            .iter()
            .any(|c| eval_or_clause(row, c.trim()));
    }
    let mut parts = clause.splitn(3, '.');
    let col = parts.next().unwrap_or("");
    let op = parts.next().unwrap_or("");
    let val = parts.next().unwrap_or("");
    apply_filter(row, col, &format!("{op}.{val}"))
}

fn apply_filter(row: &Value, column: &str, raw: &str) -> bool {
    let rv = resolve_column(row, column);
    if let Some(rest) = raw.strip_prefix("not.is.") {
        let is_null = rv.map(Value::is_null).unwrap_or(true);
        return match rest {
            "null" => !is_null,
            "true" => rv.map(|v| v == &Value::Bool(true)).unwrap_or(false),
            "false" => rv.map(|v| v == &Value::Bool(false)).unwrap_or(false),
            _ => false,
        };
    }
    if let Some(rest) = raw.strip_prefix("is.") {
        let is_null = rv.map(Value::is_null).unwrap_or(true);
        return match rest {
            "null" => is_null,
            "true" => rv.map(|v| v == &Value::Bool(true)).unwrap_or(false),
            "false" => rv.map(|v| v == &Value::Bool(false)).unwrap_or(false),
            _ => false,
        };
    }
    if let Some(rest) = raw.strip_prefix("eq.") {
        return rv
            .map(|v| scalar_eq_text(&value_text(v), rest))
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("neq.") {
        return match rv {
            None | Some(Value::Null) => rest != "null",
            Some(v) => !scalar_eq_text(&value_text(v), rest),
        };
    }
    if let Some(rest) = raw.strip_prefix("gt.") {
        return rv
            .map(|v| scalar_cmp(&value_text(v), rest) == std::cmp::Ordering::Greater)
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("gte.") {
        return rv
            .map(|v| {
                matches!(
                    scalar_cmp(&value_text(v), rest),
                    std::cmp::Ordering::Greater | std::cmp::Ordering::Equal
                )
            })
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("lt.") {
        return rv
            .map(|v| scalar_cmp(&value_text(v), rest) == std::cmp::Ordering::Less)
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("lte.") {
        return rv
            .map(|v| {
                matches!(
                    scalar_cmp(&value_text(v), rest),
                    std::cmp::Ordering::Less | std::cmp::Ordering::Equal
                )
            })
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("ilike.") {
        return rv
            .map(|v| like_match(rest, &value_text(v), true))
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("like.") {
        return rv
            .map(|v| like_match(rest, &value_text(v), false))
            .unwrap_or(false);
    }
    if let Some(rest) = raw.strip_prefix("in.(").and_then(|s| s.strip_suffix(')')) {
        let items = split_top_level(rest, ',');
        return rv
            .map(|v| {
                let text = value_text(v);
                items.iter().any(|item| {
                    let trimmed = item.trim();
                    let unquoted = trimmed
                        .strip_prefix('"')
                        .and_then(|s| s.strip_suffix('"'))
                        .unwrap_or(trimmed)
                        .replace("\\\"", "\"");
                    scalar_eq_text(&text, &unquoted)
                })
            })
            .unwrap_or(false);
    }
    false
}

fn split_top_level(input: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut depth = 0i32;
    let mut in_quotes = false;
    let mut escaped = false;
    for ch in input.chars() {
        if escaped {
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quotes {
            cur.push(ch);
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            cur.push(ch);
            continue;
        }
        if !in_quotes {
            if ch == '(' {
                depth += 1;
            } else if ch == ')' {
                depth -= 1;
            } else if ch == sep && depth == 0 {
                out.push(cur);
                cur = String::new();
                continue;
            }
        }
        cur.push(ch);
    }
    out.push(cur);
    out
}

fn like_match(pattern: &str, text: &str, case_insensitive: bool) -> bool {
    let p: Vec<char> = if case_insensitive {
        pattern.to_lowercase().chars().collect()
    } else {
        pattern.chars().collect()
    };
    let t: Vec<char> = if case_insensitive {
        text.to_lowercase().chars().collect()
    } else {
        text.chars().collect()
    };
    let mut dp = vec![vec![false; t.len() + 1]; p.len() + 1];
    dp[0][0] = true;
    for i in 1..=p.len() {
        if p[i - 1] == '%' {
            dp[i][0] = dp[i - 1][0];
        }
    }
    for i in 1..=p.len() {
        for j in 1..=t.len() {
            dp[i][j] = match p[i - 1] {
                '%' => dp[i - 1][j] || dp[i][j - 1],
                '_' => dp[i - 1][j - 1],
                c => dp[i - 1][j - 1] && c == t[j - 1],
            };
        }
    }
    dp[p.len()][t.len()]
}

fn apply_order(rows: &mut [Value], order: Option<&str>) {
    let spec = match order {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => return,
    };
    let orders: Vec<(String, bool, bool)> = spec
        .split(',')
        .filter_map(|part| {
            let bits: Vec<&str> = part.trim().split('.').collect();
            if bits.is_empty() || bits[0].is_empty() {
                return None;
            }
            let col = bits[0].trim_matches('"').to_string();
            let desc = bits
                .get(1)
                .map(|d| d.eq_ignore_ascii_case("desc"))
                .unwrap_or(false);
            let nulls_first = match bits.get(2).map(|s| s.to_ascii_lowercase()) {
                Some(s) if s == "nullsfirst" => true,
                Some(s) if s == "nullslast" => false,
                _ => desc,
            };
            Some((col, desc, nulls_first))
        })
        .collect();
    if orders.is_empty() {
        return;
    }
    rows.sort_by(|a, b| {
        for (col, desc, nulls_first) in &orders {
            let va = resolve_column(a, col);
            let vb = resolve_column(b, col);
            let nullish_a = va.map(Value::is_null).unwrap_or(true);
            let nullish_b = vb.map(Value::is_null).unwrap_or(true);
            let ord = match (nullish_a, nullish_b) {
                (true, true) => std::cmp::Ordering::Equal,
                (true, false) => {
                    if *nulls_first {
                        std::cmp::Ordering::Less
                    } else {
                        std::cmp::Ordering::Greater
                    }
                }
                (false, true) => {
                    if *nulls_first {
                        std::cmp::Ordering::Greater
                    } else {
                        std::cmp::Ordering::Less
                    }
                }
                (false, false) => {
                    let text_a = value_text(va.unwrap_or(&Value::Null));
                    let text_b = value_text(vb.unwrap_or(&Value::Null));
                    let base = scalar_cmp(&text_a, &text_b);
                    if *desc {
                        base.reverse()
                    } else {
                        base
                    }
                }
            };
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
        }
        std::cmp::Ordering::Equal
    });
}

fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn project_row(row: &Value, select: Option<&str>) -> Value {
    let map = match row {
        Value::Object(m) => m,
        _ => return row.clone(),
    };
    let sel = match select {
        Some(s) => s.trim(),
        None => return row.clone(),
    };
    if sel.is_empty() || sel == "*" {
        return row.clone();
    }
    let cols: Vec<&str> = sel.split(',').map(|c| c.trim()).collect();
    if cols.iter().any(|c| !is_ident(c.trim_matches('"'))) {
        return row.clone();
    }
    let mut out = Map::new();
    for col in cols {
        let key = col.trim_matches('"');
        out.insert(
            key.to_string(),
            map.get(key).cloned().unwrap_or(Value::Null),
        );
    }
    Value::Object(out)
}

// ───────────────────────────── binary harness ─────────────────────────────

#[derive(Default)]
struct Captured {
    lines: Mutex<Vec<String>>,
}

impl Captured {
    fn push(&self, line: String) {
        lock_or_recover(&self.lines).push(line);
    }

    fn lines(&self) -> Vec<String> {
        lock_or_recover(&self.lines).clone()
    }

    fn joined(&self) -> String {
        self.lines().join("\n")
    }

    fn find(&self, needle: &str) -> Option<String> {
        self.lines().into_iter().find(|l| l.contains(needle))
    }
}

fn spawn_reader<R: Read + Send + 'static>(reader: R, sink: Arc<Captured>) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut br = BufReader::new(reader);
        let mut line = String::new();
        loop {
            line.clear();
            match br.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => sink.push(line.trim_end_matches(['\r', '\n']).to_string()),
                Err(_) => break,
            }
        }
    })
}

struct RunningBinary {
    child: Child,
    addr: SocketAddr,
    stdout: Arc<Captured>,
    stderr: Arc<Captured>,
    reader_threads: Vec<JoinHandle<()>>,
    temp: TempRoot,
}

impl RunningBinary {
    fn start(
        temp: TempRoot,
        env_file: &Path,
        proc_vars: &[(String, String)],
    ) -> Self {
        let bin = env!("CARGO_BIN_EXE_richer-web");
        let mut cmd = Command::new(bin);
        cmd.arg("--repo-root")
            .arg(&temp.path)
            .arg("--env-file")
            .arg(env_file)
            .arg("--host")
            .arg("127.0.0.1");
        for key in ENV_CLEAR_KEYS {
            cmd.env_remove(key);
        }
        for (k, v) in proc_vars {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().expect("spawn richer-web binary");
        let stdout = Arc::new(Captured::default());
        let stderr = Arc::new(Captured::default());
        let mut threads = Vec::new();
        if let Some(out) = child.stdout.take() {
            threads.push(spawn_reader(out, stdout.clone()));
        }
        if let Some(err) = child.stderr.take() {
            threads.push(spawn_reader(err, stderr.clone()));
        }
        let deadline = Instant::now() + Duration::from_secs(15);
        let port_line = loop {
            if let Some(line) = stdout.find("WEB_PORT=") {
                break line;
            }
            if let Ok(Some(status)) = child.try_wait() {
                let out = stdout.joined();
                let err = stderr.joined();
                panic!(
                    "richer-web exited early ({status})\n--- stdout ---\n{out}\n--- stderr ---\n{err}"
                );
            }
            if Instant::now() >= deadline {
                let out = stdout.joined();
                let err = stderr.joined();
                let _ = child.kill();
                let _ = child.wait();
                panic!("richer-web did not report WEB_PORT within 15s\n--- stdout ---\n{out}\n--- stderr ---\n{err}");
            }
            thread::sleep(Duration::from_millis(10));
        };
        let port: u16 = port_line
            .split("WEB_PORT=")
            .nth(1)
            .and_then(|rest| {
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                digits.parse::<u16>().ok()
            })
            .unwrap_or_else(|| panic!("cannot parse port from line: {port_line}"));
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let health_deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Ok(resp) = try_request(addr, "GET", "/health", &[], None) {
                // API_TOKEN may gate /health (401) — any parseable HTTP
                // response proves the listener is bound and serving.
                if resp.status > 0 {
                    break;
                }
            }
            if Instant::now() >= health_deadline {
                let out = stdout.joined();
                let err = stderr.joined();
                let _ = child.kill();
                let _ = child.wait();
                panic!("richer-web /health not ready on {addr}\n--- stdout ---\n{out}\n--- stderr ---\n{err}");
            }
            thread::sleep(Duration::from_millis(20));
        }
        Self {
            child,
            addr,
            stdout,
            stderr,
            reader_threads: threads,
            temp,
        }
    }

    fn log_files_text(&self) -> String {
        let logs_dir = self.temp.path.join("logs");
        let mut out = String::new();
        if let Ok(entries) = std::fs::read_dir(&logs_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Ok(text) = std::fs::read_to_string(&p) {
                        out.push_str(&text);
                    }
                }
            }
        }
        out
    }
}

impl Drop for RunningBinary {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        for h in self.reader_threads.drain(..) {
            let _ = h.join();
        }
    }
}

struct Stack {
    fake: FakeServer,
    binary: RunningBinary,
}

fn resolve_fake_placeholder(v: &str, fake_url: &str) -> String {
    v.replace("@FAKE_URL@", fake_url)
}

fn start_stack(
    tables: Value,
    file_vars: &[(&str, &str)],
    proc_vars: &[(&str, &str)],
) -> Stack {
    let fake = FakeServer::start(tables);
    let temp = TempRoot::new("stack");
    prepare_repo_root(&temp.path, &fake.base_url());
    let mut env_map: BTreeMap<String, String> = BTreeMap::new();
    env_map.insert("SUPABASE_URL".to_string(), fake.base_url());
    env_map.insert("SUPABASE_SERVICE_KEY".to_string(), SERVICE_KEY.to_string());
    env_map.insert("SUPABASE_ANON_KEY".to_string(), ANON_KEY.to_string());
    env_map.insert("WEB_PORT".to_string(), "0".to_string());
    for (k, v) in file_vars {
        env_map.insert(
            (*k).to_string(),
            resolve_fake_placeholder(v, &fake.base_url()),
        );
    }
    let env_file = temp.path.join("test.env");
    write_env_file(&env_file, &env_map);
    let resolved_proc: Vec<(String, String)> = proc_vars
        .iter()
        .map(|(k, v)| {
            (
                (*k).to_string(),
                resolve_fake_placeholder(v, &fake.base_url()),
            )
        })
        .collect();
    let binary = RunningBinary::start(temp, &env_file, &resolved_proc);
    Stack { fake, binary }
}

// ───────────────────────────── test HTTP client ─────────────────────────────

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
        serde_json::from_slice(&self.body).unwrap_or_else(|err| {
            panic!(
                "response body is not JSON ({err}): {}",
                String::from_utf8_lossy(&self.body)
            )
        })
    }

    fn body_text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

fn try_request(
    addr: SocketAddr,
    method: &str,
    target: &str,
    headers: &[(&str, &str)],
    body: Option<&[u8]>,
) -> std::io::Result<RawResponse> {
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500))?;
    stream.set_read_timeout(Some(Duration::from_secs(15)))?;
    stream.set_write_timeout(Some(Duration::from_secs(15)))?;
    let mut head = format!(
        "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n"
    );
    let mut has_len = false;
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("content-length") {
            has_len = true;
        }
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    if !has_len {
        if let Some(b) = body {
            head.push_str(&format!("Content-Length: {}\r\n", b.len()));
        }
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if let Some(b) = body {
        stream.write_all(b)?;
    }
    stream.flush()?;
    let mut all = Vec::new();
    stream.read_to_end(&mut all)?;
    let sep = all
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "no header sep"))?;
    let head_text = String::from_utf8_lossy(&all[..sep]).to_string();
    let mut lines = head_text.lines();
    let status: u16 = lines
        .next()
        .unwrap_or("")
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let mut parsed_headers = Vec::new();
    for line in lines {
        if let Some(idx) = line.find(':') {
            parsed_headers.push((
                line[..idx].trim().to_ascii_lowercase(),
                line[idx + 1..].trim().to_string(),
            ));
        }
    }
    Ok(RawResponse {
        status,
        headers: parsed_headers,
        body: all[sep + 4..].to_vec(),
    })
}

fn request(
    addr: SocketAddr,
    method: &str,
    target: &str,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> RawResponse {
    try_request(addr, method, target, headers, body.map(str::as_bytes))
        .unwrap_or_else(|err| panic!("HTTP {method} {target} failed: {err}"))
}

fn json_request(
    addr: SocketAddr,
    method: &str,
    target: &str,
    body: &Value,
) -> RawResponse {
    let text = serde_json::to_string(body).expect("json body");
    request(
        addr,
        method,
        target,
        &[("Content-Type", "application/json")],
        Some(&text),
    )
}

// ───────────────────────────── startup contracts ─────────────────────────────

fn run_binary_once(args: &[&str], proc_vars: &[(&str, &str)]) -> Output {
    let bin = env!("CARGO_BIN_EXE_richer-web");
    let mut cmd = Command::new(bin);
    cmd.args(args);
    for key in ENV_CLEAR_KEYS {
        cmd.env_remove(key);
    }
    for (k, v) in proc_vars {
        cmd.env(k, v);
    }
    cmd.stdin(Stdio::null()).output().expect("run binary")
}

fn write_env_lines(path: &Path, lines: &[(&str, &str)]) {
    let mut map = BTreeMap::new();
    for (k, v) in lines {
        map.insert((*k).to_string(), (*v).to_string());
    }
    write_env_file(path, &map);
}

#[test]
fn startup_contracts_help_fail_fast_and_env_loading() {
    // --help exits 0 and prints usage without starting a server.
    let help = run_binary_once(&["--help"], &[]);
    assert!(help.status.success(), "--help must exit 0");
    let help_out = String::from_utf8_lossy(&help.stdout);
    assert!(help_out.contains("richer-web"));
    assert!(help_out.contains("--env-file"));
    assert!(help_out.contains("--repo-root"));

    // Unknown arg / missing value fail-fast with exit 1.
    let unknown = run_binary_once(&["--bogus"], &[]);
    assert_eq!(unknown.status.code(), Some(1));
    let unknown_err = String::from_utf8_lossy(&unknown.stderr);
    assert!(unknown_err.contains("启动失败"));
    assert!(unknown_err.contains("未知参数: --bogus"));

    let missing_arg = run_binary_once(&["--env-file"], &[]);
    assert_eq!(missing_arg.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&missing_arg.stderr)
        .contains("--env-file 需要一个路径参数"));

    // Missing SUPABASE_URL → fail-fast (exact JS dbManager text).
    let temp = TempRoot::new("startup");
    let empty_env = temp.path.join("empty.env");
    std::fs::write(&empty_env, "").expect("write empty env");
    let no_url = run_binary_once(
        &[
            "--repo-root",
            temp.path.to_str().expect("path"),
            "--env-file",
            empty_env.to_str().expect("path"),
        ],
        &[],
    );
    assert_eq!(no_url.status.code(), Some(1));
    let no_url_err = String::from_utf8_lossy(&no_url.stderr);
    assert!(no_url_err.contains("启动失败"));
    assert!(no_url_err.contains("SUPABASE_URL 环境变量未设置"));

    // Missing key (URL present) → fail-fast with exact text.
    let url_only_env = temp.path.join("url_only.env");
    write_env_lines(&url_only_env, &[("SUPABASE_URL", "http://127.0.0.1:9")]);
    let no_key = run_binary_once(
        &[
            "--repo-root",
            temp.path.to_str().expect("path"),
            "--env-file",
            url_only_env.to_str().expect("path"),
        ],
        &[],
    );
    assert_eq!(no_key.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&no_key.stderr)
        .contains("SUPABASE_ANON_KEY 或 SUPABASE_SERVICE_KEY 环境变量未设置"));

    // Invalid WEB_PORT → fail-fast once config/default.json is readable.
    write_minimal_config(&temp.path, "http://127.0.0.1:9");
    let bad_port_env = temp.path.join("bad_port.env");
    write_env_lines(
        &bad_port_env,
        &[
            ("SUPABASE_URL", "http://127.0.0.1:9"),
            ("SUPABASE_SERVICE_KEY", "k"),
            ("WEB_PORT", "not-a-port"),
        ],
    );
    let bad_port = run_binary_once(
        &[
            "--repo-root",
            temp.path.to_str().expect("path"),
            "--env-file",
            bad_port_env.to_str().expect("path"),
        ],
        &[],
    );
    assert_eq!(bad_port.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&bad_port.stderr).contains("WEB_PORT 非法"));

    // Missing config/default.json → fail-fast after DB env validation.
    let empty_root = TempRoot::new("no-config");
    let cfg_env = empty_root.path.join("cfg.env");
    write_env_lines(
        &cfg_env,
        &[
            ("SUPABASE_URL", "http://127.0.0.1:9"),
            ("SUPABASE_SERVICE_KEY", "k"),
        ],
    );
    let no_cfg = run_binary_once(
        &[
            "--repo-root",
            empty_root.path.to_str().expect("path"),
            "--env-file",
            cfg_env.to_str().expect("path"),
        ],
        &[],
    );
    assert_eq!(no_cfg.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&no_cfg.stderr).contains("读取 config/default.json 失败"));
}

// ───────────────────────────── W1 core ─────────────────────────────

#[test]
fn w1_core_static_pages_and_error_paths_e2e() {
    let stack = start_stack(json!({}), &[], &[]);
    let addr = stack.binary.addr;

    // /health — no DB access, JSON shape.
    let r = request(addr, "GET", "/health", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    let j = r.json();
    assert_eq!(j["status"], json!("ok"));
    assert_eq!(j["service"], json!("richer-js"));
    assert!(j["timestamp"].as_str().unwrap_or("").ends_with('Z'));
    assert!(stack.fake.requests().is_empty(), "W1 must not touch DB");

    // / → 302 /experiments with content negotiation.
    let r = request(addr, "GET", "/", &[("Accept", "text/plain")], None);
    assert_eq!(r.status, 302);
    assert_eq!(r.header("location"), Some("/experiments"));
    assert_eq!(r.body_text(), "Found. Redirecting to /experiments");
    assert!(r.header("vary").unwrap_or("").contains("Accept"));
    let r = request(addr, "GET", "/", &[("Accept", "text/html")], None);
    assert_eq!(r.status, 302);
    assert_eq!(r.body_text(), "<p>Found. Redirecting to /experiments</p>");

    // /api doc + /api/supabase-config (anon only, no service key, no DB).
    let r = request(addr, "GET", "/api", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["name"], json!("Richer-js Web API"));
    assert!(r.json()["endpoints"]["experiments"].get("GET /api/experiments").is_some());

    let r = request(addr, "GET", "/api/supabase-config", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["supabaseUrl"], json!(stack.fake.base_url()));
    assert_eq!(j["supabaseAnonKey"], json!(ANON_KEY));
    assert!(j.get("serviceKey").is_none());
    assert!(!r.body_text().contains(SERVICE_KEY), "service key leaked");
    assert!(stack.fake.requests().is_empty());

    // Pages -> template bytes + sendFile headers + conditional GET 304.
    let experiments_tpl = template_bytes("experiments.html");
    let r = request(addr, "GET", "/experiments", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(r.header("cache-control"), Some("public, max-age=0"));
    assert_eq!(r.header("accept-ranges"), Some("bytes"));
    assert_eq!(r.body, experiments_tpl);
    let etag = r.header("etag").expect("etag").to_string();
    assert!(r.header("last-modified").is_some());
    let r304 = request(
        addr,
        "GET",
        "/experiments",
        &[("If-None-Match", &etag)],
        None,
    );
    assert_eq!(r304.status, 304);
    assert!(r304.body.is_empty());

    let r = request(addr, "GET", "/experiment/abc/signals", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(r.body, template_bytes("experiment_signals.html"));

    // Disabled (X) page → 404 DIV-M6-002.
    let r = request(addr, "GET", "/narrative-analyzer", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));

    // Malformed percent in page param → Express decode 500 JSON, zero DB.
    let r = request(addr, "GET", "/experiment/%ZZ/signals", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(
        r.json(),
        json!({"success": false, "error": "Failed to decode param '%ZZ'"})
    );

    // Static JS: no-store + no ETag + byte-identical.
    let js_bytes = static_bytes("js/sell_debounce.js");
    let r = request(addr, "GET", "/static/js/sell_debounce.js", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/javascript; charset=utf-8"));
    assert_eq!(
        r.header("cache-control"),
        Some("no-store, no-cache, must-revalidate, proxy-revalidate")
    );
    assert_eq!(r.header("pragma"), Some("no-cache"));
    assert_eq!(r.header("expires"), Some("0"));
    assert!(r.header("etag").is_none());
    assert_eq!(r.body, js_bytes);

    // Static CSS: public max-age=0 + byte-identical.
    let css_bytes = static_bytes("css/style.css");
    let r = request(addr, "GET", "/static/css/style.css", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/css; charset=utf-8"));
    assert_eq!(r.header("cache-control"), Some("public, max-age=0"));
    assert_eq!(r.body, css_bytes);

    // /static mount redirect 301; /static/ falls through 404.
    let r = request(addr, "GET", "/static", &[], None);
    assert_eq!(r.status, 301);
    assert_eq!(r.header("location"), Some("/static/"));
    assert!(r.header("content-security-policy").is_some());
    assert!(r.body_text().contains("Redirecting to /static/"));
    let r = request(addr, "GET", "/static/", &[], None);
    assert_eq!(r.status, 404);

    // Unknown path 404 envelope; HEAD preserves Content-Length without body.
    let r = request(addr, "GET", "/does-not-exist", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));
    let r = request(addr, "HEAD", "/experiments", &[], None);
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
    assert_eq!(
        r.header("content-length").and_then(|v| v.parse::<usize>().ok()),
        Some(experiments_tpl.len())
    );

    assert!(stack.fake.requests().is_empty(), "W1 requests must never hit DB");
}

// ───────────────────────────── W2 ─────────────────────────────

fn w2_tables() -> Value {
    json!({
        "experiments": [{
            "id": EXP_ID,
            "experiment_name": "exp-a",
            "experiment_description": "d",
            "status": "stopped",
            "config": {"name": "exp-a", "strategyId": "pack-1", "wallet": {"address": "0x1", "privateKey": "secret-should-redact"}},
            "stats": null,
            "trading_mode": "virtual",
            "strategy_type": "fourmeme_earlyreturn",
            "blockchain": "bsc",
            "kline_type": "1m",
            "started_at": "2026-12-25T00:00:00.000Z",
            "stopped_at": "2026-12-25T00:05:00.000Z",
            "created_at": "2026-12-25T00:00:00.000Z",
            "updated_at": "2026-12-25T00:00:00.000Z"
        }],
        "trades": [{
            "id": "t1", "experiment_id": EXP_ID, "token_address": TOKEN_A, "token_symbol": "A",
            "trade_direction": "buy", "trade_status": "success", "success": true,
            "is_virtual_trade": true, "error_message": "E", "tx_hash": "H", "gas_used": 1,
            "gas_price": "2", "metadata": {"k": 1}, "created_at": "2026-12-25T00:00:01.000Z"
        }],
        "strategy_signals": [{
            "id": SIGNAL_ID, "experiment_id": EXP_ID, "token_address": TOKEN_A,
            "token_symbol": "A", "signal_type": "BUY", "action": "buy",
            "confidence": 0.8, "reason": "r", "metadata": {"pointType": "normal"},
            "executed": false, "created_at": "2026-12-25T00:00:02.000Z"
        }]
    })
}

#[test]
fn w2_experiments_crud_data_and_upstream_errors_e2e() {
    let stack = start_stack(w2_tables(), &[], &[]);
    let addr = stack.binary.addr;

    // List: service key headers + PostgREST wire shape + response projection.
    let r = request(addr, "GET", "/api/experiments?limit=10&offset=0", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["total"], json!(1));
    assert_eq!(j["count"], json!(1));
    assert_eq!(j["limit"], json!(10));
    assert_eq!(j["offset"], json!(0));
    assert_eq!(j["data"][0]["id"], json!(EXP_ID));
    assert_eq!(j["data"][0]["experimentName"], json!("exp-a"));
    assert_eq!(j["data"][0]["status"], json!("stopped"));
    assert_eq!(j["data"][0]["isCompleted"], json!(true));
    assert_eq!(j["data"][0]["config"]["wallet"], json!({"address": "0x1", "hasPrivateKey": true}));
    assert!(j["data"][0]["config"]["wallet"].get("privateKey").is_none());

    let reqs = stack.fake.requests();
    let list_req = reqs
        .iter()
        .find(|q| q.path == "/rest/v1/experiments" && q.method == "GET")
        .expect("GET /rest/v1/experiments");
    assert_eq!(list_req.header("apikey"), Some(SERVICE_KEY));
    assert_eq!(
        list_req.header("authorization"),
        Some(format!("Bearer {SERVICE_KEY}").as_str())
    );
    assert_eq!(list_req.header("accept-profile"), Some("public"));
    assert!(list_req.header("prefer").unwrap_or("").contains("count=exact"));
    assert!(list_req.target.contains("limit=10"));
    assert_eq!(list_req.query_get("limit"), Some("10"));
    assert_eq!(list_req.query_get("offset"), Some("0"));
    assert_eq!(list_req.query_get("select"), Some("*"));
    assert_eq!(list_req.query_get("order"), Some("created_at.desc,id.asc"));
    assert!(reqs.iter().all(|q| q.header("apikey") != Some(ANON_KEY)));

    // Detail: single Accept object+json, privateKey redacted, duration computed.
    let r = request(addr, "GET", &format!("/api/experiment/{EXP_ID}"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["data"]["id"], json!(EXP_ID));
    assert_eq!(j["data"]["duration"], json!(300000));
    assert_eq!(j["data"]["isRunning"], json!(false));
    assert_eq!(j["data"]["isCompleted"], json!(true));
    assert!(j["data"]["config"]["wallet"].get("privateKey").is_none());
    assert_eq!(j["data"]["config"]["wallet"]["hasPrivateKey"], json!(true));
    let detail_req = stack
        .fake
        .requests()
        .into_iter()
        .rev()
        .find(|q| q.path == "/rest/v1/experiments" && q.method == "GET" && q.query_get("id") == Some(&format!("eq.{EXP_ID}")))
        .expect("detail query");
    assert_eq!(
        detail_req.header("accept"),
        Some("application/vnd.pgrst.object+json")
    );

    // Trades: data+trades duplicate array, B3 four-column drop, metadata filters.
    let r = request(addr, "GET", &format!("/api/experiment/{EXP_ID}/trades"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["count"], json!(1));
    assert_eq!(j["data"], j["trades"]);
    let row = &j["data"][0];
    assert_eq!(row["id"], json!("t1"));
    assert_eq!(row["trade_status"], json!("success"));
    assert_eq!(row["direction"], json!("buy"));
    for k in ["error_message", "tx_hash", "gas_used", "gas_price"] {
        assert!(row.get(k).is_none(), "trade row must drop {k}");
    }
    assert_eq!(j["metadata"]["experimentId"], json!(EXP_ID));
    assert_eq!(j["metadata"]["filters"]["limit"], json!(100));

    // Signals: top-level signals/count/metadata (no data key).
    let r = request(addr, "GET", &format!("/api/experiment/{EXP_ID}/signals"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["count"], json!(1));
    assert!(j.get("data").is_none());
    assert_eq!(j["signals"][0]["id"], json!(SIGNAL_ID));
    assert_eq!(j["signals"][0]["action"], json!("buy"));
    assert_eq!(j["signals"][0]["signal_type"], json!("BUY"));
    assert_eq!(j["signals"][0]["metadata"], json!({"pointType": "normal"}));
    assert_eq!(j["metadata"]["experimentId"], json!(EXP_ID));

    // Write: PUT status -> PATCH experiments (real fake DB mutation visible on GET).
    let r = json_request(
        addr,
        "PUT",
        &format!("/api/experiment/{EXP_ID}/status"),
        &json!({"status": "running"}),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"success": true}));
    let patch_req = stack
        .fake
        .requests()
        .into_iter()
        .rev()
        .find(|q| q.path == "/rest/v1/experiments" && q.method == "PATCH")
        .expect("PATCH experiments");
    assert_eq!(patch_req.query_get("id"), Some(format!("eq.{EXP_ID}").as_str()));
    assert!(patch_req.body.contains("\"status\":\"running\""));
    assert!(patch_req.body.contains("\"started_at\""));
    assert!(patch_req.headers.get("content-profile").map(|v| v.as_str()) == Some("public"));
    let r = request(addr, "GET", &format!("/api/experiment/{EXP_ID}"), &[], None);
    let j = r.json();
    assert_eq!(j["data"]["status"], json!("running"));
    assert_eq!(j["data"]["isRunning"], json!(true));
    assert_eq!(j["data"]["isCompleted"], json!(false));

    // POST /api/experiments platform=gang → 400 fail-fast, zero DB calls.
    stack.fake.clear_requests();
    let r = json_request(
        addr,
        "POST",
        "/api/experiments",
        &json!({
            "experiment_name": "gang-exp",
            "platform": "gang",
            "trading_mode": "virtual",
            "strategy": {"strategyId": "11111111-1111-4111-8111-111111111111"}
        }),
    );
    assert_eq!(r.status, 400);
    assert!(r.json()["error"].as_str().unwrap_or("").contains("platform=gang"));
    assert!(stack.fake.requests().is_empty(), "gang must fail before any DB call");

    // D route (/api/experiment/:id/metrics) intentionally 404 (DIV-M6-004).
    let r = request(addr, "GET", &format!("/api/experiment/{EXP_ID}/metrics"), &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json(), json!({"success": false, "error": "Not found"}));

    // Malformed path param → 500 decode JSON, zero DB.
    stack.fake.clear_requests();
    let r = request(addr, "GET", "/api/experiment/%ZZ", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(r.json()["error"], json!("Failed to decode param '%ZZ'"));
    assert!(stack.fake.requests().is_empty());

    // Unknown experiment (single 0 rows → PGRST116 → null → 404).
    let r = request(addr, "GET", "/api/experiment/no-such-id", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json(), json!({"success": false, "error": "实验不存在"}));

    // Upstream PostgREST non-2xx → 500 JSON with upstream message.
    stack.fake.set_failure("experiments", 500, "upstream boom");
    let r = request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(r.json(), json!({"success": false, "error": "upstream boom"}));
    stack.fake.clear_failure("experiments");
    let r = request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 200);
}

// ───────────────────────────── W3 + W4 ─────────────────────────────

fn valid_pack() -> Value {
    json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 0"}],
        "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}],
        "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2"}
    })
}

fn w3_w4_tables() -> Value {
    json!({
        "strategy_library": [{
            "id": "pack-1", "name": "Pack pack-1", "description": "d",
            "definition": valid_pack(), "version": 1,
            "created_at": "2026-12-25T00:00:10.000Z",
            "updated_at": "2026-12-25T00:00:20.000Z"
        }],
        "experiments": [{"id": "e1", "config": {"strategyId": "pack-1"}}],
        "case_collections": [{
            "id": "c1", "name": "Alpha", "description": "desc",
            "created_at": "2026-12-25T00:00:00.000Z",
            "updated_at": "2026-12-25T00:10:00.000Z"
        }],
        "case_collection_tokens": [
            {"id": "m1", "collection_id": "c1", "token_address": TOKEN_A, "platform": "fourmeme",
             "note": "", "token_meta": {"payload": {}, "platform": "fourmeme"},
             "sync_state": "pending", "sync_error": null, "sync_started_at": null,
             "tick_count": 10, "event_count": 2, "tick_watermark_id": 0, "event_watermark_id": 0,
             "last_synced_at": null, "added_at": "2026-12-25T00:00:01.000Z"},
            {"id": "m2", "collection_id": "c1", "token_address": TOKEN_B, "platform": "flap",
             "note": "", "token_meta": {"payload": {}, "platform": "flap"},
             "sync_state": "synced", "sync_error": null, "sync_started_at": null,
             "tick_count": 5, "event_count": 1, "tick_watermark_id": 0, "event_watermark_id": 0,
             "last_synced_at": null, "added_at": "2026-12-25T00:00:02.000Z"}
        ],
        "case_token_tags": [
            {"id": "tag-1", "token_address": TOKEN_A, "tag": "hot", "created_at": "2026-12-25T00:00:01.000Z"},
            {"id": "tag-2", "token_address": TOKEN_B, "tag": "hot", "created_at": "2026-12-25T00:00:02.000Z"},
            {"id": "tag-3", "token_address": TOKEN_A, "tag": "watch", "created_at": "2026-12-25T00:00:03.000Z"}
        ]
    })
}

#[test]
fn w3_w4_strategy_library_and_case_collections_e2e() {
    let stack = start_stack(w3_w4_tables(), &[], &[]);
    let addr = stack.binary.addr;

    // W3 list + usage count + buy/sell leg counts.
    let r = request(addr, "GET", "/api/strategy-library", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"][0]["id"], json!("pack-1"));
    assert_eq!(j["data"][0]["name"], json!("Pack pack-1"));
    assert_eq!(j["data"][0]["buyLegCount"], json!(1));
    assert_eq!(j["data"][0]["sellLegCount"], json!(1));
    assert_eq!(j["data"][0]["usageCount"], json!(1));

    // W3 code registries — no DB access, literal routes before /:id.
    stack.fake.clear_requests();
    let r = request(addr, "GET", "/api/strategy-library/module-versions", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["cheatCheck"], json!(["v1", "v2"]));
    let r = request(
        addr,
        "GET",
        "/api/strategy-library/point-types?include=condition",
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["version"], json!("PT333"));
    let types = j["data"]["types"].as_array().expect("types");
    assert_eq!(types.len(), 29);
    let normal = types
        .iter()
        .find(|t| t["id"] == json!("normal"))
        .expect("normal point type");
    assert_eq!(normal["active"], json!(true));
    assert_eq!(normal["condition"], Value::Null);
    assert!(types
        .iter()
        .any(|t| t["condition"].as_str().map(|s| !s.is_empty()).unwrap_or(false)));
    let r = request(addr, "GET", "/api/strategy-library/sell-point-types", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["version"], json!("SPT8"));
    assert_eq!(j["data"]["lines"]["usdPerBnb"], json!(745));
    assert!(!j["data"]["gates"].as_array().expect("gates").is_empty());
    assert!(
        stack.fake.requests().is_empty(),
        "W3 registries must not touch DB"
    );

    // W3 GET detail -> 404 on missing.
    let r = request(addr, "GET", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["id"], json!("pack-1"));
    assert_eq!(r.json()["data"]["version"], json!(1));
    let r = request(addr, "GET", "/api/strategy-library/nope", &[], None);
    assert_eq!(r.status, 404);
    assert!(r.json()["error"]
        .as_str()
        .unwrap_or("")
        .starts_with("策略库条目查询失败: "));

    // W3 PUT update (optimistic concurrency) -> PATCH version filter + GET reflects.
    let r = json_request(
        addr,
        "PUT",
        "/api/strategy-library/pack-1",
        &json!({
            "name": "  Renamed  ",
            "description": "d2",
            "definition": valid_pack(),
            "expectedVersion": 1
        }),
    );
    assert_eq!(r.status, 200);
    assert_eq!(
        r.json()["data"],
        json!({"id": "pack-1", "name": "Renamed", "version": 2})
    );
    let patch_req = stack
        .fake
        .requests()
        .into_iter()
        .rev()
        .find(|q| q.path == "/rest/v1/strategy_library" && q.method == "PATCH")
        .expect("PATCH strategy_library");
    assert_eq!(patch_req.query_get("id"), Some("eq.pack-1"));
    assert_eq!(patch_req.query_get("version"), Some("eq.1"));
    assert!(patch_req.body.contains("\"name\":\"Renamed\""));
    assert!(patch_req.body.contains("\"version\":2"));
    let r = request(addr, "GET", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.json()["data"]["name"], json!("Renamed"));
    assert_eq!(r.json()["data"]["version"], json!(2));

    // W3 POST create 201 -> insert stored in fake DB; list grows.
    let r = json_request(
        addr,
        "POST",
        "/api/strategy-library",
        &json!({"name": "new-pack", "description": "x", "definition": valid_pack()}),
    );
    assert_eq!(r.status, 201);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["data"]["name"], json!("new-pack"));
    assert_eq!(j["data"]["version"], json!(1));
    let new_id = j["data"]["id"].as_str().expect("new id").to_string();
    assert!(!new_id.is_empty());
    let r = request(addr, "GET", "/api/strategy-library", &[], None);
    let list = r.json()["data"].as_array().expect("list").clone();
    assert_eq!(list.len(), 2);
    let created = list
        .iter()
        .find(|p| p["id"] == json!(new_id))
        .expect("created pack in list");
    assert_eq!(created["name"], json!("new-pack"));
    assert_eq!(created["usageCount"], json!(0));

    // W3 validation errors 400 (no DB mutation).
    stack.fake.clear_requests();
    let r = json_request(
        addr,
        "POST",
        "/api/strategy-library",
        &json!({"definition": valid_pack()}),
    );
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], json!("name 必填"));
    let r = json_request(addr, "POST", "/api/strategy-library", &json!({"name": "x"}));
    assert_eq!(r.status, 400);
    assert!(r.json()["error"]
        .as_str()
        .unwrap_or("")
        .starts_with("definition 必填"));
    assert!(stack.fake.requests().is_empty());

    // W3 DELETE returns pre-delete usageCount; row gone afterward.
    let r = request(addr, "DELETE", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"], json!({"usageCount": 1}));
    let r = request(addr, "GET", "/api/strategy-library/pack-1", &[], None);
    assert_eq!(r.status, 404);

    // W4 page + list aggregate + detail + tags.
    let r = request(addr, "GET", "/case-collections", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(r.body, template_bytes("case-collections.html"));

    let r = request(addr, "GET", "/api/case-collections", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"][0]["id"], json!("c1"));
    assert_eq!(j["data"][0]["name"], json!("Alpha"));
    assert_eq!(j["data"][0]["tokenCount"], json!(2));
    assert_eq!(j["data"][0]["synced"], json!(1));
    assert_eq!(j["data"][0]["pending"], json!(1));
    assert_eq!(j["data"][0]["tickTotal"], json!(15));
    assert_eq!(j["data"][0]["eventTotal"], json!(3));

    let r = request(addr, "GET", "/api/case-collections/c1", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["id"], json!("c1"));
    let tokens = j["data"]["tokens"].as_array().expect("tokens");
    assert_eq!(tokens.len(), 2);
    assert_eq!(tokens[0]["token_address"], json!(TOKEN_A));
    assert_eq!(tokens[1]["token_address"], json!(TOKEN_B));

    let r = request(addr, "GET", "/api/case-collections/tags", &[], None);
    assert_eq!(r.status, 200);
    let tags = r.json()["data"].as_array().expect("tags").clone();
    assert_eq!(tags[0], json!({"tag": "hot", "tokenCount": 2}));
    assert_eq!(tags[1], json!({"tag": "watch", "tokenCount": 1}));

    let r = request(
        addr,
        "GET",
        &format!("/api/case-collections/tokens/{TOKEN_A}/tags"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["tokenAddress"], json!(TOKEN_A));
    assert_eq!(r.json()["data"]["tags"], json!(["hot", "watch"]));

    let r = request(addr, "GET", "/api/case-collections/missing", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json()["error"], json!("集合不存在: missing"));

    // W4 POST create 201 (fake DB insert with auto id/timestamps).
    let r = json_request(
        addr,
        "POST",
        "/api/case-collections",
        &json!({"name": "Loop New", "description": "d"}),
    );
    assert_eq!(r.status, 201);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["data"]["name"], json!("Loop New"));
    assert!(j["data"]["id"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
    assert!(j["data"]["created_at"].as_str().is_some());
    let r = request(addr, "GET", "/api/case-collections", &[], None);
    let names: Vec<String> = r.json()["data"]
        .as_array()
        .expect("list")
        .iter()
        .filter_map(|c| c["name"].as_str().map(str::to_string))
        .collect();
    assert!(names.contains(&"Loop New".to_string()));
}

// ───────────────────────────── W5 + W6 ─────────────────────────────

fn w5_w6_tables() -> Value {
    let tick = |bt: &str, block: i64, log: i64, token: &str, trade: &str, price: &str, tx: &str| {
        json!({
            "id": block, "block_time": bt, "block_number": block, "log_index": log,
            "token_address": token, "trade_type": trade, "bnb_amount": "1",
            "token_amount": "1000", "price_usd": price, "price_bnb": "0.0001",
            "trader_address": W1, "sender_address": W1,
            "tx_hash": tx, "platform": "fourmeme", "price_outlier": false,
            "experiment_id": EXP_ID
        })
    };
    json!({
        "wallets": [
            {"id": "w1", "address": W1, "chain": "bsc", "name": "Wallet One", "category": "pump_group",
             "created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z"},
            {"id": "w2", "address": W2, "chain": "bsc", "name": "Wallet Two", "category": "good_holder",
             "created_at": "2026-12-02T00:00:00.000Z", "updated_at": "2026-12-02T00:00:00.000Z"}
        ],
        "executors": [{
            "id": "ex1", "name": "Main", "address": W1, "auth_token": "cipher-SECRET-auth-token",
            "blockchain": "bsc", "reserve_native": 0.01,
            "created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z"
        }],
        "manual_trade_requests": [{
            "id": "m1", "experiment_id": "exp-w5-1", "token_address": TOKEN_A,
            "direction": "buy", "amount_bnb": 0.5, "sell_pct": null, "cards": 1,
            "status": "pending", "requested_by": "manual",
            "requested_at": "2026-12-25T00:01:00.000Z", "executed_at": null,
            "result": null, "error": null
        }],
        "token_holders": [{
            "id": 1, "token_address": TOKEN_A, "experiment_id": "exp-w5-1",
            "holder_data": {"holders": [{"address": W1, "holder": W1, "balance_ratio": 0.5, "balance_usd": "10", "main_coin_balance": "1"}]},
            "snapshot_id": "s1", "checked_at": "2026-12-24T01:00:00.000Z",
            "created_at": "2026-12-24T00:00:00.000Z"
        }],
        "experiments": [{
            "id": "exp-w5-1", "experiment_name": "Manual Exp", "status": "running",
            "trading_mode": "virtual", "config": {},
            "created_at": "2026-12-09T00:00:00.000Z", "updated_at": "2026-12-09T00:00:00.000Z"
        }, {
            "id": EXP_ID, "experiment_name": "W6 Exp", "trading_mode": "virtual",
            "created_at": "2026-12-09T00:00:00.000Z"
        }],
        "experiment_tokens": [
            {"token_address": TOKEN_A, "token_symbol": "OLD", "creator_address": "0xc", "platform": "fourmeme",
             "blockchain": "bsc", "discovered_at": T0, "experiment_id": EXP_ID,
             "raw_api_data": {"creator_address": "0xcreator"}},
            {"token_address": TOKEN_A, "token_symbol": "AAA", "creator_address": "0xc", "platform": "flap",
             "blockchain": "bsc", "discovered_at": T1, "experiment_id": EXP_ID,
             "raw_api_data": {"creator_address": "0xcreator"}},
            {"token_address": TOKEN_B, "token_symbol": "BBB", "creator_address": "0xc", "platform": "fourmeme",
             "blockchain": "bsc", "discovered_at": T0, "experiment_id": EXP_ID}
        ],
        "wss_price_ticks": [
            tick(T0, 1, 1, TOKEN_A, "buy", "0.001", "0xt1"),
            tick(T1, 2, 1, TOKEN_A, "sell", "0.002", "0xt2"),
            tick(T5, 3, 1, TOKEN_B, "buy", "0.003", "0xt3")
        ],
        "token_profiles": [{
            "token_address": TOKEN_A, "category": "good", "source": null, "profile": null,
            "classified_at": null, "peak_mcap_usd": 100, "max_change_percent": "5.5",
            "final_change_percent": null, "classifier_version": "v3"
        }],
        "gmgn_wallet_profiles": [{
            "address": W1, "tags": ["arbitrager", "other"], "created_at_sec": 1700000000,
            "stats_period": "30d", "buy_count": 1, "sell_count": 2, "token_num": 3,
            "realized_profit": "4.5", "winrate": "0.5"
        }]
    })
}

#[test]
fn w5_w6_wallets_charts_rosters_and_sets_e2e() {
    let stack = start_stack(w5_w6_tables(), &[], &[]);
    let addr = stack.binary.addr;

    // W5 wallets list/detail.
    let r = request(addr, "GET", "/api/wallets", &[], None);
    assert_eq!(r.status, 200);
    let wallets = r.json()["data"].as_array().expect("wallets").clone();
    assert_eq!(wallets.len(), 2);
    assert_eq!(wallets[0]["id"], json!("w2"), "order id desc");
    assert_eq!(wallets[1]["id"], json!("w1"));
    let r = request(addr, "GET", &format!("/api/wallets/{W1}"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["address"], json!(W1));
    assert_eq!(j["data"]["name"], json!("Wallet One"));
    assert_eq!(j["data"]["category"], json!("pump_group"));
    assert_eq!(j["data"]["chain"], json!("bsc"));

    // W5 executors: auth_token never leaves the server (SAFE_COLUMNS).
    let r = request(addr, "GET", "/api/executors", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"][0]["id"], json!("ex1"));
    assert!(j["data"][0].get("auth_token").is_none());
    assert!(!r.body_text().contains("cipher-SECRET-auth-token"));

    // Missing ENCRYPTION_KEY: executor plain-private-key write fails fast 500
    // (OQ-16, no temporary key) BEFORE any DB call.
    stack.fake.clear_requests();
    let plain_pk = format!("0x{}", "11".repeat(32));
    let r = json_request(
        addr,
        "POST",
        "/api/executors",
        &json!({"name": "NoKey", "address": W2, "auth_token": plain_pk}),
    );
    assert_eq!(r.status, 500);
    assert_eq!(
        r.json()["error"],
        json!("未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）")
    );
    assert!(
        stack.fake.requests().is_empty(),
        "missing ENCRYPTION_KEY must fail before DB insert"
    );

    // W5 manual trades GET.
    let r = request(addr, "GET", "/api/experiment/exp-w5-1/manual-trades", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"].as_array().expect("manual").len(), 1);
    assert_eq!(j["data"][0]["id"], json!("m1"));
    assert_eq!(j["data"][0]["direction"], json!("buy"));
    assert_eq!(j["data"][0]["status"], json!("pending"));

    // W5 token holders snapshot aggregation + creator + wallet categories.
    let r = request(
        addr,
        "GET",
        &format!("/api/token-holders/{TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["token_address"], json!(TOKEN_A));
    assert_eq!(j["data"]["creator_address"], json!("0xcreator"));
    assert_eq!(j["data"]["stats"]["total_snapshots"], json!(1));
    assert_eq!(j["data"]["stats"]["total_holders"], json!(1));
    assert_eq!(j["data"]["stats"]["blacklisted_holders"], json!(1));
    assert_eq!(j["data"]["snapshots"][0]["experiment_name"], json!("exp-w5-1"));
    assert_eq!(j["data"]["snapshots"][0]["holders"][0]["address"], json!(W1));
    assert_eq!(j["data"]["snapshots"][0]["holders"][0]["category"], json!("pump_group"));

    // W6 rosters: famous (file cache), smart money, arb-bot (DB cursor).
    let r = request(addr, "GET", "/api/rosters/famous-wallets", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["version"], json!("v1"));
    assert_eq!(j["data"]["wallets"], json!(["0xabc"]));
    assert_eq!(j["data"]["behavior"]["0xabc"], json!("swing"));
    assert_eq!(j["data"]["behaviorTaxonomy"]["swing"]["label"], json!("中短波段"));
    let r = request(addr, "GET", "/api/rosters/smart-money-wallets", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["wallets"], json!(["0xaa"]));
    assert_eq!(j["data"]["profiles"]["0xaa"]["twitterUsername"], json!("tw"));
    let r = request(addr, "GET", "/api/rosters/arb-bot-wallets", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["wallets"], json!([W1]));
    assert_eq!(j["data"]["profiles"][W1]["tags"], json!(["arbitrager"]));
    assert_eq!(j["data"]["profiles"][W1]["realizedProfitUsd"], json!(4.5));

    // W6 buy-point sets (temp files) + traversal guard.
    let r = request(addr, "GET", "/api/buy-point-sets", &[], None);
    assert_eq!(r.status, 200);
    let sets = r.json()["data"].as_array().expect("sets").clone();
    assert_eq!(sets.len(), 1);
    assert_eq!(sets[0]["name"], json!("s1"));
    assert_eq!(sets[0]["points"], json!(2));
    assert_eq!(sets[0]["tokens"], json!(2));
    assert_eq!(sets[0]["source"], json!("trades"));
    let r = request(addr, "GET", "/api/buy-point-set?set=s1&token=0xaaa", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(
        j["data"]["points"],
        json!([{"tokenAddress": "0xAAA", "id": 1}])
    );
    assert_eq!(j["data"]["signals"], json!([{"anchor": "t1"}]));
    let r = request(addr, "GET", "/api/buy-point-set?set=../evil", &[], None);
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], json!("set 名非法: ../evil"));

    // W6 chart APIs over fake ticks.
    let r = request(
        addr,
        "GET",
        &format!("/api/ticks?tokenAddress={TOKEN_A}&withinSeconds=2"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["pagination"], json!({"total": 2, "limit": 1000, "offset": 0}));
    let data = j["data"].as_array().expect("ticks");
    assert_eq!(data.len(), 2);
    assert_eq!(data[0]["block_time"], json!(T0));
    assert_eq!(data[1]["block_time"], json!(T1));
    assert_eq!(data[0]["tx_hash"], json!("0xt1"));

    let r = request(
        addr,
        "GET",
        &format!("/api/tokens/price-series?tokenAddress={TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["meta"], json!({"totalRows": 2}));
    let pts = j["data"].as_array().expect("price series");
    assert_eq!(pts.len(), 2);
    assert_eq!(pts[0]["p"].as_f64(), Some(0.001));
    assert_eq!(pts[1]["p"].as_f64(), Some(0.002));

    let r = request(
        addr,
        "GET",
        &format!("/api/tokens/holder-series?tokenAddress={TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["meta"], json!({"totalRows": 2, "holders": 0}));
    let pts = j["data"].as_array().expect("holder series");
    assert_eq!(pts.len(), 2);
    assert_eq!(pts[0]["holders"], json!(1));
    assert_eq!(pts[1]["holders"], json!(0));

    let r = request(
        addr,
        "GET",
        &format!("/api/token-ticks/info?token={TOKEN_A}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["token_symbol"], json!("AAA"));
    assert_eq!(r.json()["data"]["platform"], json!("flap"));
    assert_eq!(r.json()["data"]["experiment_id"], json!(EXP_ID));

    // W6 trader trades (legacy page helper) + W6 pages byte-identical.
    let r = request(addr, "GET", &format!("/api/trader/{W1}/trades"), &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["total"], json!(3));
    assert_eq!(j["truncated"], json!(false));
    assert_eq!(j["data"][0]["tx_hash"], json!("0xt3"));
    assert_eq!(j["tokenSymbols"][TOKEN_A], json!("AAA"));
    assert_eq!(j["tokenPlatforms"][TOKEN_A], json!("flap"));
    assert_eq!(j["experimentInfo"][EXP_ID]["name"], json!("W6 Exp"));

    let r = request(addr, "GET", "/token-ticks", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("token_ticks.html"));
    let r = request(addr, "GET", "/trader/0xabc", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("trader_detail.html"));
}

// ───────────────────────────── W7 ─────────────────────────────

fn w7_tables() -> Value {
    json!({
        "experiments": [{
            "id": "exp-w7-1", "experiment_name": "W7 Hourly", "trading_mode": "virtual",
            "status": "completed", "started_at": "2026-11-18T01:00:00Z",
            "stopped_at": "2026-11-18T02:00:00Z", "created_at": "2026-11-18T00:30:00Z",
            "config": {"platform": "fourmeme"}, "blockchain": "fourmeme"
        }],
        "experiment_events": [{
            "id": "ev1", "experiment_id": "exp-w7-1", "action": "buy",
            "chain": "legacy", "created_at": "2026-12-24T23:00:00.000Z",
            "summary": "S", "details": {"k": 1}
        }],
        "model_iteration_metrics": [
            {"id": "m1", "iteration_no": 1, "status": "ok"},
            {"id": "m2", "iteration_no": 2, "status": "ok"}
        ]
    })
}

#[test]
fn w7_events_metrics_and_api_status_no_network_e2e() {
    let stack = start_stack(w7_tables(), &[], &[]);
    let addr = stack.binary.addr;

    // Events list + chain correction from experiments.blockchain.
    let r = request(addr, "GET", "/api/events", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["pagination"], json!({"total": 1, "limit": 50, "offset": 0}));
    assert_eq!(j["data"][0]["id"], json!("ev1"));
    assert_eq!(j["data"][0]["chain"], json!("fourmeme"));
    assert_eq!(j["data"][0]["summary"], json!("S"));
    assert_eq!(j["data"][0]["details"], json!({"k": 1}));

    // Purge: validation 400; keepHours 200 with cutoff; purgeAll empties fake table.
    let r = json_request(addr, "DELETE", "/api/events/purge", &json!({"keepHours": 0}));
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], json!("请提供有效的保留小时数"));
    let r = json_request(addr, "DELETE", "/api/events/purge", &json!({"keepHours": 24}));
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["deleted"], json!(0));
    let cutoff = j["cutoff"].as_str().unwrap_or("");
    assert!(cutoff.contains('T') && cutoff.ends_with('Z'), "cutoff={cutoff}");
    assert!(stack
        .fake
        .requests()
        .iter()
        .any(|q| q.path == "/rest/v1/experiment_events" && q.method == "DELETE"
            && q.query_get("created_at").map(|v| v.starts_with("lt.")).unwrap_or(false)));
    let r = json_request(addr, "DELETE", "/api/events/purge", &json!({"purgeAll": true}));
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"success": true, "deleted": 0}));
    assert!(stack.fake.table_rows("experiment_events").is_empty());

    // Model metrics list/detail/404-mapped-500.
    let r = request(addr, "GET", "/api/model-metrics", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["pagination"], json!({"total": 2, "limit": 50, "offset": 0}));
    assert_eq!(j["data"][0]["id"], json!("m2"));
    assert_eq!(j["data"][1]["id"], json!("m1"));
    let r = request(addr, "GET", "/api/model-metrics/m1", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["status"], json!("ok"));
    let r = request(addr, "GET", "/api/model-metrics/nope", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(
        r.json()["error"],
        json!("JSON object requested, multiple (or no) rows returned")
    );

    // api-status with no keys / no new-apis.js → 4 providers, zero network, zero DB.
    stack.fake.clear_requests();
    let r = request(addr, "GET", "/api/api-status?refresh=1", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["fresh"], json!(true));
    assert_eq!(j["cachedAt"], Value::Null);
    let providers = j["providers"].as_array().expect("providers");
    let ids: Vec<&str> = providers
        .iter()
        .map(|p| p["id"].as_str().unwrap_or(""))
        .collect();
    assert_eq!(ids, vec!["apidance", "ave", "gmgn", "ankr"]);
    assert_eq!(providers[0]["status"], json!("error"));
    assert!(providers[0]["error"]
        .as_str()
        .unwrap_or("")
        .contains("new-apis.js"));
    assert_eq!(providers[1]["status"], json!("unconfigured"));
    assert_eq!(providers[2]["configured"], json!(false));
    assert_eq!(providers[3]["configured"], json!(false));
    assert!(stack.fake.requests().is_empty(), "api-status must not touch DB");
    let r = request(addr, "GET", "/api/api-status", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["fresh"], json!(false));
    assert!(r.json()["cachedAt"].as_str().is_some());

    // Missing AVE_API_KEY fail-fast (zero network) on platform-tokens.
    let r = request(addr, "GET", "/api/platform/tokens?tag=x", &[], None);
    assert_eq!(r.status, 500);
    assert_eq!(r.json()["error"], json!("AVE_API_KEY 未配置"));

    // W7 page templates.
    let r = request(addr, "GET", "/monitor", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("monitor.html"));
    let r = request(addr, "GET", "/api-status", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("api-status.html"));
}

// ───────────────────────────── W8 ─────────────────────────────

fn w8_tables() -> Value {
    json!({
        "wallet_profiles": [{
            "id": "p1", "wallet_address": WALLET, "blockchain": "bsc",
            "total_participations": 3, "early_trade_count": 3,
            "categories": {"fake_pump": 3}, "dominant_category": "fake_pump",
            "label": "pump_group", "updated_at": "2026-12-20T01:00:00.000Z"
        }],
        "experiments": [{
            "id": "exp-1", "experiment_name": "E", "trading_mode": "virtual",
            "status": "completed", "created_at": "2026-12-20T00:00:00Z",
            "blockchain": "bsc"
        }],
        "experiment_tokens": [{
            "experiment_id": "exp-1", "token_address": TOKEN_A, "token_symbol": "AAA",
            "blockchain": "bsc", "platform": "fourmeme",
            "human_judges": {"category": "fake_pump"}
        }]
    })
}

#[test]
fn w8_ave_proxy_platform_tokens_and_wallet_analysis_e2e() {
    let ave_key = "test-ave-key-SECRET-not-real";
    let stack = start_stack(
        w8_tables(),
        &[("AVE_API_KEY", ave_key)],
        &[],
    );
    let addr = stack.binary.addr;

    // Fake AVE endpoints (loopback; config ave.apiUrl + body baseURL both point here).
    stack.fake.add_route_json(
        "GET",
        "/v2/tokens/0xaa-bsc",
        200,
        &json!({
            "data": {
                "token": {
                    "name": "Token AA", "symbol": "AAA", "token": "0xaa",
                    "chain": "bsc", "launch_at": 1700000000, "holders": 5,
                    "main_pair": "0xaa_fo"
                },
                "pairs": [],
                "is_audited": 1
            }
        }),
    );
    stack.fake.add_route_json(
        "GET",
        "/v2/tokens/platform",
        200,
        &json!({"data": [{"token": "0xaa", "symbol": "AAA", "chain": "bsc", "name": "Token AA", "holders": 1}]}),
    );
    stack.fake.add_route_json(
        "GET",
        "/v2/tokens/0xerr-bsc",
        500,
        &json!({"message": "server broken"}),
    );

    // AVE detail via config URL + env key (real CurlAveHttp → curl → loopback).
    stack.fake.clear_requests();
    let r = json_request(
        addr,
        "POST",
        "/api/ave-token/detail",
        &json!({"tokenId": "0xaa-bsc"}),
    );
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["data"]["token"]["name"], json!("Token AA"));
    assert_eq!(j["data"]["token"]["symbol"], json!("AAA"));
    assert_eq!(j["data"]["token"]["holders"], json!(5));
    assert_eq!(j["data"]["is_audited"], json!(1));
    let reqs = stack.fake.requests();
    let ave_req = reqs
        .iter()
        .find(|q| q.path == "/v2/tokens/0xaa-bsc")
        .expect("AVE detail request");
    assert_eq!(ave_req.method, "GET");
    assert_eq!(ave_req.header("x-api-key"), Some(ave_key));
    assert!(stack.fake.table_rows("wallet_profiles").len() == 1, "DB untouched");

    // Body baseURL + apiKey override config/env.
    let r = json_request(
        addr,
        "POST",
        "/api/ave-token/detail",
        &json!({"tokenId": "0xaa-bsc", "baseURL": stack.fake.base_url(), "apiKey": "body-ave-key"}),
    );
    assert_eq!(r.status, 200);
    let last_ave = stack
        .fake
        .requests()
        .into_iter()
        .rev()
        .find(|q| q.path == "/v2/tokens/0xaa-bsc")
        .expect("body override request");
    assert_eq!(last_ave.header("x-api-key"), Some("body-ave-key"));

    // GET /api/platform/tokens uses config ave.apiUrl + env AVE_API_KEY.
    let r = request(addr, "GET", "/api/platform/tokens?tag=fourmeme_in_new", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["success"], json!(true));
    assert_eq!(j["count"], json!(1));
    assert_eq!(j["tokens"][0]["symbol"], json!("AAA"));
    assert_eq!(
        j["requestParams"],
        json!({"tag": "fourmeme_in_new", "chain": "bsc", "limit": 100, "orderby": "created_at"})
    );
    let plat_req = stack
        .fake
        .requests()
        .into_iter()
        .rev()
        .find(|q| q.path == "/v2/tokens/platform")
        .expect("AVE platform request");
    assert_eq!(plat_req.header("x-api-key"), Some(ave_key));
    assert_eq!(plat_req.query_get("tag"), Some("fourmeme_in_new"));
    assert_eq!(plat_req.query_get("chain"), Some("bsc"));
    assert_eq!(plat_req.query_get("orderby"), Some("created_at"));

    // AVE upstream non-2xx → 500 mapped error message.
    let r = json_request(
        addr,
        "POST",
        "/api/ave-token/detail",
        &json!({"tokenId": "0xerr-bsc"}),
    );
    assert_eq!(r.status, 500);
    assert_eq!(
        r.json()["error"],
        json!("API请求失败: 500 - server broken")
    );

    // Missing tokenId 400 (no AVE call); missing tag 400.
    stack.fake.clear_requests();
    let r = json_request(addr, "POST", "/api/ave-token/detail", &json!({}));
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], json!("tokenId不能为空"));
    let r = request(addr, "GET", "/api/platform/tokens", &[], None);
    assert_eq!(r.status, 400);
    assert_eq!(r.json()["error"], json!("tag 参数是必需的"));
    assert!(stack.fake.requests().is_empty());

    // W8 wallet-analysis DB routes.
    let r = request(addr, "GET", "/api/wallet-analysis/stats", &[], None);
    assert_eq!(r.status, 200);
    let j = r.json();
    assert_eq!(j["data"]["totalProfiles"], json!(1));
    assert_eq!(j["data"]["labelStats"], json!({"pump_group": 1}));
    assert_eq!(j["data"]["categoryStats"], json!({"fake_pump": 1}));
    assert_eq!(j["data"]["lastUpdated"], json!("2026-12-20T01:00:00.000Z"));
    let r = request(
        addr,
        "GET",
        &format!("/api/wallet-analysis/profiles/{WALLET}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["wallet_address"], json!(WALLET));
    assert_eq!(r.json()["data"]["label"], json!("pump_group"));
    let r = request(addr, "GET", "/api/wallet-analysis/profiles/0xdead", &[], None);
    assert_eq!(r.status, 404);
    assert_eq!(r.json()["error"], json!("钱包画像不存在"));
    let r = request(addr, "GET", "/api/wallet-analysis/token-count", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"]["count"], json!(1));

    // W8 pages byte-identical.
    let r = request(addr, "GET", "/wallet-analysis", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("wallet_analysis.html"));
    let r = request(addr, "GET", "/platform-tokens", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("platform_tokens.html"));
}

// ───────────────────────────── auth + env precedence ─────────────────────────────

#[test]
fn auth_env_precedence_and_secret_log_hygiene_e2e() {
    let token = "auth-token-SECRET-not-real";
    let stack = start_stack(
        w2_tables(),
        &[
            ("API_TOKEN", token),
            ("SUPABASE_URL", "http://127.0.0.1:1"),
        ],
        &[("SUPABASE_URL", "@FAKE_URL@")],
    );
    let addr = stack.binary.addr;

    // Startup log proves process env overrides env file and service key source.
    let out_logs = stack.binary.stdout.joined();
    assert!(out_logs.contains("db key source=ServiceKey"));
    assert!(out_logs.contains(&format!("url={}", stack.fake.base_url())));
    assert!(!out_logs.contains("http://127.0.0.1:1"));

    // /api/* denied JSON 401 (no success key), zero DB.
    let r = request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(
        r.json(),
        json!({"error": "未授权访问，请在 URL 中添加 ?token=xxx"})
    );
    assert!(stack.fake.requests().is_empty());

    // Non-API denied text/html 401.
    let r = request(addr, "GET", "/experiments", &[], None);
    assert_eq!(r.status, 401);
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(r.body_text(), "未授权访问，请在 URL 中添加 ?token=xxx");

    // Static resources bypass auth (prefix rule).
    let r = request(addr, "GET", "/static/js/sell_debounce.js", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type"), Some("text/javascript; charset=utf-8"));

    // ?token= allows + sets cookie; process-env SUPABASE_URL override hits fake DB.
    let r = request(
        addr,
        "GET",
        &format!("/api/experiments?token={token}"),
        &[],
        None,
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][0]["id"], json!(EXP_ID));
    let cookie_header = r.header("set-cookie").expect("set-cookie").to_string();
    assert!(cookie_header.starts_with(&format!("api_token={token}; Max-Age=604800; Path=/; Expires=")));
    assert!(cookie_header.ends_with("; HttpOnly; SameSite=Strict"));
    let cookie_pair = cookie_header
        .split(';')
        .next()
        .expect("cookie pair")
        .to_string();
    let reqs = stack.fake.requests();
    assert!(!reqs.is_empty(), "request must reach fake DB via process env URL");
    assert_eq!(reqs[0].header("apikey"), Some(SERVICE_KEY));

    // Cookie auth works for page.
    let r = request(addr, "GET", "/experiments", &[("Cookie", &cookie_pair)], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.body, template_bytes("experiments.html"));

    // Wrong token / duplicated token array → 401.
    let r = request(addr, "GET", "/experiments?token=wrong", &[], None);
    assert_eq!(r.status, 401);
    let r = request(
        addr,
        "GET",
        &format!("/api/experiments?token={token}&token={token}"),
        &[],
        None,
    );
    assert_eq!(r.status, 401);
    assert_eq!(r.header("content-type"), Some("application/json; charset=utf-8"));

    // Secret hygiene: stdout, stderr and log files never contain keys/token;
    // request log paths never carry ?token= query.
    let all_out = format!(
        "{}\n{}\n{}",
        stack.binary.stdout.joined(),
        stack.binary.stderr.joined(),
        stack.binary.log_files_text()
    );
    for secret in [SERVICE_KEY, ANON_KEY, token] {
        assert!(!all_out.contains(secret), "secret leaked into logs: {secret}");
    }
    assert!(!all_out.contains("?token="), "token query must not be logged");
    assert!(all_out.contains(&format!("GET /api/experiments")));
}

#[test]
fn anon_key_fallback_parity_e2e() {
    let stack = start_stack(
        json!({
            "experiments": [{
                "id": EXP_ID, "experiment_name": "anon-exp", "status": "stopped",
                "trading_mode": "virtual", "config": {}, "created_at": "2026-12-25T00:00:00.000Z"
            }]
        }),
        &[("SUPABASE_SERVICE_KEY", "")],
        &[],
    );
    let addr = stack.binary.addr;
    assert!(stack
        .binary
        .stdout
        .joined()
        .contains("db key source=AnonFallback"));

    let r = request(addr, "GET", "/api/experiments", &[], None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["data"][0]["id"], json!(EXP_ID));
    let reqs = stack.fake.requests();
    let list_req = reqs
        .iter()
        .find(|q| q.path == "/rest/v1/experiments")
        .expect("fake DB call");
    assert_eq!(list_req.header("apikey"), Some(ANON_KEY));
    assert_eq!(
        list_req.header("authorization"),
        Some(format!("Bearer {ANON_KEY}").as_str())
    );
    assert!(reqs.iter().all(|q| q.header("apikey") != Some(SERVICE_KEY)));
}
