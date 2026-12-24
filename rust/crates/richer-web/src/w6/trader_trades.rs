//! `GET /api/trader/:address/trades` (web-server.js:3201-3294) — OQ-5 CLOSED
//! default: replicate the inline legacy baseline verbatim (no EVM validation,
//! `trader_address` equality, `price_outlier=false`, `block_time desc`,
//! PAGE=1000 / MAX_ROWS=10000, 200-batch symbol/platform queries all issued
//! up front (N5), experiments 200-batch serial).
//!
//! The newer `trader-trades.js` service口径 (`wallet = sender||trader`,
//! `id` keyset, `assertEvmAddress`) is deliberately NOT used here (jsOnly).

use std::collections::HashSet;

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::Response;
use crate::js;
use crate::jsjson;
use crate::repo::{self, Query};
use crate::w2::{error_json, json_response};

use super::obj_req;

const PAGE: usize = 1000;
const MAX_ROWS: usize = 10_000;
const BATCH: usize = 200;

fn js_prop_key(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(x) => js::to_string_js(x),
    }
}

fn js_set_key(v: &Value) -> String {
    match v {
        Value::String(s) => format!("s:{s}"),
        _ => format!("j:{}", jsjson::stringify(v)),
    }
}

/// `GET /api/trader/:address/trades`.
pub fn trader_trades(state: &WebAppState, address: &str) -> Response {
    let mut all: Vec<Value> = Vec::new();
    let mut offset: i64 = 0;
    let mut truncated = false;
    loop {
        if all.len() >= MAX_ROWS {
            truncated = true;
            break;
        }
        let q = Query::select(
            "wss_price_ticks",
            "block_time, token_address, trade_type, bnb_amount, price_usd, experiment_id, tx_hash, platform",
        )
        .eq("trader_address", Value::String(address.to_string()))
        .eq("price_outlier", Value::Bool(false))
        .order("block_time", false)
        .range(offset, offset + PAGE as i64 - 1);
        match repo::exec(state.db.as_ref(), q) {
            Ok(resp) => {
                let data = resp.rows;
                if data.is_empty() {
                    break;
                }
                let len = data.len();
                all.extend(data);
                if len < PAGE {
                    break;
                }
                offset += PAGE as i64;
            }
            Err(err) => {
                return error_json(500, &err.message);
            }
        }
    }
    if all.len() > MAX_ROWS {
        all.truncate(MAX_ROWS);
    }
    let trades = all;

    // tokenSet = [...new Set(trades.map(t => t.token_address).filter(Boolean))]
    let mut seen_tokens: HashSet<String> = HashSet::new();
    let mut token_set: Vec<Value> = Vec::new();
    for t in &trades {
        if let Some(v) = t.get("token_address") {
            if js::truthy(v) {
                let key = js_set_key(v);
                if seen_tokens.insert(key) {
                    token_set.push(v.clone());
                }
            }
        }
    }

    // Symbol + platform: 200/batch, all batches issued (Promise.all N5),
    // failures warn and yield [] for that batch.
    let mut symbol_results: Vec<Vec<Value>> = Vec::new();
    for (batch_idx, batch) in token_set.chunks(BATCH).enumerate() {
        let q = Query::select(
            "experiment_tokens",
            "token_address, token_symbol, platform, discovered_at",
        )
        .in_list("token_address", batch.to_vec())
        .order("discovered_at", false);
        match repo::exec(state.db.as_ref(), q) {
            Ok(resp) => symbol_results.push(resp.rows),
            Err(err) => {
                state.logger.warn(
                    "WebServer",
                    &format!(
                        "交易者 symbol 批量查询失败 batchIdx={} {}",
                        batch_idx, err.message
                    ),
                );
                symbol_results.push(Vec::new());
            }
        }
    }
    let mut token_symbols: Map<String, Value> = Map::new();
    let mut token_platforms: Map<String, Value> = Map::new();
    for rows in symbol_results {
        for row in rows {
            let key = js_prop_key(row.get("token_address"));
            if let Some(sym) = row.get("token_symbol") {
                if js::truthy(sym)
                    && !token_symbols.get(&key).map(js::truthy).unwrap_or(false)
                {
                    token_symbols.insert(key.clone(), sym.clone());
                }
            }
            if let Some(platform) = row.get("platform") {
                if js::truthy(platform)
                    && !token_platforms
                        .get(&key)
                        .map(js::truthy)
                        .unwrap_or(false)
                {
                    token_platforms.insert(key, platform.clone());
                }
            }
        }
    }

    // tokenClassifications via PositionAnalysisService.getTokenProfileByAddresses
    // (200/batch, failure → empty map).
    let token_classifications =
        crate::w2::position::get_token_profiles_by_addresses(state, &token_set);

    // experimentInfo: 200/batch serial; errors ignored.
    let mut seen_exps: HashSet<String> = HashSet::new();
    let mut exp_ids: Vec<Value> = Vec::new();
    for t in &trades {
        if let Some(v) = t.get("experiment_id") {
            if js::truthy(v) {
                let key = js_set_key(v);
                if seen_exps.insert(key) {
                    exp_ids.push(v.clone());
                }
            }
        }
    }
    let mut experiment_info: Map<String, Value> = Map::new();
    for chunk in exp_ids.chunks(BATCH) {
        let q = Query::select("experiments", "id, experiment_name, trading_mode")
            .in_list("id", chunk.to_vec());
        let rows = repo::rows(state.db.as_ref(), q).unwrap_or_default();
        for e in rows {
            let key = js_prop_key(e.get("id"));
            let mut info = Map::new();
            if let Some(name) = e.get("experiment_name") {
                info.insert("name".to_string(), name.clone());
            }
            if let Some(mode) = e.get("trading_mode") {
                info.insert("mode".to_string(), mode.clone());
            }
            experiment_info.insert(key, Value::Object(info));
        }
    }

    let out = obj_req(vec![
        ("success", Value::Bool(true)),
        ("traderAddress", Value::String(address.to_string())),
        ("total", Value::from(trades.len() as i64)),
        ("truncated", Value::Bool(truncated)),
        ("tokenSymbols", Value::Object(token_symbols)),
        ("tokenPlatforms", Value::Object(token_platforms)),
        ("tokenClassifications", Value::Object(token_classifications)),
        ("experimentInfo", Value::Object(experiment_info)),
        ("data", Value::Array(trades)),
    ]);
    json_response(200, &out)
}
