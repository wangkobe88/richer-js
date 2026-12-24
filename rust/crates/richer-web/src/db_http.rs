//! Production PostgREST adapter for the `richer-web` binary (service-key
//! semantics, 72s timeout, count/head/range/order/JSON-path filters).
//!
//! Offline workspace: HTTPS is delegated to the system `curl` binary through
//! `std::process::Command` (same pattern as `richer-collector` adapters), so
//! no new HTTP/TLS cargo dependency is required. Pure request construction is
//! exposed for unit tests; only the binary wires this adapter.

use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::Value;

use crate::config::{DbConfig, KeySource};
use crate::db::{DbCall, DbError, DbResponse, WebDb};
use crate::js;

pub const DEFAULT_TIMEOUT_MS: u64 = 72_000;

#[derive(Debug, Clone)]
pub struct PreparedRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

fn encode_q(s: &str) -> String {
    let mut out = String::new();
    for &b in s.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'_' | b'.' | b'~' | b',' | b'(' | b')' | b'*' | b'!' | b'\'' | b':'
            );
        if unreserved {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn filter_value_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::String(s) => s.clone(),
        other => js::to_string_js(other),
    }
}

/// Build the PostgREST HTTP request for a `DbCall` (pure; unit-tested).
pub fn build_request(cfg: &DbConfig, call: &DbCall) -> PreparedRequest {
    let mut params: Vec<String> = Vec::new();
    let is_head = call.op == "count_head";
    let is_count = call.count.as_deref() == Some("exact") || is_head;
    let mut orders: Vec<String> = Vec::new();
    let mut has_body = false;
    let method = match call.op.as_str() {
        "select" | "count_head" => {
            let cols = call.columns.as_deref().unwrap_or("*");
            params.push(format!("select={}", encode_q(cols)));
            if is_head {
                "HEAD"
            } else {
                "GET"
            }
        }
        "insert" => {
            has_body = true;
            "POST"
        }
        "upsert" => {
            has_body = true;
            "POST"
        }
        "update" => {
            has_body = true;
            "PATCH"
        }
        "delete" => {
            has_body = true;
            "DELETE"
        }
        _ => "GET",
    };
    for (op, col, val) in &call.filters {
        match op.as_str() {
            "eq" => {
                if matches!(val, Value::Null) {
                    params.push(format!("{}=is.null", encode_q(col)));
                } else {
                    params.push(format!(
                        "{}={}.{}",
                        encode_q(col),
                        "eq",
                        encode_q(&filter_value_string(val))
                    ));
                }
            }
            "neq" | "gt" | "gte" | "lt" | "lte" | "ilike" => {
                params.push(format!(
                    "{}={}.{}",
                    encode_q(col),
                    op,
                    encode_q(&filter_value_string(val))
                ));
            }
            "in" => {
                let items: Vec<String> = match val.as_array() {
                    Some(arr) => arr
                        .iter()
                        .map(|v| encode_q(&filter_value_string(v)))
                        .collect(),
                    None => Vec::new(),
                };
                params.push(format!("{}=in.({})", encode_q(col), items.join(",")));
            }
            "is" => params.push(format!("{}=is.null", encode_q(col))),
            "not_is" => params.push(format!("{}=not.is.null", encode_q(col))),
            "or" => {
                let expr = filter_value_string(val);
                params.push(format!("or=({})", encode_q(&expr)));
            }
            "order" => {
                let dir = if matches!(val, Value::String(s) if s == "desc") {
                    "desc"
                } else {
                    "asc"
                };
                orders.push(format!("order={}.{}", encode_q(col), dir));
            }
            _ => {}
        }
    }
    params.extend(orders);
    if let Some((start, end)) = call.range {
        params.push(format!("offset={}", start));
        params.push(format!("limit={}", end - start + 1));
    } else if let Some(limit) = call.limit {
        params.push(format!("limit={}", limit));
    }
    if call.op == "upsert" {
        params.push("on_conflict=id".to_string());
    }
    let mut url = format!("{}/rest/v1/{}", cfg.url.trim_end_matches('/'), call.table);
    if !params.is_empty() {
        url.push('?');
        url.push_str(&params.join("&"));
    }
    let accept = if call.single.as_deref() == Some("single") {
        "application/vnd.pgrst.object+json"
    } else {
        "application/json"
    };
    let mut headers = vec![
        ("apikey".to_string(), cfg.key.clone()),
        ("Authorization".to_string(), format!("Bearer {}", cfg.key)),
        ("Accept".to_string(), accept.to_string()),
    ];
    let mut prefer: Vec<String> = Vec::new();
    if is_count {
        prefer.push("count=exact".to_string());
    }
    if matches!(call.op.as_str(), "insert" | "upsert" | "update" | "delete") {
        if call.op == "upsert" {
            prefer.push("resolution=merge-duplicates".to_string());
        }
        if call.columns.is_some() {
            prefer.push("return=representation".to_string());
        } else {
            prefer.push("return=minimal".to_string());
        }
    }
    if !prefer.is_empty() {
        headers.push(("Prefer".to_string(), prefer.join(",")));
    }
    if has_body {
        headers.push(("Content-Type".to_string(), "application/json".to_string()));
    }
    let body = if has_body {
        Some(match &call.body {
            Some(v) => serde_json::to_string(v).unwrap_or_else(|_| "null".to_string()),
            None => "null".to_string(),
        })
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

fn run_curl(req: &PreparedRequest, timeout_ms: u64) -> Result<(u16, Vec<(String, String)>, Vec<u8>), DbError> {
    let secs = ((timeout_ms as f64) / 1000.0).ceil().max(1.0) as u64;
    let mut cmd = Command::new("curl");
    cmd.args(["-sS", "-m", &secs.to_string(), "-i"]);
    if req.method == "HEAD" {
        cmd.arg("--head");
    } else {
        cmd.args(["-X", &req.method]);
        if req.body.is_some() {
            cmd.args(["--data-binary", "@-"]);
        }
    }
    for (k, v) in &req.headers {
        cmd.args(["-H", &format!("{}: {}", k, v)]);
    }
    cmd.arg(&req.url);
    cmd.stdin(if !req.method.eq("HEAD") && req.body.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| DbError::new(format!("curl spawn failed: {e}")))?;
    if req.method != "HEAD" {
        if let Some(body) = &req.body {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(body.as_bytes());
            }
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|e| DbError::new(format!("curl wait failed: {e}")))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(DbError::new(if stderr.is_empty() {
            "请求超时或失败".to_string()
        } else {
            stderr
        }));
    }
    let mut data = out.stdout;
    let mut all_headers: Vec<(String, String)> = Vec::new();
    let mut status: u16 = 500;
    loop {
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
        for line in lines.iter().skip(1) {
            if let Some(idx) = line.find(':') {
                let k = line[..idx].trim().to_ascii_lowercase();
                let v = line[idx + 1..].trim().to_string();
                all_headers.push((k, v));
            }
        }
        break;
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

impl WebDb for PostgrestCurlDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        let req = build_request(&self.cfg, call);
        let (status, headers, body) = run_curl(&req, self.timeout_ms)?;
        if !(200..300).contains(&status) {
            return Err(parse_error(status, &body));
        }
        let count = parse_count(&headers);
        if call.op == "count_head" {
            return Ok(DbResponse {
                rows: Vec::new(),
                count: Some(count.unwrap_or(0)),
            });
        }
        let rows: Vec<Value> = if body.is_empty() {
            Vec::new()
        } else {
            match serde_json::from_slice::<Value>(&body) {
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

    fn key_source(&self) -> Option<KeySource> {
        Some(self.cfg.key_source)
    }
}
