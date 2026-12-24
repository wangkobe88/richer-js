//! W7 `/api/model-metrics` routes (spec §9.2; JS baseline
//! `src/web-server.js:510-540`).

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::w2::{error_json, json_response, qv};

fn parse_int_query(req: &Request, key: &str, default: &str) -> f64 {
    let raw = match qv(req, key) {
        Some(v) => v,
        None => Value::String(default.to_string()),
    };
    js::js_parse_int(Some(&raw), None)
}

fn to_i64_saturating(value: f64) -> i64 {
    if !value.is_finite() || value < i64::MIN as f64 {
        i64::MIN
    } else if value > i64::MAX as f64 {
        i64::MAX
    } else {
        value as i64
    }
}

/// `GET /api/model-metrics`.
pub fn list(state: &WebAppState, req: &Request) -> Response {
    let result: Result<Response, String> = (|| {
        let limit_raw = parse_int_query(req, "limit", "50");
        let limit_for_page = if limit_raw.is_nan() || limit_raw == 0.0 {
            50.0
        } else {
            limit_raw
        };
        let page_limit = limit_for_page.min(500.0);
        let offset_raw = parse_int_query(req, "offset", "0");
        let page_offset = if offset_raw.is_nan() || offset_raw == 0.0 {
            0.0
        } else {
            offset_raw
        };
        let start = to_i64_saturating(page_offset);
        let end = to_i64_saturating(page_offset + page_limit - 1.0);

        let mut q = Query::select_count("model_iteration_metrics", "*")
            .order_nulls("iteration_no", false, Some(false));
        if let Some(v) = qv(req, "status").filter(js::truthy) {
            q = q.eq("status", v);
        }
        q = q.range(start, end);

        let resp = repo::exec(state.db.as_ref(), q).map_err(|err| err.message)?;
        let mut pagination = Map::new();
        pagination.insert(
            "total".to_string(),
            Value::from(resp.count.unwrap_or(0)),
        );
        pagination.insert("limit".to_string(), js::js_num_value(page_limit));
        pagination.insert("offset".to_string(), js::js_num_value(page_offset));
        let mut out = Map::new();
        out.insert("success".to_string(), Value::Bool(true));
        out.insert("data".to_string(), Value::Array(resp.rows));
        out.insert("pagination".to_string(), Value::Object(pagination));
        Ok(json_response(200, &Value::Object(out)))
    })();

    match result {
        Ok(resp) => resp,
        Err(message) => {
            state
                .logger
                .error("WebServer", &format!("获取 Daily 迭代指标失败: {message}"));
            error_json(500, &message)
        }
    }
}

/// `GET /api/model-metrics/:id`.
pub fn get_one(state: &WebAppState, id: &str) -> Response {
    let result: Result<Response, String> = (|| {
        let q = Query::select("model_iteration_metrics", "*")
            .eq("id", Value::String(id.to_string()))
            .single();
        let resp = repo::exec(state.db.as_ref(), q).map_err(|err| err.message)?;
        let row = match resp.rows.into_iter().next() {
            Some(v) => v,
            None => {
                return Err(
                    "JSON object requested, multiple (or no) rows returned".to_string()
                )
            }
        };
        let mut out = Map::new();
        out.insert("success".to_string(), Value::Bool(true));
        out.insert("data".to_string(), row);
        Ok(json_response(200, &Value::Object(out)))
    })();

    match result {
        Ok(resp) => resp,
        Err(message) => {
            state.logger.error(
                "WebServer",
                &format!("获取 Daily 迭代指标详情失败: {message}"),
            );
            error_json(500, &message)
        }
    }
}
