//! W5 routes: wallets / token holders / executors / manual trades / live
//! wallets / trader position analysis (spec §7, JS baseline `093732b3`
//! `src/web-server.js`, `src/web/routes/{executors,manual-trades}.routes.js`,
//! `WalletDataService.js`, `TokenHolderDataService.js`, `ExecutorService.js`,
//! `PositionAnalysisService.analyzeWallet`).
//!
//! Route precedence mirrors Express registration order: literal paths
//! (`/api/wallets/batch-delete`, `/api/wallets/add-single`,
//! `/api/wallets/address/:address`, `/api/token-holders/add-*`) are checked
//! before `/:id` / `/:address` capture routes.

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::w2::{
    is_get, json_response, match_pattern, ok_data, route_params,
};
use richer_strategy::strategy::value::JsVal;

pub mod executors;
pub mod live_wallets;
pub mod manual_trades;
pub mod token_holders;
pub mod trader;
pub mod wallets;

/// Service/route error envelope (`err.status || fallback`, optional `linked`
/// array for executors DELETE).
#[derive(Debug, Clone)]
pub struct W5Error {
    pub status: Option<u16>,
    pub message: String,
    pub linked: Option<Value>,
}

impl W5Error {
    pub fn plain(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
            linked: None,
        }
    }

    pub fn with_status(status: u16, message: impl Into<String>) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
            linked: None,
        }
    }

    pub fn with_linked(status: u16, message: impl Into<String>, linked: Value) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
            linked: Some(linked),
        }
    }
}

pub fn fail(err: W5Error, fallback_status: u16) -> Response {
    let status = match err.status {
        Some(code) if code != 0 => code,
        _ => fallback_status,
    };
    let mut map = Map::new();
    map.insert("success".to_string(), Value::Bool(false));
    map.insert("error".to_string(), Value::String(err.message));
    if let Some(linked) = err.linked {
        if matches!(linked, Value::Array(_)) {
            map.insert("linked".to_string(), linked);
        }
    }
    json_response(status, &Value::Object(map))
}

/// `res.status(code).json({success:true,data})` for any status (201 etc.).
pub fn ok_status(status: u16, data: Value) -> Response {
    if status == 200 {
        ok_data(data)
    } else {
        let mut map = Map::new();
        map.insert("success".to_string(), Value::Bool(true));
        map.insert("data".to_string(), data);
        json_response(status, &Value::Object(map))
    }
}

/// Build a JSON object preserving insertion order (all keys required).
pub fn obj_pairs(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

/// JS `String(value || '')` with ToPrimitive TypeError propagation.
pub fn or_empty_string_checked(v: Option<&JsVal>) -> Result<String, String> {
    match v {
        Some(x) => x.js_or_empty_string_checked(),
        None => Ok(String::new()),
    }
}

/// JS `String(value)` on an optional JS value (`None` = `undefined`).
pub fn to_string_opt_checked(v: Option<&JsVal>) -> Result<String, String> {
    match v {
        Some(x) => x.js_to_string_checked(),
        None => Ok("undefined".to_string()),
    }
}

/// JS `Number(value)` on an optional JS value (`None` = `undefined` -> NaN).
pub fn number_opt_checked(v: Option<&JsVal>) -> Result<f64, String> {
    match v {
        Some(x) => x.js_to_number_checked(),
        None => Ok(f64::NAN),
    }
}

/// JS `value || fallback` over an optional JS value (JSON.stringify semantics
/// at the value boundary: non-finite numbers become null, ordinary objects keep
/// every user key verbatim).
pub fn or_value(v: Option<&JsVal>, fallback: Value) -> Value {
    match v {
        Some(x) if js::truthy_js(x) => js::jsval_to_value(x).unwrap_or(Value::Null),
        _ => fallback,
    }
}

/// Body object property access with `req.body || {}` semantics: `None` body
/// (absent / non-JSON) and falsy bodies (`null`) yield `None`.
pub fn body_prop_or_empty(req: &Request, key: &str) -> Option<JsVal> {
    match &req.parsed_body {
        Some(v) if js::truthy_js(v) => match v {
            JsVal::Object(entries) => entries
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.clone()),
            _ => None,
        },
        _ => None,
    }
}

/// W5 dispatch in baseline registration order. Returns `None` when no W5
/// route matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        if match_pattern(path, &["api", "live-wallets"]).is_some() {
            return Some(live_wallets::list_live_wallets(state));
        }
        if match_pattern(path, &["api", "wallets"]).is_some() {
            return Some(wallets::list_wallets(state));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "wallets", ":address"])) {
            return Some(wallets::get_wallet_detail(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "token-holders", ":tokenAddress"]))
        {
            return Some(token_holders::get_token_holders(state, &p[0]));
        }
        if match_pattern(path, &["api", "token-holders"]).is_some() {
            return Some(token_holders::list_token_holders(state, req));
        }
        if match_pattern(path, &["api", "executors"]).is_some() {
            return Some(executors::list_executors(state));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "executors", ":id"])) {
            return Some(executors::get_executor(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "manual-trades"]))
        {
            return Some(manual_trades::list_manual_trades(state, &p[0]));
        }
    }

    if req.method_is("POST") {
        if match_pattern(path, &["api", "wallets"]).is_some() {
            return Some(wallets::create_wallet_route(state, req));
        }
        if match_pattern(path, &["api", "wallets", "batch-delete"]).is_some() {
            return Some(wallets::batch_delete_wallets(state, req));
        }
        if match_pattern(path, &["api", "wallets", "add-single"]).is_some() {
            return Some(wallets::add_single_wallet(state, req));
        }
        if match_pattern(path, &["api", "token-holders", "add-pump-group"]).is_some() {
            return Some(token_holders::add_pump_group(state, req));
        }
        if match_pattern(path, &["api", "token-holders", "add-good-holders"]).is_some() {
            return Some(token_holders::add_good_holders(state, req));
        }
        if match_pattern(path, &["api", "executors"]).is_some() {
            return Some(executors::create_executor(state, req));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "manual-trade"]))
        {
            return Some(manual_trades::create_manual_trade(state, req, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "trader", ":address", "analyze-position"]))
        {
            return Some(trader::analyze_position(state, &p[0]));
        }
    }

    if req.method_is("PUT") {
        if let Some(p) = route_params!(match_pattern(path, &["api", "wallets", ":id"])) {
            return Some(wallets::update_wallet_route(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "executors", ":id"])) {
            return Some(executors::update_executor(state, req, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "manual-sell-lock"]))
        {
            return Some(manual_trades::set_manual_sell_lock(state, req, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "manual-buy-lock"]))
        {
            return Some(manual_trades::set_manual_buy_lock(state, req, &p[0]));
        }
    }

    if req.method_is("DELETE") {
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "wallets", "address", ":address"]))
        {
            return Some(wallets::delete_wallet_by_address_route(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "wallets", ":id"])) {
            return Some(wallets::delete_wallet_by_id_route(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "executors", ":id"])) {
            return Some(executors::delete_executor(state, &p[0]));
        }
    }

    None
}
