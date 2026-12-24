//! W2 experiment data read/write routes (signals/trades/tokens/portfolio/
//! cheat-detections/judge/point-types).

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use richer_strategy::strategy::value::JsVal;

use super::experiment_data::{
    is_signal_id, DataService, SignalsOptions, TokensOptions, TradesOptions,
};

fn pi_or(v: Option<Value>, default: f64) -> f64 {
    let parsed = js::js_parse_int(v.as_ref(), None);
    if parsed.is_nan() || parsed == 0.0 {
        default
    } else {
        parsed
    }
}

fn truthy_query(v: Option<Value>) -> Option<Value> {
    v.filter(js::truthy)
}

pub fn get_signals(state: &WebAppState, req: &Request, id: &str) -> Response {
    let options = SignalsOptions {
        action: super::qv(req, "action"),
        signal_type: super::qv(req, "signalType"),
        exclude_signal_type: super::qv(req, "excludeSignalType"),
        token_address: super::qv(req, "tokenAddress"),
        limit: pi_or(super::qv(req, "limit"), 100.0),
        offset: pi_or(super::qv(req, "offset"), 0.0),
        limit_is_default: false,
    };
    let svc = DataService::new(state);
    super::json_response(200, &svc.get_formatted_signals(id, &options))
}

pub fn get_trades(state: &WebAppState, req: &Request, id: &str) -> Response {
    let options = TradesOptions {
        success: super::qv(req, "success"),
        direction: super::qv(req, "direction"),
        token_address: super::qv(req, "tokenAddress"),
        limit: pi_or(super::qv(req, "limit"), 100.0),
        offset: pi_or(super::qv(req, "offset"), 0.0),
    };
    let svc = DataService::new(state);
    super::json_response(200, &svc.get_formatted_trades(id, &options))
}

pub fn post_signal_point_types(state: &WebAppState, req: &Request, id: &str) -> Response {
    let signal_ids = super::body_prop_value(req, "signalIds");
    let arr = match &signal_ids {
        Some(Value::Array(items)) => items,
        _ => {
            return super::error_json_with(
                400,
                "signalIds 须为信号 ID（uuid）数组",
                vec![("data", Value::Array(Vec::new()))],
            );
        }
    };
    if !arr.iter().all(is_signal_id) {
        return super::error_json_with(
            400,
            "signalIds 须为信号 ID（uuid）数组",
            vec![("data", Value::Array(Vec::new()))],
        );
    }
    let svc = DataService::new(state);
    match svc.get_signal_point_types(id, arr) {
        Ok(data) => {
            let count = data.len();
            let mut map = Map::new();
            map.insert("success".to_string(), Value::Bool(true));
            map.insert("data".to_string(), Value::Array(data));
            map.insert("count".to_string(), Value::from(count));
            super::json_response(200, &Value::Object(map))
        }
        Err(err) => super::error_json_with(
            500,
            &err.message,
            vec![("data", Value::Array(Vec::new()))],
        ),
    }
}

fn non_null(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Null) | None => Value::Null,
        Some(x) => x.clone(),
    }
}

fn opt_or_null(md: Option<&Value>, key: &str) -> Value {
    match js::prop(md, key) {
        Some(Value::Null) | None => Value::Null,
        Some(x) => x.clone(),
    }
}

pub fn get_cheat_detections(state: &WebAppState, req: &Request, id: &str) -> Response {
    let mut q = Query::select(
        "cheat_detection",
        "token_address,platform,verdict,fail_reason,analyzed_at,snapshot_digest",
    )
    .eq_str("source_experiment_id", id)
    .order("analyzed_at", false)
    .limit(10000);
    if let Some(ta) = truthy_query(super::qv(req, "tokenAddress")) {
        q = q.eq("token_address", ta);
    }
    let rows = match repo::rows(state.db.as_ref(), q) {
        Ok(r) => r,
        Err(err) => {
            return super::error_json_with(
                500,
                &err.message,
                vec![("data", Value::Array(Vec::new()))],
            );
        }
    };
    let mapped: Vec<Value> = rows
        .iter()
        .map(|r| {
            let d = r.get("snapshot_digest");
            let d_obj = d.filter(|v| js::truthy(v));
            let mut m = Map::new();
            if let Some(v) = r.get("token_address") {
                m.insert("token_address".to_string(), v.clone());
            }
            let platform = match r.get("platform") {
                Some(x) if js::truthy(x) => x.clone(),
                _ => Value::Null,
            };
            let verdict = match r.get("verdict") {
                Some(x) if js::truthy(x) => x.clone(),
                _ => Value::Null,
            };
            let fail_reason = match r.get("fail_reason") {
                Some(x) if js::truthy(x) => x.clone(),
                _ => Value::Null,
            };
            m.insert("platform".to_string(), platform);
            m.insert("verdict".to_string(), verdict);
            m.insert("fail_reason".to_string(), fail_reason);
            if let Some(v) = r.get("analyzed_at") {
                m.insert("analyzed_at".to_string(), v.clone());
            }
            m.insert("grade".to_string(), opt_or_null(d_obj, "grade"));
            m.insert("grade_reasons".to_string(), opt_or_null(d_obj, "gradeReasons"));
            m.insert("grade_version".to_string(), opt_or_null(d_obj, "gradeVersion"));
            m.insert("tick_count".to_string(), opt_or_null(d_obj, "tickCount"));
            let capped = matches!(
                js::prop(d_obj, "capped"),
                Some(Value::Bool(true))
            );
            m.insert("capped".to_string(), Value::Bool(capped));
            m.insert("buy_bnb".to_string(), opt_or_null(d_obj, "buyBnb"));
            m.insert("sell_bnb".to_string(), opt_or_null(d_obj, "sellBnb"));
            m.insert("phenomena".to_string(), opt_or_null(d_obj, "phenomena"));
            m.insert("ext_levels".to_string(), opt_or_null(d_obj, "extLevels"));
            m.insert(
                "activity_level".to_string(),
                opt_or_null(d_obj, "activityLevel"),
            );
            m.insert(
                "bundled_dominance".to_string(),
                opt_or_null(d_obj, "bundledDominance"),
            );
            m.insert(
                "abnormal_behavior".to_string(),
                opt_or_null(d_obj, "abnormalBehavior"),
            );
            m.insert("participation".to_string(), opt_or_null(d_obj, "participation"));
            m.insert("anchors".to_string(), opt_or_null(d_obj, "anchors"));
            m.insert("activity".to_string(), opt_or_null(d_obj, "activity"));
            m.insert("famous".to_string(), opt_or_null(d_obj, "famous"));
            m.insert(
                "anchor_sell_count".to_string(),
                opt_or_null(d_obj, "anchorSellCount"),
            );
            let _ = non_null(None);
            Value::Object(m)
        })
        .collect();
    let count = mapped.len();
    let mut map = Map::new();
    map.insert("success".to_string(), Value::Bool(true));
    map.insert("data".to_string(), Value::Array(mapped));
    map.insert("count".to_string(), Value::from(count));
    super::json_response(200, &Value::Object(map))
}

pub fn get_rejection_stats(state: &WebAppState, id: &str) -> Response {
    let svc = DataService::new(state);
    super::ok_data(svc.get_rejection_stats(id))
}

pub fn get_experiment_stats(state: &WebAppState, id: &str) -> Response {
    let svc = DataService::new(state);
    super::ok_data(svc.get_experiment_stats(id))
}

pub fn get_portfolio(state: &WebAppState, req: &Request, id: &str) -> Response {
    let limit = pi_or(super::qv(req, "limit"), 1000.0) as i64;
    let svc = DataService::new(state);
    let result = svc.get_portfolio_snapshots(id, limit);
    super::json_response(200, &result)
}

pub fn get_tokens_with_signals(state: &WebAppState, id: &str) -> Response {
    let svc = DataService::new(state);
    let result = svc.get_tokens_with_signals(id);
    super::json_response(200, &result)
}

pub fn get_tokens(state: &WebAppState, req: &Request, id: &str) -> Response {
    let options = TokensOptions {
        status: super::qv(req, "status"),
        limit: Some(pi_or(super::qv(req, "limit"), 100.0)),
        offset: Some(pi_or(super::qv(req, "offset"), 0.0)),
        light: matches!(super::qv(req, "view"), Some(Value::String(s)) if s == "light"),
        sort_by: None,
        sort_order: None,
    };
    let svc = DataService::new(state);
    let result = svc.get_formatted_tokens(id, &options);
    super::json_response(200, &result)
}

pub fn post_tokens_metadata(state: &WebAppState, req: &Request, id: &str) -> Response {
    match &req.parsed_body {
        None | Some(JsVal::Undefined) => {
            return super::error_json_with(
                500,
                "Cannot destructure property 'addresses' of 'req.body' as it is undefined.",
                vec![("data", Value::Array(Vec::new()))],
            );
        }
        Some(JsVal::Null) => {
            return super::error_json_with(
                500,
                "Cannot destructure property 'addresses' of 'req.body' as it is null.",
                vec![("data", Value::Array(Vec::new()))],
            );
        }
        _ => {}
    }
    let addresses = match super::body_prop_value(req, "addresses") {
        Some(Value::Array(arr)) => arr,
        _ => {
            return super::ok_data(Value::Array(Vec::new()));
        }
    };
    if addresses.is_empty() {
        return super::ok_data(Value::Array(Vec::new()));
    }
    let svc = DataService::new(state);
    let result = svc.get_token_metadata_by_addresses(id, &addresses);
    super::ok_data(Value::Array(result))
}

pub fn get_token_stats(state: &WebAppState, id: &str) -> Response {
    let svc = DataService::new(state);
    super::ok_data(svc.get_token_stats(id))
}

pub fn get_token(state: &WebAppState, id: &str, address: &str) -> Response {
    let svc = DataService::new(state);
    match svc.get_token(id, address) {
        Some(token) => super::ok_data(token),
        None => super::error_json(404, "代币不存在"),
    }
}

pub fn put_token_status(state: &WebAppState, req: &Request, id: &str, address: &str) -> Response {
    if let Some(resp) = super::destructure_guard(req, "status") {
        return resp;
    }
    let status = super::body_prop(req, "status");
    let valid = match &status {
        Some(JsVal::String(s)) => {
            s == "monitoring" || s == "bought" || s == "exited"
        }
        _ => false,
    };
    if !valid {
        return super::error_json(400, "无效的状态");
    }
    let now_iso = js::now_iso(state.clock.as_ref());
    let patch = super::obj_req(vec![
        (
            "status",
            status.as_ref().and_then(js::jsval_to_value).unwrap_or(Value::Null),
        ),
        ("updated_at", Value::String(now_iso)),
    ]);
    let q = Query::update("experiment_tokens", patch)
        .eq_str("experiment_id", id)
        .eq_str("token_address", address);
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => super::ok_true(),
        Err(_) => super::error_json(500, "更新失败"),
    }
}

pub fn post_judge(state: &WebAppState, req: &Request, experiment_id: &str, address: &str) -> Response {
    if let Some(resp) = super::destructure_guard(req, "category") {
        return resp;
    }
    let category = super::body_prop(req, "category");
    let valid = match &category {
        Some(JsVal::String(s)) => matches!(
            s.as_str(),
            "fake_pump" | "no_user" | "low_quality" | "mid_quality" | "high_quality"
        ),
        _ => false,
    };
    if !valid {
        return super::error_json(400, "无效的类别");
    }
    let note = match super::body_prop(req, "note") {
        Some(v) if js::truthy_js(&v) => js::jsval_to_value(&v).unwrap_or(Value::Null),
        _ => Value::Null,
    };
    let judge_data = super::obj_req(vec![
        (
            "category",
            category.as_ref().and_then(js::jsval_to_value).unwrap_or(Value::Null),
        ),
        ("note", note),
        ("judge_at", Value::String(js::now_iso(state.clock.as_ref()))),
    ]);
    let patch = super::obj_req(vec![("human_judges", judge_data.clone())]);
    let q = Query::update("experiment_tokens", patch)
        .eq_str("experiment_id", experiment_id)
        .eq_str("token_address", address);
    if let Err(err) = repo::exec(state.db.as_ref(), q) {
        return super::error_json(500, &err.message);
    }
    super::ok_data(super::obj_req(vec![
        ("token_address", Value::String(address.to_string())),
        ("human_judges", judge_data),
    ]))
}

pub fn delete_judge(state: &WebAppState, experiment_id: &str, address: &str) -> Response {
    let patch = super::obj_req(vec![("human_judges", Value::Null)]);
    let q = Query::update("experiment_tokens", patch)
        .eq_str("experiment_id", experiment_id)
        .eq_str("token_address", address);
    if let Err(err) = repo::exec(state.db.as_ref(), q) {
        return super::error_json(500, &err.message);
    }
    let mut m = Map::new();
    m.insert("success".to_string(), Value::Bool(true));
    m.insert("message".to_string(), Value::String("标注已删除".to_string()));
    super::json_response(200, &Value::Object(m))
}

pub fn get_judge(state: &WebAppState, experiment_id: &str, address: &str) -> Response {
    let q = Query::select("experiment_tokens", "human_judges")
        .eq_str("experiment_id", experiment_id)
        .eq_str("token_address", address)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => {
            let row = resp.rows.pop().unwrap_or(Value::Null);
            let data = match row.get("human_judges") {
                Some(v) => v.clone(),
                None => Value::Null,
            };
            super::ok_data(data)
        }
        Err(err) => {
            if err.code.as_deref() == Some("PGRST116") {
                super::ok_data(Value::Null)
            } else {
                super::error_json(500, &err.message)
            }
        }
    }
}
