//! Error response helpers. Express error middleware always maps any error to
//! HTTP 500 `{success:false,error:err.message}` (ignores err.status).

use serde_json::{Map as JsonMap, Value};

use crate::http::Response;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub message: String,
}

impl ApiError {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(500, message)
    }

    pub fn not_found() -> Self {
        Self::new(404, "Not found")
    }
}

/// Standard JS error envelope `{success:false,error:<message>}`.
pub fn error_json_bytes(message: &str) -> Vec<u8> {
    let mut obj = JsonMap::new();
    obj.insert("success".to_string(), Value::Bool(false));
    obj.insert("error".to_string(), Value::String(message.to_string()));
    match serde_json::to_string(&Value::Object(obj)) {
        Ok(text) => text.into_bytes(),
        Err(_) => b"{}".to_vec(),
    }
}

pub fn error_json_response(err: ApiError) -> Response {
    let body = error_json_bytes(&err.message);
    let mut resp = Response::new(err.status, body);
    resp.set_header("Content-Type", "application/json; charset=utf-8");
    resp
}

pub fn not_found_response() -> Response {
    error_json_response(ApiError::not_found())
}
