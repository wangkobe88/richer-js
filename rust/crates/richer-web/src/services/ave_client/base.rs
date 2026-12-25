//! AVE client base: error model, injectable HTTP surface (`AveHttp`),
//! fake + production adapters, axios-equivalent query/body serialization and
//! JS-safe value coercion helpers.
//!
//! Contract: `docs/rust-migration/specs/richer-web/ave-api-client.md` (rv1).
//! Pure logic — only [`CurlAveHttp`] (production binary adapter) touches the
//! process boundary, and it delegates to the system `curl` binary (no new
//! crate dependency, same precedent as `db_http::PostgrestCurlDb`).

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde_json::{Map, Value};

use crate::curl_safety::curl_failure_message;
use crate::http::encode_uri_component;
use crate::js;
use crate::services::js_trim;
use richer_core::jsnum;
use richer_strategy::strategy::value::{js_lt, js_lte, JsVal};

pub const DEFAULT_BASE_URL: &str = "https://prod.ave-api.com";
pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;

/// JS error model: `AveAPIError` (name/message/code) or native `Error` /
/// `TypeError` (name/message, code absent).
#[derive(Debug, Clone, PartialEq)]
pub struct AveError {
    pub name: &'static str,
    pub message: String,
    pub code: Option<i64>,
    /// `true` when `code` was present on the JS error object (AveAPIError),
    /// even if `null`. Native `Error` has no `code` property at all.
    pub has_code: bool,
}

impl AveError {
    pub fn api(message: impl Into<String>, code: Option<i64>) -> Self {
        Self {
            name: "AveAPIError",
            message: message.into(),
            code,
            has_code: true,
        }
    }

    pub fn plain(message: impl Into<String>) -> Self {
        Self {
            name: "Error",
            message: message.into(),
            code: None,
            has_code: false,
        }
    }

    pub fn type_error(message: impl Into<String>) -> Self {
        Self {
            name: "TypeError",
            message: message.into(),
            code: None,
            has_code: false,
        }
    }
}

impl std::fmt::Display for AveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AveError {}

/// Serialized request log recorded by both the JS recorder (stub axios
/// adapter) and the Rust `FakeAveHttp` (fixture parity).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AveHttpRequest {
    pub method: String,
    pub base_url: String,
    pub path: String,
    pub url: String,
    pub query_string: String,
    pub query_pairs: Vec<(String, String)>,
    pub headers_subset: BTreeMap<String, String>,
    pub body_text: Option<String>,
    pub timeout_ms: u64,
}

impl AveHttpRequest {
    pub fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("method".to_string(), Value::String(self.method.clone()));
        obj.insert(
            "base_url".to_string(),
            Value::String(self.base_url.clone()),
        );
        obj.insert("path".to_string(), Value::String(self.path.clone()));
        obj.insert("url".to_string(), Value::String(self.url.clone()));
        obj.insert(
            "query_string".to_string(),
            Value::String(self.query_string.clone()),
        );
        obj.insert(
            "query_pairs".to_string(),
            Value::Array(
                self.query_pairs
                    .iter()
                    .map(|(k, v)| {
                        Value::Array(vec![
                            Value::String(k.clone()),
                            Value::String(v.clone()),
                        ])
                    })
                    .collect(),
            ),
        );
        let mut headers = Map::new();
        for (k, v) in &self.headers_subset {
            headers.insert(k.clone(), Value::String(v.clone()));
        }
        obj.insert("headers_subset".to_string(), Value::Object(headers));
        obj.insert(
            "body_text".to_string(),
            match &self.body_text {
                Some(t) => Value::String(t.clone()),
                None => Value::Null,
            },
        );
        obj.insert("timeout_ms".to_string(), Value::from(self.timeout_ms));
        Value::Object(obj)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AveHttpOutcome {
    Response { status: u16, body_text: String },
    Transport { code: Option<String>, message: String },
    Config { message: String },
}

/// Injectable external AVE HTTP surface. Tests and fixtures use
/// [`FakeAveHttp`]; the production binary wires [`CurlAveHttp`].
pub trait AveHttp: Send + Sync {
    fn send(&self, req: &AveHttpRequest) -> AveHttpOutcome;
}

/// Deterministic stub adapter driven by fixture `fake_http.stubs` (zero
/// network). Mirrors the JS recorder's axios adapter semantics.
pub struct FakeAveHttp {
    stubs: Vec<Stub>,
    used: Mutex<Vec<bool>>,
    calls: Mutex<Vec<AveHttpRequest>>,
}

#[derive(Debug, Clone)]
struct Stub {
    kind: String,
    status: u16,
    body_text: String,
    code: Option<String>,
    message: String,
    match_method: Option<String>,
    match_path: Option<String>,
}

/// Fail-loud placeholder used until the binary wires [`CurlAveHttp`] (tests
/// and W1–W6 fixtures never hit real AVE).
#[derive(Debug, Default)]
pub struct UnavailableAveHttp;

impl AveHttp for UnavailableAveHttp {
    fn send(&self, _req: &AveHttpRequest) -> AveHttpOutcome {
        AveHttpOutcome::Config {
            message: "AVE HTTP adapter 尚未接入（richer-web）".to_string(),
        }
    }
}

/// Production HTTP adapter using the system `curl` binary (no new crate).
/// URL and headers (including `X-API-KEY`) are passed through a `0600` `-K`
/// config file so secrets never appear in argv.
pub struct CurlAveHttp;

impl CurlAveHttp {
    pub fn new() -> Self {
        Self
    }
}

impl Default for CurlAveHttp {
    fn default() -> Self {
        Self::new()
    }
}

impl AveHttp for CurlAveHttp {
    fn send(&self, req: &AveHttpRequest) -> AveHttpOutcome {
        match curl_send(req) {
            Ok(outcome) => outcome,
            Err(message) => AveHttpOutcome::Config { message },
        }
    }
}

fn curl_quote(s: &str) -> String {
    let mut out = String::from("\"");
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Build `curl -K` config content (URL + headers + body via stdin).
pub fn build_curl_config(req: &AveHttpRequest) -> String {
    let mut out = String::new();
    out.push_str("url = ");
    out.push_str(&curl_quote(&req.url));
    out.push('\n');
    for (k, v) in &req.headers_subset {
        out.push_str("header = ");
        out.push_str(&curl_quote(&format!("{k}: {v}")));
        out.push('\n');
    }
    out
}

static CURL_CONFIG_SEQ: AtomicU64 = AtomicU64::new(0);
const CURL_CONFIG_ATTEMPTS: u32 = 100;

/// Drop guard for the `-K` temp config: removes the file on every exit path
/// (success, spawn/wait/write failure, panic).
struct TempConfigFile {
    path: std::path::PathBuf,
}

impl Drop for TempConfigFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Create a brand-new `0600` curl config file (`create_new`, never reusing or
/// truncating an existing path such as a pre-planted symlink/0644 file).
/// Collisions retry with a new name; any write failure removes the file via
/// the Drop guard.
fn write_curl_config_in(
    dir: &std::path::Path,
    pid: u32,
    base_seq: u64,
    content: &str,
) -> Result<TempConfigFile, String> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    for attempt in 0..CURL_CONFIG_ATTEMPTS {
        let path = dir.join(format!("richer-web-ave-{pid}-{base_seq}-{attempt}.conf"));
        match opts.open(&path) {
            Ok(mut file) => {
                let guard = TempConfigFile { path };
                if let Err(err) = file
                    .write_all(content.as_bytes())
                    .and_then(|_| file.flush())
                {
                    drop(file);
                    return Err(format!("curl config write failed: {err}"));
                }
                drop(file);
                return Ok(guard);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("curl config create failed: {err}")),
        }
    }
    Err("curl config create failed: exhausted temp file names".to_string())
}

/// Build curl argv without URL / API key (both live in the `0600` `-K` config
/// file; request body is piped on stdin). Mirrors axios 1.13.4 defaults:
/// follow redirects (follow-redirects maxRedirects default 21 via `-L
/// --max-redirs 21`), ignore proxy environment (`--noproxy *`).
pub fn build_curl_args(
    req: &AveHttpRequest,
    timeout_ms: u64,
    config_path: &str,
) -> Vec<String> {
    let timeout_sec = format!("{:.3}", timeout_ms as f64 / 1000.0);
    let mut args: Vec<String> = vec![
        "--silent".to_string(),
        "--show-error".to_string(),
        "--location".to_string(),
        "--max-redirs".to_string(),
        "21".to_string(),
        "--noproxy".to_string(),
        "*".to_string(),
        "--max-time".to_string(),
        timeout_sec,
        "--request".to_string(),
        req.method.clone(),
        "--config".to_string(),
        config_path.to_string(),
        "--write-out".to_string(),
        "\n%{http_code}".to_string(),
    ];
    if req.body_text.is_some() {
        args.push("--data-binary".to_string());
        args.push("@-".to_string());
    }
    args
}

fn curl_send(req: &AveHttpRequest) -> Result<AveHttpOutcome, String> {
    curl_send_in(req, "curl", &std::env::temp_dir())
}

/// Execute curl via an explicit program path and config directory (production
/// uses `curl` + `std::env::temp_dir()`; tests inject a fake script + tempdir).
fn curl_send_in(
    req: &AveHttpRequest,
    program: &str,
    config_dir: &std::path::Path,
) -> Result<AveHttpOutcome, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let config = build_curl_config(req);
    let pid = std::process::id();
    let seq = CURL_CONFIG_SEQ.fetch_add(1, Ordering::SeqCst);
    let guard = write_curl_config_in(config_dir, pid, seq, &config)?;
    let config_path = guard.path.to_string_lossy().to_string();
    let args = build_curl_args(req, req.timeout_ms, &config_path);
    let has_body = req.body_text.is_some();
    let mut cmd = Command::new(program);
    cmd.args(&args);
    cmd.stdin(if has_body {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("curl spawn failed: {e}"))?;
    if let Some(body) = &req.body_text {
        if let Some(mut stdin) = child.stdin.take() {
            // Match previous behavior: a broken pipe here must not mask a curl
            // response/exit status; EOF close lets curl finish and be reaped.
            let _ = stdin.write_all(body.as_bytes());
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("curl wait failed: {e}"))?;
    // Drop removes the temp config before response mapping/return.
    drop(guard);
    if !output.status.success() {
        let exit_code = output.status.code();
        let stderr = String::from_utf8_lossy(&output.stderr);
        if exit_code == Some(28) {
            return Ok(AveHttpOutcome::Transport {
                code: Some("ECONNABORTED".to_string()),
                message: format!("timeout of {}ms exceeded", req.timeout_ms),
            });
        }
        let exit = exit_code.unwrap_or(-1);
        let code = match exit {
            6 => "ENOTFOUND",
            7 => "ECONNREFUSED",
            _ => "ERR_CURL",
        };
        // Never echo raw curl stderr (may contain URL/path keys/headers).
        let message = curl_failure_message(exit_code, req.timeout_ms, &stderr);
        return Ok(AveHttpOutcome::Transport {
            code: Some(code.to_string()),
            message,
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let split = stdout.rfind('\n');
    let (body_text, status_text) = match split {
        Some(idx) => (&stdout[..idx], &stdout[idx + 1..]),
        None => ("", stdout.as_str()),
    };
    let status = status_text.trim().parse::<u16>().unwrap_or(0);
    Ok(AveHttpOutcome::Response {
        status,
        body_text: body_text.to_string(),
    })
}

impl FakeAveHttp {
    pub fn new(stubs: Vec<Value>) -> Result<Self, String> {
        let mut parsed = Vec::new();
        for (i, raw) in stubs.iter().enumerate() {
            let obj = match raw.as_object() {
                Some(m) => m,
                None => return Err(format!("ave_http.stubs[{i}] 须为对象")),
            };
            let kind = obj
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("response")
                .to_string();
            let status = obj
                .get("status")
                .and_then(Value::as_u64)
                .map(|v| v as u16)
                .unwrap_or(200);
            let body_text = match obj.get("body_text") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Null) | None => String::new(),
                Some(other) => other.to_string(),
            };
            let code = obj
                .get("code")
                .and_then(Value::as_str)
                .map(str::to_string);
            let message = obj
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let (match_method, match_path) = match obj.get("match") {
                Some(Value::Object(m)) => (
                    m.get("method")
                        .and_then(Value::as_str)
                        .map(|s| s.to_ascii_uppercase()),
                    m.get("path").and_then(Value::as_str).map(str::to_string),
                ),
                _ => (None, None),
            };
            parsed.push(Stub {
                kind,
                status,
                body_text,
                code,
                message,
                match_method,
                match_path,
            });
        }
        let used = vec![false; parsed.len()];
        Ok(Self {
            stubs: parsed,
            used: Mutex::new(used),
            calls: Mutex::new(Vec::new()),
        })
    }

    pub fn calls(&self) -> Vec<AveHttpRequest> {
        match self.calls.lock() {
            Ok(g) => g.clone(),
            Err(p) => p.into_inner().clone(),
        }
    }

    pub fn calls_json(&self) -> Vec<Value> {
        self.calls().iter().map(AveHttpRequest::to_json).collect()
    }
}

impl AveHttp for FakeAveHttp {
    fn send(&self, req: &AveHttpRequest) -> AveHttpOutcome {
        match self.calls.lock() {
            Ok(mut g) => g.push(req.clone()),
            Err(p) => p.into_inner().push(req.clone()),
        }
        let mut used = match self.used.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut chosen: Option<usize> = None;
        for (i, stub) in self.stubs.iter().enumerate() {
            if used.get(i).copied().unwrap_or(false) {
                continue;
            }
            let method_ok = match &stub.match_method {
                Some(m) => req.method.eq_ignore_ascii_case(m),
                None => true,
            };
            let path_ok = match &stub.match_path {
                Some(p) => req.path == *p,
                None => true,
            };
            if method_ok && path_ok {
                chosen = Some(i);
                break;
            }
        }
        let idx = match chosen {
            Some(i) => {
                if let Some(slot) = used.get_mut(i) {
                    *slot = true;
                }
                i
            }
            None => {
                return AveHttpOutcome::Config {
                    message: "no ave_http stub".to_string(),
                }
            }
        };
        let stub = &self.stubs[idx];
        match stub.kind.as_str() {
            "response" => AveHttpOutcome::Response {
                status: stub.status,
                body_text: stub.body_text.clone(),
            },
            "timeout" => AveHttpOutcome::Transport {
                code: Some("ECONNABORTED".to_string()),
                message: format!("timeout of {}ms exceeded", req.timeout_ms),
            },
            "transport_error" => AveHttpOutcome::Transport {
                code: stub.code.clone().filter(|c| !c.is_empty()),
                message: stub.message.clone(),
            },
            "config_error" => AveHttpOutcome::Config {
                message: stub.message.clone(),
            },
            other => AveHttpOutcome::Config {
                message: format!("unsupported fake_http stub kind: {other}"),
            },
        }
    }
}

// ── JS-safe value helpers (Value = JSON.parse result) ───────────────────────

pub fn js_truthy_opt(v: Option<&Value>) -> bool {
    v.map(js::truthy).unwrap_or(false)
}

/// JS `value || fallback` over an optional JSON value.
pub fn or_value(v: Option<&Value>, fallback: Value) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => fallback,
    }
}

/// JS property read (`obj.key`). `None` = missing/undefined result; reading
/// from `null` throws a V8-like TypeError.
pub fn prop_of(v: &Value, key: &str) -> Result<Option<Value>, AveError> {
    match v {
        Value::Object(map) => Ok(map.get(key).cloned()),
        Value::Array(items) => {
            if key == "length" {
                Ok(Some(Value::from(items.len() as i64)))
            } else if let Ok(idx) = key.parse::<usize>() {
                Ok(items.get(idx).cloned())
            } else {
                Ok(None)
            }
        }
        Value::String(s) => {
            if key == "length" {
                Ok(Some(Value::from(s.encode_utf16().count() as i64)))
            } else if let Ok(idx) = key.parse::<usize>() {
                let units: Vec<u16> = s.encode_utf16().collect();
                Ok(units
                    .get(idx)
                    .map(|u| Value::String(String::from_utf16_lossy(&[*u]))))
            } else {
                Ok(None)
            }
        }
        Value::Null => Err(AveError::type_error(format!(
            "Cannot read properties of null (reading '{key}')"
        ))),
        _ => Ok(None),
    }
}

/// `value.key || fallback` where `value` is required (e.g. `data.token || {}`).
pub fn prop_or(v: &Value, key: &str, fallback: Value) -> Result<Value, AveError> {
    let raw = prop_of(v, key)?;
    Ok(or_value(raw.as_ref(), fallback))
}

/// JS `String(prop || default)` on an object field.
pub fn field_str(v: &Value, key: &str, default: Value) -> Result<String, AveError> {
    let raw = prop_of(v, key)?;
    Ok(js::to_string_js(&or_value(raw.as_ref(), default)))
}

/// JS `String(prop || '')` on an object field.
pub fn field_str_or_empty(v: &Value, key: &str) -> Result<String, AveError> {
    field_str(v, key, Value::String(String::new()))
}

/// JS `parseInt(prop) || 0` on an object field.
pub fn field_int_or_zero(v: &Value, key: &str) -> Result<Value, AveError> {
    let raw = prop_of(v, key)?;
    Ok(parse_int_or_zero(raw.as_ref()))
}

pub fn parse_int_or_zero(raw: Option<&Value>) -> Value {
    let n = js::js_parse_int(raw, None);
    if n.is_nan() || n == 0.0 {
        Value::from(0)
    } else {
        js::js_num_value(n)
    }
}

pub fn field_or(v: &Value, key: &str, default: Value) -> Result<Value, AveError> {
    let raw = prop_of(v, key)?;
    Ok(or_value(raw.as_ref(), default))
}

fn array_index_key(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    let n: u32 = key.parse().ok()?;
    if n == u32::MAX {
        return None;
    }
    Some(n)
}

/// `Object.entries(value)` semantics for JSON values (null throws). Object
/// keys follow JS own-property enumeration order (array-index keys ascending
/// first, then remaining insertion order).
pub fn entries_of(v: &Value) -> Result<Vec<(String, Value)>, AveError> {
    match v {
        Value::Object(map) => {
            let mut indexed: Vec<(u32, String, Value)> = Vec::new();
            let mut named: Vec<(String, Value)> = Vec::new();
            for (k, val) in map.iter() {
                match array_index_key(k) {
                    Some(n) => indexed.push((n, k.clone(), val.clone())),
                    None => named.push((k.clone(), val.clone())),
                }
            }
            indexed.sort_by_key(|(n, _, _)| *n);
            let mut out: Vec<(String, Value)> = indexed
                .into_iter()
                .map(|(_, k, val)| (k, val))
                .collect();
            out.extend(named);
            Ok(out)
        }
        Value::Array(items) => Ok(items
            .iter()
            .enumerate()
            .map(|(i, val)| (i.to_string(), val.clone()))
            .collect()),
        Value::String(s) => Ok(s
            .encode_utf16()
            .enumerate()
            .map(|(i, u)| {
                (
                    i.to_string(),
                    Value::String(String::from_utf16_lossy(&[u])),
                )
            })
            .collect()),
        Value::Null => Err(AveError::type_error(
            "Cannot convert undefined or null to object",
        )),
        _ => Ok(Vec::new()),
    }
}

/// `Array.isArray(x)` guard used before `.map` (`<name>.map is not a function`).
pub fn require_array<'a>(v: &'a Value, name: &str) -> Result<&'a Vec<Value>, AveError> {
    match v {
        Value::Array(items) => Ok(items),
        _ => Err(AveError::type_error(format!(
            "{name}.map is not a function"
        ))),
    }
}

/// `for (const x of data)` iteration over arrays or strings; objects throw.
pub fn iterable_items(v: &Value) -> Result<Vec<Value>, AveError> {
    match v {
        Value::Array(items) => Ok(items.clone()),
        Value::String(s) => Ok(s.chars().map(|c| Value::String(c.to_string())).collect()),
        _ => Err(AveError::type_error("data is not iterable")),
    }
}

/// `safeFloat(v, 0.0)` from tx/wallet clients.
pub fn safe_float(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Null) => Value::from(0),
        Some(Value::String(s)) if s.is_empty() || s == "--" => Value::from(0),
        _ => js::js_num_value(js::js_parse_float(v)),
    }
}

/// `safeInt(v, 0)` from tx/wallet clients.
pub fn safe_int(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Null) => Value::from(0),
        Some(Value::String(s)) if s.is_empty() || s == "--" => Value::from(0),
        _ => js::js_num_value(js::js_parse_int(v, None)),
    }
}

pub fn obj_req(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

// ── Request serialization (axios defaults, axios@1.13.4) ────────────────────

/// `encodeURIComponent` + axios buildURL replacements (`%3A`→`:`, `%24`→`$`,
/// `%2C`→`,`, `%20`→`+`). Note `[`/`]` remain percent-encoded in axios 1.13.4.
pub fn axios_query_encode(s: &str) -> String {
    encode_uri_component(s)
        .replace("%3A", ":")
        .replace("%24", "$")
        .replace("%2C", ",")
        .replace("%20", "+")
}

fn is_visitable(value: &JsVal) -> bool {
    matches!(value, JsVal::Array(_) | JsVal::Object(_))
}

fn remove_brackets(key: &str) -> &str {
    key.strip_suffix("[]").unwrap_or(key)
}

/// axios `toFormData.renderKey(path, key, false)`: root key is returned
/// verbatim; every token (including `path`) is stripped of a trailing `[]`
/// and path continuation is wrapped as `[token]`.
fn render_key(path: &[String], key: &str) -> String {
    if path.is_empty() {
        return key.to_string();
    }
    let mut out = String::new();
    for (i, token) in path
        .iter()
        .map(String::as_str)
        .chain(std::iter::once(key))
        .enumerate()
    {
        let token = remove_brackets(token);
        if i == 0 {
            out.push_str(token);
        } else {
            out.push('[');
            out.push_str(token);
            out.push(']');
        }
    }
    out
}

fn push_scalar_param(key: String, value: &JsVal, out: &mut Vec<(String, String)>) {
    match value {
        JsVal::Bool(b) => out.push((key, if *b { "true" } else { "false" }.to_string())),
        JsVal::Number(n) => out.push((key, jsnum::number_to_string(*n))),
        JsVal::String(s) => out.push((key, s.clone())),
        _ => {}
    }
}

/// `visitor` mirror of axios `toFormData`: `key` is trimmed for string keys
/// (`utils.isString(key) ? key.trim() : key`), while recursion appends the
/// **raw** key to `path` (`build(el, path ? path.concat(key) : [key])`), so a
/// nested parent key with surrounding whitespace stays raw inside brackets
/// while the leaf/root key is trimmed.
fn visit_param_entry(
    value: &JsVal,
    key: &str,
    raw_key: &str,
    path: &[String],
    out: &mut Vec<(String, String)>,
) {
    if matches!(value, JsVal::Undefined | JsVal::Null) {
        return;
    }
    if path.is_empty() {
        // Root-level flat array: `key[]=a&key[]=b` (also normalizes a key
        // already ending in `[]`).
        if let JsVal::Array(items) = value {
            if items.iter().all(|item| !is_visitable(item)) {
                let flat_key = format!("{}[]", remove_brackets(key));
                for item in items.iter() {
                    if !matches!(item, JsVal::Undefined | JsVal::Null) {
                        push_scalar_param(flat_key.clone(), item, out);
                    }
                }
                return;
            }
        }
    }
    if is_visitable(value) {
        let mut next: Vec<String> = path.to_vec();
        next.push(raw_key.to_string());
        visit_param_build(value, &next, out);
        return;
    }
    let rendered = render_key(path, key);
    push_scalar_param(rendered, value, out);
}

fn visit_param_build(value: &JsVal, path: &[String], out: &mut Vec<(String, String)>) {
    match value {
        JsVal::Object(entries) => {
            for (k, v) in entries.iter() {
                visit_param_entry(v, crate::services::js_trim(k), k, path, out);
            }
        }
        JsVal::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                let idx = i.to_string();
                visit_param_entry(v, &idx, &idx, path, out);
            }
        }
        _ => {}
    }
}

/// Serialize an ordered parameter list the way axios `buildURL` does.
pub fn serialize_params(params: &[(String, JsVal)]) -> String {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for (k, v) in params {
        let key = crate::services::js_trim(k);
        visit_param_entry(v, key, k, &[], &mut pairs);
    }
    pairs
        .into_iter()
        .map(|(k, v)| format!("{}={}", axios_query_encode(&k), axios_query_encode(&v)))
        .collect::<Vec<_>>()
        .join("&")
}

/// Decode a query pair for the recorded `query_pairs` field (form semantics:
/// `+` → space, tolerant percent decoding).
pub fn query_pairs_from(qs: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if qs.is_empty() {
        return out;
    }
    for part in qs.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = match part.find('=') {
            Some(idx) => (&part[..idx], &part[idx + 1..]),
            None => (part, ""),
        };
        out.push((
            crate::http::percent_decode(k, true),
            crate::http::percent_decode(v, true),
        ));
    }
    out
}

/// axios `isAbsoluteURL`: scheme or protocol-relative (`//`) URL.
pub fn is_absolute_url(url: &str) -> bool {
    if url.starts_with("//") {
        return true;
    }
    let bytes = url.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_alphabetic() {
            i += 1;
        } else {
            break;
        }
    }
    if i == 0 {
        return false;
    }
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.') {
            i += 1;
        } else {
            break;
        }
    }
    i + 2 < bytes.len()
        && bytes[i] == b':'
        && bytes[i + 1] == b'/'
        && bytes[i + 2] == b'/'
}

/// axios `combineURLs(baseURL, relativeURL)`.
pub fn combine_urls(base: &str, relative: &str) -> String {
    if relative.is_empty() {
        return base.to_string();
    }
    let trimmed_base = if let Some(stripped) = base.strip_suffix("//") {
        stripped
    } else if let Some(stripped) = base.strip_suffix('/') {
        stripped
    } else {
        base
    };
    let trimmed_rel = relative.trim_start_matches('/');
    format!("{trimmed_base}/{trimmed_rel}")
}

/// axios default `transformResponse`: JSON.parse success → parsed value,
/// failure silently keeps the raw string.
pub fn parse_axios_body(text: &str) -> Value {
    match serde_json::from_str::<Value>(text) {
        Ok(v) => v,
        Err(_) => Value::String(text.to_string()),
    }
}

/// JS `String(value)` for error template interpolation; `JsVal::Undefined`
/// renders `"undefined"`.
pub fn js_val_to_string(v: &JsVal) -> String {
    v.js_to_string()
}

pub fn jsval_json(v: &JsVal) -> Value {
    js::jsval_to_value(v).unwrap_or(Value::Null)
}

// ── JsVal validation / comparison helpers ───────────────────────────────────

pub fn js_rel_gt(a: &JsVal, b: &JsVal) -> bool {
    js_lt(b, a)
}

pub fn js_rel_gte(a: &JsVal, b: &JsVal) -> bool {
    js_lte(b, a)
}

pub fn js_strict_num_eq(a: &JsVal, n: f64) -> bool {
    a.js_strict_eq(&JsVal::Number(n))
}

/// `!x || typeof x !== 'string' || !x.trim()` validation message.
pub fn require_trimmed_string(v: &JsVal, message: &str) -> Result<String, AveError> {
    if let JsVal::String(s) = v {
        let t = js_trim(s);
        if !t.is_empty() {
            return Ok(t.to_string());
        }
    }
    Err(AveError::plain(message))
}

/// `typeof x === 'string' && x.trim()` check used by `searchTokens`.
pub fn require_keyword(v: &JsVal) -> Result<String, AveError> {
    if let JsVal::String(s) = v {
        let t = js_trim(s);
        if !t.is_empty() {
            return Ok(t.to_string());
        }
    }
    Err(AveError::plain("keyword必须是非空字符串"))
}

/// `value.length` for array/string/object-ish JsVal (used by `tokenIds`).
/// Returns the raw JS property value so callers can preserve strict `=== 0`
/// (`"0"` is not `0`) and abstract relational `> 200` semantics.
pub fn jsval_length(v: &JsVal) -> Option<JsVal> {
    match v {
        JsVal::Array(items) => Some(JsVal::Number(items.len() as f64)),
        JsVal::String(s) => Some(JsVal::Number(s.encode_utf16().count() as f64)),
        JsVal::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == "length")
            .map(|(_, val)| val.clone()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn axios_encode_matches_probe() {
        assert_eq!(
            axios_query_encode("a b:c,d[e]f$g&h=i~j*k!l(m)n'o"),
            "a+b:c,d%5Be%5Df$g%26h%3Di~j*k!l(m)n'o"
        );
    }

    #[test]
    fn combine_urls_normalizes_slashes() {
        assert_eq!(
            combine_urls("https://prod.ave-api.com/", "/v2/x"),
            "https://prod.ave-api.com/v2/x"
        );
        assert_eq!(
            combine_urls("https://prod.ave-api.com//", "/v2/x"),
            "https://prod.ave-api.com/v2/x"
        );
    }

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

    fn test_dir(name: &str) -> std::path::PathBuf {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "richer-web-ave-test-{}-{seq}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        if std::fs::create_dir_all(&dir).is_err() {
            assert!(false, "create test dir failed: {}", dir.display());
        }
        dir
    }

    fn read_text(path: &std::path::Path) -> String {
        match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(_) => String::new(),
        }
    }

    #[cfg(unix)]
    fn file_mode(path: &std::path::Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        match std::fs::metadata(path) {
            Ok(meta) => meta.permissions().mode() & 0o777,
            Err(_) => 0,
        }
    }

    fn leftover_ave_files(dir: &std::path::Path) -> Vec<String> {
        let mut out = Vec::new();
        if let Ok(rd) = std::fs::read_dir(dir) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("richer-web-ave-") {
                    out.push(name);
                }
            }
        }
        out
    }

    fn sample_req(body: Option<&str>) -> AveHttpRequest {
        let mut headers = BTreeMap::new();
        headers.insert("x-api-key".to_string(), "test-secret-key-123".to_string());
        headers.insert("accept".to_string(), "*/*".to_string());
        if body.is_some() {
            headers.insert("content-type".to_string(), "application/json".to_string());
        }
        AveHttpRequest {
            method: "POST".to_string(),
            base_url: "https://prod.ave-api.com".to_string(),
            path: "/v2/tokens/t-bsc".to_string(),
            url: "https://prod.ave-api.com/v2/tokens/t-bsc?tag=a+b&x=%5B%5D".to_string(),
            query_string: "tag=a+b&x=%5B%5D".to_string(),
            query_pairs: vec![
                ("tag".to_string(), "a b".to_string()),
                ("x".to_string(), "[]".to_string()),
            ],
            headers_subset: headers,
            body_text: body.map(str::to_string),
            timeout_ms: 30000,
        }
    }

    #[cfg(unix)]
    fn write_fake_curl(
        dir: &std::path::Path,
        out: &std::path::Path,
        body: &str,
        status: u16,
        exit: i32,
        stderr: &str,
    ) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let script = dir.join("fake-curl.sh");
        let out_str = out.to_string_lossy();
        let body_esc = body
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n");
        let stderr_esc = stderr
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n");
        let text = format!(
            "#!/bin/sh\nout=\"{out}\"\n: > \"$out/argv.txt\"\nprev=\"\"\ncfg=\"\"\nhas_data=0\nfor a in \"$@\"; do\n  printf '%s\\n' \"$a\" >> \"$out/argv.txt\"\n  if [ \"$prev\" = \"--config\" ]; then cfg=\"$a\"; fi\n  if [ \"$a\" = \"--data-binary\" ]; then has_data=1; fi\n  prev=\"$a\"\ndone\nif [ -n \"$cfg\" ] && [ -f \"$cfg\" ]; then\n  cp \"$cfg\" \"$out/config.txt\"\n  (stat -f '%Lp' \"$cfg\" 2>/dev/null || stat -c '%a' \"$cfg\") > \"$out/mode.txt\"\nfi\nif [ \"$has_data\" = \"1\" ]; then cat > \"$out/stdin.txt\"; fi\nif [ \"{exit}\" != \"0\" ]; then printf '%b' \"{stderr}\" >&2; exit {exit}; fi\nprintf '%s\\n%s' \"{body}\" \"{status}\"\n",
            out = out_str,
            body = body_esc,
            status = status,
            exit = exit,
            stderr = stderr_esc,
        );
        if std::fs::write(&script, text).is_err() {
            assert!(false, "write fake curl failed");
        }
        if std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).is_err() {
            assert!(false, "chmod fake curl failed");
        }
        script
    }

    fn js_str(s: &str) -> JsVal {
        JsVal::String(s.to_string())
    }

    fn js_num(n: f64) -> JsVal {
        JsVal::Number(n)
    }

    fn js_obj(pairs: Vec<(&str, JsVal)>) -> JsVal {
        JsVal::object_from(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    #[test]
    fn curl_config_is_create_new_0600_and_drop_cleans_up() {
        let dir = test_dir("cfg-clean");
        let cfg = match write_curl_config_in(&dir, 4242, 77, "url = \"https://x\"\n") {
            Ok(c) => c,
            Err(err) => {
                assert!(false, "write cfg failed: {err}");
                let _ = std::fs::remove_dir_all(&dir);
                return;
            }
        };
        let path = cfg.path.clone();
        assert!(path.is_file());
        let text = read_text(&path);
        assert!(text.contains("url = \"https://x\""));
        #[cfg(unix)]
        {
            assert_eq!(file_mode(&path), 0o600, "temp config must be 0600");
        }
        drop(cfg);
        assert!(!path.exists(), "Drop must remove temp config");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn curl_config_create_new_skips_preexisting_and_preserves_it() {
        let dir = test_dir("cfg-precreate");
        let pid = 4242u32;
        let base_seq = 9u64;
        let pre = dir.join(format!("richer-web-ave-{pid}-{base_seq}-0.conf"));
        if std::fs::write(&pre, "PREEXISTING").is_err() {
            assert!(false, "write preexisting failed");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if std::fs::set_permissions(&pre, std::fs::Permissions::from_mode(0o644)).is_err() {
                assert!(false, "chmod preexisting failed");
            }
        }
        let cfg = match write_curl_config_in(&dir, pid, base_seq, "header = \"x-api-key: k\"\n") {
            Ok(c) => c,
            Err(err) => {
                assert!(false, "write cfg failed: {err}");
                let _ = std::fs::remove_dir_all(&dir);
                return;
            }
        };
        assert_ne!(cfg.path, pre, "must not reuse pre-existing path");
        assert_eq!(read_text(&pre), "PREEXISTING");
        #[cfg(unix)]
        {
            assert_eq!(file_mode(&pre), 0o644);
            assert_eq!(file_mode(&cfg.path), 0o600);
        }
        drop(cfg);
        assert!(!dir
            .join(format!("richer-web-ave-{pid}-{base_seq}-1.conf"))
            .exists());
        assert!(pre.exists(), "pre-existing file is not ours to delete");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn curl_args_include_redirect_and_noproxy_without_secrets() {
        let req = sample_req(Some("{\"a\":1}"));
        let args = build_curl_args(&req, 30000, "/tmp/cfg.conf");
        let joined = args.join(" ");
        assert!(args.contains(&"--location".to_string()));
        assert!(args.contains(&"--max-redirs".to_string()));
        assert!(args.windows(2).any(|w| w == ["--max-redirs", "21"]));
        assert!(args.windows(2).any(|w| w == ["--noproxy", "*"]));
        assert!(args.windows(2).any(|w| w == ["--config", "/tmp/cfg.conf"]));
        assert!(args.windows(2).any(|w| w == ["--write-out", "\n%{http_code}"]));
        assert!(args.windows(2).any(|w| w == ["--data-binary", "@-"]));
        assert!(!joined.contains("prod.ave-api.com"));
        assert!(!joined.contains("test-secret-key-123"));
        let cfg = build_curl_config(&req);
        assert!(cfg.contains("url = \"https://prod.ave-api.com/v2/tokens/t-bsc?tag=a+b&x=%5B%5D\""));
        assert!(cfg.contains("header = \"x-api-key: test-secret-key-123\""));
    }

    #[test]
    fn params_serialization_matches_axios_nested_indexing() {
        let params = vec![
            (
                "a".to_string(),
                JsVal::array(vec![
                    JsVal::array(vec![js_num(1.0), js_num(2.0)]),
                    JsVal::array(vec![js_num(3.0)]),
                ]),
            ),
            (
                "b".to_string(),
                JsVal::array(vec![
                    js_obj(vec![("x", js_num(1.0))]),
                    js_obj(vec![("y", JsVal::array(vec![js_num(2.0), js_num(3.0)]))]),
                ]),
            ),
            (
                "c".to_string(),
                js_obj(vec![("d", js_obj(vec![("e", js_str("f"))]))]),
            ),
            (
                "k[]".to_string(),
                JsVal::array(vec![js_str("a"), js_str("b")]),
            ),
        ];
        assert_eq!(
            serialize_params(&params),
            "a%5B0%5D%5B0%5D=1&a%5B0%5D%5B1%5D=2&a%5B1%5D%5B0%5D=3&b%5B0%5D%5Bx%5D=1&b%5B1%5D%5By%5D%5B0%5D=2&b%5B1%5D%5By%5D%5B1%5D=3&c%5Bd%5D%5Be%5D=f&k%5B%5D=a&k%5B%5D=b"
        );
    }

    #[test]
    fn params_serialization_keeps_raw_parent_keys_in_nested_path() {
        let nested = js_obj(vec![(" b ", js_num(1.0))]);
        assert_eq!(
            serialize_params(&vec![(" a ".to_string(), nested)]),
            "+a+%5Bb%5D=1"
        );
        let deep = js_obj(vec![(
            " b ",
            js_obj(vec![(" c ", js_num(1.0))]),
        )]);
        assert_eq!(
            serialize_params(&vec![("a".to_string(), deep)]),
            "a%5B+b+%5D%5Bc%5D=1"
        );
        // Root scalar / root flat array keep trimmed root key.
        assert_eq!(
            serialize_params(&vec![(" a ".to_string(), js_num(1.0))]),
            "a=1"
        );
        assert_eq!(
            serialize_params(&vec![(
                " a ".to_string(),
                JsVal::array(vec![js_num(1.0), js_num(2.0)])
            )]),
            "a%5B%5D=1&a%5B%5D=2"
        );
        // Nested array under a spaced parent key keeps the raw parent token.
        let arr = js_obj(vec![(
            " b ",
            JsVal::array(vec![js_num(1.0), js_num(2.0)]),
        )]);
        assert_eq!(
            serialize_params(&vec![("a".to_string(), arr)]),
            "a%5B+b+%5D%5B0%5D=1&a%5B+b+%5D%5B1%5D=2"
        );
    }

    #[test]
    fn execute_query_url_method_and_body_semantics_match_axios() {
        use crate::services::ave_client::AveClient;
        use serde_json::json;
        use std::sync::Arc;
        let stub = || json!({"kind": "response", "status": 200, "body_text": "{\"data\":{}}"});
        let fake = match FakeAveHttp::new(vec![stub(), stub(), stub(), stub(), stub()]) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                assert!(false, "fake ave http: {err}");
                return;
            }
        };
        let client = AveClient::new(
            fake.clone(),
            "https://prod.ave-api.com",
            30000,
            Some("k".into()),
        );

        // query non-empty: strip #fragment, append with ?
        let _ = client.raw_request(
            "GET",
            "/v2/x#frag",
            &[("a".to_string(), js_num(1.0))],
            None,
        );
        // endpoint already has query + params: append with &, query_string includes both
        let _ = client.raw_request(
            "GET",
            "/v2/x?a=1",
            &[
                ("b".to_string(), js_num(2.0)),
                ("c".to_string(), js_str("x y")),
            ],
            None,
        );
        // absolute endpoint query
        let _ = client.raw_request(
            "GET",
            "http://o.test/p?q=1",
            &[("a".to_string(), js_num(1.0))],
            None,
        );
        // empty method defaults GET; body null keeps form-urlencoded
        let _ = client.raw_request("", "/v2/p", &[], None);
        let _ = client.raw_request("POST", "/v2/b", &[], Some(Value::Null));
        let calls = fake.calls();
        assert_eq!(calls.len(), 5);
        assert_eq!(calls[0].method, "GET");
        assert_eq!(calls[0].url, "https://prod.ave-api.com/v2/x?a=1");
        assert_eq!(calls[0].query_string, "a=1");
        assert_eq!(calls[1].url, "https://prod.ave-api.com/v2/x?a=1&b=2&c=x+y");
        assert_eq!(calls[1].query_string, "a=1&b=2&c=x+y");
        assert_eq!(
            calls[1].query_pairs,
            vec![
                ("a".to_string(), "1".to_string()),
                ("b".to_string(), "2".to_string()),
                ("c".to_string(), "x y".to_string()),
            ]
        );
        assert_eq!(calls[2].url, "http://o.test/p?q=1&a=1");
        assert_eq!(calls[2].query_string, "q=1&a=1");
        assert_eq!(calls[3].method, "GET");
        assert_eq!(calls[4].method, "POST");
        assert_eq!(calls[4].body_text.as_deref(), Some("null"));
        assert_eq!(
            calls[4].headers_subset.get("content-type").map(String::as_str),
            Some("application/x-www-form-urlencoded")
        );

        let fake_str = match FakeAveHttp::new(vec![stub()]) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                assert!(false, "fake ave http: {err}");
                return;
            }
        };
        let client_str = AveClient::new(
            fake_str.clone(),
            "https://prod.ave-api.com",
            30000,
            Some("k".into()),
        );
        let _ = client_str.raw_request("POST", "/v2/b", &[], Some(Value::String("raw-str".into())));
        let str_calls = fake_str.calls();
        assert_eq!(str_calls[0].body_text.as_deref(), Some("raw-str"));
        assert_eq!(
            str_calls[0]
                .headers_subset
                .get("content-type")
                .map(String::as_str),
            Some("application/x-www-form-urlencoded")
        );
    }

    #[test]
    fn token_length_and_kline_points_and_string_entries_edge_cases() {
        use crate::services::ave_client::AveClient;
        use serde_json::json;
        use std::sync::Arc;
        // tokenIds {length:"0"} is not strictly 0 → request is sent.
        let fake = match FakeAveHttp::new(vec![json!({
            "kind": "response",
            "status": 200,
            "body_text": "{\"data\":{}}"
        })]) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                assert!(false, "fake ave http: {err}");
                return;
            }
        };
        let client = AveClient::new(
            fake.clone(),
            "https://prod.ave-api.com",
            30000,
            Some("k".into()),
        );
        let ids = js_obj(vec![("length", js_str("0"))]);
        let out = match client.get_token_prices(&ids, None, None) {
            Ok(v) => v,
            Err(err) => {
                assert!(false, "get_token_prices failed: {err}");
                return;
            }
        };
        assert_eq!(out, json!({}));
        let calls = fake.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(
            calls[0].body_text.as_deref(),
            Some("{\"token_ids\":{\"length\":\"0\"},\"tvl_min\":1000,\"tx_24h_volume_min\":0}")
        );

        // points {0:[...], length:true}: true > 0 → latest price returned.
        let fake_k = match FakeAveHttp::new(vec![json!({
            "kind": "response",
            "status": 200,
            "body_text": "{\"data\":{\"points\":{\"0\":[1,2,3,4,5],\"length\":true}}}"
        })]) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                assert!(false, "fake ave http: {err}");
                return;
            }
        };
        let client_k = AveClient::new(
            fake_k.clone(),
            "https://prod.ave-api.com",
            30000,
            Some("k".into()),
        );
        let latest = match client_k.get_latest_price_by_token(&js_str("t")) {
            Ok(v) => v,
            Err(err) => {
                assert!(false, "get_latest_price failed: {err}");
                return;
            }
        };
        assert_eq!(latest["price"], json!(5));
        assert_eq!(latest["token_id"], json!("t"));

        // data string is enumerated by UTF-16 code units ("a😀b" → 4 entries).
        let fake_s = match FakeAveHttp::new(vec![json!({
            "kind": "response",
            "status": 200,
            "body_text": "{\"data\":\"a😀b\"}"
        })]) {
            Ok(f) => Arc::new(f),
            Err(err) => {
                assert!(false, "fake ave http: {err}");
                return;
            }
        };
        let client_s = AveClient::new(
            fake_s.clone(),
            "https://prod.ave-api.com",
            30000,
            Some("k".into()),
        );
        let prices = match client_s.get_token_prices(&JsVal::array(vec![js_str("a")]), None, None) {
            Ok(v) => v,
            Err(err) => {
                assert!(false, "get_token_prices failed: {err}");
                return;
            }
        };
        let keys: Vec<String> = match prices.as_object() {
            Some(map) => map.keys().cloned().collect(),
            None => {
                assert!(false, "prices must be object");
                return;
            }
        };
        assert_eq!(keys, vec!["0", "1", "2", "3"]);
    }

    #[cfg(unix)]
    #[test]
    fn curl_fake_binary_normal_records_config_mode_and_cleans_up() {
        let dir = test_dir("fake-normal");
        let out = test_dir("fake-normal-out");
        let script = write_fake_curl(&dir, &out, "{\"data\":[]}", 200, 0, "");
        let req = sample_req(Some("{\"a\":1}"));
        let outcome = match curl_send_in(&req, script.to_string_lossy().as_ref(), &dir) {
            Ok(o) => o,
            Err(err) => {
                assert!(false, "send failed: {err}");
                return;
            }
        };
        assert_eq!(
            outcome,
            AveHttpOutcome::Response {
                status: 200,
                body_text: "{\"data\":[]}".to_string()
            }
        );
        let argv = read_text(&out.join("argv.txt"));
        assert!(argv.contains("--location"));
        assert!(argv.contains("--noproxy"));
        assert!(argv.contains("--config"));
        assert!(!argv.contains("prod.ave-api.com"));
        assert!(!argv.contains("test-secret-key-123"));
        let cfg_copy = read_text(&out.join("config.txt"));
        assert!(cfg_copy.contains("x-api-key: test-secret-key-123"));
        assert_eq!(read_text(&out.join("mode.txt")).trim(), "600");
        assert_eq!(read_text(&out.join("stdin.txt")), "{\"a\":1}");
        assert!(
            leftover_ave_files(&dir).is_empty(),
            "temp config must be cleaned up"
        );
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&out);
    }

    #[cfg(unix)]
    #[test]
    fn curl_fake_binary_http_status_passthrough_and_spawn_failure_cleanup() {
        let dir = test_dir("fake-http400");
        let out = test_dir("fake-http400-out");
        let script = write_fake_curl(&dir, &out, "{\"message\":\"bad\"}", 400, 0, "");
        let req = sample_req(None);
        let outcome = match curl_send_in(&req, script.to_string_lossy().as_ref(), &dir) {
            Ok(o) => o,
            Err(err) => {
                assert!(false, "send failed: {err}");
                return;
            }
        };
        assert_eq!(
            outcome,
            AveHttpOutcome::Response {
                status: 400,
                body_text: "{\"message\":\"bad\"}".to_string()
            }
        );
        assert!(leftover_ave_files(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&out);

        let dir2 = test_dir("fake-spawnfail");
        let missing = dir2.join("no-such-curl-binary");
        let err = match curl_send_in(&req, missing.to_string_lossy().as_ref(), &dir2) {
            Ok(_) => {
                assert!(false, "spawn must fail");
                return;
            }
            Err(err) => err,
        };
        assert!(err.contains("curl spawn failed"), "err={err}");
        assert!(
            leftover_ave_files(&dir2).is_empty(),
            "spawn failure must clean temp config"
        );
        let _ = std::fs::remove_dir_all(&dir2);
    }

    #[cfg(unix)]
    #[test]
    fn curl_fake_binary_exit_mapping_and_cleanup() {
        let scenarios: &[(i32, &str, &str, &str)] = &[
            (28, "timeout", "ECONNABORTED", "timeout of 12345ms exceeded"),
            (6, "resolve failed", "ENOTFOUND", "curl 域名解析失败（exit 6）"),
            (7, "connect failed", "ECONNREFUSED", "curl 连接失败（exit 7）"),
            (22, "http err", "ERR_CURL", "curl 请求失败（exit 22）"),
        ];
        for (exit, stderr, want_code, want_msg) in scenarios {
            let dir = test_dir(&format!("fake-exit-{exit}"));
            let out = test_dir(&format!("fake-exit-out-{exit}"));
            let script = write_fake_curl(&dir, &out, "", 0, *exit, stderr);
            let mut req = sample_req(None);
            req.timeout_ms = 12345;
            let outcome = match curl_send_in(&req, script.to_string_lossy().as_ref(), &dir) {
                Ok(o) => o,
                Err(err) => {
                    assert!(false, "send failed: {err}");
                    let _ = std::fs::remove_dir_all(&dir);
                    let _ = std::fs::remove_dir_all(&out);
                    continue;
                }
            };
            assert_eq!(
                outcome,
                AveHttpOutcome::Transport {
                    code: Some((*want_code).to_string()),
                    message: (*want_msg).to_string()
                },
                "exit {exit}"
            );
            // Never echo raw curl stderr (URL/headers/key) in the outcome.
            if *exit != 28 {
                if let AveHttpOutcome::Transport { message, .. } = &outcome {
                    assert!(!message.contains(stderr), "exit {exit} leaked stderr: {message}");
                }
            }
            assert!(
                leftover_ave_files(&dir).is_empty(),
                "exit {exit} must clean temp config"
            );
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(&out);
        }
    }

    #[cfg(unix)]
    #[test]
    fn curl_fake_binary_error_never_echoes_stderr_url_auth_or_secret() {
        let leaked = "curl: (3) bad URL http://prod.ave-api.com/v2/tokens?key=SECRET_PATH_123\nAuthorization: Bearer SECRET_AUTH_456\nx-api-key: SECRET_KEY_789";
        let dir = test_dir("fake-leak");
        let out = test_dir("fake-leak-out");
        let script = write_fake_curl(&dir, &out, "", 0, 3, leaked);
        let req = sample_req(Some("{\"secret\":\"SECRET_BODY\"}"));
        let outcome = match curl_send_in(&req, script.to_string_lossy().as_ref(), &dir) {
            Ok(o) => o,
            Err(err) => {
                assert!(false, "send failed: {err}");
                let _ = std::fs::remove_dir_all(&dir);
                let _ = std::fs::remove_dir_all(&out);
                return;
            }
        };
        match outcome {
            AveHttpOutcome::Transport { code, message } => {
                assert_eq!(code.as_deref(), Some("ERR_CURL"));
                assert!(message.contains("URL 格式非法"), "msg={message}");
                for needle in [
                    "SECRET_PATH_123",
                    "SECRET_AUTH_456",
                    "SECRET_KEY_789",
                    "SECRET_BODY",
                    "http://",
                    "Authorization",
                    "x-api-key",
                ] {
                    assert!(!message.contains(needle), "leaked {needle}: {message}");
                }
            }
            other => assert!(false, "expected Transport, got {other:?}"),
        }
        assert!(leftover_ave_files(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&out);
    }
}
