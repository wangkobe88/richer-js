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

fn curl_send(req: &AveHttpRequest) -> Result<AveHttpOutcome, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let config = build_curl_config(req);
    let dir = std::env::temp_dir();
    let pid = std::process::id();
    let seq = CURL_CONFIG_SEQ.fetch_add(1, Ordering::SeqCst);
    let path = dir.join(format!("richer-web-ave-{pid}-{seq}.conf"));
    {
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .mode(0o600)
                .open(&path)
                .map_err(|e| format!("curl config create failed: {e}"))?;
            f.write_all(config.as_bytes())
                .map_err(|e| format!("curl config write failed: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            std::fs::write(&path, config.as_bytes())
                .map_err(|e| format!("curl config write failed: {e}"))?;
        }
    }
    let timeout_sec = format!("{:.3}", req.timeout_ms as f64 / 1000.0);
    let mut cmd = Command::new("curl");
    cmd.arg("--silent")
        .arg("--show-error")
        .arg("--max-time")
        .arg(&timeout_sec)
        .arg("--request")
        .arg(&req.method)
        .arg("--config")
        .arg(&path)
        .arg("--write-out")
        .arg("\n%{http_code}");
    if req.body_text.is_some() {
        cmd.arg("--data-binary").arg("@-");
    }
    cmd.stdin(if req.body_text.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            let _ = std::fs::remove_file(&path);
            return Err(format!("curl spawn failed: {err}"));
        }
    };
    if let (Some(body), Some(mut stdin)) = (&req.body_text, child.stdin.take()) {
        let _ = stdin.write_all(body.as_bytes());
    }
    let output = match child.wait_with_output() {
        Ok(o) => o,
        Err(err) => {
            let _ = std::fs::remove_file(&path);
            return Err(format!("curl wait failed: {err}"));
        }
    };
    let _ = std::fs::remove_file(&path);
    if !output.status.success() {
        let exit = output.status.code().unwrap_or(-1);
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if exit == 28 {
            return Ok(AveHttpOutcome::Transport {
                code: Some("ECONNABORTED".to_string()),
                message: format!("timeout of {}ms exceeded", req.timeout_ms),
            });
        }
        let code = match exit {
            6 => "ENOTFOUND",
            7 => "ECONNREFUSED",
            _ => "ERR_CURL",
        };
        let message = if stderr.is_empty() {
            format!("curl exited with code {exit}")
        } else {
            stderr
        };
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
                None => return Err(format!("fake_http.stubs[{i}] 须为对象")),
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
                    message: "no fake_http stub".to_string(),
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
            .chars()
            .enumerate()
            .map(|(i, c)| (i.to_string(), Value::String(c.to_string())))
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

fn visit_param(key: String, value: &JsVal, out: &mut Vec<(String, String)>) {
    match value {
        JsVal::Undefined | JsVal::Null => {}
        JsVal::Array(items) => {
            let arr_key = format!("{key}[]");
            for item in items.iter() {
                visit_param(arr_key.clone(), item, out);
            }
        }
        JsVal::Object(entries) => {
            for (k, v) in entries.iter() {
                visit_param(format!("{key}[{k}]"), v, out);
            }
        }
        JsVal::Bool(b) => out.push((key, if *b { "true" } else { "false" }.to_string())),
        JsVal::Number(n) => out.push((key, jsnum::number_to_string(*n))),
        JsVal::String(s) => out.push((key, s.clone())),
    }
}

/// Serialize an ordered parameter list the way axios `buildURL` does.
pub fn serialize_params(params: &[(String, JsVal)]) -> String {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for (k, v) in params {
        visit_param(k.clone(), v, &mut pairs);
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
pub fn jsval_length(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Array(items) => Some(items.len() as f64),
        JsVal::String(s) => Some(s.encode_utf16().count() as f64),
        JsVal::Object(entries) => entries.iter().find(|(k, _)| k == "length").and_then(|(_, val)| match val {
            JsVal::Number(n) => Some(*n),
            JsVal::String(s) => s.parse::<f64>().ok(),
            _ => None,
        }),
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
}
