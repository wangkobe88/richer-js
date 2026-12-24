//! `AveTokenAPI` mapping (`src/core/ave-api/token-api.js:84-741`).

use serde_json::Value;

use super::base::{
    entries_of, field_int_or_zero, field_or, field_str, js_rel_gt, js_strict_num_eq,
    js_truthy_opt, jsval_length, obj_req, prop_of, prop_or, require_array, require_keyword,
};
use super::{arg_or_default, body_jv, data_or, js_object_ordered, AveClient, AveError};
use richer_strategy::strategy::value::JsVal;

fn js_string_value(v: &JsVal) -> String {
    v.js_to_string()
}

impl AveClient {
    /// `getPlatformTokens(tag, chain='bsc', limit=100, orderby='created_at')`.
    pub fn get_platform_tokens(
        &self,
        tag: &JsVal,
        chain: Option<&JsVal>,
        limit: Option<&JsVal>,
        orderby: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        let chain = arg_or_default(chain, JsVal::str("bsc"));
        let limit = arg_or_default(limit, JsVal::Number(100.0));
        let orderby = arg_or_default(orderby, JsVal::str("created_at"));
        let mut params: Vec<(String, JsVal)> = Vec::new();
        if tag.js_truthy() {
            params.push(("tag".to_string(), tag.clone()));
        }
        if chain.js_truthy() {
            params.push(("chain".to_string(), chain));
        }
        if !js_strict_num_eq(&limit, 100.0) {
            params.push(("limit".to_string(), limit));
        }
        if orderby.js_truthy() {
            params.push(("orderby".to_string(), orderby));
        }
        let result = self.execute("GET", "/v2/tokens/platform", &params, None)?;
        let data = data_or(&result, Value::Array(Vec::new()))?;
        let items = require_array(&data, "data")?;
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            out.push(map_platform_token(item)?);
        }
        Ok(Value::Array(out))
    }

    /// `getTokenDetail(tokenId)`.
    pub fn get_token_detail(&self, token_id: &JsVal) -> Result<Value, AveError> {
        if !token_id.js_truthy() {
            return Err(AveError::plain("tokenId不能为空"));
        }
        let path = format!("/v2/tokens/{}", js_string_value(token_id));
        let result = self.execute("GET", &path, &[], None)?;
        let data = data_or(&result, obj_req(vec![]))?;
        let token_data = prop_or(&data, "token", obj_req(vec![]))?;
        let pairs_data = prop_or(&data, "pairs", Value::Array(Vec::new()))?;
        let pairs_items = require_array(&pairs_data, "pairsData")?;
        let token = map_detail_token(&token_data)?;
        let mut pairs = Vec::with_capacity(pairs_items.len());
        for pair in pairs_items {
            pairs.push(map_detail_pair(pair)?);
        }
        let is_audited = match prop_of(&data, "is_audited")? {
            Some(v) => super::base::parse_int_or_zero(Some(&v)),
            None => Value::from(0),
        };
        Ok(obj_req(vec![
            ("token", token),
            ("pairs", Value::Array(pairs)),
            ("is_audited", is_audited),
        ]))
    }

    /// `getTokenPrices(tokenIds, tvlMin=1000, tx24hVolumeMin=0)`.
    pub fn get_token_prices(
        &self,
        token_ids: &JsVal,
        tvl_min: Option<&JsVal>,
        tx24h_volume_min: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        if !token_ids.js_truthy() {
            return Err(AveError::plain("tokenIds不能为空"));
        }
        if let Some(len) = jsval_length(token_ids) {
            if len.js_strict_eq(&JsVal::Number(0.0)) {
                return Err(AveError::plain("tokenIds不能为空"));
            }
            if js_rel_gt(&len, &JsVal::Number(200.0)) {
                return Err(AveError::plain("tokenIds不能超过200个"));
            }
        }
        let tvl_min = arg_or_default(tvl_min, JsVal::Number(1000.0));
        let tx_min = arg_or_default(tx24h_volume_min, JsVal::Number(0.0));
        let body = obj_req(vec![
            ("token_ids", body_jv(token_ids)),
            ("tvl_min", body_jv(&tvl_min)),
            ("tx_24h_volume_min", body_jv(&tx_min)),
        ]);
        let result = self.execute("POST", "/v2/tokens/price", &[], Some(body))?;
        let data_section = data_or(&result, obj_req(vec![]))?;
        let entries = entries_of(&data_section)?;
        let mut prices: Vec<(String, Value)> = Vec::with_capacity(entries.len());
        for (token_id_key, price_data) in entries {
            let mut fields: Vec<(&str, Value)> = Vec::new();
            fields.push((
                "current_price_usd",
                field_or(&price_data, "current_price_usd", Value::String(String::new()))?,
            ));
            fields.push((
                "price_change_1d",
                field_or(&price_data, "price_change_1d", Value::String(String::new()))?,
            ));
            fields.push((
                "price_change_24h",
                field_or(&price_data, "price_change_24h", Value::String(String::new()))?,
            ));
            fields.push(("tvl", field_or(&price_data, "tvl", Value::String(String::new()))?));
            fields.push(("fdv", field_or(&price_data, "fdv", Value::String(String::new()))?));
            fields.push((
                "market_cap",
                field_or(&price_data, "market_cap", Value::String(String::new()))?,
            ));
            fields.push((
                "tx_volume_u_24h",
                field_or(&price_data, "tx_volume_u_24h", Value::String(String::new()))?,
            ));
            fields.push(("holders", field_or(&price_data, "holders", Value::from(0))?));
            fields.push((
                "token_id",
                field_or(&price_data, "token_id", Value::String(token_id_key.clone()))?,
            ));
            fields.push((
                "updated_at",
                field_or(&price_data, "updated_at", Value::from(0))?,
            ));
            prices.push((token_id_key, obj_req(fields)));
        }
        Ok(js_object_ordered(prices))
    }

    /// `getTokenTop100Holders(tokenId, limit=100)`.
    pub fn get_token_top100_holders(
        &self,
        token_id: &JsVal,
        limit: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        if !token_id.js_truthy() {
            return Err(AveError::plain("tokenId不能为空"));
        }
        let limit = arg_or_default(limit, JsVal::Number(100.0));
        if js_rel_gt(&limit, &JsVal::Number(100.0)) {
            return Err(AveError::plain("limit不能超过100"));
        }
        let mut params: Vec<(String, JsVal)> = Vec::new();
        if !js_strict_num_eq(&limit, 100.0) {
            params.push(("limit".to_string(), limit));
        }
        let path = format!("/v2/tokens/top100/{}", js_string_value(token_id));
        let result = self.execute("GET", &path, &params, None)?;
        let data = data_or(&result, Value::Array(Vec::new()))?;
        if let Value::Array(items) = &data {
            let mut out = Vec::with_capacity(items.len());
            for holder in items {
                out.push(map_holder(holder)?);
            }
            return Ok(Value::Array(out));
        }
        let holders = prop_of(&data, "holders")?;
        if let Some(Value::Array(items)) = holders.as_ref() {
            let mut out = Vec::with_capacity(items.len());
            for holder in items {
                out.push(map_holder(holder)?);
            }
            return Ok(Value::Array(out));
        }
        Ok(Value::Array(Vec::new()))
    }

    /// `getContractRisk(tokenId)`.
    pub fn get_contract_risk(&self, token_id: &JsVal) -> Result<Value, AveError> {
        if !token_id.js_truthy() {
            return Err(AveError::plain("tokenId不能为空"));
        }
        let path = format!("/v2/contracts/{}", js_string_value(token_id));
        let result = self.execute("GET", &path, &[], None)?;
        let data = data_or(&result, obj_req(vec![]))?;
        map_contract_risk(&data)
    }

    /// `searchTokens(keyword, chain=null, limit=100, orderby=null)`.
    pub fn search_tokens(
        &self,
        keyword: &JsVal,
        chain: Option<&JsVal>,
        limit: Option<&JsVal>,
        orderby: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        let trimmed = require_keyword(keyword)?;
        let chain = arg_or_default(chain, JsVal::Null);
        let limit = arg_or_default(limit, JsVal::Number(100.0));
        let orderby = arg_or_default(orderby, JsVal::Null);
        if js_rel_gt(&limit, &JsVal::Number(300.0)) {
            return Err(AveError::plain("limit不能超过300"));
        }
        let mut params: Vec<(String, JsVal)> = Vec::new();
        params.push(("keyword".to_string(), JsVal::String(trimmed)));
        if chain.js_truthy() {
            params.push(("chain".to_string(), chain));
        }
        if !js_strict_num_eq(&limit, 100.0) {
            params.push(("limit".to_string(), limit));
        }
        if orderby.js_truthy() {
            params.push(("orderby".to_string(), orderby));
        }
        let result = self.execute("GET", "/v2/tokens", &params, None)?;
        let tokens_data = data_or(&result, Value::Array(Vec::new()))?;
        let items = require_array(&tokens_data, "tokens")?;
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            out.push(map_search_token(item)?);
        }
        Ok(Value::Array(out))
    }
}

fn map_platform_token(item: &Value) -> Result<Value, AveError> {
    let empty = Value::String(String::new());
    let zero = || Value::from(0);
    let fields: Vec<(&str, Value)> = vec![
        ("total", field_or(item, "total", empty.clone())?),
        ("launch_price", field_or(item, "launch_price", empty.clone())?),
        (
            "current_price_eth",
            field_or(item, "current_price_eth", empty.clone())?,
        ),
        (
            "current_price_usd",
            field_or(item, "current_price_usd", empty.clone())?,
        ),
        (
            "price_change_1d",
            field_or(item, "price_change_1d", empty.clone())?,
        ),
        (
            "price_change_24h",
            field_or(item, "price_change_24h", empty.clone())?,
        ),
        ("lock_amount", field_or(item, "lock_amount", empty.clone())?),
        ("burn_amount", field_or(item, "burn_amount", empty.clone())?),
        ("other_amount", field_or(item, "other_amount", empty.clone())?),
        (
            "tx_amount_24h",
            field_or(item, "tx_amount_24h", empty.clone())?,
        ),
        (
            "tx_volume_u_24h",
            field_or(item, "tx_volume_u_24h", empty.clone())?,
        ),
        (
            "locked_percent",
            field_or(item, "locked_percent", empty.clone())?,
        ),
        ("market_cap", field_or(item, "market_cap", empty.clone())?),
        ("fdv", field_or(item, "fdv", empty.clone())?),
        ("tvl", field_or(item, "tvl", empty.clone())?),
        ("main_pair_tvl", field_or(item, "main_pair_tvl", empty.clone())?),
        ("token", field_or(item, "token", empty.clone())?),
        ("token_address", field_or(item, "token", empty.clone())?),
        ("chain", field_or(item, "chain", empty.clone())?),
        ("decimal", field_or(item, "decimal", zero())?),
        ("name", field_or(item, "name", empty.clone())?),
        ("symbol", field_or(item, "symbol", empty.clone())?),
        ("holders", field_or(item, "holders", zero())?),
        ("appendix", field_or(item, "appendix", empty.clone())?),
        ("logo_url", field_or(item, "logo_url", empty.clone())?),
        ("risk_score", field_or(item, "risk_score", empty.clone())?),
        ("created_at", field_or(item, "created_at", zero())?),
        ("tx_count_24h", field_or(item, "tx_count_24h", zero())?),
        ("lock_platform", field_or(item, "lock_platform", empty.clone())?),
        ("is_mintable", field_or(item, "is_mintable", empty.clone())?),
        ("updated_at", field_or(item, "updated_at", zero())?),
        ("main_pair", field_or(item, "main_pair", empty.clone())?),
        ("has_mint_method", field_or(item, "has_mint_method", zero())?),
        ("is_lp_not_locked", field_or(item, "is_lp_not_locked", zero())?),
        (
            "has_not_renounced",
            field_or(item, "has_not_renounced", zero())?,
        ),
        ("has_not_audited", field_or(item, "has_not_audited", zero())?),
        (
            "has_not_open_source",
            field_or(item, "has_not_open_source", zero())?,
        ),
        ("is_in_blacklist", field_or(item, "is_in_blacklist", zero())?),
        ("is_honeypot", field_or(item, "is_honeypot", zero())?),
        ("ave_risk_level", field_or(item, "ave_risk_level", zero())?),
        ("issue_platform", field_or(item, "issue_platform", empty.clone())?),
        ("intro_cn", field_or(item, "intro_cn", empty.clone())?),
        ("intro_en", field_or(item, "intro_en", empty.clone())?),
        ("launch_at", field_or(item, "launch_at", zero())?),
    ];
    let mut map = serde_json::Map::new();
    for (k, v) in fields {
        map.insert(k.to_string(), v);
    }
    // Copy extra response keys in response enumeration order when not fixed
    // (`key in result` is also true for Object.prototype names).
    fn is_proto_key(key: &str) -> bool {
        matches!(
            key,
            "constructor"
                | "hasOwnProperty"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toLocaleString"
                | "toString"
                | "valueOf"
                | "__defineGetter__"
                | "__defineSetter__"
                | "__lookupGetter__"
                | "__lookupSetter__"
                | "__proto__"
        )
    }
    for (key, value) in entries_of(item)? {
        if !map.contains_key(&key) && !is_proto_key(&key) {
            map.insert(key, value);
        }
    }
    Ok(Value::Object(map))
}

fn map_detail_token(token_data: &Value) -> Result<Value, AveError> {
    let num = || Value::from(0);
    let empty = || Value::String(String::new());
    Ok(obj_req(vec![
        ("total", Value::String(field_str(token_data, "total", num())?)),
        ("launch_price", Value::String(field_str(token_data, "launch_price", num())?)),
        ("current_price_eth", Value::String(field_str(token_data, "current_price_eth", num())?)),
        ("current_price_usd", Value::String(field_str(token_data, "current_price_usd", num())?)),
        ("price_change_1d", Value::String(field_str(token_data, "price_change_1d", num())?)),
        ("price_change_24h", Value::String(field_str(token_data, "price_change_24h", num())?)),
        ("lock_amount", Value::String(field_str(token_data, "lock_amount", num())?)),
        ("burn_amount", Value::String(field_str(token_data, "burn_amount", num())?)),
        ("other_amount", Value::String(field_str(token_data, "other_amount", num())?)),
        ("tx_amount_24h", Value::String(field_str(token_data, "tx_amount_24h", num())?)),
        ("tx_volume_u_24h", Value::String(field_str(token_data, "tx_volume_u_24h", num())?)),
        ("locked_percent", Value::String(field_str(token_data, "locked_percent", num())?)),
        ("market_cap", Value::String(field_str(token_data, "market_cap", num())?)),
        ("fdv", Value::String(field_str(token_data, "fdv", num())?)),
        ("tvl", Value::String(field_str(token_data, "tvl", num())?)),
        ("main_pair_tvl", Value::String(field_str(token_data, "main_pair_tvl", num())?)),
        ("token", Value::String(field_str(token_data, "token", empty())?)),
        ("chain", Value::String(field_str(token_data, "chain", empty())?)),
        ("decimal", field_int_or_zero(token_data, "decimal")?),
        ("name", Value::String(field_str(token_data, "name", empty())?)),
        ("symbol", Value::String(field_str(token_data, "symbol", empty())?)),
        ("holders", field_int_or_zero(token_data, "holders")?),
        ("appendix", Value::String(field_str(token_data, "appendix", empty())?)),
        ("risk_level", field_int_or_zero(token_data, "risk_level")?),
        ("logo_url", Value::String(field_str(token_data, "logo_url", empty())?)),
        ("risk_info", Value::String(field_str(token_data, "risk_info", empty())?)),
        ("risk_score", Value::String(field_str(token_data, "risk_score", num())?)),
        ("launch_at", field_int_or_zero(token_data, "launch_at")?),
        ("created_at", field_int_or_zero(token_data, "created_at")?),
        ("tx_count_24h", field_int_or_zero(token_data, "tx_count_24h")?),
        ("lock_platform", Value::String(field_str(token_data, "lock_platform", empty())?)),
        ("is_mintable", Value::String(field_str(token_data, "is_mintable", empty())?)),
        ("updated_at", field_int_or_zero(token_data, "updated_at")?),
        ("main_pair", Value::String(field_str(token_data, "main_pair", empty())?)),
    ]))
}

fn map_detail_pair(pair: &Value) -> Result<Value, AveError> {
    let num = || Value::from(0);
    let empty = || Value::String(String::new());
    Ok(obj_req(vec![
        ("reserve0", Value::String(field_str(pair, "reserve0", num())?)),
        ("reserve1", Value::String(field_str(pair, "reserve1", num())?)),
        ("token0_price_eth", Value::String(field_str(pair, "token0_price_eth", num())?)),
        ("token0_price_usd", Value::String(field_str(pair, "token0_price_usd", num())?)),
        ("token1_price_eth", Value::String(field_str(pair, "token1_price_eth", num())?)),
        ("token1_price_usd", Value::String(field_str(pair, "token1_price_usd", num())?)),
        ("price_change", Value::String(field_str(pair, "price_change", num())?)),
        ("price_change_24h", Value::String(field_str(pair, "price_change_24h", num())?)),
        ("price_change_1h", Value::String(field_str(pair, "price_change_1h", num())?)),
        ("volume_u", Value::String(field_str(pair, "volume_u", num())?)),
        ("low_u", Value::String(field_str(pair, "low_u", num())?)),
        ("high_u", Value::String(field_str(pair, "high_u", num())?)),
        ("fee", Value::String(field_str(pair, "fee", num())?)),
        ("total_supply", Value::String(field_str(pair, "total_supply", num())?)),
        ("tx_amount", Value::String(field_str(pair, "tx_amount", num())?)),
        ("pair", Value::String(field_str(pair, "pair", empty())?)),
        ("chain", Value::String(field_str(pair, "chain", empty())?)),
        ("amm", Value::String(field_str(pair, "amm", empty())?)),
        ("token0_address", Value::String(field_str(pair, "token0_address", empty())?)),
        ("token0_symbol", Value::String(field_str(pair, "token0_symbol", empty())?)),
        ("token0_decimal", field_int_or_zero(pair, "token0_decimal")?),
        ("token1_address", Value::String(field_str(pair, "token1_address", empty())?)),
        ("token1_symbol", Value::String(field_str(pair, "token1_symbol", empty())?)),
        ("token1_decimal", field_int_or_zero(pair, "token1_decimal")?),
        ("target_token", Value::String(field_str(pair, "target_token", empty())?)),
        ("price_change_1d", Value::String(field_str(pair, "price_change_1d", num())?)),
        ("created_at", field_int_or_zero(pair, "created_at")?),
        ("tx_count", field_int_or_zero(pair, "tx_count")?),
        ("updated_at", field_int_or_zero(pair, "updated_at")?),
        ("market_cap", Value::String(field_str(pair, "market_cap", num())?)),
        ("fdv", Value::String(field_str(pair, "fdv", num())?)),
        (
            "is_fake",
            field_or(pair, "is_fake", Value::Bool(false))
                .map(|v| Value::Bool(js_truthy_opt(Some(&v))))?,
        ),
    ]))
}

fn map_holder(h: &Value) -> Result<Value, AveError> {
    let empty = || Value::String(String::new());
    let zero = || Value::from(0);
    Ok(obj_req(vec![
        ("holder", field_or(h, "holder", empty())?),
        ("remark", field_or(h, "remark", empty())?),
        ("balance_ratio", field_or(h, "balance_ratio", empty())?),
        ("balance_usd", field_or(h, "balance_usd", empty())?),
        ("main_coin_balance", field_or(h, "main_coin_balance", empty())?),
        ("avg_purchase_price", field_or(h, "avg_purchase_price", zero())?),
        ("avg_sale_price", field_or(h, "avg_sale_price", zero())?),
        ("realized_profit", field_or(h, "realized_profit", zero())?),
        ("unrealized_profit", field_or(h, "unrealized_profit", zero())?),
        ("total_profit", field_or(h, "total_profit", zero())?),
        ("realized_profit_ratio", field_or(h, "realized_profit_ratio", zero())?),
        ("unrealized_profit_ratio", field_or(h, "unrealized_profit_ratio", zero())?),
        ("total_profit_ratio", field_or(h, "total_profit_ratio", zero())?),
        ("transfer_in", field_or(h, "transfer_in", empty())?),
        ("transfer_out", field_or(h, "transfer_out", zero())?),
        ("max_single_purchase_usd", field_or(h, "max_single_purchase_usd", zero())?),
        ("max_single_sold_usd", field_or(h, "max_single_sold_usd", zero())?),
        ("max_txn_usd", field_or(h, "max_txn_usd", zero())?),
        ("total_transfer_in", field_or(h, "total_transfer_in", zero())?),
        ("total_transfer_out", field_or(h, "total_transfer_out", zero())?),
        ("total_transfer_in_usd", field_or(h, "total_transfer_in_usd", zero())?),
        ("last_txn_time", field_or(h, "last_txn_time", empty())?),
        ("age", field_or(h, "age", empty())?),
        ("first_purchase_time", field_or(h, "first_purchase_time", Value::Null)?),
        ("token_first_transfer_in_from", field_or(h, "token_first_transfer_in_from", empty())?),
        ("token_first_transfer_in_time", field_or(h, "token_first_transfer_in_time", empty())?),
        ("sol_first_transfer_in_from", field_or(h, "sol_first_transfer_in_from", empty())?),
        ("sol_first_transfer_in_time", field_or(h, "sol_first_transfer_in_time", Value::Null)?),
        ("address", field_or(h, "address", empty())?),
        ("addr_alias", field_or(h, "addr_alias", empty())?),
        ("amount_cur", field_or(h, "amount_cur", zero())?),
        ("cost_cur", field_or(h, "cost_cur", zero())?),
        ("sell_amount_cur", field_or(h, "sell_amount_cur", zero())?),
        ("sell_volume_cur", field_or(h, "sell_volume_cur", zero())?),
        ("buy_amount_cur", field_or(h, "buy_amount_cur", zero())?),
        ("buy_volume_cur", field_or(h, "buy_volume_cur", zero())?),
        ("buy_tx_count_cur", field_or(h, "buy_tx_count_cur", zero())?),
        ("sell_tx_count_cur", field_or(h, "sell_tx_count_cur", zero())?),
        ("trade_first_at", field_or(h, "trade_first_at", zero())?),
        ("trade_last_at", field_or(h, "trade_last_at", zero())?),
    ]))
}

fn map_contract_risk(data: &Value) -> Result<Value, AveError> {
    let empty = || Value::String(String::new());
    let zero = || Value::from(0);
    let obj = || obj_req(vec![]);
    let arr = || Value::Array(Vec::new());
    Ok(obj_req(vec![
        ("ai_report", field_or(data, "ai_report", obj())?),
        ("analysis_big_wallet", field_or(data, "analysis_big_wallet", zero())?),
        ("analysis_creator_gt_5percent", field_or(data, "analysis_creator_gt_5percent", zero())?),
        ("analysis_risk_score", field_or(data, "analysis_risk_score", zero())?),
        ("analysis_scam_wallet", field_or(data, "analysis_scam_wallet", zero())?),
        ("anti_whale_modifiable", field_or(data, "anti_whale_modifiable", zero())?),
        ("approve_gas", field_or(data, "approve_gas", empty())?),
        ("burn_amount", field_or(data, "burn_amount", zero())?),
        ("buy_gas", field_or(data, "buy_gas", empty())?),
        ("buy_tax", field_or(data, "buy_tax", zero())?),
        ("can_take_back_ownership", field_or(data, "can_take_back_ownership", zero())?),
        ("cannot_buy", field_or(data, "cannot_buy", zero())?),
        ("cannot_sell_all", field_or(data, "cannot_sell_all", zero())?),
        ("chain", field_or(data, "chain", empty())?),
        ("creator_address", field_or(data, "creator_address", empty())?),
        ("creator_balance", field_or(data, "creator_balance", zero())?),
        ("creator_percent", field_or(data, "creator_percent", empty())?),
        ("decimal", field_or(data, "decimal", zero())?),
        ("dex", field_or(data, "dex", arr())?),
        ("err_code", field_or(data, "err_code", zero())?),
        ("err_msg", field_or(data, "err_msg", empty())?),
        ("external_call", field_or(data, "external_call", zero())?),
        ("has_black_method", field_or(data, "has_black_method", zero())?),
        ("has_code", field_or(data, "has_code", zero())?),
        ("has_mint_method", field_or(data, "has_mint_method", zero())?),
        ("has_white_method", field_or(data, "has_white_method", zero())?),
        ("hidden_owner", field_or(data, "hidden_owner", zero())?),
        ("holder_analysis", field_or(data, "holder_analysis", obj())?),
        ("holders", field_or(data, "holders", zero())?),
        ("honeypot_with_same_creator", field_or(data, "honeypot_with_same_creator", zero())?),
        ("is_anti_whale", field_or(data, "is_anti_whale", zero())?),
        ("is_honeypot", field_or(data, "is_honeypot", zero())?),
        ("is_in_dex", field_or(data, "is_in_dex", zero())?),
        ("is_proxy", field_or(data, "is_proxy", zero())?),
        ("lock_amount", field_or(data, "lock_amount", zero())?),
        ("owner", field_or(data, "owner", empty())?),
        ("owner_balance", field_or(data, "owner_balance", zero())?),
        ("owner_change_balance", field_or(data, "owner_change_balance", zero())?),
        ("owner_percent", field_or(data, "owner_percent", empty())?),
        ("pair_holders", field_or(data, "pair_holders", zero())?),
        ("pair_holders_rank", field_or(data, "pair_holders_rank", arr())?),
        ("pair_lock_percent", field_or(data, "pair_lock_percent", zero())?),
        ("pair_total", field_or(data, "pair_total", empty())?),
        ("personal_slippage_modifiable", field_or(data, "personal_slippage_modifiable", zero())?),
        ("previous_owner", field_or(data, "previous_owner", empty())?),
        ("query_count", field_or(data, "query_count", zero())?),
        ("risk_score", field_or(data, "risk_score", zero())?),
        ("selfdestruct", field_or(data, "selfdestruct", zero())?),
        ("sell_gas", field_or(data, "sell_gas", empty())?),
        ("sell_tax", field_or(data, "sell_tax", zero())?),
        ("slippage_modifiable", field_or(data, "slippage_modifiable", zero())?),
        ("token", field_or(data, "token", empty())?),
        ("token_holders_rank", field_or(data, "token_holders_rank", arr())?),
        ("token_lock_percent", field_or(data, "token_lock_percent", zero())?),
        ("token_name", field_or(data, "token_name", empty())?),
        ("token_symbol", field_or(data, "token_symbol", empty())?),
        ("total", field_or(data, "total", empty())?),
        ("trading_cooldown", field_or(data, "trading_cooldown", zero())?),
        ("transfer_pausable", field_or(data, "transfer_pausable", zero())?),
        ("transfer_tax", field_or(data, "transfer_tax", zero())?),
        ("version", field_or(data, "version", empty())?),
        ("vote_support", field_or(data, "vote_support", zero())?),
    ]))
}

fn map_search_token(item: &Value) -> Result<Value, AveError> {
    let empty = || Value::String(String::new());
    let zero = || Value::from(0);
    Ok(obj_req(vec![
        ("total", field_or(item, "total", empty())?),
        ("launch_price", field_or(item, "launch_price", empty())?),
        ("current_price_eth", field_or(item, "current_price_eth", empty())?),
        ("current_price_usd", field_or(item, "current_price_usd", empty())?),
        ("price_change_1d", field_or(item, "price_change_1d", empty())?),
        ("price_change_24h", field_or(item, "price_change_24h", empty())?),
        ("lock_amount", field_or(item, "lock_amount", empty())?),
        ("burn_amount", field_or(item, "burn_amount", empty())?),
        ("other_amount", field_or(item, "other_amount", empty())?),
        ("tx_amount_24h", field_or(item, "tx_amount_24h", empty())?),
        ("tx_volume_u_24h", field_or(item, "tx_volume_u_24h", empty())?),
        ("locked_percent", field_or(item, "locked_percent", empty())?),
        ("market_cap", field_or(item, "market_cap", empty())?),
        ("fdv", field_or(item, "fdv", empty())?),
        ("tvl", field_or(item, "tvl", empty())?),
        ("main_pair_tvl", field_or(item, "main_pair_tvl", empty())?),
        ("token", field_or(item, "token", empty())?),
        ("chain", field_or(item, "chain", empty())?),
        ("decimal", field_or(item, "decimal", zero())?),
        ("name", field_or(item, "name", empty())?),
        ("symbol", field_or(item, "symbol", empty())?),
        ("holders", field_or(item, "holders", zero())?),
        ("appendix", field_or(item, "appendix", empty())?),
        ("risk_level", field_or(item, "risk_level", zero())?),
        ("logo_url", field_or(item, "logo_url", empty())?),
        ("risk_score", field_or(item, "risk_score", empty())?),
        ("created_at", field_or(item, "created_at", zero())?),
        ("tx_count_24h", field_or(item, "tx_count_24h", zero())?),
        ("buy_tx", field_or(item, "buy_tx", empty())?),
        ("sell_tx", field_or(item, "sell_tx", empty())?),
        ("is_mintable", field_or(item, "is_mintable", empty())?),
        ("updated_at", field_or(item, "updated_at", zero())?),
        ("main_pair", field_or(item, "main_pair", empty())?),
        ("has_mint_method", field_or(item, "has_mint_method", zero())?),
        ("is_lp_not_locked", field_or(item, "is_lp_not_locked", zero())?),
        ("has_not_renounced", field_or(item, "has_not_renounced", zero())?),
        ("has_not_audited", field_or(item, "has_not_audited", zero())?),
        ("has_not_open_source", field_or(item, "has_not_open_source", zero())?),
        ("is_in_blacklist", field_or(item, "is_in_blacklist", zero())?),
        ("is_honeypot", field_or(item, "is_honeypot", zero())?),
        ("ave_risk_level", field_or(item, "ave_risk_level", zero())?),
        ("issue_platform", field_or(item, "issue_platform", empty())?),
    ]))
}
