//! `AveTxAPI` mapping (`src/core/ave-api/tx-api.js:10-330`).

use serde_json::Value;

use super::base::{
    field_or, iterable_items, js_rel_gt, js_strict_num_eq, js_truthy_opt, obj_req, or_value,
    prop_of, require_trimmed_string, safe_float, safe_int,
};
use super::{arg_or_default, data_or, AveClient, AveError};
use crate::js;
use richer_strategy::strategy::value::JsVal;

fn raw_string_arg(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => s.clone(),
        other => js::to_string_js_val(other),
    }
}

fn is_string_in(v: &JsVal, allowed: &[&str]) -> bool {
    match v {
        JsVal::String(s) => allowed.iter().any(|a| *a == s.as_str()),
        _ => false,
    }
}

fn two_way_fallback(a: Option<Value>, b: Option<Value>) -> Option<Value> {
    match a {
        Some(ref v) if js::truthy(v) => Some(v.clone()),
        _ => b,
    }
}

fn first_truthy_or(opts: [Option<Value>; 2], fallback: Value) -> Value {
    for opt in opts {
        if let Some(v) = opt {
            if js::truthy(&v) {
                return v;
            }
        }
    }
    fallback
}

fn extract_tx_array(result: &Value) -> Result<Vec<Value>, AveError> {
    if !js::truthy(result) {
        return Ok(Vec::new());
    }
    let data = match prop_of(result, "data")? {
        Some(v) if js::truthy(&v) => v,
        _ => return Ok(Vec::new()),
    };
    if let Some(txs) = prop_of(&data, "txs")? {
        if let Value::Array(items) = txs {
            return Ok(items);
        }
    }
    if let Value::Array(items) = data {
        return Ok(items);
    }
    Ok(Vec::new())
}

fn map_txs(
    items: Vec<Value>,
    mapper: fn(&Value) -> Result<Value, AveError>,
) -> Result<Vec<Value>, AveError> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if item.is_null() {
            // JS `for..of` try/catch: property access on null throws → skipped.
            continue;
        }
        out.push(mapper(&item)?);
    }
    Ok(out)
}

impl AveClient {
    /// `getSwapTransactions(pairId, limit=100, fromTime=null, toTime=null, sort='asc')`.
    pub fn get_swap_transactions(
        &self,
        pair_id: &JsVal,
        limit: Option<&JsVal>,
        from_time: Option<&JsVal>,
        to_time: Option<&JsVal>,
        sort: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        require_trimmed_string(pair_id, "pairId必须是非空字符串")?;
        let limit = arg_or_default(limit, JsVal::Number(100.0));
        let from_time = arg_or_default(from_time, JsVal::Null);
        let to_time = arg_or_default(to_time, JsVal::Null);
        let sort = arg_or_default(sort, JsVal::str("asc"));
        if js_rel_gt(&limit, &JsVal::Number(300.0)) {
            return Err(AveError::plain("limit不能超过300"));
        }
        if sort.js_truthy() && !is_string_in(&sort, &["asc", "desc"]) {
            return Err(AveError::plain("sort必须是asc或desc"));
        }
        let mut params: Vec<(String, JsVal)> = Vec::new();
        if !js_strict_num_eq(&limit, 100.0) {
            params.push(("limit".to_string(), limit));
        }
        if from_time.js_truthy() {
            params.push(("from_time".to_string(), from_time));
        }
        if to_time.js_truthy() {
            params.push(("to_time".to_string(), to_time));
        }
        if sort.js_truthy() {
            params.push(("sort".to_string(), sort));
        }
        let path = format!("/v2/txs/swap/{}", raw_string_arg(pair_id));
        let result = self.execute("GET", &path, &params, None)?;
        let items = extract_tx_array(&result)?;
        let mapped = map_txs(items, |tx| {
            let tx_id = field_or(tx, "tx_hash", Value::String(String::new()))?;
            let time = safe_int(prop_of(tx, "tx_time")?.as_ref());
            let chain = field_or(tx, "chain", Value::String(String::new()))?;
            let pair = field_or(tx, "pair_address", Value::String(String::new()))?;
            let from_address = field_or(tx, "sender_address", Value::String(String::new()))?;
            let to_address = field_or(tx, "to_address", Value::String(String::new()))?;
            let from_token = field_or(tx, "from_token_address", Value::String(String::new()))?;
            let to_token = field_or(tx, "to_token_address", Value::String(String::new()))?;
            let from_token_symbol = field_or(tx, "from_token_symbol", Value::String(String::new()))?;
            let to_token_symbol = field_or(tx, "to_token_symbol", Value::String(String::new()))?;
            let from_amount = safe_float(prop_of(tx, "from_token_amount")?.as_ref());
            let to_amount = safe_float(prop_of(tx, "to_token_amount")?.as_ref());
            let usd = safe_float(prop_of(tx, "amount_usd")?.as_ref());
            let block_number = safe_int(prop_of(tx, "block_number")?.as_ref());
            let amm = field_or(tx, "amm", Value::String(String::new()))?;
            let wallet_address = field_or(tx, "wallet_address", Value::String(String::new()))?;
            let pair_liquidity_usd = safe_float(prop_of(tx, "pair_liquidity_usd")?.as_ref());
            let from_token_price_usd = safe_float(prop_of(tx, "from_token_price_usd")?.as_ref());
            let to_token_price_usd = safe_float(prop_of(tx, "to_token_price_usd")?.as_ref());
            let from_token_reserve = safe_float(prop_of(tx, "from_token_reserve")?.as_ref());
            let to_token_reserve = safe_float(prop_of(tx, "to_token_reserve")?.as_ref());
            Ok(obj_req(vec![
                ("tx_id", tx_id),
                ("time", time),
                ("chain", chain),
                ("pair", pair),
                ("from_address", from_address),
                ("to_address", to_address),
                ("from_token", from_token),
                ("to_token", to_token),
                ("from_token_symbol", from_token_symbol),
                ("to_token_symbol", to_token_symbol),
                ("from_amount", from_amount),
                ("to_amount", to_amount),
                ("from_usd", usd.clone()),
                ("to_usd", usd),
                ("block_number", block_number),
                ("type", Value::String("swap".to_string())),
                ("amm", amm),
                ("wallet_address", wallet_address),
                ("pair_liquidity_usd", pair_liquidity_usd),
                ("from_token_price_usd", from_token_price_usd),
                ("to_token_price_usd", to_token_price_usd),
                ("from_token_reserve", from_token_reserve),
                ("to_token_reserve", to_token_reserve),
            ]))
        })?;
        Ok(Value::Array(mapped))
    }

    /// `getLiquidityTransactions(pairId, limit=100, fromTime=null, toTime=null, sort='asc', type='all')`.
    pub fn get_liquidity_transactions(
        &self,
        pair_id: &JsVal,
        limit: Option<&JsVal>,
        from_time: Option<&JsVal>,
        to_time: Option<&JsVal>,
        sort: Option<&JsVal>,
        ltype: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        require_trimmed_string(pair_id, "pairId必须是非空字符串")?;
        let limit = arg_or_default(limit, JsVal::Number(100.0));
        let from_time = arg_or_default(from_time, JsVal::Null);
        let to_time = arg_or_default(to_time, JsVal::Null);
        let sort = arg_or_default(sort, JsVal::str("asc"));
        let ltype = arg_or_default(ltype, JsVal::str("all"));
        if js_rel_gt(&limit, &JsVal::Number(300.0)) {
            return Err(AveError::plain("limit不能超过300"));
        }
        if sort.js_truthy() && !is_string_in(&sort, &["asc", "desc"]) {
            return Err(AveError::plain("sort必须是asc或desc"));
        }
        if ltype.js_truthy()
            && !is_string_in(
                &ltype,
                &["all", "addLiquidity", "removeLiquidity", "createPair"],
            )
        {
            return Err(AveError::plain(
                "type必须是all, addLiquidity, removeLiquidity或createPair之一",
            ));
        }
        let mut params: Vec<(String, JsVal)> = Vec::new();
        if !js_strict_num_eq(&limit, 100.0) {
            params.push(("limit".to_string(), limit));
        }
        if from_time.js_truthy() {
            params.push(("from_time".to_string(), from_time));
        }
        if to_time.js_truthy() {
            params.push(("to_time".to_string(), to_time));
        }
        if sort.js_truthy() {
            params.push(("sort".to_string(), sort));
        }
        if !matches!(&ltype, JsVal::String(s) if s == "all") {
            params.push(("type".to_string(), ltype));
        }
        let path = format!("/v2/txs/liq/{}", raw_string_arg(pair_id));
        let result = self.execute("GET", &path, &params, None)?;
        let items = extract_tx_array(&result)?;
        let mapped = map_txs(items, |tx| {
            let tx_id = {
                let a = prop_of(tx, "transaction")?;
                match a {
                    Some(v) if js::truthy(&v) => v,
                    _ => {
                        let b = prop_of(tx, "tx_id")?;
                        match b {
                            Some(v) if js::truthy(&v) => v,
                            _ => Value::String(String::new()),
                        }
                    }
                }
            };
            let raw_time = two_way_fallback(prop_of(tx, "tx_time")?, prop_of(tx, "time")?);
            let time = safe_int(raw_time.as_ref());
            let chain = field_or(tx, "chain", Value::String(String::new()))?;
            let pair = first_truthy_or(
                [prop_of(tx, "pair_id")?, prop_of(tx, "pair")?],
                Value::String(String::new()),
            );
            let ltype_out = field_or(tx, "type", Value::String("unknown".to_string()))?;
            let from_address = first_truthy_or(
                [prop_of(tx, "wallet_address")?, prop_of(tx, "from_address")?],
                Value::String(String::new()),
            );
            let token0_address = field_or(tx, "token0_address", Value::String(String::new()))?;
            let token1_address = field_or(tx, "token1_address", Value::String(String::new()))?;
            let token0_symbol = field_or(tx, "token0_symbol", Value::String(String::new()))?;
            let token1_symbol = field_or(tx, "token1_symbol", Value::String(String::new()))?;
            let raw_a0 = two_way_fallback(prop_of(tx, "amount0")?, prop_of(tx, "token0_amount")?);
            let raw_a1 = two_way_fallback(prop_of(tx, "amount1")?, prop_of(tx, "token1_amount")?);
            let raw_usd = two_way_fallback(prop_of(tx, "amount_usd")?, prop_of(tx, "usd_value")?);
            let block_number = safe_int(prop_of(tx, "block_number")?.as_ref());
            let amm = field_or(tx, "amm", Value::String(String::new()))?;
            let sender = field_or(tx, "sender", Value::String(String::new()))?;
            Ok(obj_req(vec![
                ("tx_id", tx_id),
                ("time", time),
                ("chain", chain),
                ("pair", pair),
                ("type", ltype_out),
                ("from_address", from_address),
                ("token0_address", token0_address),
                ("token1_address", token1_address),
                ("token0_symbol", token0_symbol),
                ("token1_symbol", token1_symbol),
                ("token0_amount", safe_float(raw_a0.as_ref())),
                ("token1_amount", safe_float(raw_a1.as_ref())),
                ("usd_value", safe_float(raw_usd.as_ref())),
                ("block_number", block_number),
                ("amm", amm),
                ("sender", sender),
            ]))
        })?;
        Ok(Value::Array(mapped))
    }

    /// `getAddressTransactions(walletAddress, chain, tokenAddress, fromTime=null, toTime=null, pageSize=100, lastId=null)`.
    pub fn get_address_transactions(
        &self,
        wallet_address: &JsVal,
        chain: &JsVal,
        token_address: &JsVal,
        from_time: Option<&JsVal>,
        to_time: Option<&JsVal>,
        page_size: Option<&JsVal>,
        last_id: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        let wallet_trim = require_trimmed_string(wallet_address, "walletAddress必须是非空字符串")?;
        let chain_trim = require_trimmed_string(chain, "chain必须是非空字符串")?;
        let token_trim = require_trimmed_string(token_address, "tokenAddress必须是非空字符串")?;
        let page_size = arg_or_default(page_size, JsVal::Number(100.0));
        let from_time = arg_or_default(from_time, JsVal::Null);
        let to_time = arg_or_default(to_time, JsVal::Null);
        let last_id = arg_or_default(last_id, JsVal::Null);
        if js_rel_gt(&page_size, &JsVal::Number(100.0)) {
            return Err(AveError::plain("pageSize不能超过100"));
        }
        let mut params: Vec<(String, JsVal)> = vec![
            ("wallet_address".to_string(), JsVal::String(wallet_trim)),
            ("chain".to_string(), JsVal::String(chain_trim)),
            ("token_address".to_string(), JsVal::String(token_trim)),
            ("page_size".to_string(), page_size),
        ];
        if from_time.js_truthy() {
            params.push(("from_time".to_string(), from_time));
        }
        if to_time.js_truthy() {
            params.push(("to_time".to_string(), to_time));
        }
        if last_id.js_truthy() {
            params.push(("last_id".to_string(), last_id));
        }
        let result = self.execute("GET", "/v2/address/tx", &params, None)?;
        let data = data_or(&result, Value::Array(Vec::new()))?;
        let items = iterable_items(&data)?;
        let transactions = map_txs(items, |tx| {
            let tx_id = field_or(tx, "tx_id", Value::String(String::new()))?;
            let time = safe_int(prop_of(tx, "time")?.as_ref());
            let chain = field_or(tx, "chain", Value::String(String::new()))?;
            let from_address = field_or(tx, "from_address", Value::String(String::new()))?;
            let to_address = field_or(tx, "to_address", Value::String(String::new()))?;
            let token_address = field_or(tx, "token_address", Value::String(String::new()))?;
            let token_symbol = field_or(tx, "token_symbol", Value::String(String::new()))?;
            let amount = safe_float(prop_of(tx, "amount")?.as_ref());
            let usd_value = safe_float(prop_of(tx, "usd_value")?.as_ref());
            let block_number = safe_int(prop_of(tx, "block_number")?.as_ref());
            let tx_type = field_or(tx, "type", Value::String("transfer".to_string()))?;
            let gas_used = safe_float(prop_of(tx, "gas_used")?.as_ref());
            let gas_price = safe_float(prop_of(tx, "gas_price")?.as_ref());
            Ok(obj_req(vec![
                ("tx_id", tx_id),
                ("time", time),
                ("chain", chain),
                ("from_address", from_address),
                ("to_address", to_address),
                ("token_address", token_address),
                ("token_symbol", token_symbol),
                ("amount", amount),
                ("usd_value", usd_value),
                ("block_number", block_number),
                ("type", tx_type),
                ("gas_used", gas_used),
                ("gas_price", gas_price),
            ]))
        })?;
        let has_more = prop_of(&result, "has_more")?
            .map(|v| or_value(Some(&v), Value::Bool(false)))
            .unwrap_or(Value::Bool(false));
        let next_cursor = prop_of(&result, "next_cursor")?
            .map(|v| or_value(Some(&v), Value::Null))
            .unwrap_or(Value::Null);
        Ok(obj_req(vec![
            ("transactions", Value::Array(transactions)),
            ("has_more", has_more),
            ("next_cursor", next_cursor),
        ]))
    }
}

// Keep `js_truthy_opt` referenced if helper construction changes.
#[allow(dead_code)]
fn _unused(v: Option<&Value>) -> bool {
    js_truthy_opt(v)
}
