//! W2 routes: experiment CRUD + experiment data reads (spec §4).

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{
    decode_path_param, parse_query, query_get, QueryValue, Request, Response,
};
use crate::jsjson;
use richer_strategy::strategy::value::JsVal;

pub mod data;
pub mod entities;
pub mod experiment_data;
pub mod experiments;
pub mod kline;
pub mod position;
pub mod stats_service;

pub fn json_response(status: u16, value: &Value) -> Response {
    Response::json_raw(status, &jsjson::stringify(value))
}

pub fn ok_data(data: Value) -> Response {
    let mut map = Map::new();
    map.insert("success".to_string(), Value::Bool(true));
    map.insert("data".to_string(), data);
    json_response(200, &Value::Object(map))
}

pub fn ok_true() -> Response {
    let mut map = Map::new();
    map.insert("success".to_string(), Value::Bool(true));
    json_response(200, &Value::Object(map))
}

pub fn error_json(status: u16, message: &str) -> Response {
    let mut map = Map::new();
    map.insert("success".to_string(), Value::Bool(false));
    map.insert("error".to_string(), Value::String(message.to_string()));
    json_response(status, &Value::Object(map))
}

pub fn error_json_with(status: u16, message: &str, extra: Vec<(&str, Value)>) -> Response {
    let mut map = Map::new();
    map.insert("success".to_string(), Value::Bool(false));
    map.insert("error".to_string(), Value::String(message.to_string()));
    for (k, v) in extra {
        map.insert(k.to_string(), v);
    }
    json_response(status, &Value::Object(map))
}

/// Build a JSON object skipping JS-`undefined` (None) entries.
pub fn obj(pairs: Vec<(&str, Option<Value>)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        if let Some(val) = v {
            map.insert(k.to_string(), val);
        }
    }
    Value::Object(map)
}

pub fn obj_req(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

/// Express `const { <first_prop> } = req.body;` guard: destructuring
/// `undefined`/`null` throws a V8 TypeError handled by the 500 error middleware.
pub fn destructure_guard(req: &Request, first_prop: &str) -> Option<Response> {
    match &req.parsed_body {
        None | Some(JsVal::Undefined) => Some(error_json(
            500,
            &format!(
                "Cannot destructure property '{first_prop}' of 'req.body' as it is undefined."
            ),
        )),
        Some(JsVal::Null) => Some(error_json(
            500,
            &format!(
                "Cannot destructure property '{first_prop}' of 'req.body' as it is null."
            ),
        )),
        Some(_) => None,
    }
}

pub fn body_prop(req: &Request, key: &str) -> Option<JsVal> {
    body_prop_ref(req, key).cloned()
}

pub fn body_prop_ref<'a>(req: &'a Request, key: &str) -> Option<&'a JsVal> {
    match &req.parsed_body {
        Some(JsVal::Object(entries)) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v),
        _ => None,
    }
}

/// JSON.stringify-semantics plain `Value` for a body property (used where a
/// route only consumes JSON-safe strings/arrays; `1e400` → `null`).
pub fn body_prop_value(req: &Request, key: &str) -> Option<Value> {
    body_prop_ref(req, key).and_then(crate::js::jsval_to_value)
}

pub fn body_is_object(req: &Request) -> bool {
    matches!(&req.parsed_body, Some(JsVal::Object(_)))
}

/// Query parameter as JS value (`string` or `string[]`); missing => None
/// (`undefined`).
pub fn qv(req: &Request, key: &str) -> Option<Value> {
    let pairs = parse_query(req.query_string());
    match query_get(&pairs, key) {
        None => None,
        Some(QueryValue::Single(s)) => Some(Value::String(s.clone())),
        Some(QueryValue::Multi(list)) => Some(Value::Array(
            list.iter().map(|s| Value::String(s.clone())).collect(),
        )),
    }
}

pub fn qv_str(req: &Request, key: &str) -> Option<String> {
    qv(req, key).map(|v| crate::js::to_string_js(&v))
}

pub fn qv_truthy(req: &Request, key: &str) -> Option<Value> {
    qv(req, key).filter(crate::js::truthy)
}

/// Result of matching a path against a route pattern. Literal segments match
/// case-insensitively (Express default); `:param` captures use strict
/// `decodeURIComponent` (`decode_path_param`), surfacing malformed encoding as
/// `DecodeError` (Express 500 `Failed to decode param '<raw>'`, zero DB).
pub(crate) enum RouteMatch {
    NoMatch,
    Matched(Vec<String>),
    DecodeError(String),
}

impl RouteMatch {
    /// Literal route checks only care whether the pattern matched; literal
    /// patterns never produce `DecodeError`.
    pub fn is_some(&self) -> bool {
        matches!(self, RouteMatch::Matched(_))
    }
}

pub(crate) fn match_pattern(path: &str, pattern: &[&str]) -> RouteMatch {
    let path = crate::pages::strip_optional_trailing_slash(path);
    let stripped = path.strip_prefix('/').unwrap_or(path);
    let segs: Vec<&str> = stripped.split('/').collect();
    if segs.len() != pattern.len() {
        return RouteMatch::NoMatch;
    }
    let mut params = Vec::new();
    for (seg, pat) in segs.iter().zip(pattern.iter()) {
        if pat.starts_with(':') {
            if seg.is_empty() {
                return RouteMatch::NoMatch;
            }
            match decode_path_param(seg) {
                Ok(decoded) => params.push(decoded),
                Err(message) => return RouteMatch::DecodeError(message),
            }
        } else if !seg.eq_ignore_ascii_case(pat) {
            return RouteMatch::NoMatch;
        }
    }
    RouteMatch::Matched(params)
}

/// Unwrap a `match_pattern` result for routes with captures; malformed
/// percent-encoded params short-circuit the dispatch with Express's 500 JSON
/// error (zero DB).
macro_rules! route_params {
    ($e:expr) => {
        match $e {
            $crate::w2::RouteMatch::Matched(p) => Some(p),
            $crate::w2::RouteMatch::NoMatch => None,
            $crate::w2::RouteMatch::DecodeError(msg) => {
                return Some($crate::w2::error_json(500, &msg))
            }
        }
    };
}
pub(crate) use route_params;

pub(crate) fn is_get(req: &Request) -> bool {
    req.method_is("GET") || req.method_is("HEAD")
}

/// W2 route dispatch in baseline registration order. Returns `None` when no W2
/// route matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        if match_pattern(path, &["api", "experiments"]).is_some() {
            return Some(experiments::list_experiments(state, req));
        }
        if match_pattern(path, &["api", "experiment", "position-analysis"]).is_some() {
            return Some(position::list_position_analysis(state, req));
        }
        if match_pattern(path, &["api", "experiment", "position-analysis", "detail"]).is_some() {
            return Some(position::position_analysis_detail(state, req));
        }
        if match_pattern(path, &["api", "stats"]).is_some() {
            return Some(experiments::system_stats(state));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id"])) {
            return Some(experiments::get_experiment(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "stats"])) {
            return Some(data::get_experiment_stats(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "holder-blacklist-stats"]))
        {
            return Some(experiments::holder_blacklist_stats(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &["api", "experiment", ":id", "early-trader-blacklist-stats"],
        )) {
            return Some(experiments::early_trader_blacklist_stats(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "signals"])) {
            return Some(data::get_signals(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "cheat-detections"])) {
            return Some(data::get_cheat_detections(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "rejection-stats"])) {
            return Some(data::get_rejection_stats(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "trades"])) {
            return Some(data::get_trades(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "portfolio"])) {
            return Some(data::get_portfolio(state, req, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens-with-signals"]))
        {
            return Some(data::get_tokens_with_signals(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens"])) {
            return Some(data::get_tokens(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens", "stats"])) {
            return Some(data::get_token_stats(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens", ":address"])) {
            return Some(data::get_token(state, &p[0], &p[1]));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &[
                "api",
                "experiment",
                ":experimentId",
                "tokens",
                ":address",
                "judge",
            ],
        )) {
            return Some(data::get_judge(state, &p[0], &p[1]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "kline"])) {
            return Some(kline::get_kline(state, req, &p[0]));
        }
    }

    if req.method_is("POST") {
        if match_pattern(path, &["api", "experiments"]).is_some() {
            return Some(experiments::create_experiment(state, req));
        }
        if match_pattern(path, &["api", "experiments", "analyze-all"]).is_some() {
            return Some(experiments::analyze_all(state));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "signals", "point-types"]))
        {
            return Some(data::post_signal_point_types(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens", "metadata"])) {
            return Some(data::post_tokens_metadata(state, req, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens", "refresh-prices"]))
        {
            return Some(kline::refresh_prices(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &[
                "api",
                "experiment",
                ":experimentId",
                "tokens",
                ":address",
                "judge",
            ],
        )) {
            return Some(data::post_judge(state, req, &p[0], &p[1]));
        }
    }

    if req.method_is("PUT") {
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "name"])) {
            return Some(experiments::rename_experiment(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "status"])) {
            return Some(experiments::update_status(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "stats"])) {
            return Some(experiments::recompute_stats(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id", "tokens", ":address"])) {
            return Some(data::put_token_status(state, req, &p[0], &p[1]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id"])) {
            return Some(experiments::update_experiment(state, req, &p[0]));
        }
    }

    if req.method_is("DELETE") {
        if match_pattern(path, &["api", "experiments", "clear-all"]).is_some() {
            return Some(experiments::clear_all(state));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "experiment", ":id"])) {
            return Some(experiments::delete_experiment(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &[
                "api",
                "experiment",
                ":experimentId",
                "tokens",
                ":address",
                "judge",
            ],
        )) {
            return Some(data::delete_judge(state, &p[0], &p[1]));
        }
    }

    None
}
