//! W6 routes: charts & token global reads (spec §8, 13 routes: 2 pages already
//! registered in `pages.rs` + 11 API routes). JS baseline `093732b3`
//! `src/web-server.js:2772-3294` + `BuyPointSetService.js` +
//! `holder-series.js` / `price-series.js`.

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::w2::{error_json, is_get, match_pattern, route_params};

pub mod buy_point_sets;
pub mod charts;
pub mod rosters;
pub mod trader_trades;
pub mod token_lifecycle;
pub mod token_tax;

/// Build a JSON object preserving insertion order.
pub fn obj_req(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

/// `console` error response envelope (`{success:false,error:<msg>}`).
pub fn error_msg(status: u16, message: &str) -> Response {
    error_json(status, message)
}

/// W6 dispatch in baseline registration order. Returns `None` when no W6
/// route matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        if match_pattern(path, &["api", "buy-point-sets"]).is_some() {
            return Some(buy_point_sets::list_sets(state));
        }
        if match_pattern(path, &["api", "buy-point-set"]).is_some() {
            return Some(buy_point_sets::get_set(state, req));
        }
        if match_pattern(path, &["api", "ticks"]).is_some() {
            return Some(charts::ticks(state, req));
        }
        if match_pattern(path, &["api", "rosters", "famous-wallets"]).is_some() {
            return Some(rosters::famous_wallets(state));
        }
        if match_pattern(path, &["api", "rosters", "smart-money-wallets"]).is_some() {
            return Some(rosters::smart_money_wallets(state));
        }
        if match_pattern(path, &["api", "rosters", "arb-bot-wallets"]).is_some() {
            return Some(rosters::arb_bot_wallets(state));
        }
        if let Some(resp) = token_lifecycle::route(state, req) {
            return Some(resp);
        }
        if match_pattern(path, &["api", "tokens", "tax"]).is_some() {
            return Some(token_tax::tokens_tax(state, req));
        }
        if match_pattern(path, &["api", "tokens", "holder-series"]).is_some() {
            return Some(charts::holder_series_route(state, req));
        }
        if match_pattern(path, &["api", "tokens", "price-series"]).is_some() {
            return Some(charts::price_series_route(state, req));
        }
        if match_pattern(path, &["api", "token-ticks", "info"]).is_some() {
            return Some(charts::token_ticks_info(state, req));
        }
        if match_pattern(path, &["api", "gmgn-wallet-profiles"]).is_some() {
            return Some(charts::gmgn_wallet_profiles(state, req));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "trader", ":address", "trades"]))
        {
            return Some(trader_trades::trader_trades(state, &p[0]));
        }
    }

    if req.method_is("POST") {
        if match_pattern(path, &["api", "tokens", "profiles"]).is_some() {
            return Some(charts::token_profiles(state, req));
        }
    }

    None
}
