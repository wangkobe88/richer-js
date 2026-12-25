//! Production PostgREST adapter for the `richer-web` binary (service-key
//! semantics, 72s timeout, count/head/range/order/JSON-path filters).
//!
//! Wire shape mirrors `@supabase/postgrest-js` (URLSearchParams encoding,
//! single comma-joined `order=`, schema profile headers, mutation Prefer
//! merging, DELETE without body). HTTPS is delegated to the system `curl`
//! binary because the workspace has no approved HTTP client crate yet; the
//! service key and request URL are passed through a `0600` `curl -K` config
//! file instead of argv, and curl availability is checked at startup. Pure
//! request construction and response mapping are exposed for unit tests; only
//! the binary wires this adapter.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::Value;

use crate::config::{DbConfig, KeySource};
use crate::db::{DbCall, DbError, DbResponse, WebDb};
use crate::js;
use crate::jsjson;

pub use crate::curl_safety::curl_failure_message;

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

pub const DEFAULT_TIMEOUT_MS: u64 = 72_000;

static CONFIG_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
pub struct PreparedRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

/// `URLSearchParams` encoding: unreserved `A-Z a-z 0-9 * - . _`, space -> `+`,
/// everything else `%XX` (uppercase). Note `~`, `!`, `'`, `(`, `)`, `,`, `:` are
/// percent-encoded by WHATWG form-urlencoded serialization.
pub fn encode_q(s: &str) -> String {
    let mut out = String::new();
    for &b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'*' | b'-' | b'.' | b'_' => {
                out.push(b as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// JS regex `\s` (ECMAScript WhiteSpace + LineTerminator; note Rust's
/// `char::is_whitespace` additionally matches U+0085 and misses U+FEFF).
fn js_is_whitespace(ch: char) -> bool {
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

/// supabase-js `.select(columns)` whitespace cleanup (`PostgrestQueryBuilder.ts`
/// / `PostgrestTransformBuilder.ts`): remove whitespace outside double quotes,
/// toggling `quoted` on every `"` (so quoted identifiers keep spaces verbatim,
/// while aliases/nested/function expressions lose outside whitespace).
pub fn clean_select_columns(columns: &str) -> String {
    let mut quoted = false;
    let mut out = String::with_capacity(columns.len());
    for ch in columns.chars() {
        if js_is_whitespace(ch) && !quoted {
            continue;
        }
        if ch == '"' {
            quoted = !quoted;
        }
        out.push(ch);
    }
    out
}

fn in_values_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => (x.is_nan() && y.is_nan()) || x == y,
            _ => false,
        },
        (Value::String(x), Value::String(y)) => x == y,
        _ => false,
    }
}

fn filter_value_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::String(s) => s.clone(),
        other => js::to_string_js(other),
    }
}

fn push_filter(params: &mut Vec<String>, col: &str, raw: &str) {
    params.push(format!("{}={}", encode_q(col), encode_q(raw)));
}

/// supabase-js array-body `columns=` query parameter (`PostgrestQueryBuilder.ts`
/// `insert`/`upsert`): flatten `Object.keys(row)` across every row in encounter
/// order, dedupe by first occurrence, wrap each key in double quotes and join
/// with `,` (then `URLSearchParams`-encoded by `encode_q`, so `"` -> `%22` and
/// `,` -> `%2C`). Non-array bodies (single objects) and arrays without any
/// object keys emit no `columns=` parameter.
pub fn array_body_columns(body: Option<&Value>) -> Option<String> {
    let rows = body?.as_array()?;
    let mut cols: Vec<&str> = Vec::new();
    for row in rows {
        if let Value::Object(map) = row {
            for key in map.keys() {
                if !cols.iter().any(|c| *c == key.as_str()) {
                    cols.push(key.as_str());
                }
            }
        }
    }
    if cols.is_empty() {
        return None;
    }
    let quoted: Vec<String> = cols.iter().map(|c| format!("\"{c}\"")).collect();
    Some(quoted.join(","))
}

/// Build the PostgREST HTTP request for a `DbCall` (pure; unit-tested).
pub fn build_request(cfg: &DbConfig, call: &DbCall) -> PreparedRequest {
    let mut params: Vec<String> = Vec::new();
    let is_head = call.op == "count_head";
    let is_count = call.count.as_deref() == Some("exact") || is_head;
    let method = match call.op.as_str() {
        "select" | "count_head" => {
            if is_head {
                "HEAD"
            } else {
                "GET"
            }
        }
        "insert" | "upsert" => "POST",
        "update" => "PATCH",
        "delete" => "DELETE",
        _ => "GET",
    };
    let is_mutation = matches!(call.op.as_str(), "insert" | "upsert" | "update" | "delete");

    // supabase-js: upsert() sets on_conflict (only when onConflict is provided;
    // W2/W4 callers either pass the actual conflict target or rely on the
    // default `id`), then insert()/upsert() set columns for array bodies,
    // then .select() sets select.
    if call.op == "upsert" {
        let conflict = call.on_conflict.as_deref().unwrap_or("id");
        params.push(format!("on_conflict={}", encode_q(conflict)));
    }
    if matches!(call.op.as_str(), "insert" | "upsert") {
        if let Some(cols) = array_body_columns(call.body.as_ref()) {
            params.push(format!("columns={}", encode_q(&cols)));
        }
    }
    if matches!(call.op.as_str(), "select" | "count_head") {
        let cols = clean_select_columns(call.columns.as_deref().unwrap_or("*"));
        params.push(format!("select={}", encode_q(&cols)));
    }

    let mut orders: Vec<String> = Vec::new();
    let mut order_pos: Option<usize> = None;
    for (op, col, val) in &call.filters {
        match op.as_str() {
            "eq" => {
                // supabase-js emits `eq.${value}` even for null (`eq.null`);
                // null-safe checks use `.is(col, null)` (`is.null`).
                push_filter(&mut params, col, &format!("eq.{}", filter_value_string(val)));
            }
            "neq" | "gt" | "gte" | "lt" | "lte" | "ilike" => {
                push_filter(
                    &mut params,
                    col,
                    &format!("{}.{}", op, filter_value_string(val)),
                );
            }
            "in" => {
                // supabase-js `.in()`: Set-dedupe (first occurrence wins) and
                // wrap string values containing postgrest reserved chars
                // `,()` in double quotes before joining.
                let mut unique: Vec<&Value> = Vec::new();
                if let Some(arr) = val.as_array() {
                    for item in arr {
                        if !unique.iter().any(|prev| in_values_equal(prev, item)) {
                            unique.push(item);
                        }
                    }
                }
                let items: Vec<String> = unique
                    .iter()
                    .map(|item| {
                        let reserved = matches!(
                            item,
                            Value::String(s)
                                if s.contains(',') || s.contains('(') || s.contains(')')
                        );
                        if reserved {
                            match item {
                                Value::String(s) => format!("\"{s}\""),
                                other => filter_value_string(other),
                            }
                        } else {
                            filter_value_string(item)
                        }
                    })
                    .collect();
                push_filter(&mut params, col, &format!("in.({})", items.join(",")));
            }
            "is" => {
                let raw = match val {
                    Value::Bool(true) => "is.true",
                    Value::Bool(false) => "is.false",
                    Value::Null => "is.null",
                    _ => "is.null",
                };
                push_filter(&mut params, col, raw);
            }
            "not_is" => push_filter(&mut params, col, "not.is.null"),
            "or" => {
                let expr = filter_value_string(val);
                params.push(format!("or={}", encode_q(&format!("({expr})"))));
            }
            "order" => {
                if order_pos.is_none() {
                    order_pos = Some(params.len());
                }
                let dir = match val {
                    Value::String(s) if s == "desc" => "desc",
                    Value::String(s) if s.starts_with("desc.") => s.as_str(),
                    Value::String(s) if s == "asc" => "asc",
                    Value::String(s) if s.starts_with("asc.") => s.as_str(),
                    _ => "asc",
                };
                // supabase-js joins multiple .order() calls into one comma list
                // (including explicit `.nullsfirst` / `.nullslast` suffixes).
                orders.push(format!("{}.{}", col, dir));
            }
            _ => {}
        }
    }
    if let Some(pos) = order_pos {
        params.insert(pos, format!("order={}", encode_q(&orders.join(","))));
    }
    if let Some((start, end)) = call.range {
        params.push(format!("offset={}", encode_q(&start.to_string())));
        params.push(format!("limit={}", encode_q(&(end - start + 1).to_string())));
    } else if let Some(limit) = call.limit {
        params.push(format!("limit={}", encode_q(&limit.to_string())));
    }
    if is_mutation {
        if let Some(cols) = &call.columns {
            let cleaned = clean_select_columns(cols);
            params.push(format!("select={}", encode_q(&cleaned)));
        }
    }

    let mut url = format!(
        "{}/rest/v1/{}",
        cfg.url.trim_end_matches('/'),
        call.table
    );
    if !params.is_empty() {
        url.push('?');
        url.push_str(&params.join("&"));
    }

    let mut headers: Vec<(String, String)> = Vec::new();
    match call.single.as_deref() {
        Some("single") => headers.push((
            "Accept".to_string(),
            "application/vnd.pgrst.object+json".to_string(),
        )),
        Some("maybeSingle") => headers.push((
            "Accept".to_string(),
            if method == "GET" {
                "application/json".to_string()
            } else {
                "application/vnd.pgrst.object+json".to_string()
            },
        )),
        _ => {}
    }
    headers.push(("apikey".to_string(), cfg.key.clone()));
    headers.push(("Authorization".to_string(), format!("Bearer {}", cfg.key)));
    if method == "GET" || method == "HEAD" {
        headers.push(("Accept-Profile".to_string(), "public".to_string()));
    } else {
        headers.push(("Content-Profile".to_string(), "public".to_string()));
    }
    if method != "GET" && method != "HEAD" {
        headers.push(("Content-Type".to_string(), "application/json".to_string()));
    }
    let mut prefer: Vec<String> = Vec::new();
    if call.op == "upsert" {
        // supabase-js defaults ignoreDuplicates=false -> merge-duplicates;
        // explicit true -> ignore-duplicates.
        let resolution = if call.ignore_duplicates == Some(true) {
            "resolution=ignore-duplicates"
        } else {
            "resolution=merge-duplicates"
        };
        prefer.push(resolution.to_string());
    }
    if is_count {
        prefer.push("count=exact".to_string());
    }
    if is_mutation && call.columns.is_some() {
        prefer.push("return=representation".to_string());
    }
    if !prefer.is_empty() {
        headers.push(("Prefer".to_string(), prefer.join(", ")));
    }

    let body = if is_mutation && call.op != "delete" {
        match &call.body {
            Some(v) => Some(jsjson::stringify(v)),
            None => None,
        }
    } else {
        None
    };
    PreparedRequest {
        method: method.to_string(),
        url,
        headers,
        body,
    }
}

fn curl_config_quote(s: &str) -> Result<String, DbError> {
    if s.chars().any(|c| c == '\n' || c == '\r' || c == '\0') {
        return Err(DbError::new("curl config header/value contains control character"));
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

/// Render the `curl -K` config file (URL + headers, including the service
/// key). Written to a `0600` temp file and never passed through argv.
pub fn build_curl_config(req: &PreparedRequest) -> Result<String, DbError> {
    let mut out = String::new();
    out.push_str("url = ");
    out.push_str(&curl_config_quote(&req.url)?);
    out.push('\n');
    for (k, v) in &req.headers {
        out.push_str("header = ");
        out.push_str(&curl_config_quote(&format!("{k}: {v}"))?);
        out.push('\n');
    }
    Ok(out)
}

/// Build curl argv without secrets (URL/headers live in the `-K` config file;
/// request body is piped on stdin).
pub fn build_curl_args(req: &PreparedRequest, timeout_ms: u64, config_path: &str) -> Vec<String> {
    let secs = (timeout_ms as f64 / 1000.0).ceil().max(1.0) as u64;
    let mut args = vec![
        "-sS".to_string(),
        "-L".to_string(),
        "--noproxy".to_string(),
        "*".to_string(),
        "-m".to_string(),
        secs.to_string(),
        "-K".to_string(),
        config_path.to_string(),
        "-i".to_string(),
    ];
    if req.method == "HEAD" {
        args.push("--head".to_string());
    } else {
        args.push("-X".to_string());
        args.push(req.method.clone());
        if req.body.is_some() {
            args.push("--data-binary".to_string());
            args.push("@-".to_string());
        }
    }
    args
}

/// JS `dbManager` timeout wrapper text (`请求超时（超过 72 秒）`).
pub fn timeout_message(timeout_ms: u64) -> String {
    let secs = timeout_ms as f64 / 1000.0;
    format!(
        "请求超时（超过 {} 秒）",
        richer_core::jsnum::number_to_string(secs)
    )
}

/// Startup fail-fast check for the system curl dependency.
pub fn check_curl_available() -> Result<(), String> {
    let output = Command::new("curl")
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("无法执行 curl（DB adapter 依赖系统 curl）: {e}"))?;
    if !output.status.success() {
        return Err("curl --version 返回非零退出码（DB adapter 依赖系统 curl）".to_string());
    }
    Ok(())
}

/// RAII handle to a `0600` `curl -K` config file; removes the file on drop.
pub struct TempConfigFile {
    pub path: PathBuf,
}

impl Drop for TempConfigFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn write_curl_config_in(
    dir: &std::path::Path,
    pid: u32,
    base_seq: u64,
    content: &str,
) -> Result<TempConfigFile, DbError> {
    for attempt in 0..100u32 {
        let path = dir.join(format!("richer-web-curl-{pid}-{base_seq}-{attempt}.conf"));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        match opts.open(&path) {
            Ok(mut file) => {
                let guard = TempConfigFile { path };
                if let Err(err) = file
                    .write_all(content.as_bytes())
                    .and_then(|_| file.flush())
                {
                    drop(file);
                    return Err(DbError::new(format!("curl config write failed: {err}")));
                }
                drop(file);
                return Ok(guard);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(DbError::new(format!("curl config create failed: {err}"))),
        }
    }
    Err(DbError::new("curl config create failed: exhausted temp file names"))
}

/// Write the secret-bearing `curl -K` config to a fresh `0600` temp file.
pub fn write_curl_config_file(req: &PreparedRequest) -> Result<TempConfigFile, DbError> {
    let content = build_curl_config(req)?;
    let dir = std::env::temp_dir();
    let pid = std::process::id();
    let seq = CONFIG_SEQ.fetch_add(1, Ordering::Relaxed);
    write_curl_config_in(&dir, pid, seq, &content)
}

fn write_curl_config(req: &PreparedRequest) -> Result<TempConfigFile, DbError> {
    write_curl_config_file(req)
}

fn run_curl(
    req: &PreparedRequest,
    timeout_ms: u64,
) -> Result<(u16, Vec<(String, String)>, Vec<u8>), DbError> {
    let config = write_curl_config(req)?;
    let config_path = config.path.to_string_lossy().to_string();
    let args = build_curl_args(req, timeout_ms, &config_path);
    let mut cmd = Command::new("curl");
    cmd.args(&args);
    let has_body = req.body.is_some() && req.method != "HEAD";
    cmd.stdin(if has_body { Stdio::piped() } else { Stdio::null() });
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| DbError::new(format!("curl spawn failed: {e}")))?;
    if has_body {
        if let Some(body) = &req.body {
            if let Some(mut stdin) = child.stdin.take() {
                if let Err(err) = stdin.write_all(body.as_bytes()) {
                    let _ = child.wait();
                    return Err(DbError::new(format!("curl stdin write failed: {err}")));
                }
            }
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|e| DbError::new(format!("curl wait failed: {e}")))?;
    drop(config);
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(DbError::new(curl_failure_message(
            out.status.code(),
            timeout_ms,
            &stderr,
        )));
    }
    let mut data = out.stdout;
    let mut all_headers: Vec<(String, String)> = Vec::new();
    let mut status: u16 = 500;
    loop {
        // `-L` may emit multiple header blocks (redirects); parse every block
        // whose first line is an HTTP status line and stop at the body.
        if !data.starts_with(b"HTTP/") && !data.starts_with(b"http/") {
            break;
        }
        let pos = data
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .or_else(|| data.windows(2).position(|w| w == b"\n\n"));
        let (head_end, sep_len) = match pos {
            Some(i) => {
                if i + 4 <= data.len() && &data[i..i + 4] == b"\r\n\r\n" {
                    (i, 4)
                } else {
                    (i, 2)
                }
            }
            None => break,
        };
        let head = String::from_utf8_lossy(&data[..head_end]).to_string();
        let lines: Vec<&str> = head.lines().collect();
        let first = lines.first().copied().unwrap_or("");
        let code = first
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(500);
        data = data[head_end + sep_len..].to_vec();
        if code == 100 {
            continue;
        }
        status = code;
        all_headers.clear();
        for line in lines.iter().skip(1) {
            if let Some(idx) = line.find(':') {
                let k = line[..idx].trim().to_ascii_lowercase();
                let v = line[idx + 1..].trim().to_string();
                all_headers.push((k, v));
            }
        }
    }
    Ok((status, all_headers, data))
}

fn parse_error(status: u16, body: &[u8]) -> DbError {
    if let Ok(Value::Object(obj)) = serde_json::from_slice::<Value>(body) {
        let message = obj
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("HTTP {status}"));
        let code = obj
            .get("code")
            .and_then(|v| match v {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            });
        let details = obj
            .get("details")
            .and_then(Value::as_str)
            .map(str::to_string);
        DbError {
            message,
            code,
            details,
        }
    } else {
        DbError {
            message: format!("HTTP {status}"),
            code: None,
            details: None,
        }
    }
}

fn parse_count(headers: &[(String, String)]) -> Option<i64> {
    for (k, v) in headers {
        if k == "content-range" {
            if let Some((_, total)) = v.rsplit_once('/') {
                if let Ok(n) = total.trim().parse::<i64>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

/// Decode a PostgREST HTTP response into `DbResponse` (pure; unit-tested).
pub fn decode_response(
    call: &DbCall,
    status: u16,
    headers: &[(String, String)],
    body: &[u8],
) -> Result<DbResponse, DbError> {
    if !(200..300).contains(&status) {
        return Err(parse_error(status, body));
    }
    let count = parse_count(headers);
    if call.op == "count_head" {
        // DIV-M6-001 red line: a count probe without a valid Content-Range must
        // never look like "0 rows" (fail-open would allow deleting data).
        let total = match count {
            Some(n) if n >= 0 => n,
            _ => {
                return Err(DbError::new(
                    "PostgREST count_head 响应缺少有效的 Content-Range 计数",
                ))
            }
        };
        return Ok(DbResponse {
            rows: Vec::new(),
            count: Some(total),
        });
    }
    let rows: Vec<Value> = if body.is_empty() {
        Vec::new()
    } else {
        match serde_json::from_slice::<Value>(body) {
            Ok(Value::Array(items)) => items,
            Ok(Value::Object(obj)) => vec![Value::Object(obj)],
            Ok(Value::Null) => Vec::new(),
            Ok(other) => vec![other],
            Err(_) => {
                return Err(DbError::new("invalid JSON response from PostgREST"));
            }
        }
    };
    let rows = match call.single.as_deref() {
        Some("single") => {
            if rows.len() != 1 {
                return Err(DbError::pgrst116());
            }
            rows
        }
        Some("maybeSingle") => {
            if rows.len() > 1 {
                return Err(DbError::pgrst116());
            }
            rows
        }
        _ => rows,
    };
    let count = if call.count.as_deref() == Some("exact") {
        count
    } else {
        None
    };
    Ok(DbResponse { rows, count })
}

pub struct PostgrestCurlDb {
    cfg: DbConfig,
    timeout_ms: u64,
}

impl PostgrestCurlDb {
    pub fn new(cfg: DbConfig) -> Self {
        Self {
            cfg,
            timeout_ms: DEFAULT_TIMEOUT_MS,
        }
    }

    pub fn with_timeout(mut self, ms: u64) -> Self {
        self.timeout_ms = ms;
        self
    }
}

impl WebDb for PostgrestCurlDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        let req = build_request(&self.cfg, call);
        let (status, headers, body) = run_curl(&req, self.timeout_ms)?;
        decode_response(call, status, &headers, &body)
    }

    fn key_source(&self) -> Option<KeySource> {
        Some(self.cfg.key_source)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "richer-web-db-http-test-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    fn file_mode(path: &std::path::Path) -> Option<u32> {
        match std::fs::metadata(path) {
            Ok(meta) => Some(meta.permissions().mode() & 0o777),
            Err(_) => None,
        }
    }

    fn read_text(path: &std::path::Path) -> String {
        match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(_) => String::new(),
        }
    }

    #[test]
    fn write_curl_config_is_create_new_0600_and_drop_cleans_up() {
        let dir = test_dir("cfg-clean");
        let cfg = match write_curl_config_in(&dir, 4242, 77, "url = \"https://x\"\napi_key=SECRET\n") {
            Ok(c) => c,
            Err(err) => {
                let _ = std::fs::remove_dir_all(&dir);
                assert!(false, "write cfg failed: {}", err.message);
                return;
            }
        };
        let path = cfg.path.clone();
        assert!(path.is_file());
        assert_eq!(file_mode(&path), Some(0o600), "temp config must be 0600");
        let text = read_text(&path);
        assert!(text.contains("url = \"https://x\""));
        assert!(text.contains("SECRET"));
        drop(cfg);
        assert!(!path.exists(), "Drop must remove temp config");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_curl_config_create_new_skips_preexisting_and_preserves_it() {
        let dir = test_dir("cfg-precreate");
        let pid = 4242u32;
        let base_seq = 9u64;
        let pre = dir.join(format!("richer-web-curl-{pid}-{base_seq}-0.conf"));
        let _ = std::fs::write(&pre, "PREEXISTING");
        let _ = std::fs::set_permissions(&pre, std::fs::Permissions::from_mode(0o644));
        let cfg = match write_curl_config_in(&dir, pid, base_seq, "header = \"apikey: k\"\n") {
            Ok(c) => c,
            Err(err) => {
                let _ = std::fs::remove_dir_all(&dir);
                assert!(false, "write cfg failed: {}", err.message);
                return;
            }
        };
        assert_ne!(cfg.path, pre, "must not reuse pre-existing path");
        assert_eq!(read_text(&pre), "PREEXISTING");
        assert_eq!(file_mode(&pre), Some(0o644));
        assert_eq!(file_mode(&cfg.path), Some(0o600));
        drop(cfg);
        assert!(
            !dir.join(format!("richer-web-curl-{pid}-{base_seq}-1.conf")).exists(),
            "Drop must clean the created config"
        );
        assert!(pre.exists(), "pre-existing file is not ours to delete");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn curl_failure_message_maps_exit_codes_without_echoing_stderr() {
        let simulated = "curl: (3) bad range specification in URL position 9:\nhttp://[::1/SECRET_PATH_KEY_0123456789\nAuthorization: Bearer SECRET_AUTH_0123456789\n{\"secret\":\"SECRET_BODY\"}";
        for code in [None, Some(2), Some(3), Some(5), Some(6), Some(7), Some(28), Some(35), Some(52), Some(60), Some(99)] {
            let msg = curl_failure_message(code, 5000, simulated);
            assert!(!msg.is_empty());
            for needle in [
                "SECRET_PATH_KEY",
                "SECRET_AUTH",
                "SECRET_BODY",
                "http://",
                "Authorization",
            ] {
                assert!(!msg.contains(needle), "code={code:?} leaked {needle}: {msg}");
            }
        }
        assert_eq!(
            curl_failure_message(Some(28), 5000, simulated),
            "请求超时（超过 5 秒）"
        );
        assert!(curl_failure_message(Some(3), 5000, simulated).contains("URL 格式非法"));
    }
}
