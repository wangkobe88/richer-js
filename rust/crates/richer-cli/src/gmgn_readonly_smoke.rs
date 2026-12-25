//! Read-only GMGN `GET /v1/user/wallet_stats` smoke diagnostic (M3 evidence
//! tool; NOT part of the production CLI surface).
//!
//! Reuses the production [`GmgnClient`] + [`CurlGmgnTransport`] (safe
//! `curl -K` 0600 config, Normal Auth `X-APIKEY` header, GET-only,
//! rate-limit retry semantics) and wraps the transport in a recording
//! decorator so the smoke report can show request shape, HTTP status,
//! response field shape and timing **without changing any production client
//! behavior**.
//!
//! Zero side effects: no DB reads/writes, no orders, no files written. The
//! API key is never included in reports or logs; every report string is
//! scrubbed against the resolved key as a final guard, and the response body
//! is summarized (keys / selected public wallet stats) rather than echoed.
//! The wallet address is masked in output.
//!
//! [`CurlGmgnTransport`]: crate::gmgn_client::CurlGmgnTransport

use std::cell::RefCell;
use std::fmt;
use std::rc::Rc;
use std::time::Instant;

use richer_analysis::jsutil::prop;
use richer_core::Clock;
use richer_strategy::JsVal;
use serde_json::{json, Map, Value};

use crate::gmgn_client::{
    redact_secret_text, GmgnClient, GmgnError, GmgnHttpRequest, GmgnHttpResponse,
    GmgnHttpTransport, RealSleeper, SystemUuid, MISSING_API_KEY_MESSAGE, WALLET_STATS_PATH,
};
use crate::tools_json::parse_ordered;

pub const DEFAULT_CHAIN: &str = "bsc";
/// Mirrors the production tools (`build-gmgn-wallet-profiles` default and
/// `gmgn-token-forensics` hard-coded) which both request `period=30d`. The JS
/// method default (`GMGNPortfolioAPI.getWalletStats`) is `7d`; `--period 7d`
/// selects it explicitly.
pub const DEFAULT_PERIOD: &str = "30d";
pub const ALLOWED_PERIODS: [&str; 2] = ["7d", "30d"];
pub const DEFAULT_TIMEOUT_MS: u64 = 15_000;
pub const MAX_TIMEOUT_MS: u64 = 120_000;
pub const REPORT_SCHEMA: &str = "m3-gmgn-readonly-smoke-v1";

pub const EXPECTED_QUERY_KEYS: [&str; 5] = [
    "chain",
    "wallet_address",
    "period",
    "timestamp",
    "client_id",
];

/// Sanitized request shape captured by [`RecordingGmgnTransport`]. Never
/// contains header values (the API key lives only in the real request).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestLog {
    pub method: String,
    pub path: String,
    pub query_keys: Vec<String>,
    pub query_pairs: Vec<(String, String)>,
    pub header_names: Vec<String>,
    pub has_apikey_header: bool,
    pub apikey_in_url: bool,
    pub query_contains_apikey_param: bool,
    pub timeout_ms: u64,
}

/// One transport call recorded for the smoke report. `body` is kept only in
/// memory for shape summarization and is deliberately omitted from `Debug`.
#[derive(Clone)]
pub struct TransportCall {
    pub request: RequestLog,
    pub ok: bool,
    pub status: Option<u16>,
    pub body: Option<String>,
    pub elapsed_ms: f64,
}

impl fmt::Debug for TransportCall {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TransportCall")
            .field("request", &self.request)
            .field("ok", &self.ok)
            .field("status", &self.status)
            .field("body_present", &self.body.is_some())
            .field("elapsed_ms", &self.elapsed_ms)
            .finish()
    }
}

/// Transport decorator that records sanitized request/response metadata while
/// delegating the real call (and therefore all production retry/redaction
/// behavior) to the wrapped transport.
pub struct RecordingGmgnTransport<T: GmgnHttpTransport> {
    inner: T,
    calls: Rc<RefCell<Vec<TransportCall>>>,
}

impl<T: GmgnHttpTransport> RecordingGmgnTransport<T> {
    pub fn wrap(inner: T, calls: Rc<RefCell<Vec<TransportCall>>>) -> Self {
        Self { inner, calls }
    }
}

impl<T: GmgnHttpTransport> GmgnHttpTransport for RecordingGmgnTransport<T> {
    fn request(&mut self, req: &GmgnHttpRequest) -> Result<GmgnHttpResponse, String> {
        let request = build_request_log(req);
        let started = Instant::now();
        let result = self.inner.request(req);
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        match &result {
            Ok(resp) => {
                self.calls.borrow_mut().push(TransportCall {
                    request,
                    ok: true,
                    status: Some(resp.status),
                    body: Some(resp.body.clone()),
                    elapsed_ms,
                });
            }
            Err(_) => {
                self.calls.borrow_mut().push(TransportCall {
                    request,
                    ok: false,
                    status: None,
                    body: None,
                    elapsed_ms,
                });
            }
        }
        result
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hi = hex_val(bytes[i + 1]);
                let lo = hex_val(bytes[i + 2]);
                match (hi, lo) {
                    (Some(h), Some(l)) => {
                        out.push((h << 4) | l);
                        i += 3;
                    }
                    _ => {
                        out.push(bytes[i]);
                        i += 1;
                    }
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

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn build_request_log(req: &GmgnHttpRequest) -> RequestLog {
    let (_, raw_query) = match req.url.split_once('?') {
        Some((base, query)) => (base, query),
        None => (req.url.as_str(), ""),
    };
    let mut query_keys: Vec<String> = Vec::new();
    let mut query_pairs: Vec<(String, String)> = Vec::new();
    for pair in raw_query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        let dk = percent_decode(k);
        let dv = percent_decode(v);
        query_keys.push(dk.clone());
        query_pairs.push((dk, dv));
    }
    let header_names: Vec<String> = req.headers.iter().map(|(k, _)| k.clone()).collect();
    let has_apikey_header = req
        .headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("X-APIKEY") && !v.is_empty());
    let apikey_in_url = req.headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("X-APIKEY") && !v.is_empty() && req.url.contains(v.as_str())
    });
    let query_contains_apikey_param = query_keys.iter().any(|k| {
        let lower = k.to_ascii_lowercase();
        lower.contains("apikey") || lower.contains("api_key")
    });
    RequestLog {
        method: req.method.clone(),
        path: req.path.clone(),
        query_keys,
        query_pairs,
        header_names,
        has_apikey_header,
        apikey_in_url,
        query_contains_apikey_param,
        timeout_ms: req.timeout_ms,
    }
}

fn query_get<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    pairs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

fn cap_chars(s: &str, max: usize) -> String {
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i >= max {
            out.push('…');
            break;
        }
        out.push(c);
    }
    out
}

fn safe_text(s: &str, secret: &str, max: usize) -> String {
    cap_chars(&redact_secret_text(s, secret), max)
}

/// Mask an address or other identifier for output (`0x12345678…cdef`).
pub fn mask_address(s: &str) -> String {
    let chars: Vec<char> = s.trim().chars().collect();
    if chars.len() <= 6 {
        return "***".to_string();
    }
    if chars.len() <= 12 {
        let head: String = chars[..2].iter().collect();
        let tail: String = chars[chars.len() - 2..].iter().collect();
        return format!("{}…{}", head, tail);
    }
    let head: String = chars[..8].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{}…{}", head, tail)
}

/// Extract only the host name from a base URL (never userinfo/path/query).
pub fn base_host(base_url: &str) -> String {
    let trimmed = base_url.trim();
    let rest = match trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
    {
        Some(r) => r,
        None => trimmed,
    };
    let authority = rest.split('/').next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        match host_port.find(']') {
            Some(idx) => &host_port[..=idx],
            None => host_port,
        }
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    };
    let cleaned: String = host
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

/// EVM address shape check used by the CLI (BSC-only `0x` + 40 hex chars).
pub fn is_evm_address(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 42 || bytes[0] != b'0' || (bytes[1] != b'x' && bytes[1] != b'X') {
        return false;
    }
    bytes[2..].iter().all(|b| b.is_ascii_hexdigit())
}

/// RFC-4122 UUID v4 shape (matches JS `crypto.randomUUID()` and the
/// production `SystemUuid` shape; shape check only, not randomness).
pub fn is_uuid_v4_shape(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (i, &b) in bytes.iter().enumerate() {
        match i {
            8 | 13 | 18 | 23 => {
                if b != b'-' {
                    return false;
                }
            }
            _ => {
                if !b.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    bytes[14] == b'4' && matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
}

fn js_kind(v: &JsVal) -> &'static str {
    match v {
        JsVal::Undefined => "missing",
        JsVal::Null => "null",
        JsVal::Bool(_) => "boolean",
        JsVal::Number(_) => "number",
        JsVal::String(_) => "string",
        JsVal::Array(_) => "array",
        JsVal::Object(_) => "object",
    }
}

fn json_from_finite(n: f64) -> Value {
    if !n.is_finite() {
        return Value::String("non-finite".to_string());
    }
    match serde_json::Number::from_f64(n) {
        Some(num) => Value::Number(num),
        None => Value::Null,
    }
}

fn jsval_to_safe_value(v: &JsVal, secret: &str) -> Value {
    match v {
        JsVal::Null | JsVal::Undefined => Value::Null,
        JsVal::Bool(b) => Value::Bool(*b),
        JsVal::Number(n) => json_from_finite(*n),
        JsVal::String(s) => Value::String(safe_text(s, secret, 120)),
        JsVal::Array(_) | JsVal::Object(_) => Value::String(format!("<{}>", js_kind(v))),
    }
}

fn get_path(root: &JsVal, path: &str) -> JsVal {
    let mut cur = root.clone();
    for part in path.split('.') {
        cur = prop(&cur, part);
        if matches!(cur, JsVal::Undefined) {
            break;
        }
    }
    cur
}

fn scalar_summary(v: &JsVal, secret: &str) -> Value {
    match v {
        JsVal::Null => Value::Null,
        JsVal::Bool(b) => Value::Bool(*b),
        JsVal::Number(n) => json_from_finite(*n),
        JsVal::String(s) => Value::String(safe_text(s, secret, 80)),
        JsVal::Undefined => Value::String("missing".to_string()),
        JsVal::Array(_) | JsVal::Object(_) => {
            Value::String(format!("<{}>", js_kind(v)))
        }
    }
}

fn scrub_json_value(v: &mut Value, secret: &str) {
    if secret.is_empty() {
        return;
    }
    match v {
        Value::String(s) => {
            *s = redact_secret_text(s, secret);
        }
        Value::Array(items) => {
            for it in items.iter_mut() {
                scrub_json_value(it, secret);
            }
        }
        Value::Object(map) => {
            for val in map.values_mut() {
                scrub_json_value(val, secret);
            }
        }
        _ => {}
    }
}

/// Summarize a GMGN HTTP response body without echoing it: JSON validity,
/// top-level keys, `code` status, `data` field shape (top-level + nested
/// keys) and a small set of public wallet-stat scalar fields. Unknown field
/// values are never emitted. All strings are redacted against `secret`.
pub fn summarize_response_body(body: &str, secret: &str) -> Value {
    let parsed = match parse_ordered(body) {
        Ok(v) => v,
        Err(_) => {
            return json!({
                "json_parse_ok": false,
                "body_len": body.len(),
                "note": "non-JSON or malformed JSON (body not echoed)",
            })
        }
    };
    let mut out = Map::new();
    out.insert("json_parse_ok".to_string(), Value::Bool(true));
    out.insert("body_len".to_string(), Value::Number((body.len() as u64).into()));
    match &parsed {
        JsVal::Null => {
            out.insert("json_is_null".to_string(), Value::Bool(true));
        }
        JsVal::Object(entries) => {
            let top_keys: Vec<Value> = entries
                .iter()
                .take(64)
                .map(|(k, _)| Value::String(safe_text(k, secret, 64)))
                .collect();
            out.insert("top_level_keys".to_string(), Value::Array(top_keys));

            let code = prop(&parsed, "code");
            let code_is_zero = matches!(&code, JsVal::Number(n) if *n == 0.0)
                || matches!(&code, JsVal::String(s) if s == "0");
            out.insert(
                "code_present".to_string(),
                Value::Bool(!matches!(code, JsVal::Undefined)),
            );
            out.insert("code_is_zero".to_string(), Value::Bool(code_is_zero));
            out.insert(
                "code_kind".to_string(),
                Value::String(js_kind(&code).to_string()),
            );
            match &code {
                JsVal::Number(n) => {
                    out.insert("code_value".to_string(), json_from_finite(*n));
                }
                JsVal::String(s) => {
                    out.insert(
                        "code_value".to_string(),
                        Value::String(safe_text(s, secret, 64)),
                    );
                }
                JsVal::Bool(b) => {
                    out.insert("code_value".to_string(), Value::Bool(*b));
                }
                JsVal::Null => {
                    out.insert("code_value".to_string(), Value::Null);
                }
                _ => {}
            }

            let data = prop(&parsed, "data");
            out.insert(
                "data_present".to_string(),
                Value::Bool(!matches!(data, JsVal::Undefined)),
            );
            out.insert(
                "data_type".to_string(),
                Value::String(js_kind(&data).to_string()),
            );

            if let JsVal::Object(data_entries) = &data {
                let data_top_keys: Vec<Value> = data_entries
                    .iter()
                    .take(64)
                    .map(|(k, _)| Value::String(safe_text(k, secret, 64)))
                    .collect();
                out.insert("data_top_keys".to_string(), Value::Array(data_top_keys));

                let mut nested = Map::new();
                for (k, v) in data_entries.iter() {
                    let safe_k = safe_text(k, secret, 64);
                    match v {
                        JsVal::Object(sub) => {
                            let keys: Vec<Value> = sub
                                .iter()
                                .take(64)
                                .map(|(sk, _)| Value::String(safe_text(sk, secret, 64)))
                                .collect();
                            nested.insert(safe_k, Value::Array(keys));
                        }
                        JsVal::Array(items) => {
                            nested.insert(
                                format!("{}[array]", safe_k),
                                Value::Number((items.len() as u64).into()),
                            );
                        }
                        _ => {}
                    }
                }
                out.insert(
                    "nested_object_keys".to_string(),
                    Value::Object(nested),
                );

                let mut summary = Map::new();
                const SCALAR_PATHS: [&str; 9] = [
                    "buy",
                    "sell",
                    "realized_profit",
                    "unrealized_profit",
                    "total_profit",
                    "last_timestamp",
                    "native_balance_bnb",
                    "pnl_stat.token_num",
                    "pnl_stat.winrate",
                ];
                for path in SCALAR_PATHS {
                    let v = get_path(&data, path);
                    if !matches!(v, JsVal::Undefined) {
                        summary.insert(path.to_string(), scalar_summary(&v, secret));
                    }
                }
                let created = get_path(&data, "common.created_at");
                if !matches!(created, JsVal::Undefined) {
                    summary.insert(
                        "common.created_at".to_string(),
                        scalar_summary(&created, secret),
                    );
                }
                let fund = get_path(&data, "common.fund_from_address");
                if !matches!(fund, JsVal::Undefined) {
                    let value = match &fund {
                        JsVal::String(s) => Value::String(mask_address(s)),
                        JsVal::Null => Value::Null,
                        other => Value::String(format!("<{}>", js_kind(other))),
                    };
                    summary.insert("common.fund_from_address_masked".to_string(), value);
                }
                let tags = get_path(&data, "common.tags");
                if !matches!(tags, JsVal::Undefined) {
                    match &tags {
                        JsVal::Array(items) => {
                            let vals: Vec<Value> = items
                                .iter()
                                .take(20)
                                .filter_map(|it| match it {
                                    JsVal::String(s) => {
                                        Some(Value::String(safe_text(s, secret, 40)))
                                    }
                                    JsVal::Number(n) => Some(json_from_finite(*n)),
                                    JsVal::Bool(b) => Some(Value::Bool(*b)),
                                    JsVal::Null => Some(Value::Null),
                                    _ => None,
                                })
                                .collect();
                            summary.insert(
                                "common.tags_count".to_string(),
                                Value::Number((items.len() as u64).into()),
                            );
                            summary.insert("common.tags".to_string(), Value::Array(vals));
                        }
                        JsVal::Null => {
                            summary.insert("common.tags".to_string(), Value::Null);
                        }
                        _ => {}
                    }
                }
                out.insert("data_summary".to_string(), Value::Object(summary));
            }
        }
        other => {
            out.insert(
                "top_level_type".to_string(),
                Value::String(js_kind(other).to_string()),
            );
        }
    }
    Value::Object(out)
}

fn summarize_error(err: &GmgnError, secret: &str, last_status: Option<u16>) -> Value {
    let message = safe_text(&err.message(), secret, 600);
    let name = err.name();
    let (category, api_code, api_error, api_message, status): (
        &str,
        Value,
        Value,
        Value,
        Option<u16>,
    ) = match err {
        GmgnError::Api(e) => {
            let api_status = match e.status {
                Some(s) if s.is_finite() && s >= 0.0 && s <= 65535.0 => Some(s as u16),
                _ => None,
            };
            let status = api_status.or(last_status);
            let category = if matches!(e.status, Some(401.0) | Some(403.0)) {
                "auth_error"
            } else if matches!(e.status, Some(429.0)) || e.is_rate_limit() {
                "rate_limited"
            } else if e.message.contains("(non-JSON response)") {
                "non_json_response"
            } else {
                "api_error"
            };
            (
                category,
                jsval_to_safe_value(&e.api_code, secret),
                jsval_to_safe_value(&e.api_error, secret),
                jsval_to_safe_value(&e.api_message, secret),
                status,
            )
        }
        GmgnError::Transport(_) => (
            "transport_error",
            Value::Null,
            Value::Null,
            Value::Null,
            last_status,
        ),
        GmgnError::TypeError(_) => (
            "parse_error",
            Value::Null,
            Value::Null,
            Value::Null,
            last_status,
        ),
    };
    json!({
        "name": name,
        "category": category,
        "http_status": status.map(|s| json!(s)).unwrap_or(Value::Null),
        "api_code": api_code,
        "api_error": api_error,
        "api_message": api_message,
        "message": message,
    })
}

fn request_report(
    req: &RequestLog,
    chain: &str,
    wallet: &str,
    period: &str,
    secret: &str,
) -> Value {
    let timestamp_raw = query_get(&req.query_pairs, "timestamp");
    let timestamp_sec = timestamp_raw
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| n.is_finite());
    let timestamp_val = match timestamp_sec {
        Some(n) if n.fract() == 0.0 && n >= 0.0 && n <= 9_007_199_254_740_991.0 => {
            json!(n as u64)
        }
        Some(n) => json_from_finite(n),
        None => Value::Null,
    };
    let timestamp_is_integer_seconds = match timestamp_raw {
        Some(s) => !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()),
        None => false,
    };
    let client_id = query_get(&req.query_pairs, "client_id").unwrap_or("");
    let query_keys: Vec<Value> = req
        .query_keys
        .iter()
        .take(32)
        .map(|k| Value::String(safe_text(k, secret, 64)))
        .collect();
    let query_key_order_matches = req.query_keys.len() == EXPECTED_QUERY_KEYS.len()
        && req
            .query_keys
            .iter()
            .zip(EXPECTED_QUERY_KEYS.iter())
            .all(|(a, b)| a == b);
    let header_names: Vec<Value> = req
        .header_names
        .iter()
        .take(32)
        .map(|h| Value::String(safe_text(h, secret, 64)))
        .collect();
    json!({
        "method": safe_text(&req.method, secret, 16),
        "path": safe_text(&req.path, secret, 128),
        "query_keys": query_keys,
        "query_key_order_matches": query_key_order_matches,
        "has_apikey_header": req.has_apikey_header,
        "header_names": header_names,
        "apikey_in_url": req.apikey_in_url,
        "query_contains_apikey_param": req.query_contains_apikey_param,
        "chain_matches": query_get(&req.query_pairs, "chain") == Some(chain),
        "wallet_matches": query_get(&req.query_pairs, "wallet_address") == Some(wallet),
        "period_matches": query_get(&req.query_pairs, "period") == Some(period),
        "timestamp_sec": timestamp_val,
        "timestamp_is_integer_seconds": timestamp_is_integer_seconds,
        "client_id_uuid_v4_shape": is_uuid_v4_shape(client_id),
        "timeout_ms": req.timeout_ms,
    })
}

/// Run one read-only `getWalletStats` request through the production
/// [`GmgnClient`] and return a sanitized report as JSON.
///
/// `calls` must be the same log shared with the `RecordingGmgnTransport`
/// wrapping `client`'s transport; only calls appended during this invocation
/// are reported.
pub fn run_wallet_stats_smoke(
    client: &mut GmgnClient,
    calls: &Rc<RefCell<Vec<TransportCall>>>,
    chain: &str,
    wallet: &str,
    period: &str,
) -> Value {
    let secret = client.api_key.clone();
    let host = base_host(&client.base_url);
    let timeout_ms = client.timeout_ms;
    let start_idx = calls.borrow().len();
    let started = Instant::now();
    let result = client.get_wallet_stats(chain, wallet, period);
    let total_elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    let snapshot: Vec<TransportCall> = calls
        .borrow()
        .iter()
        .skip(start_idx)
        .cloned()
        .collect();
    let last = snapshot.last();
    let request = match last {
        Some(call) => request_report(&call.request, chain, wallet, period, &secret),
        None => Value::Null,
    };
    let statuses: Vec<Value> = snapshot
        .iter()
        .map(|c| match c.status {
            Some(s) => json!(s),
            None => Value::Null,
        })
        .collect();
    let last_status = last.and_then(|c| c.status);
    let http = json!({
        "attempts": snapshot.len(),
        "status": last_status.map(|s| json!(s)).unwrap_or(Value::Null),
        "statuses": statuses,
        "elapsed_ms": total_elapsed_ms,
    });
    let response = match last.and_then(|c| c.body.as_deref()) {
        Some(body) => summarize_response_body(body, &secret),
        None => Value::Null,
    };
    let ok = result.is_ok();
    let error = match &result {
        Ok(_) => Value::Null,
        Err(e) => summarize_error(e, &secret, last_status),
    };
    let mut report = json!({
        "tool": "gmgn_readonly_smoke",
        "schema": REPORT_SCHEMA,
        "ok": ok,
        "scope": "read-only GET /v1/user/wallet_stats; no DB, no orders, no files",
        "endpoint": format!("GET {}", WALLET_STATS_PATH),
        "base_host": host,
        "chain": chain,
        "period": period,
        "wallet_masked": mask_address(wallet),
        "timeout_ms": timeout_ms,
        "request": request,
        "http": http,
        "response": response,
        "error": error,
    });
    scrub_json_value(&mut report, &secret);
    report
}

/// Parsed CLI arguments for the read-only smoke example.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmokeCliArgs {
    pub wallet: String,
    pub chain: String,
    pub period: String,
    pub timeout_ms: u64,
    pub json: bool,
    pub help: bool,
}

pub fn usage() -> String {
    [
        "用法: gmgn_readonly_smoke --wallet <0x...> [选项]",
        "",
        "只读 GMGN wallet_stats 烟测（GET /v1/user/wallet_stats；不写 DB、不落文件、不发交易）。",
        "API key 读取进程环境 GMGN_API_KEY 或 config/.env（进程 env 优先）；base URL 默认",
        "https://openapi.gmgn.ai，可用环境变量 GMGN_API_BASE_URL 覆盖。",
        "",
        "选项:",
        "  --wallet <0x...>      钱包地址（必填；输出仅显示脱敏；EVM 0x+40 hex）",
        "  --chain <name>        链（缺省 bsc；M3 仅支持 bsc）",
        "  --period <7d|30d>     统计周期（缺省 30d，与两个生产 GMGN 工具一致；JS 方法缺省 7d）",
        "  --timeout-ms <N>      请求超时毫秒（缺省 15000；build 工具使用 8000；范围 1..=120000）",
        "  --json                仅输出 JSON 摘要（stdout）",
        "  --help                显示本帮助",
        "",
        "退出码: 0=GMGN 响应 code=0；1=请求/响应失败或缺 key；2=参数错误。",
        "日志/输出仅含 base host、脱敏钱包与响应字段形状，不含 API key 或完整 URL。",
    ]
    .join("\n")
}

fn next_value(args: &[String], i: &mut usize, flag: &str) -> Result<String, String> {
    *i += 1;
    match args.get(*i) {
        Some(v) => Ok(v.clone()),
        None => Err(format!("{} 缺少参数值", flag)),
    }
}

pub fn parse_smoke_args(args: &[String]) -> Result<SmokeCliArgs, String> {
    let mut wallet: Option<String> = None;
    let mut chain = DEFAULT_CHAIN.to_string();
    let mut period = DEFAULT_PERIOD.to_string();
    let mut timeout_ms = DEFAULT_TIMEOUT_MS;
    let mut json_out = false;
    let mut help = false;
    let mut i = 0usize;
    while i < args.len() {
        match args[i].as_str() {
            "--help" | "-h" => {
                help = true;
                break;
            }
            "--json" => {
                json_out = true;
            }
            "--wallet" => {
                let v = next_value(args, &mut i, "--wallet")?;
                wallet = Some(v);
            }
            "--chain" => {
                let v = next_value(args, &mut i, "--chain")?;
                if v != DEFAULT_CHAIN {
                    return Err("仅支持 --chain bsc（M3 BSC-only）".to_string());
                }
                chain = v;
            }
            "--period" => {
                let v = next_value(args, &mut i, "--period")?;
                if !ALLOWED_PERIODS.contains(&v.as_str()) {
                    return Err(format!(
                        "--period 非法: {}（仅支持 7d / 30d）",
                        safe_text(&v, "", 32)
                    ));
                }
                period = v;
            }
            "--timeout-ms" => {
                let v = next_value(args, &mut i, "--timeout-ms")?;
                let n = v.parse::<u64>().map_err(|_| {
                    format!(
                        "--timeout-ms 需要非负整数，收到: {}",
                        safe_text(&v, "", 32)
                    )
                })?;
                if n == 0 || n > MAX_TIMEOUT_MS {
                    return Err(format!("--timeout-ms 须在 1..={}", MAX_TIMEOUT_MS));
                }
                timeout_ms = n;
            }
            other => {
                return Err(format!(
                    "未知参数: {}（--help 查看用法）",
                    safe_text(other, "", 80)
                ));
            }
        }
        i += 1;
    }
    if help {
        return Ok(SmokeCliArgs {
            wallet: String::new(),
            chain,
            period,
            timeout_ms,
            json: json_out,
            help: true,
        });
    }
    let wallet = match wallet {
        Some(w) => w,
        None => return Err("缺少 --wallet <0x...>".to_string()),
    };
    if !is_evm_address(&wallet) {
        return Err("--wallet 须为 0x 开头的 40 位十六进制地址".to_string());
    }
    Ok(SmokeCliArgs {
        wallet,
        chain,
        period,
        timeout_ms,
        json: json_out,
        help: false,
    })
}

/// Outcome of the CLI wrapper (stdout/stderr already scrubbed).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmokeCliOutcome {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub fn format_human(report: &Value) -> String {
    let field_str = |key: &str| -> String {
        match report.get(key) {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => "null".to_string(),
        }
    };
    let compact = |key: &str| -> String {
        match report.get(key) {
            Some(v) => v.to_string(),
            None => "null".to_string(),
        }
    };
    let ok = report
        .get("ok")
        .and_then(Value::as_bool)
        .map(|b| b.to_string())
        .unwrap_or_else(|| "false".to_string());
    format!(
        "tool: {}\nok: {}\nendpoint: {}\nbase_host: {}\nwallet_masked: {}\nchain: {} period: {} timeout_ms: {}\nrequest: {}\nhttp: {}\nresponse: {}\nerror: {}\n",
        field_str("tool"),
        ok,
        field_str("endpoint"),
        field_str("base_host"),
        field_str("wallet_masked"),
        field_str("chain"),
        field_str("period"),
        field_str("timeout_ms"),
        compact("request"),
        compact("http"),
        compact("response"),
        compact("error"),
    )
}

/// CLI wrapper: parse args, fail-loud on missing key with zero HTTP, build the
/// production `CurlGmgnTransport` (via `make_transport`), run one read-only
/// request and return sanitized stdout/stderr + exit code.
///
/// `make_transport` is only invoked after args/help/key validation, so help /
/// missing-key / bad-argument paths spawn nothing.
pub fn run_smoke_cli_with<T, F>(
    args: &[String],
    api_key: Option<String>,
    base_url: String,
    make_transport: F,
) -> SmokeCliOutcome
where
    T: GmgnHttpTransport + 'static,
    F: FnOnce() -> T,
{
    let parsed = match parse_smoke_args(args) {
        Ok(a) => a,
        Err(msg) => {
            return SmokeCliOutcome {
                exit_code: 2,
                stdout: String::new(),
                stderr: format!("Error: {}\n", msg),
            }
        }
    };
    if parsed.help {
        return SmokeCliOutcome {
            exit_code: 0,
            stdout: format!("{}\n", usage()),
            stderr: String::new(),
        };
    }
    let key = match api_key {
        Some(k) if !k.is_empty() => k,
        _ => {
            return SmokeCliOutcome {
                exit_code: 1,
                stdout: String::new(),
                stderr: format!("Error: {}\n", MISSING_API_KEY_MESSAGE),
            }
        }
    };
    let calls: Rc<RefCell<Vec<TransportCall>>> = Rc::new(RefCell::new(Vec::new()));
    let transport = RecordingGmgnTransport::wrap(make_transport(), calls.clone());
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let mut client = GmgnClient::new(
        base_url,
        key.clone(),
        parsed.timeout_ms,
        Box::new(transport),
        clock,
        Box::new(RealSleeper),
        Box::new(SystemUuid::new()),
    );
    let report = run_wallet_stats_smoke(
        &mut client,
        &calls,
        &parsed.chain,
        &parsed.wallet,
        &parsed.period,
    );
    let ok = report
        .get("ok")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let raw = if parsed.json {
        serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string())
    } else {
        format_human(&report)
    };
    let stdout = format!("{}\n", redact_secret_text(&raw, &key));
    SmokeCliOutcome {
        exit_code: if ok { 0 } else { 1 },
        stdout,
        stderr: String::new(),
    }
}
