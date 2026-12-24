//! Optional `API_TOKEN` cookie/query authentication (`web-server.js:111-146`).
//! No WeChat/OAuth/session layer (OQ-19).

use std::collections::BTreeMap;

use serde_json::{Map as JsonMap, Value};

use crate::http::{encode_uri_component, parse_cookies, parse_query, query_get, Request, Response};
use crate::time_fmt::{clock_now_ms, http_date_from_ms, TimeError, WebClock};

pub const AUTH_DENIED_MESSAGE: &str = "未授权访问，请在 URL 中添加 ?token=xxx";
pub const COOKIE_MAX_AGE_MS: i64 = 7 * 24 * 3600 * 1000;

#[derive(Debug, Clone)]
pub enum AuthDecision {
    Allow { set_cookie: Option<String> },
    Deny(Response),
}

/// Evaluate an authenticated request (only called when `API_TOKEN` is truthy).
pub fn check(req: &Request, api_token: &str, clock: &dyn WebClock) -> Result<AuthDecision, TimeError> {
    // 1. Static resources bypass auth (raw `req.path.startsWith('/static')`,
    //    case-sensitive prefix without segment boundary — JS quirk).
    if req.path().starts_with("/static") {
        return Ok(AuthDecision::Allow { set_cookie: None });
    }

    // 2. `?token=<apiToken>` (truthy and strict string equality; duplicated
    //    query keys parse as an array and never match).
    let query_pairs = parse_query(req.query_string());
    if let Some(qv) = query_get(&query_pairs, "token") {
        if let Some(single) = qv.as_single() {
            if !single.is_empty() && single == api_token {
                let now_ms = clock_now_ms(clock)?;
                let cookie = build_cookie(api_token, now_ms)?;
                return Ok(AuthDecision::Allow {
                    set_cookie: Some(cookie),
                });
            }
        }
    }

    // 3. Cookie `api_token === apiToken`.
    let cookies = match req.header("cookie") {
        Some(value) => parse_cookies(value),
        None => BTreeMap::new(),
    };
    if let Some(cookie_token) = cookies.get("api_token") {
        if cookie_token == api_token {
            return Ok(AuthDecision::Allow { set_cookie: None });
        }
    }

    // 4. Deny: JSON for `/api/*`, HTML text for everything else (including `/api`).
    if req.path().starts_with("/api/") {
        let mut obj = JsonMap::new();
        obj.insert(
            "error".to_string(),
            Value::String(AUTH_DENIED_MESSAGE.to_string()),
        );
        let resp = Response::json_value(401, &Value::Object(obj));
        Ok(AuthDecision::Deny(resp))
    } else {
        let resp = Response::text(
            401,
            "text/html; charset=utf-8",
            AUTH_DENIED_MESSAGE.as_bytes().to_vec(),
        );
        Ok(AuthDecision::Deny(resp))
    }
}

/// Express `res.cookie('api_token', value, { httpOnly: true, maxAge:
/// 7*24*3600*1000, sameSite: 'strict' })` serialization (default `Path=/`).
pub fn build_cookie(value: &str, now_ms: f64) -> Result<String, TimeError> {
    let expires_ms = now_ms + COOKIE_MAX_AGE_MS as f64;
    let expires = http_date_from_ms(expires_ms)?;
    Ok(format!(
        "api_token={}; Max-Age=604800; Path=/; Expires={}; HttpOnly; SameSite=Strict",
        encode_uri_component(value),
        expires
    ))
}
