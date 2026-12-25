//! W7 `/api/api-status` (spec §9.4, OQ-17 CLOSED / B8 rewrite; DIV-M6-006).
//!
//! Four providers in fixed order `[apidance, ave, gmgn, ankr]`; probes go
//! through the injectable [`HttpFetch`] trait (zero real network in tests).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::curl_safety::curl_failure_message;
use crate::http::{Request, Response};
use crate::js;
use crate::w2::{error_json, json_response, qv};

pub const PROBE_TIMEOUT_MS: u64 = 8000;
pub const CACHE_TTL_MS: f64 = 60_000.0;
pub const PROVIDER_ORDER: [&str; 4] = ["apidance", "ave", "gmgn", "ankr"];
pub const APIDANCE_LOW_THRESHOLD: f64 = 5000.0;
pub const APIDANCE_CRITICAL_THRESHOLD: f64 = 1000.0;

#[derive(Debug, Clone)]
pub struct FetchResponse {
    pub status: u16,
    pub text: String,
}

impl FetchResponse {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    Timeout,
    Message(String),
}

/// Injectable HTTP fetch for api-status probes.
pub trait HttpFetch: Send + Sync {
    fn get(
        &self,
        url: &str,
        headers: &[(String, String)],
        timeout_ms: u64,
    ) -> Result<FetchResponse, FetchError>;
}

/// Zero-network default (unit tests must inject a fake; never touches sockets).
#[derive(Debug, Default, Clone, Copy)]
pub struct NoNetworkHttp;

impl HttpFetch for NoNetworkHttp {
    fn get(
        &self,
        _url: &str,
        _headers: &[(String, String)],
        _timeout_ms: u64,
    ) -> Result<FetchResponse, FetchError> {
        // Fixed sanitized text: probe URLs can contain API keys (e.g. apidance
        // path key) and must never be echoed in error diagnostics.
        Err(FetchError::Message(
            "HTTP fetch adapter 未接入（richer-web）".to_string(),
        ))
    }
}

// ───────────────────── production curl-based HTTP fetch ─────────────────────

static CURL_CONFIG_SEQ: AtomicU64 = AtomicU64::new(0);

/// Production HTTP fetch via system `curl` (same offline constraint as
/// DIV-M6-008 DB adapter). URL/header values (including API keys) are written
/// to a 0600 temporary config file and never passed via argv.
#[derive(Debug, Default, Clone, Copy)]
pub struct CurlHttpFetch;

/// RAII handle to a `0600` `curl -K` config file; removes it on drop.
pub struct TempCurlConfig {
    pub path: PathBuf,
}

impl Drop for TempCurlConfig {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn curl_config_quote(s: &str) -> Result<String, FetchError> {
    if s.chars().any(|c| c == '\n' || c == '\r' || c == '\0') {
        return Err(FetchError::Message(
            "curl config header/value contains control character".to_string(),
        ));
    }
    let mut out = String::from("\"");
    for ch in s.chars() {
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    Ok(out)
}

fn write_curl_config_in(
    dir: &std::path::Path,
    pid: u32,
    base_seq: u64,
    url: &str,
    headers: &[(String, String)],
) -> Result<TempCurlConfig, FetchError> {
    let mut content = String::new();
    content.push_str("url = ");
    content.push_str(&curl_config_quote(url)?);
    content.push('\n');
    for (k, v) in headers {
        content.push_str("header = ");
        content.push_str(&curl_config_quote(&format!("{k}: {v}"))?);
        content.push('\n');
    }
    for attempt in 0..100u32 {
        let path = dir.join(format!("richer-web-http-{pid}-{base_seq}-{attempt}.conf"));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&path) {
            Ok(mut file) => {
                let guard = TempCurlConfig { path };
                if let Err(err) = file
                    .write_all(content.as_bytes())
                    .and_then(|_| file.flush())
                {
                    drop(file);
                    return Err(FetchError::Message(format!(
                        "curl config write failed: {err}"
                    )));
                }
                drop(file);
                return Ok(guard);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(FetchError::Message(format!(
                    "curl config create failed: {err}"
                )))
            }
        }
    }
    Err(FetchError::Message(
        "curl config create failed: exhausted temp file names".to_string(),
    ))
}

/// Write the secret-bearing `curl -K` config to a fresh `0600` temp file.
pub fn write_curl_config_file(
    url: &str,
    headers: &[(String, String)],
) -> Result<TempCurlConfig, FetchError> {
    let dir = std::env::temp_dir();
    let pid = std::process::id();
    let seq = CURL_CONFIG_SEQ.fetch_add(1, Ordering::Relaxed);
    write_curl_config_in(&dir, pid, seq, url, headers)
}

fn write_curl_config(
    url: &str,
    headers: &[(String, String)],
) -> Result<TempCurlConfig, FetchError> {
    write_curl_config_file(url, headers)
}

fn parse_curl_response(output: &[u8]) -> Result<FetchResponse, FetchError> {
    // `curl -i` may emit multiple header blocks (redirects, 100-continue).
    // Locate the last "HTTP/" block and parse its status + status body.
    let mut last_start: Option<usize> = None;
    let mut search_from = 0usize;
    while search_from < output.len() {
        if let Some(rel) = output[search_from..].windows(5).position(|w| w == b"HTTP/") {
            let pos = search_from + rel;
            if pos == 0 || &output[pos.saturating_sub(2)..pos] == b"\r\n" || output[pos - 1] == b'\n' {
                last_start = Some(pos);
            }
            search_from = pos + 5;
        } else {
            break;
        }
    }
    let start = match last_start {
        Some(v) => v,
        None => {
            return Err(FetchError::Message(
                "curl 响应缺少 HTTP 状态行".to_string(),
            ))
        }
    };
    let rest = &output[start..];
    let sep = match rest.windows(4).position(|w| w == b"\r\n\r\n") {
        Some(v) => v,
        None => {
            return Err(FetchError::Message(
                "curl 响应头不完整".to_string(),
            ))
        }
    };
    let head_text = String::from_utf8_lossy(&rest[..sep]);
    let status_line = head_text.lines().next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    if status == 0 {
        return Err(FetchError::Message(
            "curl 响应状态行非法".to_string(),
        ));
    }
    let body = rest.get(sep + 4..).unwrap_or(&[]);
    Ok(FetchResponse {
        status,
        text: String::from_utf8_lossy(body).into_owned(),
    })
}

impl HttpFetch for CurlHttpFetch {
    fn get(
        &self,
        url: &str,
        headers: &[(String, String)],
        timeout_ms: u64,
    ) -> Result<FetchResponse, FetchError> {
        let cfg = write_curl_config(url, headers)?;
        let cfg_path = cfg.path.to_string_lossy().into_owned();
        let secs = ((timeout_ms as f64) / 1000.0).ceil().max(1.0) as u64;
        let output = Command::new("curl")
            .args([
                "-sS",
                "-L",
                "--noproxy",
                "*",
                "-m",
                &secs.to_string(),
                "-K",
                &cfg_path,
                "-i",
            ])
            .stdin(Stdio::null())
            .output()
            .map_err(|err| FetchError::Message(format!("curl 启动失败: {err}")))?;
        drop(cfg);
        if !output.status.success() {
            let code = output.status.code();
            if code == Some(28) {
                return Err(FetchError::Timeout);
            }
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(FetchError::Message(curl_failure_message(
                code, timeout_ms, &stderr,
            )));
        }
        parse_curl_response(&output.stdout)
    }
}

// ───────────────────────────── pure helpers ─────────────────────────────

fn is_js_ws(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// Regex `/apiKey:\s*'([^']+)'/` first match.
pub fn extract_key_from_text(text: &str) -> Option<String> {
    let pat = "apiKey:";
    let mut search = 0usize;
    while let Some(rel) = text[search..].find(pat) {
        let after_idx = search + rel + pat.len();
        let mut ws_idx = after_idx;
        for (offset, ch) in text[after_idx..].char_indices() {
            if !is_js_ws(ch) {
                ws_idx = after_idx + offset;
                break;
            }
            ws_idx = after_idx + offset + ch.len_utf8();
        }
        if let Some(rest) = text.get(ws_idx..).and_then(|s| s.strip_prefix('\'')) {
            if let Some(end) = rest.find('\'') {
                if end > 0 {
                    return Some(rest[..end].to_string());
                }
            }
        }
        search = after_idx;
        if search >= text.len() {
            break;
        }
    }
    None
}

/// JS `String.prototype.slice(0, max)` by UTF-16 code units (lossy).
pub fn js_slice_utf16(s: &str, max: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(max).collect();
    String::from_utf16_lossy(&units)
}

pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// Expand JS shortest decimal `String(abs)` (integer-valued number) to full
/// digits without binary-float artifacts (`1e30` → `1` + 30 zeros).
fn expand_decimal_integer(abs: f64) -> String {
    let text = richer_core::jsnum::number_to_string(abs);
    let (mantissa, exp) = match text.find(['e', 'E']) {
        Some(idx) => {
            let exp = text[idx + 1..].parse::<i64>().unwrap_or(0);
            (&text[..idx], exp)
        }
        None => (text.as_str(), 0),
    };
    let (int_part, frac_part) = match mantissa.find('.') {
        Some(idx) => (&mantissa[..idx], &mantissa[idx + 1..]),
        None => (mantissa, ""),
    };
    let digits: String = format!("{int_part}{frac_part}");
    let point = int_part.len() as i64 + exp;
    if point <= 0 {
        let mut out = String::from("0");
        out.push('.');
        for _ in 0..(-point) {
            out.push('0');
        }
        out.push_str(&digits);
        return out;
    }
    let point = point as usize;
    if point >= digits.len() {
        let mut out = digits;
        for _ in 0..(point - out.len()) {
            out.push('0');
        }
        out
    } else {
        let mut out = digits[..point].to_string();
        out.push('.');
        out.push_str(&digits[point..]);
        out
    }
}

/// `value.toLocaleString()` with en-US grouping (integer values).
pub fn format_locale_number_en_us(value: f64) -> String {
    let neg = value.is_sign_negative();
    let abs = value.abs();
    let integer = if abs.is_finite() {
        if abs.fract() == 0.0 {
            expand_decimal_integer(abs)
        } else {
            format!("{abs:.0}")
        }
    } else {
        "0".to_string()
    };
    let mut grouped = String::new();
    let bytes = integer.as_bytes();
    for (idx, b) in bytes.iter().enumerate() {
        if idx > 0 && (bytes.len() - idx) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(*b as char);
    }
    if neg {
        format!("-{grouped}")
    } else {
        grouped
    }
}

/// `balanceStatus('apidance', value)`.
pub fn apidance_balance_status(value: f64) -> &'static str {
    if value.is_nan() {
        return "ok";
    }
    if value <= APIDANCE_CRITICAL_THRESHOLD {
        "critical"
    } else if value <= APIDANCE_LOW_THRESHOLD {
        "low"
    } else {
        "ok"
    }
}

fn default_port(scheme: &str) -> Option<u16> {
    match scheme {
        "http" | "ws" => Some(80),
        "https" | "wss" => Some(443),
        "ftp" => Some(21),
        _ => None,
    }
}

/// Node `new URL(input).host` subset: scheme/hostname/port normalization or an
/// error when the URL cannot be parsed.
pub fn parse_url_host(input: &str) -> Result<String, String> {
    let trimmed = input.trim_matches(|c: char| c <= ' ');
    if trimmed.is_empty() {
        return Err("Invalid URL".to_string());
    }
    let colon = match trimmed.find(':') {
        Some(idx) => idx,
        None => return Err("Invalid URL".to_string()),
    };
    let scheme_raw = &trimmed[..colon];
    if scheme_raw.is_empty() {
        return Err("Invalid URL".to_string());
    }
    let mut first = true;
    for ch in scheme_raw.chars() {
        let ok = if first {
            ch.is_ascii_alphabetic()
        } else {
            ch.is_ascii_alphanumeric() || ch == '+' || ch == '-' || ch == '.'
        };
        if !ok {
            return Err("Invalid URL".to_string());
        }
        first = false;
    }
    let scheme = scheme_raw.to_ascii_lowercase();
    let rest = &trimmed[colon + 1..];
    let is_special = default_port(&scheme).is_some();
    if !rest.starts_with("//") {
        if is_special {
            return Err("Invalid URL".to_string());
        }
        return Ok(String::new());
    }
    let after_slashes = &rest[2..];
    let auth_end = after_slashes
        .find(|c| c == '/' || c == '?' || c == '#')
        .unwrap_or(after_slashes.len());
    let authority = &after_slashes[..auth_end];
    let hostport = match authority.rfind('@') {
        Some(idx) => &authority[idx + 1..],
        None => authority,
    };
    if hostport.is_empty() {
        return Err("Invalid URL".to_string());
    }
    let (hostname, port_part) = if hostport.starts_with('[') {
        let close = match hostport.find(']') {
            Some(idx) => idx,
            None => return Err("Invalid URL".to_string()),
        };
        let host = hostport[..=close].to_ascii_lowercase();
        let rest = &hostport[close + 1..];
        let port = if let Some(stripped) = rest.strip_prefix(':') {
            Some(stripped)
        } else if rest.is_empty() {
            None
        } else {
            return Err("Invalid URL".to_string());
        };
        (host, port)
    } else {
        match hostport.rfind(':') {
            Some(idx) => {
                let h = &hostport[..idx];
                let p = &hostport[idx + 1..];
                (h.to_ascii_lowercase(), Some(p))
            }
            None => (hostport.to_ascii_lowercase(), None),
        }
    };
    if hostname.is_empty() {
        return Err("Invalid URL".to_string());
    }
    if hostname
        .chars()
        .any(|c| c.is_control() || c == ' ' || c == '/' || c == '?' || c == '#' || c == '\\')
    {
        return Err("Invalid URL".to_string());
    }
    let mut port: Option<u16> = None;
    if let Some(p) = port_part {
        if !p.is_empty() {
            if !p.chars().all(|c| c.is_ascii_digit()) {
                return Err("Invalid URL".to_string());
            }
            let parsed: u32 = p.parse::<u32>().map_err(|_| "Invalid URL".to_string())?;
            if parsed > 65535 {
                return Err("Invalid URL".to_string());
            }
            port = Some(parsed as u16);
        }
    }
    let host = match (port, default_port(&scheme)) {
        (Some(p), Some(def)) if p == def => hostname,
        (Some(p), _) => format!("{hostname}:{p}"),
        (None, _) => hostname,
    };
    Ok(host)
}

fn template_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => js::to_string_js(x),
    }
}

fn iso_now(state: &WebAppState) -> Result<String, String> {
    crate::time_fmt::iso_now(state.clock.as_ref()).map_err(|e| e.message().to_string())
}

fn read_apidance_key(state: &WebAppState) -> Option<String> {
    let path = state
        .roots
        .repo_root
        .join("src")
        .join("utils")
        .join("twitter-validation")
        .join("new-apis.js");
    match state.fs.read(&path) {
        Ok(bytes) => {
            let text = String::from_utf8_lossy(&bytes);
            extract_key_from_text(&text)
        }
        Err(_) => None,
    }
}

enum ProbeFailure {
    Timeout,
    Message(String),
}

enum CheckOutcome {
    Fields(Vec<(String, Value)>),
    Failed(ProbeFailure),
}

fn field(k: &str, v: Value) -> (String, Value) {
    (k.to_string(), v)
}

fn json_status_err_text(v: Option<&Value>) -> String {
    template_string(v)
}

fn check_apidance(state: &WebAppState) -> Result<CheckOutcome, String> {
    let api_key = match read_apidance_key(state) {
        Some(k) => k,
        None => {
            let checked = iso_now(state)?;
            return Ok(CheckOutcome::Fields(vec![
                field("status", Value::String("error".to_string())),
                field(
                    "error",
                    Value::String(
                        "未能从 new-apis.js 提取 apiKey（源码结构变更？）".to_string(),
                    ),
                ),
                field("checkedAt", Value::String(checked)),
            ]));
        }
    };
    let url = format!("https://api.apidance.pro/key/{api_key}");
    let headers = vec![("apikey".to_string(), api_key)];
    let t0 = state.clock.now_ms();
    let fetched = state
        .http_client
        .get(&url, &headers, PROBE_TIMEOUT_MS);
    let latency_ms = state.clock.now_ms() - t0;
    let resp = match fetched {
        Ok(r) => r,
        Err(FetchError::Timeout) => return Ok(CheckOutcome::Failed(ProbeFailure::Timeout)),
        Err(FetchError::Message(m)) => {
            return Ok(CheckOutcome::Failed(ProbeFailure::Message(m)))
        }
    };
    if !resp.ok() {
        return Ok(CheckOutcome::Failed(ProbeFailure::Message(format!(
            "HTTP {}: {}",
            resp.status,
            js_slice_utf16(&resp.text, 200)
        ))));
    }
    let trimmed = js_trim(&resp.text).to_string();
    // JS `parseInt(text.trim(), 10)` — explicit radix 10 (no 0x auto-detect).
    let value = js::js_parse_int(Some(&Value::String(trimmed)), Some(10.0));
    if value.is_nan() {
        return Ok(CheckOutcome::Failed(ProbeFailure::Message(format!(
            "响应非数字: {}",
            js_slice_utf16(&resp.text, 100)
        ))));
    }
    let checked = iso_now(state)?;
    Ok(CheckOutcome::Fields(vec![
        field(
            "status",
            Value::String(apidance_balance_status(value).to_string()),
        ),
        field("balanceValue", js::js_num_value(value)),
        field(
            "balanceText",
            Value::String(format!(
                "{} 次",
                format_locale_number_en_us(value)
            )),
        ),
        field("latencyMs", js::js_num_value(latency_ms)),
        field("checkedAt", Value::String(checked)),
    ]))
}

fn check_ave(state: &WebAppState) -> Result<CheckOutcome, String> {
    let api_key = state
        .env
        .get("AVE_API_KEY")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let api_key = match api_key {
        Some(k) => k,
        None => {
            let checked = iso_now(state)?;
            return Ok(CheckOutcome::Fields(vec![
                field("status", Value::String("unconfigured".to_string())),
                field("checkedAt", Value::String(checked)),
            ]));
        }
    };
    let headers = vec![("X-API-KEY".to_string(), api_key)];
    let t0 = state.clock.now_ms();
    let fetched =
        state
            .http_client
            .get("https://prod.ave-api.com/health", &headers, PROBE_TIMEOUT_MS);
    let latency_ms = state.clock.now_ms() - t0;
    let resp = match fetched {
        Ok(r) => r,
        Err(FetchError::Timeout) => return Ok(CheckOutcome::Failed(ProbeFailure::Timeout)),
        Err(FetchError::Message(m)) => {
            return Ok(CheckOutcome::Failed(ProbeFailure::Message(m)))
        }
    };
    if !resp.ok() {
        return Ok(CheckOutcome::Failed(ProbeFailure::Message(format!(
            "HTTP {}: {}",
            resp.status,
            js_slice_utf16(&resp.text, 200)
        ))));
    }
    let parsed = match crate::services::parse_json_js(&resp.text) {
        Ok(v) => v,
        Err(m) => return Ok(CheckOutcome::Failed(ProbeFailure::Message(m))),
    };
    let obj = parsed.as_object();
    let status_field = obj.and_then(|m| m.get("status"));
    let is_one = matches!(status_field, Some(Value::Number(n)) if n.as_f64() == Some(1.0));
    if !is_one {
        return Ok(CheckOutcome::Failed(ProbeFailure::Message(format!(
            "health status={}",
            json_status_err_text(status_field)
        ))));
    }
    let api_version = obj
        .and_then(|m| m.get("data"))
        .filter(|d| js::truthy(d))
        .and_then(|d| d.as_object())
        .and_then(|m| m.get("api_version"))
        .filter(|v| js::truthy(v))
        .map(js::to_string_js)
        .unwrap_or_else(|| "?".to_string());
    let checked = iso_now(state)?;
    Ok(CheckOutcome::Fields(vec![
        field("status", Value::String("ok".to_string())),
        field("balanceText", Value::Null),
        field(
            "detail",
            Value::String(format!(
                "服务存活（api {api_version}）——无余额查询 API，用量请在控制台查看"
            )),
        ),
        field("latencyMs", js::js_num_value(latency_ms)),
        field("checkedAt", Value::String(checked)),
    ]))
}

fn build_provider(
    id: &str,
    name: &str,
    description: &str,
    fields: Vec<(String, Value)>,
) -> Value {
    let mut m = Map::new();
    m.insert("id".to_string(), Value::String(id.to_string()));
    m.insert("name".to_string(), Value::String(name.to_string()));
    m.insert(
        "description".to_string(),
        Value::String(description.to_string()),
    );
    for (k, v) in fields {
        m.insert(k, v);
    }
    Value::Object(m)
}

fn run_dynamic_provider(
    state: &WebAppState,
    id: &'static str,
    name: &str,
    description: &str,
    outcome: Result<CheckOutcome, String>,
) -> Result<Value, String> {
    match outcome {
        Ok(CheckOutcome::Fields(fields)) => {
            Ok(build_provider(id, name, description, fields))
        }
        Ok(CheckOutcome::Failed(failure)) => {
            let msg = match failure {
                ProbeFailure::Timeout => format!("查询超时（>{PROBE_TIMEOUT_MS}ms）"),
                ProbeFailure::Message(m) => m,
            };
            let checked = iso_now(state)?;
            Ok(build_provider(
                id,
                name,
                description,
                vec![
                    field("status", Value::String("error".to_string())),
                    field("error", Value::String(msg)),
                    field("checkedAt", Value::String(checked)),
                ],
            ))
        }
        Err(clock_err) => Err(clock_err),
    }
}

fn static_providers(state: &WebAppState) -> Result<Vec<Value>, String> {
    let gmgn_configured = state
        .env
        .get("GMGN_API_KEY")
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let gmgn = {
        let mut m = Map::new();
        m.insert("id".to_string(), Value::String("gmgn".to_string()));
        m.insert(
            "name".to_string(),
            Value::String("GMGN 开放平台".to_string()),
        );
        m.insert(
            "description".to_string(),
            Value::String(
                "风控数据 / 钱包画像（GmgnRiskCheckService 等）".to_string(),
            ),
        );
        m.insert(
            "status".to_string(),
            Value::String("unsupported".to_string()),
        );
        m.insert("configured".to_string(), Value::Bool(gmgn_configured));
        m.insert(
            "detail".to_string(),
            Value::String(
                "官方不提供余额/积分查询 API（openapi.gmgn.ai 实测 404），用量请在 GMGN 控制台查看"
                    .to_string(),
            ),
        );
        m.insert("checkedAt".to_string(), Value::Null);
        Value::Object(m)
    };
    let ankr_url = state
        .env
        .get("ANKR_WS_URL")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let ankr_configured = ankr_url.is_some();
    let ankr_detail = match &ankr_url {
        Some(url) => {
            let host = parse_url_host(url)?;
            format!(
                "已配置（{host}）——WSS 订阅无余额查询 API，用量请在 ANKR 控制台查看"
            )
        }
        None => "ANKR_WS_URL 未配置".to_string(),
    };
    let ankr = {
        let mut m = Map::new();
        m.insert("id".to_string(), Value::String("ankr".to_string()));
        m.insert("name".to_string(), Value::String("ANKR".to_string()));
        m.insert(
            "description".to_string(),
            Value::String("BSC WSS 行情订阅（collector 直连数据源）".to_string()),
        );
        m.insert(
            "status".to_string(),
            Value::String("unsupported".to_string()),
        );
        m.insert("configured".to_string(), Value::Bool(ankr_configured));
        m.insert("detail".to_string(), Value::String(ankr_detail));
        m.insert("checkedAt".to_string(), Value::Null);
        Value::Object(m)
    };
    Ok(vec![gmgn, ankr])
}

#[derive(Clone)]
pub struct ApiStatusCacheEntry {
    pub at: f64,
    pub data: Vec<Value>,
}

#[derive(Clone, Default)]
pub struct ApiStatusCache {
    inner: Arc<Mutex<Option<ApiStatusCacheEntry>>>,
}

impl ApiStatusCache {
    pub fn new() -> Self {
        Self::default()
    }

    fn get(&self) -> Option<ApiStatusCacheEntry> {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.clone()
    }

    fn set(&self, entry: ApiStatusCacheEntry) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        *guard = Some(entry);
    }
}

/// `ApiStatusService.getStatus({ refresh })`.
pub fn get_status(state: &WebAppState, refresh: bool) -> Result<Value, String> {
    if !refresh {
        if let Some(hit) = state.api_status_cache.get() {
            if state.clock.now_ms() - hit.at < CACHE_TTL_MS {
                let cached_at = crate::time_fmt::iso_from_ms(hit.at)
                    .map_err(|e| e.message().to_string())?;
                let mut out = Map::new();
                out.insert("cachedAt".to_string(), Value::String(cached_at));
                out.insert("fresh".to_string(), Value::Bool(false));
                out.insert("providers".to_string(), Value::Array(hit.data));
                return Ok(Value::Object(out));
            }
        }
    }

    let apidance_out = run_dynamic_provider(
        state,
        "apidance",
        "apidance",
        "Twitter 数据（叙事引擎主源：用户/推文/社区/搜索）",
        check_apidance(state),
    )?;
    let ave_out = run_dynamic_provider(
        state,
        "ave",
        "AVE",
        "代币数据 / holder 预检（AVE_API_KEY）",
        check_ave(state),
    )?;
    let statics = static_providers(state)?;
    let mut providers: Vec<Value> = vec![apidance_out, ave_out];
    providers.extend(statics);
    let at = state.clock.now_ms();
    state
        .api_status_cache
        .set(ApiStatusCacheEntry {
            at,
            data: providers.clone(),
        });
    let mut out = Map::new();
    out.insert("cachedAt".to_string(), Value::Null);
    out.insert("fresh".to_string(), Value::Bool(true));
    out.insert("providers".to_string(), Value::Array(providers));
    Ok(Value::Object(out))
}

/// `GET /api/api-status`.
pub fn route(state: &WebAppState, req: &Request) -> Response {
    let refresh = matches!(qv(req, "refresh"), Some(Value::String(s)) if s == "1" || s == "true");
    match get_status(state, refresh) {
        Ok(data) => {
            let mut out = Map::new();
            out.insert("success".to_string(), Value::Bool(true));
            if let Value::Object(map) = data {
                for (k, v) in map {
                    out.insert(k, v);
                }
            }
            json_response(200, &Value::Object(out))
        }
        Err(message) => error_json(500, &message),
    }
}
