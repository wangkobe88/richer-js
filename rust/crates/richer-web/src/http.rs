//! Minimal HTTP data model shared by the pure app pipeline and the std TCP
//! adapter. No networking lives here.

use std::collections::BTreeMap;

use serde_json::Value;
use richer_strategy::strategy::value::JsVal;

#[derive(Debug, Clone, Default)]
pub struct Request {
    /// HTTP method as received (uppercased by the adapter).
    pub method: String,
    /// Raw request target (path + optional `?query`), not percent-decoded.
    pub target: String,
    /// Request headers, lowercase names; duplicate values joined with ", ".
    pub headers: BTreeMap<String, String>,
    /// Request body bytes (empty when absent or when discarded due to limit).
    pub body: Vec<u8>,
    /// Declared `Content-Length` (or simulated body length in fixture runner).
    pub declared_len: Option<usize>,
    /// Set by the adapter when received bytes exceeded the configured limit
    /// and were discarded while draining.
    pub body_overflow: bool,
    /// Set by the adapter when EOF happened before `Content-Length` bytes.
    pub body_size_mismatch: bool,
    /// Populated by the body-parser middleware (JSON or urlencoded object).
    /// Uses the JS value model (`JsVal`) directly so `1e400` → `Infinity` is
    /// carried without any sentinel object that user JSON could collide with.
    pub parsed_body: Option<JsVal>,
}

impl Request {
    pub fn new(method: impl Into<String>, target: impl Into<String>) -> Self {
        Self {
            method: method.into(),
            target: target.into(),
            ..Self::default()
        }
    }

    pub fn path(&self) -> &str {
        match self.target.find('?') {
            Some(idx) => &self.target[..idx],
            None => &self.target,
        }
    }

    pub fn query_string(&self) -> &str {
        match self.target.find('?') {
            Some(idx) => &self.target[idx + 1..],
            None => "",
        }
    }

    pub fn method_is(&self, method: &str) -> bool {
        self.method.eq_ignore_ascii_case(method)
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .get(&name.to_ascii_lowercase())
            .map(String::as_str)
    }

    pub fn set_header(&mut self, name: &str, value: impl Into<String>) {
        self.headers
            .insert(name.to_ascii_lowercase(), value.into());
    }

    /// Append a request header value joined with Node's duplicate semantics.
    pub fn append_header(&mut self, name: &str, value: &str) {
        let key = name.to_ascii_lowercase();
        let sep = if key == "cookie" { "; " } else { ", " };
        match self.headers.get_mut(&key) {
            Some(existing) => {
                existing.push_str(sep);
                existing.push_str(value);
            }
            None => {
                self.headers.insert(key, value.to_string());
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueryValue {
    Single(String),
    Multi(Vec<String>),
}

impl QueryValue {
    pub fn as_single(&self) -> Option<&str> {
        match self {
            QueryValue::Single(v) => Some(v.as_str()),
            QueryValue::Multi(_) => None,
        }
    }
}

/// Express 5 default query parser is `simple` (Node `querystring.parse`):
/// repeated keys become arrays; `+` decodes to space; malformed percent stays
/// literal; keys keep first-seen order.
pub fn parse_query(raw: &str) -> Vec<(String, QueryValue)> {
    const MAX_KEYS: usize = 1000;
    let mut out: Vec<(String, QueryValue)> = Vec::new();
    if raw.is_empty() {
        return out;
    }
    for pair in raw.split('&') {
        if out.len() >= MAX_KEYS {
            break;
        }
        if pair.is_empty() {
            continue;
        }
        let (k_raw, v_raw) = match pair.find('=') {
            Some(idx) => (&pair[..idx], &pair[idx + 1..]),
            None => (pair, ""),
        };
        let key = percent_decode(k_raw, true);
        let val = percent_decode(v_raw, true);
        if let Some(entry) = out.iter_mut().find(|(k, _)| *k == key) {
            match &mut entry.1 {
                QueryValue::Single(first) => {
                    let prev = first.clone();
                    entry.1 = QueryValue::Multi(vec![prev, val]);
                }
                QueryValue::Multi(list) => list.push(val),
            }
        } else {
            out.push((key, QueryValue::Single(val)));
        }
    }
    out
}

pub fn query_get<'a>(
    pairs: &'a [(String, QueryValue)],
    key: &str,
) -> Option<&'a QueryValue> {
    pairs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
}

/// Tolerant percent-decoding matching Node `querystring.unescape` fallback:
/// valid `%XX` sequences decode, malformed ones stay literal; UTF-8 lossy.
pub fn percent_decode(input: &str, plus_as_space: bool) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        if b == b'+' && plus_as_space {
            out.push(b' ');
        } else {
            out.push(b);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Express/path-to-regexp `decode_param` semantics: strict
/// `decodeURIComponent` on a captured path segment. Malformed `%XX` escapes or
/// invalid UTF-8 (overlong/surrogates) throw
/// `Failed to decode param '<raw>'` (route error middleware -> 500).
pub fn decode_path_param(raw: &str) -> Result<String, String> {
    if !raw.contains('%') {
        return Ok(raw.to_string());
    }
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(format!("Failed to decode param '{raw}'"));
            }
            let hi = hex_val(bytes[i + 1]);
            let lo = hex_val(bytes[i + 2]);
            match (hi, lo) {
                (Some(h), Some(l)) => {
                    out.push((h << 4) | l);
                    i += 3;
                }
                _ => return Err(format!("Failed to decode param '{raw}'")),
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    match String::from_utf8(out) {
        Ok(decoded) => Ok(decoded),
        Err(_) => Err(format!("Failed to decode param '{raw}'")),
    }
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// JS `encodeURIComponent` (used by `res.cookie` value encoding).
pub fn encode_uri_component(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::new();
    for &b in input.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}


/// `decodeURIComponent` semantics used by cookie-parser: malformed escapes or
/// invalid UTF-8 leave the raw value unchanged (try/catch fallback).
fn decode_uri_component_strict(input: &str) -> String {
    if !input.contains('%') {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return input.to_string();
            }
            let hi = match hex_val(bytes[i + 1]) {
                Some(v) => v,
                None => return input.to_string(),
            };
            let lo = match hex_val(bytes[i + 2]) {
                Some(v) => v,
                None => return input.to_string(),
            };
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    match String::from_utf8(out) {
        Ok(s) => s,
        Err(_) => input.to_string(),
    }
}

/// `cookie.parse` semantics without a signing secret: first duplicate wins,
/// surrounding double quotes stripped, tolerant percent decode.
pub fn parse_cookies(header: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for part in header.split(';') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (k, v) = match trimmed.find('=') {
            Some(idx) => (trimmed[..idx].trim(), trimmed[idx + 1..].trim()),
            None => (trimmed, ""),
        };
        if k.is_empty() || out.contains_key(k) {
            continue;
        }
        let unquoted = if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
            &v[1..v.len() - 1]
        } else {
            v
        };
        let decoded = decode_uri_component_strict(unquoted);
        out.insert(k.to_string(), decoded);
    }
    out
}

#[derive(Debug, Clone)]
pub struct Response {
    pub status: u16,
    /// Response headers in insertion order (may include repeated Set-Cookie).
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn new(status: u16, body: impl Into<Vec<u8>>) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: body.into(),
        }
    }

    pub fn json_value(status: u16, value: &Value) -> Self {
        let body = match serde_json::to_string(value) {
            Ok(text) => text.into_bytes(),
            Err(_) => b"{}".to_vec(),
        };
        let mut resp = Self::new(status, body);
        resp.set_header("Content-Type", "application/json; charset=utf-8");
        resp
    }

    /// Emit a pre-serialized JSON document byte-for-byte.
    pub fn json_raw(status: u16, raw: &str) -> Self {
        let mut resp = Self::new(status, raw.as_bytes().to_vec());
        resp.set_header("Content-Type", "application/json; charset=utf-8");
        resp
    }

    pub fn text(status: u16, content_type: &str, body: impl Into<Vec<u8>>) -> Self {
        let mut resp = Self::new(status, body);
        resp.set_header("Content-Type", content_type);
        resp
    }

    pub fn set_header(&mut self, name: &str, value: &str) {
        for entry in &mut self.headers {
            if entry.0.eq_ignore_ascii_case(name) {
                entry.1 = value.to_string();
                return;
            }
        }
        self.headers.push((name.to_string(), value.to_string()));
    }

    pub fn add_header(&mut self, name: &str, value: &str) {
        self.headers.push((name.to_string(), value.to_string()));
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn header_values(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
            .collect()
    }

    /// Append a token to the `Vary` header (`vary` package semantics: dedup
    /// case-insensitively, comma+space join, insertion order preserved).
    pub fn append_vary(&mut self, token: &str) {
        let existing = match self.header("Vary") {
            Some(v) => v.to_string(),
            None => String::new(),
        };
        let combined = merge_vary_values(&existing, token);
        self.set_header("Vary", &combined);
    }

    /// Prepend tokens from an outer middleware (CORS) ahead of existing tokens
    /// so the JS order `Origin, Accept` is preserved.
    pub fn prepend_vary(&mut self, value: &str) {
        let existing = match self.header("Vary") {
            Some(v) => v.to_string(),
            None => String::new(),
        };
        let combined = merge_vary_values(value, &existing);
        self.set_header("Vary", &combined);
    }
}

fn merge_vary_values(first: &str, second: &str) -> String {
    let mut tokens: Vec<String> = Vec::new();
    for part in first.split(',').chain(second.split(',')) {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        if !tokens.iter().any(|t| t.eq_ignore_ascii_case(token)) {
            tokens.push(token.to_string());
        }
    }
    tokens.join(", ")
}

pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        206 => "Partial Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        416 => "Range Not Satisfiable",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        _ => "OK",
    }
}
