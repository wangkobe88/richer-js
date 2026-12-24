//! `cors@2.8.6` behavior for `cors({ origin: [...], credentials: true })`.
//!
//! Observed baseline behavior (fixture `w1/cors.json`, Node probe):
//! - every actual response carries `Vary: Origin` and
//!   `Access-Control-Allow-Credentials: true` (credentials option is emitted
//!   unconditionally by cors 2.8.6, including when the request has no Origin or
//!   a non-allowed Origin);
//! - `Access-Control-Allow-Origin` is echoed only when the request Origin
//!   matches an entry of ALLOWED_ORIGINS;
//! - OPTIONS preflight always short-circuits with 204, Content-Length 0,
//!   `Vary: Origin, Access-Control-Request-Headers`, ACAC true and
//!   `Access-Control-Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE`; ACAO/ACAH
//!   appear only when allowed/requested.

use crate::http::{Request, Response};

pub const ALLOWED_METHODS: &str = "GET,HEAD,PUT,PATCH,POST,DELETE";

pub fn origin_allowed(origin: Option<&str>, allowed: &[String]) -> bool {
    match origin {
        Some(o) => allowed.iter().any(|entry| entry == o),
        None => false,
    }
}

/// Apply headers for non-OPTIONS responses (called on every final response).
pub fn apply_actual(req: &Request, allowed: &[String], resp: &mut Response) {
    resp.prepend_vary("Origin");
    resp.set_header("Access-Control-Allow-Credentials", "true");
    if let Some(origin) = req.header("origin") {
        if !origin.is_empty() && origin_allowed(Some(origin), allowed) {
            resp.set_header("Access-Control-Allow-Origin", origin);
        }
    }
}

/// Build the preflight 204 response (short-circuits before body parsing/auth).
pub fn preflight(req: &Request, allowed: &[String]) -> Response {
    let mut resp = Response::new(204, Vec::new());
    resp.set_header("Vary", "Origin, Access-Control-Request-Headers");
    resp.set_header("Access-Control-Allow-Credentials", "true");
    resp.set_header("Access-Control-Allow-Methods", ALLOWED_METHODS);
    if let Some(origin) = req.header("origin") {
        if !origin.is_empty() && origin_allowed(Some(origin), allowed) {
            resp.set_header("Access-Control-Allow-Origin", origin);
        }
    }
    if let Some(req_headers) = req.header("access-control-request-headers") {
        if !req_headers.is_empty() {
            resp.set_header("Access-Control-Allow-Headers", req_headers);
        }
    }
    resp.set_header("Content-Length", "0");
    resp
}
