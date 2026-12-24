//! AVE proxy routes (spec §10.2, `web-server.js:3422-3974`).
//!
//! All external calls go through the injected `AveHttp` trait; no route here
//! touches the network directly.

use serde_json::{Map, Value};

use super::{body_guard, body_or, body_val, fail500, obj_req};
use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::services::ave_client::base::jsval_json;
use crate::services::ave_client::{AveClient, AveError};
use crate::services::wallet_analysis::{env_ave_key, resolve_ave_config};
use crate::w2::{error_json, json_response, ok_data, qv};
use richer_strategy::strategy::value::JsVal;

fn body_client(
    state: &WebAppState,
    api_key_prop: &JsVal,
    base_url_prop: &JsVal,
    fixed_timeout_ms: Option<u64>,
) -> AveClient {
    let (cfg_base, cfg_timeout) = resolve_ave_config(&state.default_config);
    let base_url = if base_url_prop.js_truthy() {
        base_url_prop.js_to_string()
    } else {
        cfg_base
    };
    let api_key = if api_key_prop.js_truthy() {
        Some(api_key_prop.js_to_string())
    } else {
        env_ave_key(&state.env)
    };
    let timeout = fixed_timeout_ms.unwrap_or(cfg_timeout);
    AveClient::new(state.ave_http.clone(), base_url, timeout, api_key)
}

fn array_from(value: Value, label: &str) -> Result<Vec<Value>, String> {
    match value {
        Value::Array(items) => Ok(items),
        other => Err(format!("{label}: expected array, got {other}")),
    }
}

fn ave_err(err: AveError) -> String {
    err.message
}

fn ok_data_http(state: &WebAppState, label: &str, result: Result<Value, String>) -> Response {
    match result {
        Ok(data) => ok_data(data),
        Err(message) => fail500(state, label, &message),
    }
}

fn ok_count_list(
    state: &WebAppState,
    label: &str,
    result: Result<Value, String>,
    list_key: &str,
) -> Response {
    match result {
        Ok(value) => match array_from(value, list_key) {
            Ok(items) => {
                let count = Value::from(items.len() as i64);
                ok_data(obj_req(vec![("count", count), (list_key, Value::Array(items))]))
            }
            Err(message) => fail500(state, label, &message),
        },
        Err(message) => fail500(state, label, &message),
    }
}

/// `GET /api/platform/tokens` (web-server.js:3422).
pub fn platform_tokens(state: &WebAppState, req: &Request) -> Response {
    let tag = match qv(req, "tag") {
        Some(v) => v,
        None => Value::Null,
    };
    let chain = qv(req, "chain").unwrap_or_else(|| Value::String("bsc".to_string()));
    let limit_raw = qv(req, "limit").unwrap_or_else(|| Value::from(100));
    let orderby = qv(req, "orderby").unwrap_or_else(|| Value::String("created_at".to_string()));
    if !js::truthy(&tag) {
        return error_json(400, "tag 参数是必需的");
    }
    let api_key = match env_ave_key(&state.env) {
        Some(k) => k,
        None => return error_json(500, "AVE_API_KEY 未配置"),
    };
    let (base_url, timeout_ms) = resolve_ave_config(&state.default_config);
    let client = AveClient::new(state.ave_http.clone(), base_url, timeout_ms, Some(api_key));
    let limit_num = js::js_parse_int(Some(&limit_raw), None);
    let tag_jv = JsVal::from_json_value(&tag);
    let chain_jv = JsVal::from_json_value(&chain);
    let limit_jv = JsVal::Number(limit_num);
    let orderby_jv = JsVal::from_json_value(&orderby);
    match client.get_platform_tokens(&tag_jv, Some(&chain_jv), Some(&limit_jv), Some(&orderby_jv)) {
        Ok(value) => match array_from(value, "tokens") {
            Ok(tokens) => {
                let count = Value::from(tokens.len() as i64);
                let request_params = obj_req(vec![
                    ("tag", tag),
                    ("chain", chain),
                    ("limit", limit_raw),
                    ("orderby", orderby),
                ]);
                json_response(
                    200,
                    &obj_req(vec![
                        ("success", Value::Bool(true)),
                        ("tokens", Value::Array(tokens)),
                        ("count", count),
                        ("requestParams", request_params),
                    ]),
                )
            }
            Err(message) => fail500(state, "获取平台标签代币失败", &message),
        },
        Err(err) => fail500(state, "获取平台标签代币失败", &ave_err(err)),
    }
}

/// `POST /api/ave-tx/swap` (3470).
pub fn tx_swap(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let pair_id = body_val(req, "pairId");
    let limit = body_or(req, "limit", JsVal::Number(10.0));
    let sort = body_or(req, "sort", JsVal::str("asc"));
    let from_time = body_or(req, "fromTime", JsVal::Null);
    let to_time = body_or(req, "toTime", JsVal::Null);
    let client = body_client(state, &api_key, &base_url, None);
    let result = client
        .get_swap_transactions(
            &pair_id,
            Some(&limit),
            Some(&from_time),
            Some(&to_time),
            Some(&sort),
        )
        .map_err(ave_err);
    ok_count_list(state, "获取交换交易记录失败", result, "transactions")
}

/// `POST /api/ave-tx/liquidity` (3502).
pub fn tx_liquidity(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let pair_id = body_val(req, "pairId");
    let limit = body_or(req, "limit", JsVal::Number(10.0));
    let ltype = body_or(req, "type", JsVal::str("all"));
    let client = body_client(state, &api_key, &base_url, None);
    let asc = JsVal::str("asc");
    let result = client
        .get_liquidity_transactions(
            &pair_id,
            Some(&limit),
            None,
            None,
            Some(&asc),
            Some(&ltype),
        )
        .map_err(ave_err);
    ok_count_list(state, "获取流动性变化记录失败", result, "transactions")
}

/// `POST /api/ave-tx/address` (3534).
pub fn tx_address(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let wallet = body_val(req, "walletAddress");
    let chain = body_val(req, "chain");
    let token = body_val(req, "tokenAddress");
    let page_size = body_or(req, "pageSize", JsVal::Number(50.0));
    let client = body_client(state, &api_key, &base_url, None);
    match client.get_address_transactions(
        &wallet,
        &chain,
        &token,
        None,
        None,
        Some(&page_size),
        None,
    ) {
        Ok(result) => {
            let transactions = result
                .get("transactions")
                .cloned()
                .unwrap_or(Value::Array(Vec::new()));
            let count = match &transactions {
                Value::Array(items) => Value::from(items.len() as i64),
                _ => Value::from(0),
            };
            let has_more = result
                .get("has_more")
                .cloned()
                .unwrap_or(Value::Bool(false));
            let next_cursor = result
                .get("next_cursor")
                .cloned()
                .unwrap_or(Value::Null);
            ok_data(obj_req(vec![
                ("count", count),
                ("hasMore", has_more),
                ("nextCursor", next_cursor),
                ("transactions", transactions),
            ]))
        }
        Err(err) => fail500(state, "获取地址交易记录失败", &ave_err(err)),
    }
}

/// `POST /api/ave-token/search` (3568).
pub fn token_search(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let keyword = body_val(req, "keyword");
    let chain = body_or(req, "chain", JsVal::Null);
    let limit = body_or(req, "limit", JsVal::Number(50.0));
    let orderby = body_or(req, "orderby", JsVal::Null);
    if !keyword.js_truthy() {
        return error_json(400, "搜索关键词不能为空");
    }
    let client = body_client(state, &api_key, &base_url, Some(30_000));
    match client.search_tokens(&keyword, Some(&chain), Some(&limit), Some(&orderby)) {
        Ok(value) => match array_from(value, "tokens") {
            Ok(tokens) => {
                let count = Value::from(tokens.len() as i64);
                ok_data(obj_req(vec![
                    ("keyword", jsval_json(&keyword)),
                    ("chain", jsval_json(&chain)),
                    ("count", count),
                    ("tokens", Value::Array(tokens)),
                ]))
            }
            Err(message) => fail500(state, "搜索代币失败", &message),
        },
        Err(err) => fail500(state, "搜索代币失败", &ave_err(err)),
    }
}

/// `POST /api/ave-token/platform` (3610).
pub fn token_platform(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let tag = body_val(req, "tag");
    let chain = body_or(req, "chain", JsVal::str("bsc"));
    let limit = body_or(req, "limit", JsVal::Number(100.0));
    let orderby = body_or(req, "orderby", JsVal::str("created_at"));
    let client = body_client(state, &api_key, &base_url, None);
    match client.get_platform_tokens(&tag, Some(&chain), Some(&limit), Some(&orderby)) {
        Ok(value) => match array_from(value, "tokens") {
            Ok(tokens) => {
                let count = Value::from(tokens.len() as i64);
                let mut data = Map::new();
                if !matches!(tag, JsVal::Undefined) {
                    data.insert("tag".to_string(), jsval_json(&tag));
                }
                data.insert("chain".to_string(), jsval_json(&chain));
                data.insert("count".to_string(), count);
                data.insert("tokens".to_string(), Value::Array(tokens));
                ok_data(Value::Object(data))
            }
            Err(message) => fail500(state, "获取平台代币列表失败", &message),
        },
        Err(err) => fail500(state, "获取平台代币列表失败", &ave_err(err)),
    }
}

/// `POST /api/ave-token/detail` (3633).
pub fn token_detail(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let token_id = body_val(req, "tokenId");
    if !token_id.js_truthy() {
        return error_json(400, "tokenId不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    ok_data_http(
        state,
        "获取代币详情失败",
        client
            .get_token_detail(&token_id)
            .map_err(ave_err),
    )
}

/// `POST /api/ave-token/prices` (3660).
pub fn token_prices(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let token_ids = body_val(req, "tokenIds");
    let tvl_min = body_or(req, "tvlMin", JsVal::Number(1000.0));
    let tx_min = body_or(req, "tx24hVolumeMin", JsVal::Number(0.0));
    let invalid = !token_ids.js_truthy()
        || !matches!(token_ids, JsVal::Array(_))
        || matches!(&token_ids, JsVal::Array(items) if items.is_empty());
    if invalid {
        return error_json(400, "tokenIds必须是非空数组");
    }
    let client = body_client(state, &api_key, &base_url, None);
    match client.get_token_prices(&token_ids, Some(&tvl_min), Some(&tx_min)) {
        Ok(prices) => {
            let count = match &prices {
                Value::Object(map) => map.len() as i64,
                _ => 0,
            };
            ok_data(obj_req(vec![
                ("count", Value::from(count)),
                ("prices", prices),
            ]))
        }
        Err(err) => fail500(state, "批量获取代币价格失败", &ave_err(err)),
    }
}

/// `POST /api/ave-token/top-holders` (3687).
pub fn token_top_holders(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let token_id = body_val(req, "tokenId");
    let limit = body_or(req, "limit", JsVal::Number(100.0));
    if !token_id.js_truthy() {
        return error_json(400, "tokenId不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    let result = client
        .get_token_top100_holders(&token_id, Some(&limit))
        .map_err(ave_err);
    ok_count_list(state, "获取TOP100持有者失败", result, "holders")
}

/// `POST /api/ave-token/contract-risk` (3714).
pub fn token_contract_risk(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let token_id = body_val(req, "tokenId");
    if !token_id.js_truthy() {
        return error_json(400, "tokenId不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    ok_data_http(
        state,
        "获取合约风险信息失败",
        client.get_contract_risk(&token_id).map_err(ave_err),
    )
}

/// `POST /api/ave-kline/data` (3743).
pub fn kline_data(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let token_id = body_val(req, "tokenId");
    let interval = body_or(req, "interval", JsVal::Number(1.0));
    let limit = body_or(req, "limit", JsVal::Number(100.0));
    if !token_id.js_truthy() {
        return error_json(400, "tokenId不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    ok_data_http(
        state,
        "获取K线数据失败",
        client
            .get_kline_data_by_token(&token_id, Some(&interval), Some(&limit))
            .map_err(ave_err),
    )
}

/// `POST /api/ave-kline/latest-price` (3770).
pub fn kline_latest_price(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let token_id = body_val(req, "tokenId");
    if !token_id.js_truthy() {
        return error_json(400, "tokenId不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    ok_data_http(
        state,
        "获取最新价格失败",
        client.get_latest_price_by_token(&token_id).map_err(ave_err),
    )
}

/// `POST /api/ave-wallet/pnl` (3799).
pub fn wallet_pnl(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let wallet = body_val(req, "walletAddress");
    let chain = body_val(req, "chain");
    let token = body_val(req, "tokenAddress");
    let from_time = body_or(req, "fromTime", JsVal::Number(-1.0));
    let to_time = body_or(req, "toTime", JsVal::Number(-1.0));
    let page_size = body_or(req, "pageSize", JsVal::Number(100.0));
    let last_id = body_or(req, "lastId", JsVal::Null);
    if !wallet.js_truthy() {
        return error_json(400, "walletAddress不能为空");
    }
    if !chain.js_truthy() {
        return error_json(400, "chain不能为空");
    }
    if !token.js_truthy() {
        return error_json(400, "tokenAddress不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    ok_data_http(
        state,
        "获取钱包盈亏失败",
        client
            .get_wallet_pnl(
                &wallet,
                &chain,
                &token,
                Some(&from_time),
                Some(&to_time),
                Some(&page_size),
                Some(&last_id),
            )
            .map_err(ave_err),
    )
}

/// `POST /api/ave-wallet/info` (3832).
pub fn wallet_info(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let wallet = body_val(req, "walletAddress");
    let chain = body_val(req, "chain");
    if !wallet.js_truthy() {
        return error_json(400, "walletAddress不能为空");
    }
    if !chain.js_truthy() {
        return error_json(400, "chain不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    ok_data_http(
        state,
        "获取钱包信息失败",
        client.get_wallet_info(&wallet, &chain).map_err(ave_err),
    )
}

/// `POST /api/ave-wallet/tokens` (3862).
pub fn wallet_tokens(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let wallet = body_val(req, "walletAddress");
    let chain = body_val(req, "chain");
    let sort = body_or(req, "sort", JsVal::str("profit_usd"));
    let sort_dir = body_or(req, "sortDir", JsVal::str("desc"));
    let hide_sold = body_or(req, "hideSold", JsVal::Bool(false));
    let hide_small = body_or(req, "hideSmall", JsVal::Bool(false));
    let page_size = body_or(req, "pageSize", JsVal::Number(100.0));
    let page_no = body_or(req, "pageNo", JsVal::Number(1.0));
    if !wallet.js_truthy() {
        return error_json(400, "walletAddress不能为空");
    }
    if !chain.js_truthy() {
        return error_json(400, "chain不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    let result = client
        .get_wallet_tokens(
            &wallet,
            &chain,
            Some(&sort),
            Some(&sort_dir),
            Some(&hide_sold),
            Some(&hide_small),
            Some(&page_size),
            Some(&page_no),
        )
        .map_err(ave_err);
    ok_count_list(state, "获取钱包持仓代币失败", result, "tokens")
}

/// `POST /api/ave-wallet/smart-wallets` (3892).
pub fn wallet_smart_wallets(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "apiKey") {
        return resp;
    }
    let api_key = body_val(req, "apiKey");
    let base_url = body_val(req, "baseURL");
    let chain = body_val(req, "chain");
    let sort = body_or(req, "sort", JsVal::str("total_profit"));
    let sort_dir = body_or(req, "sortDir", JsVal::str("desc"));
    if !chain.js_truthy() {
        return error_json(400, "chain不能为空");
    }
    let client = body_client(state, &api_key, &base_url, None);
    let result = client
        .get_smart_wallets(&chain, Some(&sort), Some(&sort_dir))
        .map_err(ave_err);
    ok_count_list(state, "获取智能钱包列表失败", result, "wallets")
}

/// `POST /api/wallet/query` (3926).
pub fn wallet_query(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "walletAddress") {
        return resp;
    }
    let wallet = body_val(req, "walletAddress");
    let chain = body_val(req, "chain");
    if !wallet.js_truthy() {
        return error_json(400, "钱包地址不能为空");
    }
    if !chain.js_truthy() {
        return error_json(400, "区块链不能为空");
    }
    let (base_url, _) = resolve_ave_config(&state.default_config);
    let client = AveClient::new(
        state.ave_http.clone(),
        base_url,
        30_000,
        env_ave_key(&state.env),
    );
    let info_res = client.get_wallet_info(&wallet, &chain);
    let balance_sort = JsVal::str("balance_usd");
    let desc = JsVal::str("desc");
    let tokens_res = client.get_wallet_tokens(
        &wallet,
        &chain,
        Some(&balance_sort),
        Some(&desc),
        None,
        None,
        None,
        None,
    );
    match (info_res, tokens_res) {
        (Ok(info), Ok(tokens)) => {
            let raw = obj_req(vec![
                ("walletInfo", info.clone()),
                ("tokens", tokens.clone()),
            ]);
            ok_data(obj_req(vec![
                ("walletInfo", info),
                ("tokens", tokens),
                ("raw", raw),
            ]))
        }
        (Err(err), _) => {
            let msg = if err.message.is_empty() {
                "查询失败".to_string()
            } else {
                err.message
            };
            fail500(state, "钱包查询失败", &msg)
        }
        (_, Err(err)) => {
            let msg = if err.message.is_empty() {
                "查询失败".to_string()
            } else {
                err.message
            };
            fail500(state, "钱包查询失败", &msg)
        }
    }
}
