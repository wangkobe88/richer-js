//! AVE API client (`src/core/ave-api/*` port) — W8 slice.
//!
//! Pure request construction / error mapping / response mapping with an
//! injectable [`AveHttp`] surface (zero network in tests). Contract:
//! `docs/rust-migration/specs/richer-web/ave-api-client.md` (rv1).

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::Value;

use crate::jsjson;
use richer_strategy::strategy::value::JsVal;

pub mod base;
pub mod kline;
pub mod token;
pub mod tx;
pub mod wallet;

pub use base::{
    combine_urls, parse_axios_body, serialize_params, AveError, AveHttp, AveHttpOutcome,
    AveHttpRequest, CurlAveHttp, FakeAveHttp, UnavailableAveHttp, DEFAULT_BASE_URL,
    DEFAULT_TIMEOUT_MS,
};

use base::{
    is_absolute_url, js_truthy_opt, jsval_json, or_value, prop_of, query_pairs_from,
};

#[derive(Clone)]
pub struct AveClient {
    http: Arc<dyn AveHttp>,
    base_url: String,
    timeout_ms: u64,
    api_key: Option<String>,
}

impl AveClient {
    pub fn new(
        http: Arc<dyn AveHttp>,
        base_url: impl Into<String>,
        timeout_ms: u64,
        api_key: Option<String>,
    ) -> Self {
        Self {
            http,
            base_url: base_url.into(),
            timeout_ms,
            api_key: api_key.filter(|k| !k.is_empty()),
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn timeout_ms(&self) -> u64 {
        self.timeout_ms
    }

    /// Public wrapper over `_makeRequest` used by base contract fixtures.
    pub fn raw_request(
        &self,
        method: &str,
        path: &str,
        params: &[(String, JsVal)],
        body: Option<Value>,
    ) -> Result<Value, AveError> {
        self.execute(method, path, params, body)
    }

    /// Build, send and unwrap one AVE request (`BaseAveAPI._makeRequest`).
    pub(crate) fn execute(
        &self,
        method: &str,
        path: &str,
        params: &[(String, JsVal)],
        body: Option<Value>,
    ) -> Result<Value, AveError> {
        let serialized = serialize_params(params);
        let combined = if is_absolute_url(path) {
            path.to_string()
        } else {
            combine_urls(&self.base_url, path)
        };
        // axios `buildURL`: only a non-empty serialized query touches the URL;
        // it strips `#fragment` first and uses `&` when the endpoint already
        // carries `?query` (empty params leave `#fragment` untouched).
        let url = if serialized.is_empty() {
            combined
        } else {
            let base_part = match combined.find('#') {
                Some(idx) => combined[..idx].to_string(),
                None => combined,
            };
            let sep = if base_part.contains('?') { '&' } else { '?' };
            format!("{base_part}{sep}{serialized}")
        };
        let query_string = match url.find('?') {
            Some(idx) => url[idx + 1..].to_string(),
            None => String::new(),
        };
        let mut headers: BTreeMap<String, String> = BTreeMap::new();
        if let Some(key) = &self.api_key {
            headers.insert("x-api-key".to_string(), key.clone());
            headers.insert("accept".to_string(), "*/*".to_string());
        }
        let body_text = body.map(|value| {
            if !headers.contains_key("content-type") {
                let content_type = match &value {
                    // axios defaults post Content-Type is form-urlencoded; only
                    // object-like payloads are re-tagged application/json by
                    // transformRequest. String/null payloads keep the default.
                    Value::Null | Value::String(_) => "application/x-www-form-urlencoded",
                    _ => "application/json",
                };
                headers.insert("content-type".to_string(), content_type.to_string());
            }
            match &value {
                Value::String(s) => s.clone(),
                Value::Null => "null".to_string(),
                _ => jsjson::stringify(&value),
            }
        });
        let normalized_method = if method.is_empty() {
            "GET".to_string()
        } else {
            method.to_ascii_uppercase()
        };
        let req = AveHttpRequest {
            method: normalized_method,
            base_url: self.base_url.clone(),
            path: path.to_string(),
            url,
            query_string: query_string.clone(),
            query_pairs: query_pairs_from(&query_string),
            headers_subset: headers,
            body_text,
            timeout_ms: self.timeout_ms,
        };
        let outcome = self.http.send(&req);
        match outcome {
            AveHttpOutcome::Response { status, body_text } => {
                let data = parse_axios_body(&body_text);
                if (200..300).contains(&status) {
                    let err_field = prop_of(&data, "error").ok().flatten();
                    if js_truthy_opt(err_field.as_ref()) {
                        let msg = crate::js::to_string_js(err_field.as_ref().unwrap_or(&Value::Null));
                        return Err(AveError::api(format!("AVE API 错误: {msg}"), Some(400)));
                    }
                    Ok(data)
                } else {
                    let msg_field = prop_of(&data, "message").ok().flatten();
                    let message = if js_truthy_opt(msg_field.as_ref()) {
                        crate::js::to_string_js(msg_field.as_ref().unwrap_or(&Value::Null))
                    } else {
                        format!("Request failed with status code {status}")
                    };
                    Err(AveError::api(
                        format!("API请求失败: {status} - {message}"),
                        Some(status as i64),
                    ))
                }
            }
            AveHttpOutcome::Transport { code, message } => {
                let text = match code.filter(|c| !c.is_empty()) {
                    Some(code) => format!("网络请求失败: {code} - {message}"),
                    None => format!("网络请求失败，请检查网络连接: {message}"),
                };
                Err(AveError::api(text, None))
            }
            AveHttpOutcome::Config { message } => {
                Err(AveError::api(format!("请求配置错误: {message}"), None))
            }
        }
    }
}

/// JS default parameter semantics: `undefined` (or omitted) → default.
pub(crate) fn arg_or_default(arg: Option<&JsVal>, default: JsVal) -> JsVal {
    match arg {
        None | Some(JsVal::Undefined) => default,
        Some(v) => v.clone(),
    }
}

/// `payload.data || fallback` after ensuring `payload` itself is accessible.
pub(crate) fn data_or(payload: &Value, fallback: Value) -> Result<Value, AveError> {
    let raw = prop_of(payload, "data")?;
    Ok(or_value(raw.as_ref(), fallback))
}

/// Build an object whose key enumeration follows JS own-property order
/// (array-index keys ascending first, then insertion order). Needed when
/// values are serialized with `JSON.stringify` (body_sha256 parity).
pub fn js_object_ordered(entries: Vec<(String, Value)>) -> Value {
    fn array_index(key: &str) -> Option<u32> {
        if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
            return None;
        }
        let n: u32 = key.parse().ok()?;
        if n == u32::MAX {
            return None;
        }
        Some(n)
    }
    let mut indexed: Vec<(u32, String, Value)> = Vec::new();
    let mut named: Vec<(String, Value)> = Vec::new();
    for (k, v) in entries {
        match array_index(&k) {
            Some(n) => indexed.push((n, k, v)),
            None => named.push((k, v)),
        }
    }
    indexed.sort_by_key(|(n, _, _)| *n);
    let mut map = serde_json::Map::new();
    for (_, k, v) in indexed {
        map.insert(k, v);
    }
    for (k, v) in named {
        map.insert(k, v);
    }
    Value::Object(map)
}

/// Helper for tests/fixtures: build a `JsVal` from JSON. Regular JSON
/// (`from_json_value`) keeps user object shapes verbatim (no marker decode).
pub fn jv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

/// JSON value of a JsVal argument used in request bodies.
pub(crate) fn body_jv(v: &JsVal) -> Value {
    jsval_json(v)
}
