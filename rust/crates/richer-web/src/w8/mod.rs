//! W8 routes: wallet-analysis (spec §10.1) + AVE proxy endpoints (§10.2).
//! The four W8 pages are registered in `pages.rs` (W1 page mechanism).
//!
//! JS baseline `093732b3` `src/web-server.js:1526-1667, 3422-3974` +
//! `WalletAnalysisDataService.js` + `src/core/ave-api/*`.

use serde_json::Value;

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::w2::{
    body_prop_ref, destructure_guard, error_json, is_get, json_response, match_pattern,
    ok_data, route_params,
};
use richer_strategy::strategy::value::JsVal;

pub mod ave;
pub mod wallet_analysis;

/// Build a JSON object preserving insertion order.
pub fn obj_req(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = serde_json::Map::new();
    for (k, v) in pairs {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

/// `req.body.<key>` as `JsVal` (`Undefined` when absent).
pub fn body_val(req: &Request, key: &str) -> JsVal {
    body_prop_ref(req, key)
        .cloned()
        .unwrap_or(JsVal::Undefined)
}

/// `const { key = default } = req.body` — default applies only to
/// `undefined` (missing), not to `null`.
pub fn body_or(req: &Request, key: &str, default: JsVal) -> JsVal {
    match body_prop_ref(req, key) {
        None | Some(JsVal::Undefined) => default,
        Some(v) => v.clone(),
    }
}

pub fn ok_plain(pairs: Vec<(&str, Value)>) -> Response {
    json_response(200, &obj_req(pairs))
}

/// W8 dispatch in baseline registration order. Returns `None` when no W8
/// route matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        // Wallet analysis (registered before token-holders in JS baseline).
        if match_pattern(path, &["api", "wallet-analysis", "token-count"]).is_some() {
            return Some(wallet_analysis::token_count(state));
        }
        if match_pattern(path, &["api", "wallet-analysis", "experiments"]).is_some() {
            return Some(wallet_analysis::experiments(state));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &[
                "api",
                "wallet-analysis",
                "generate-profiles",
                ":taskId",
                "status",
            ],
        )) {
            return Some(wallet_analysis::task_status(state, &p[0]));
        }
        if match_pattern(path, &["api", "wallet-analysis", "profiles"]).is_some() {
            return Some(wallet_analysis::profiles(state, req));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &["api", "wallet-analysis", "profiles", ":address"],
        )) {
            return Some(wallet_analysis::profile_detail(state, req, &p[0]));
        }
        if match_pattern(path, &["api", "wallet-analysis", "stats"]).is_some() {
            return Some(wallet_analysis::stats(state));
        }

        // AVE platform tokens.
        if match_pattern(path, &["api", "platform", "tokens"]).is_some() {
            return Some(ave::platform_tokens(state, req));
        }

        // Note: `/api/wallet/query` is POST in baseline.
    }

    if req.method_is("POST") {
        if match_pattern(path, &["api", "wallet-analysis", "generate-profiles"]).is_some() {
            return Some(wallet_analysis::generate_profiles(state));
        }
        if match_pattern(path, &["api", "wallet-analysis", "generate-labels"]).is_some() {
            return Some(wallet_analysis::generate_labels(state, req));
        }
        if match_pattern(path, &["api", "wallet-analysis", "sync-to-wallets"]).is_some() {
            return Some(wallet_analysis::sync_to_wallets(state, req));
        }
        if match_pattern(path, &["api", "ave-tx", "swap"]).is_some() {
            return Some(ave::tx_swap(state, req));
        }
        if match_pattern(path, &["api", "ave-tx", "liquidity"]).is_some() {
            return Some(ave::tx_liquidity(state, req));
        }
        if match_pattern(path, &["api", "ave-tx", "address"]).is_some() {
            return Some(ave::tx_address(state, req));
        }
        if match_pattern(path, &["api", "ave-token", "search"]).is_some() {
            return Some(ave::token_search(state, req));
        }
        if match_pattern(path, &["api", "ave-token", "platform"]).is_some() {
            return Some(ave::token_platform(state, req));
        }
        if match_pattern(path, &["api", "ave-token", "detail"]).is_some() {
            return Some(ave::token_detail(state, req));
        }
        if match_pattern(path, &["api", "ave-token", "prices"]).is_some() {
            return Some(ave::token_prices(state, req));
        }
        if match_pattern(path, &["api", "ave-token", "top-holders"]).is_some() {
            return Some(ave::token_top_holders(state, req));
        }
        if match_pattern(path, &["api", "ave-token", "contract-risk"]).is_some() {
            return Some(ave::token_contract_risk(state, req));
        }
        if match_pattern(path, &["api", "ave-kline", "data"]).is_some() {
            return Some(ave::kline_data(state, req));
        }
        if match_pattern(path, &["api", "ave-kline", "latest-price"]).is_some() {
            return Some(ave::kline_latest_price(state, req));
        }
        if match_pattern(path, &["api", "ave-wallet", "pnl"]).is_some() {
            return Some(ave::wallet_pnl(state, req));
        }
        if match_pattern(path, &["api", "ave-wallet", "info"]).is_some() {
            return Some(ave::wallet_info(state, req));
        }
        if match_pattern(path, &["api", "ave-wallet", "tokens"]).is_some() {
            return Some(ave::wallet_tokens(state, req));
        }
        if match_pattern(path, &["api", "ave-wallet", "smart-wallets"]).is_some() {
            return Some(ave::wallet_smart_wallets(state, req));
        }
        if match_pattern(path, &["api", "wallet", "query"]).is_some() {
            return Some(ave::wallet_query(state, req));
        }
    }

    None
}

/// Helper referenced by wallet-analysis handlers to guard `req.body`
/// destructuring (`Cannot destructure property '<prop>' ...`).
pub(crate) fn body_guard(req: &Request, first_prop: &str) -> Option<Response> {
    destructure_guard(req, first_prop)
}

/// Destructuring guard for patterns whose first property carries a default
/// (`const { mode = 'upsert' } = req.body`): V8 reports property-read wording
/// instead of the destructure message.
pub(crate) fn body_default_guard(req: &Request, first_prop: &str) -> Option<Response> {
    match &req.parsed_body {
        None | Some(JsVal::Undefined) => Some(error_json(
            500,
            &format!("Cannot read properties of undefined (reading '{first_prop}')"),
        )),
        Some(JsVal::Null) => Some(error_json(
            500,
            &format!("Cannot read properties of null (reading '{first_prop}')"),
        )),
        Some(_) => None,
    }
}

/// `res.status(500).json({success:false,error:message})` + logger.
pub(crate) fn fail500(state: &WebAppState, label: &str, message: &str) -> Response {
    state
        .logger
        .error("WebServer", &format!("{label}: {message}"));
    error_json(500, message)
}


/// Unused import retention for `ok_data` re-export used by submodules.
#[allow(dead_code)]
pub(crate) fn _ok_data(v: Value) -> Response {
    ok_data(v)
}
