//! W7 events routes: `GET /api/events` and `DELETE /api/events/purge`
//! (spec §9.1; JS baseline `src/web-server.js:406-507`).
//!
//! Narrative enrich (`_enrichEventsWithNarrative`) is not migrated
//! (Gate 0; DIV-M6-002) — stored `summary`/`details` pass through untouched.

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::w2::{body_prop_ref, destructure_guard, error_json, json_response, qv};
use richer_strategy::strategy::value::JsVal;

fn js_same_value_zero_opt(a: &Option<Value>, b: &Option<Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => js_same_value_zero(x, y),
        _ => false,
    }
}

fn js_same_value_zero(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(a), Some(b)) => a == b || (a.is_nan() && b.is_nan()),
            _ => x == y,
        },
        _ => a == b,
    }
}

fn parse_int_query(req: &Request, key: &str, default: &str) -> f64 {
    let raw = match qv(req, key) {
        Some(v) => v,
        None => Value::String(default.to_string()),
    };
    js::js_parse_int(Some(&raw), None)
}

fn range_i64(value: f64) -> Result<i64, ()> {
    if !value.is_finite() || value < i64::MIN as f64 || value > i64::MAX as f64 {
        return Err(());
    }
    Ok(value as i64)
}

fn event_value_mut<'a>(events: &'a mut [Value], idx: usize) -> Option<&'a mut Map<String, Value>> {
    match events.get_mut(idx) {
        Some(Value::Object(map)) => Some(map),
        _ => None,
    }
}

/// `GET /api/events` (web-server.js:406-461).
pub fn list(state: &WebAppState, req: &Request) -> Response {
    let result: Result<Response, String> = (|| {
        let limit = parse_int_query(req, "limit", "50");
        let offset = parse_int_query(req, "offset", "0");

        let mut q = Query::select_count("experiment_events", "*").order("created_at", false);
        if let Some(v) = qv(req, "experiment_id").filter(js::truthy) {
            q = q.eq("experiment_id", v);
        }
        if let Some(v) = qv(req, "action").filter(js::truthy) {
            q = q.eq("action", v);
        }
        let start = range_i64(offset).map_err(|_| "Requested range not satisfiable".to_string())?;
        let end_raw = offset + limit - 1.0;
        let end = range_i64(end_raw).map_err(|_| "Requested range not satisfiable".to_string())?;
        q = q.range(start, end);

        let resp = repo::exec(state.db.as_ref(), q).map_err(|err| err.message)?;
        let total = resp.count.unwrap_or(0);
        let mut events = resp.rows;

        // Chain correction from experiments.blockchain (multi-chain 'all' and
        // unknown experiments keep the event's own chain). The hash query's
        // error is intentionally ignored in JS.
        let mut exp_ids: Vec<Value> = Vec::new();
        for row in &events {
            if let Value::Object(map) = row {
                if let Some(v) = map.get("experiment_id") {
                    if js::truthy(v)
                        && !exp_ids.iter().any(|prev| js_same_value_zero(prev, v))
                    {
                        exp_ids.push(v.clone());
                    }
                }
            }
        }
        if !exp_ids.is_empty() {
            let exp_q = Query::select("experiments", "id, blockchain").in_list("id", exp_ids);
            let mut exp_map: Vec<(Option<Value>, Option<Value>)> = Vec::new();
            if let Ok(exp_resp) = repo::exec(state.db.as_ref(), exp_q) {
                for exp in exp_resp.rows {
                    if let Value::Object(map) = exp {
                        let id = map.get("id").cloned();
                        let chain = map.get("blockchain").cloned();
                        if let Some(existing) = exp_map
                            .iter_mut()
                            .find(|(k, _)| js_same_value_zero_opt(k, &id))
                        {
                            existing.1 = chain;
                        } else {
                            exp_map.push((id, chain));
                        }
                    }
                }
            }
            for idx in 0..events.len() {
                let ev_key = match events.get(idx) {
                    Some(Value::Object(map)) => map.get("experiment_id").cloned(),
                    _ => None,
                };
                let exp_chain = exp_map
                    .iter()
                    .find(|(k, _)| js_same_value_zero_opt(k, &ev_key))
                    .and_then(|(_, v)| v.clone());
                let should_override = match &exp_chain {
                    None => false,
                    Some(v) => js::truthy(v) && !matches!(v, Value::String(s) if s == "all"),
                };
                if should_override {
                    if let (Some(map), Some(chain)) =
                        (event_value_mut(&mut events, idx), exp_chain)
                    {
                        map.insert("chain".to_string(), chain);
                    }
                }
            }
        }

        let pagination = {
            let mut m = Map::new();
            m.insert("total".to_string(), Value::from(total));
            m.insert("limit".to_string(), js::js_num_value(limit));
            m.insert("offset".to_string(), js::js_num_value(offset));
            Value::Object(m)
        };
        let mut out = Map::new();
        out.insert("success".to_string(), Value::Bool(true));
        out.insert("data".to_string(), Value::Array(events));
        out.insert("pagination".to_string(), pagination);
        Ok(json_response(200, &Value::Object(out)))
    })();

    match result {
        Ok(resp) => resp,
        Err(message) => {
            state
                .logger
                .error("WebServer", &format!("获取事件列表失败: {message}"));
            error_json(500, &message)
        }
    }
}

/// `DELETE /api/events/purge` (web-server.js:464-507).
pub fn purge(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = destructure_guard(req, "keepHours") {
        return resp;
    }
    let result: Result<Response, String> = (|| {
        let purge_all = body_prop_ref(req, "purgeAll")
            .map(js::truthy_js)
            .unwrap_or(false);
        if purge_all {
            let q = Query::delete("experiment_events")
                .neq("id", Value::String("00000000-0000-0000-0000-000000000000".to_string()))
                .select_after("id");
            let resp = repo::exec(state.db.as_ref(), q).map_err(|err| err.message)?;
            let deleted = resp.count.unwrap_or(0);
            let mut out = Map::new();
            out.insert("success".to_string(), Value::Bool(true));
            out.insert("deleted".to_string(), Value::from(deleted));
            return Ok(json_response(200, &Value::Object(out)));
        }

        let keep_val: Option<&JsVal> = body_prop_ref(req, "keepHours");
        let truthy = keep_val.map(js::truthy_js).unwrap_or(false);
        if !truthy {
            return Ok(error_json(400, "请提供有效的保留小时数"));
        }
        let keep_hours = js::js_number_js(keep_val);
        if keep_hours <= 0.0 {
            return Ok(error_json(400, "请提供有效的保留小时数"));
        }
        let cutoff_ms = state.clock.now_ms() - keep_hours * 3_600_000.0;
        let cutoff = match crate::time_fmt::iso_from_ms(cutoff_ms) {
            Ok(s) => s,
            Err(err) => return Err(err.message().to_string()),
        };
        let q = Query::delete("experiment_events")
            .lt("created_at", Value::String(cutoff.clone()))
            .select_after("id");
        let resp = repo::exec(state.db.as_ref(), q).map_err(|err| err.message)?;
        let deleted = resp.count.unwrap_or(0);
        let mut out = Map::new();
        out.insert("success".to_string(), Value::Bool(true));
        out.insert("deleted".to_string(), Value::from(deleted));
        out.insert("cutoff".to_string(), Value::String(cutoff));
        Ok(json_response(200, &Value::Object(out)))
    })();

    match result {
        Ok(resp) => resp,
        Err(message) => {
            state
                .logger
                .error("WebServer", &format!("清空事件失败: {message}"));
            error_json(500, &message)
        }
    }
}
