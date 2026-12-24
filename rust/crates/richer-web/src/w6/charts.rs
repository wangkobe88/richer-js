//! W6 chart / token global read routes: `/api/ticks`,
//! `/api/tokens/holder-series`, `/api/tokens/price-series`,
//! `/api/token-ticks/info`, `POST /api/tokens/profiles`, and the U read-only
//! `/api/gmgn-wallet-profiles` (spec §8.1/§8.2/§8.3/§8.5/§8.7).

use std::collections::HashSet;

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::services::series::{holder_series, price_series};
use crate::services::js_trim;
use crate::w2::{error_json, qv};
use richer_strategy::strategy::value::JsVal;

use super::obj_req;

const TICKS_COLUMNS: &str = "block_time, block_number, price_usd, price_bnb, bnb_amount, token_amount, trade_type, trader_address, sender_address, tx_hash";
const HOLDER_COLUMNS: &str = "block_time, block_number, log_index, trade_type, token_amount, bnb_amount, sender_address, trader_address";
const PRICE_COLUMNS: &str = "block_time, price_usd";
const SERIES_PAGE: i64 = 5000;
const SERIES_MAX_ROWS: usize = 500_000;

fn js_prop_key(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(x) => js::to_string_js(x),
    }
}

/// `GET /api/ticks` (web-server.js:2792-2850).
pub fn ticks(state: &WebAppState, req: &Request) -> Response {
    let token_address = qv(req, "tokenAddress");
    if !token_address.as_ref().map(js::truthy).unwrap_or(false) {
        return error_json(400, "缺少必需参数: tokenAddress");
    }
    let token_val = token_address.unwrap_or(Value::Null);
    let from = qv(req, "from").filter(js::truthy);
    let to = qv(req, "to").filter(js::truthy);
    let trade_type = qv(req, "tradeType").filter(js::truthy);

    let limit_raw = js::js_parse_int(qv(req, "limit").as_ref(), None);
    let limit = if limit_raw.is_nan() || limit_raw == 0.0 {
        1000.0
    } else {
        limit_raw
    };
    let page_limit = if limit < 5000.0 { limit } else { 5000.0 };
    let offset_raw = js::js_parse_int(qv(req, "offset").as_ref(), None);
    let page_offset = if offset_raw.is_nan() || offset_raw == 0.0 {
        0.0
    } else {
        offset_raw
    };

    let mut q = Query::select_count("wss_price_ticks", TICKS_COLUMNS)
        .eq("token_address", token_val.clone())
        .eq("price_outlier", Value::Bool(false))
        .not_is_null("price_usd")
        .order("block_time", true);
    if let Some(v) = from {
        q = q.gte("block_time", v);
    }
    if let Some(v) = to {
        q = q.lte("block_time", v);
    }
    if let Some(v) = trade_type {
        q = q.eq("trade_type", v);
    }

    let win_sec = js::js_number(qv(req, "withinSeconds").as_ref());
    if win_sec.is_finite() && win_sec > 0.0 {
        // First tick query: error intentionally ignored (JS destructures only
        // `data`; a failed query skips the upper bound silently).
        let first_q = Query::select("wss_price_ticks", "block_time")
            .eq("token_address", token_val.clone())
            .eq("price_outlier", Value::Bool(false))
            .not_is_null("price_usd")
            .order("block_time", true)
            .limit(1);
        let first_tick = match repo::exec(state.db.as_ref(), first_q) {
            Ok(resp) => resp.rows.into_iter().next(),
            Err(_) => None,
        };
        if let Some(row) = first_tick {
            if let Some(bt) = row.get("block_time") {
                if js::truthy(bt) {
                    let base_ms = js::date_get_time(Some(bt));
                    let window_end_ms = base_ms + win_sec * 1000.0;
                    match crate::time_fmt::iso_from_ms(window_end_ms) {
                        Ok(window_end) => {
                            q = q.lte("block_time", Value::String(window_end));
                        }
                        Err(_) => {
                            state
                                .logger
                                .error("WebServer", "获取tick数据失败: Invalid time value");
                            return error_json(500, "Invalid time value");
                        }
                    }
                }
            }
        }
    }

    let range_end = page_offset + page_limit - 1.0;
    q = q.range(page_offset as i64, range_end as i64);

    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => {
            let total = resp.count.unwrap_or(0);
            let pagination = obj_req(vec![
                ("total", Value::from(total)),
                ("limit", js::js_num_value(page_limit)),
                ("offset", js::js_num_value(page_offset)),
            ]);
            let mut out = Map::new();
            out.insert("success".to_string(), Value::Bool(true));
            out.insert("data".to_string(), Value::Array(resp.rows));
            out.insert("pagination".to_string(), pagination);
            crate::w2::json_response(200, &Value::Object(out))
        }
        Err(err) => {
            state
                .logger
                .error("WebServer", &format!("获取tick数据失败: {}", err.message));
            error_json(500, &err.message)
        }
    }
}

#[derive(Clone, Copy)]
enum SeriesKind {
    Holder,
    Price,
}

enum LoopError {
    Db(String),
    Guard(usize),
}

fn fetch_series_rows(
    state: &WebAppState,
    token: &Value,
    kind: SeriesKind,
) -> Result<Vec<Value>, LoopError> {
    let mut rows: Vec<Value> = Vec::new();
    let mut offset: i64 = 0;
    loop {
        let base = match kind {
            SeriesKind::Holder => Query::select_count("wss_price_ticks", HOLDER_COLUMNS)
                .eq("token_address", token.clone())
                .order("block_time", true),
            SeriesKind::Price => Query::select_count("wss_price_ticks", PRICE_COLUMNS)
                .eq("token_address", token.clone())
                .eq("price_outlier", Value::Bool(false))
                .not_is_null("price_usd")
                .order("block_time", true),
        };
        let q = base.range(offset, offset + SERIES_PAGE - 1);
        let resp = module_exec(state, q)?;
        let page = resp.rows;
        let total: Option<i64> = resp.count;
        let page_len = page.len();
        rows.extend(page);
        offset += page_len as i64;
        // Guard order (N4): push → offset → terminate check → MAX_ROWS guard.
        if page_len == 0 || matches!(total, Some(t) if rows.len() as i64 >= t) {
            break;
        }
        if rows.len() > SERIES_MAX_ROWS {
            return Err(LoopError::Guard(rows.len()));
        }
    }
    Ok(rows)
}

fn module_exec(
    state: &WebAppState,
    q: Query,
) -> Result<crate::db::DbResponse, LoopError> {
    repo::exec(state.db.as_ref(), q).map_err(|e| LoopError::Db(e.message))
}

fn guard_response(len: usize) -> Response {
    error_json(
        400,
        &format!("token ticks 行数超护栏 {SERIES_MAX_ROWS}（已拉 {len}），拒绝重建"),
    )
}

/// `GET /api/tokens/holder-series` (web-server.js:3036-3084).
pub fn holder_series_route(state: &WebAppState, req: &Request) -> Response {
    let token = qv(req, "tokenAddress");
    if !token.as_ref().map(js::truthy).unwrap_or(false) {
        return error_json(400, "缺少必需参数: tokenAddress");
    }
    let token_val = token.unwrap_or(Value::Null);
    let rows = match fetch_series_rows(state, &token_val, SeriesKind::Holder) {
        Ok(rows) => rows,
        Err(LoopError::Guard(len)) => return guard_response(len),
        Err(LoopError::Db(msg)) => {
            state
                .logger
                .error("WebServer", &format!("holder-series 重建失败: {msg}"));
            return error_json(500, &msg);
        }
    };
    let series = holder_series(&rows, None, None);
    state.logger.info(
        "WebServer",
        &format!(
            "holder-series 重建: {} rows={} points={} holders={}",
            js::to_string_js(&token_val),
            series.total_rows,
            series.points.len(),
            series.holders
        ),
    );
    let meta = obj_req(vec![
        ("totalRows", Value::from(series.total_rows as i64)),
        ("holders", Value::from(series.holders)),
    ]);
    let mut out = Map::new();
    out.insert("success".to_string(), Value::Bool(true));
    out.insert("data".to_string(), Value::Array(series.points));
    out.insert("meta".to_string(), meta);
    crate::w2::json_response(200, &Value::Object(out))
}

/// `GET /api/tokens/price-series` (web-server.js:3089-3138).
pub fn price_series_route(state: &WebAppState, req: &Request) -> Response {
    let token = qv(req, "tokenAddress");
    if !token.as_ref().map(js::truthy).unwrap_or(false) {
        return error_json(400, "缺少必需参数: tokenAddress");
    }
    let token_val = token.unwrap_or(Value::Null);
    let rows = match fetch_series_rows(state, &token_val, SeriesKind::Price) {
        Ok(rows) => rows,
        Err(LoopError::Guard(len)) => return guard_response(len),
        Err(LoopError::Db(msg)) => {
            state
                .logger
                .error("WebServer", &format!("price-series 重建失败: {msg}"));
            return error_json(500, &msg);
        }
    };
    let series = price_series(&rows, None);
    state.logger.info(
        "WebServer",
        &format!(
            "price-series 重建: {} rows={} points={}",
            js::to_string_js(&token_val),
            series.total_rows,
            series.points.len()
        ),
    );
    let meta = obj_req(vec![("totalRows", Value::from(series.total_rows as i64))]);
    let mut out = Map::new();
    out.insert("success".to_string(), Value::Bool(true));
    out.insert("data".to_string(), Value::Array(series.points));
    out.insert("meta".to_string(), meta);
    crate::w2::json_response(200, &Value::Object(out))
}

/// `GET /api/token-ticks/info` (web-server.js:3142-3164).
pub fn token_ticks_info(state: &WebAppState, req: &Request) -> Response {
    let token = qv(req, "token");
    if !token.as_ref().map(js::truthy).unwrap_or(false) {
        return error_json(400, "缺少必需参数: token");
    }
    let token_val = token.unwrap_or(Value::Null);
    let q = Query::select(
        "experiment_tokens",
        "token_address, token_symbol, creator_address, platform, blockchain, discovered_at, experiment_id",
    )
    .eq("token_address", token_val)
    .order("discovered_at", false)
    .limit(1);
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => {
            let data = resp.rows.into_iter().next().unwrap_or(Value::Null);
            crate::w2::ok_data(data)
        }
        Err(err) => {
            state
                .logger
                .error("WebServer", &format!("获取代币信息失败: {}", err.message));
            error_json(500, &err.message)
        }
    }
}

/// `POST /api/tokens/profiles` (web-server.js:3009-3030).
pub fn token_profiles(state: &WebAppState, req: &Request) -> Response {
    let raw: Vec<JsVal> = match &req.parsed_body {
        Some(JsVal::Object(entries)) => match entries
            .iter()
            .find(|(k, _)| k == "addresses")
            .map(|(_, v)| v)
        {
            Some(JsVal::Array(items)) => items.to_vec(),
            _ => Vec::new(),
        },
        _ => Vec::new(),
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut deduped: Vec<String> = Vec::new();
    for item in raw {
        if let JsVal::String(s) = item {
            if !s.is_empty() && seen.insert(s.clone()) {
                deduped.push(s);
            }
        }
    }
    let mut addresses: Vec<String> = Vec::new();
    for s in deduped {
        let t = js_trim(&s);
        if !t.is_empty() {
            addresses.push(t.to_string());
            if addresses.len() >= 2000 {
                break;
            }
        }
    }
    if addresses.is_empty() {
        let out = obj_req(vec![
            ("success", Value::Bool(true)),
            ("data", Value::Object(Map::new())),
            ("count", Value::from(0)),
        ]);
        return crate::w2::json_response(200, &out);
    }

    // `ExperimentDataService.getTokenProfilesByAddresses`: 200/batch, any
    // batch error → empty map (error swallowed, never 500).
    let mut profile_map: Map<String, Value> = Map::new();
    let mut failed = false;
    for chunk in addresses.chunks(200) {
        let vals: Vec<Value> = chunk.iter().map(|a| Value::String(a.clone())).collect();
        let q = Query::select(
            "token_profiles",
            "token_address, category, peak_mcap_usd, max_change_percent, final_change_percent, classifier_version",
        )
        .in_list("token_address", vals);
        match repo::rows(state.db.as_ref(), q) {
            Ok(rows) => {
                for r in rows {
                    let key = js_prop_key(r.get("token_address"));
                    profile_map.insert(key, r);
                }
            }
            Err(err) => {
                state
                    .logger
                    .error("DataService", &format!("查询代币分类失败: {}", err.message));
                failed = true;
                break;
            }
        }
    }
    if failed {
        profile_map = Map::new();
    }

    let mut data: Map<String, Value> = Map::new();
    for (addr, p) in &profile_map {
        let max_change = match p.get("max_change_percent") {
            None | Some(Value::Null) => Value::Null,
            Some(v) => v.clone(),
        };
        let category = match p.get("category") {
            None | Some(Value::Null) => Value::Null,
            Some(v) => v.clone(),
        };
        let mut entry = Map::new();
        entry.insert("max_change_percent".to_string(), max_change);
        entry.insert("category".to_string(), category);
        data.insert(addr.clone(), Value::Object(entry));
    }
    let count = data.len();
    let out = obj_req(vec![
        ("success", Value::Bool(true)),
        ("data", Value::Object(data)),
        ("count", Value::from(count as i64)),
    ]);
    crate::w2::json_response(200, &out)
}

fn is_lower_evm_addr(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..]
            .iter()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
}

/// `GET /api/gmgn-wallet-profiles` (web-server.js:2277-2298; U read-only).
pub fn gmgn_wallet_profiles(state: &WebAppState, req: &Request) -> Response {
    let wallets_val = qv(req, "wallets");
    let raw = match &wallets_val {
        Some(v) if js::truthy(v) => js::to_string_js(v),
        _ => String::new(),
    };
    let mut list: Vec<String> = Vec::new();
    for part in raw.split(',') {
        let w = js_trim(part).to_lowercase();
        if is_lower_evm_addr(&w) {
            list.push(w);
        }
    }
    if list.is_empty() {
        return error_json(400, "wallets 参数缺失或非法");
    }
    if list.len() > 100 {
        return error_json(400, "单次最多 100 个钱包");
    }
    let vals: Vec<Value> = list.iter().map(|w| Value::String(w.clone())).collect();
    let q = Query::select(
        "gmgn_wallet_profiles",
        "address, tags, created_at_sec, stats_period, buy_count, sell_count, token_num, realized_profit, winrate",
    )
    .in_list("address", vals);
    match repo::rows(state.db.as_ref(), q) {
        Ok(rows) => {
            let mut profiles: Map<String, Value> = Map::new();
            for p in rows {
                if p.is_null() {
                    let msg = "Cannot read properties of null (reading 'address')";
                    state
                        .logger
                        .error("WebServer", &format!("GMGN 钱包画像批量查询失败: {msg}"));
                    return error_json(500, msg);
                }
                let key = js_prop_key(p.get("address")).to_lowercase();
                profiles.insert(key, p);
            }
            crate::w2::ok_data(Value::Object(profiles))
        }
        Err(err) => {
            let msg = format!("画像查询失败: {}", err.message);
            state
                .logger
                .error("WebServer", &format!("GMGN 钱包画像批量查询失败: {msg}"));
            error_json(500, &msg)
        }
    }
}
