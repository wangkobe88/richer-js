//! `AveWalletAPI` mapping (`src/core/ave-api/wallet-api.js:10-437`).

use serde_json::Value;

use super::base::{
    field_or, iterable_items, js_strict_num_eq, obj_req, or_value, prop_of,
    require_trimmed_string, safe_float, safe_int,
};
use super::{arg_or_default, data_or, AveClient, AveError};
use crate::js;
use richer_strategy::strategy::value::JsVal;

fn original_string(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => s.clone(),
        other => other.js_to_string(),
    }
}

fn map_wallet_tokens_data(data: &Value) -> Result<Value, AveError> {
    let items = iterable_items(data)?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if item.is_null() {
            continue;
        }
        let token = field_or(&item, "token", Value::String(String::new()))?;
        let chain = field_or(&item, "chain", Value::String(String::new()))?;
        let logo_url = field_or(&item, "logo_url", Value::String(String::new()))?;
        let symbol = field_or(&item, "symbol", Value::String(String::new()))?;
        let risk_level = safe_int(prop_of(&item, "risk_level")?.as_ref());
        let risk_score = safe_int(prop_of(&item, "risk_score")?.as_ref());
        let last_txn_time = safe_int(prop_of(&item, "last_txn_time")?.as_ref());
        let total_profit = safe_float(prop_of(&item, "total_profit")?.as_ref());
        let total_profit_ratio = safe_float(prop_of(&item, "total_profit_ratio")?.as_ref());
        let unrealized_profit = safe_float(prop_of(&item, "unrealized_profit")?.as_ref());
        let realized_profit = safe_float(prop_of(&item, "realized_profit")?.as_ref());
        let balance_amount = safe_float(prop_of(&item, "balance_amount")?.as_ref());
        let balance_usd = safe_float(prop_of(&item, "balance_usd")?.as_ref());
        let total_purchase_usd = safe_float(prop_of(&item, "total_purchase_usd")?.as_ref());
        let average_purchase_price_usd =
            safe_float(prop_of(&item, "average_purchase_price_usd")?.as_ref());
        let total_sold_usd = safe_float(prop_of(&item, "total_sold_usd")?.as_ref());
        let average_sold_price_usd =
            safe_float(prop_of(&item, "average_sold_price_usd")?.as_ref());
        let total_transfer_in_amount =
            safe_float(prop_of(&item, "total_transfer_in_amount")?.as_ref());
        let total_transfer_out_amount =
            safe_float(prop_of(&item, "total_transfer_out_amount")?.as_ref());
        let total_purchase = safe_int(prop_of(&item, "total_purchase")?.as_ref());
        let total_sold = safe_int(prop_of(&item, "total_sold")?.as_ref());
        let main_token_price = safe_float(prop_of(&item, "main_token_price")?.as_ref());
        let main_token_symbol = field_or(&item, "main_token_symbol", Value::String(String::new()))?;
        let current_price_usd = safe_float(prop_of(&item, "current_price_usd")?.as_ref());
        out.push(obj_req(vec![
            ("token", token),
            ("chain", chain),
            ("logo_url", logo_url),
            ("symbol", symbol),
            ("risk_level", risk_level),
            ("risk_score", risk_score),
            ("last_txn_time", last_txn_time),
            ("total_profit", total_profit),
            ("total_profit_ratio", total_profit_ratio),
            ("unrealized_profit", unrealized_profit),
            ("realized_profit", realized_profit),
            ("balance_amount", balance_amount),
            ("balance_usd", balance_usd),
            ("total_purchase_usd", total_purchase_usd),
            ("average_purchase_price_usd", average_purchase_price_usd),
            ("total_sold_usd", total_sold_usd),
            ("average_sold_price_usd", average_sold_price_usd),
            ("total_transfer_in_amount", total_transfer_in_amount),
            ("total_transfer_out_amount", total_transfer_out_amount),
            ("total_purchase", total_purchase),
            ("total_sold", total_sold),
            ("main_token_price", main_token_price),
            ("main_token_symbol", main_token_symbol),
            ("current_price_usd", current_price_usd),
        ]));
    }
    Ok(Value::Array(out))
}

impl AveClient {
    /// `getWalletPnL(walletAddress, chain, tokenAddress, fromTime=-1, toTime=-1, pageSize=100, lastId=null)`.
    pub fn get_wallet_pnl(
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
        let orig_wallet = original_string(wallet_address);
        let chain_trim = require_trimmed_string(chain, "chain必须是非空字符串")?;
        let token_trim = require_trimmed_string(token_address, "tokenAddress必须是非空字符串")?;
        let orig_token = original_string(token_address);
        let from_time = arg_or_default(from_time, JsVal::Number(-1.0));
        let to_time = arg_or_default(to_time, JsVal::Number(-1.0));
        let page_size = arg_or_default(page_size, JsVal::Number(100.0));
        let last_id = arg_or_default(last_id, JsVal::Null);
        let mut params: Vec<(String, JsVal)> = vec![
            ("wallet_address".to_string(), JsVal::String(wallet_trim)),
            ("chain".to_string(), JsVal::String(chain_trim)),
            ("token_address".to_string(), JsVal::String(token_trim)),
            ("page_size".to_string(), page_size),
        ];
        if !js_strict_num_eq(&from_time, -1.0) {
            params.push(("from_time".to_string(), from_time));
        }
        if !js_strict_num_eq(&to_time, -1.0) {
            params.push(("to_time".to_string(), to_time));
        }
        if last_id.js_truthy() {
            params.push(("last_id".to_string(), last_id));
        }
        let result = self.execute("GET", "/v2/address/pnl", &params, None)?;
        let data = data_or(&result, obj_req(vec![]))?;
        let account_address = {
            let a = prop_of(&data, "account_address")?;
            match a {
                Some(v) if js::truthy(&v) => v,
                _ => {
                    let b = prop_of(&data, "wallet_address")?;
                    match b {
                        Some(v) if js::truthy(&v) => v,
                        _ => Value::String(orig_wallet),
                    }
                }
            }
        };
        let token_addr_out = field_or(&data, "token_address", Value::String(orig_token))?;
        let default_time = || Value::String("0001-01-01T00:00:00Z".to_string());
        Ok(obj_req(vec![
            ("account_address", account_address),
            ("token_address", token_addr_out),
            (
                "total_purchased_usd",
                safe_float(prop_of(&data, "total_purchased_usd")?.as_ref()),
            ),
            (
                "total_purchase_amount",
                safe_float(prop_of(&data, "total_purchase_amount")?.as_ref()),
            ),
            ("total_purchase", safe_int(prop_of(&data, "total_purchase")?.as_ref())),
            (
                "average_purchase_price_usd",
                safe_float(prop_of(&data, "average_purchase_price_usd")?.as_ref()),
            ),
            (
                "max_single_purchase_usd",
                safe_float(prop_of(&data, "max_single_purchase_usd")?.as_ref()),
            ),
            (
                "total_sold_usd",
                safe_float(prop_of(&data, "total_sold_usd")?.as_ref()),
            ),
            (
                "total_sold_amount",
                safe_float(prop_of(&data, "total_sold_amount")?.as_ref()),
            ),
            ("total_sold", safe_int(prop_of(&data, "total_sold")?.as_ref())),
            (
                "average_sold_price_usd",
                safe_float(prop_of(&data, "average_sold_price_usd")?.as_ref()),
            ),
            (
                "max_single_sold_usd",
                safe_float(prop_of(&data, "max_single_sold_usd")?.as_ref()),
            ),
            (
                "first_purchase_time",
                field_or(&data, "first_purchase_time", default_time())?,
            ),
            (
                "first_sold_time",
                field_or(&data, "first_sold_time", default_time())?,
            ),
            (
                "last_purchase_time",
                field_or(&data, "last_purchase_time", default_time())?,
            ),
            (
                "last_sold_time",
                field_or(&data, "last_sold_time", default_time())?,
            ),
            (
                "profit_realized",
                safe_float(prop_of(&data, "profit_realized")?.as_ref()),
            ),
        ]))
    }

    /// `getWalletInfo(walletAddress, chain)`.
    pub fn get_wallet_info(
        &self,
        wallet_address: &JsVal,
        chain: &JsVal,
    ) -> Result<Value, AveError> {
        let wallet_trim = require_trimmed_string(wallet_address, "walletAddress必须是非空字符串")?;
        let chain_trim = require_trimmed_string(chain, "chain必须是非空字符串")?;
        let orig_wallet = original_string(wallet_address);
        let orig_chain = original_string(chain);
        let params = vec![
            ("wallet_address".to_string(), JsVal::String(wallet_trim)),
            ("chain".to_string(), JsVal::String(chain_trim)),
        ];
        let result = self.execute("GET", "/v2/address/walletinfo", &params, None)?;
        let data = data_or(&result, obj_req(vec![]))?;
        Ok(obj_req(vec![
            ("total_balance", safe_float(prop_of(&data, "total_balance")?.as_ref())),
            ("total_win_ratio", safe_float(prop_of(&data, "total_win_ratio")?.as_ref())),
            ("total_profit", safe_float(prop_of(&data, "total_profit")?.as_ref())),
            (
                "total_profit_ratio",
                safe_float(prop_of(&data, "total_profit_ratio")?.as_ref()),
            ),
            (
                "main_token_price",
                safe_float(prop_of(&data, "main_token_price")?.as_ref()),
            ),
            (
                "main_token_symbol",
                field_or(&data, "main_token_symbol", Value::String(String::new()))?,
            ),
            ("total_purchase", safe_int(prop_of(&data, "total_purchase")?.as_ref())),
            ("total_sold", safe_int(prop_of(&data, "total_sold")?.as_ref())),
            ("wallet_age", safe_int(prop_of(&data, "wallet_age")?.as_ref())),
            (
                "wallet_chain_info",
                field_or(&data, "wallet_chain_info", Value::Array(Vec::new()))?,
            ),
            ("wallet_address", Value::String(orig_wallet)),
            ("chain", Value::String(orig_chain)),
        ]))
    }

    /// `getWalletTokens(walletAddress, chain, sort='profit_usd', sortDir='desc', hideSold=false, hideSmall=false, pageSize=100, pageNo=1)`.
    #[allow(clippy::too_many_arguments)]
    pub fn get_wallet_tokens(
        &self,
        wallet_address: &JsVal,
        chain: &JsVal,
        sort: Option<&JsVal>,
        sort_dir: Option<&JsVal>,
        hide_sold: Option<&JsVal>,
        hide_small: Option<&JsVal>,
        page_size: Option<&JsVal>,
        page_no: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        let wallet_trim = require_trimmed_string(wallet_address, "walletAddress必须是非空字符串")?;
        let chain_trim = require_trimmed_string(chain, "chain必须是非空字符串")?;
        let sort = arg_or_default(sort, JsVal::str("profit_usd"));
        let sort_dir = arg_or_default(sort_dir, JsVal::str("desc"));
        let hide_sold = arg_or_default(hide_sold, JsVal::Bool(false));
        let hide_small = arg_or_default(hide_small, JsVal::Bool(false));
        let page_size = arg_or_default(page_size, JsVal::Number(100.0));
        let page_no = arg_or_default(page_no, JsVal::Number(1.0));
        let params = vec![
            ("wallet_address".to_string(), JsVal::String(wallet_trim)),
            ("chain".to_string(), JsVal::String(chain_trim)),
            ("sort".to_string(), sort),
            ("sort_dir".to_string(), sort_dir),
            ("hide_sold".to_string(), hide_sold),
            ("hide_small".to_string(), hide_small),
            ("pageSize".to_string(), page_size),
            ("pageNO".to_string(), page_no),
        ];
        let result = self.execute("GET", "/v2/address/walletinfo/tokens", &params, None)?;
        let data = data_or(&result, Value::Array(Vec::new()))?;
        map_wallet_tokens_data(&data)
    }

    /// `getSmartWallets(chain, sort='total_profit', sortDir='desc')`.
    pub fn get_smart_wallets(
        &self,
        chain: &JsVal,
        sort: Option<&JsVal>,
        sort_dir: Option<&JsVal>,
    ) -> Result<Value, AveError> {
        let chain_trim = require_trimmed_string(chain, "chain必须是非空字符串")?;
        let sort = arg_or_default(sort, JsVal::str("total_profit"));
        let sort_dir = arg_or_default(sort_dir, JsVal::str("desc"));
        let params = vec![
            ("chain".to_string(), JsVal::String(chain_trim)),
            ("sort".to_string(), sort),
            ("sort_dir".to_string(), sort_dir),
        ];
        let result = self.execute("GET", "/v2/address/smart_wallet/list", &params, None)?;
        let data = data_or(&result, Value::Array(Vec::new()))?;
        let items = iterable_items(&data)?;
        let mut wallets = Vec::with_capacity(items.len());
        for item in items {
            if item.is_null() {
                continue;
            }
            let empty = || Value::String(String::new());
            let zero = || Value::from(0);
            wallets.push(obj_req(vec![
                ("wallet_address", field_or(&item, "wallet_address", empty())?),
                ("tag", field_or(&item, "tag", empty())?),
                ("extra_info", field_or(&item, "extra_info", empty())?),
                ("tag_items", field_or(&item, "tag_items", Value::Array(Vec::new()))?),
                ("chain", field_or(&item, "chain", empty())?),
                ("total_trades", field_or(&item, "total_trades", zero())?),
                ("buy_trades", field_or(&item, "buy_trades", zero())?),
                ("sell_trades", field_or(&item, "sell_trades", zero())?),
                ("token_profit_rate", field_or(&item, "token_profit_rate", empty())?),
                ("total_profit", field_or(&item, "total_profit", empty())?),
                ("total_profit_rate", field_or(&item, "total_profit_rate", empty())?),
                ("total_volume", field_or(&item, "total_volume", empty())?),
                ("total_purchase", field_or(&item, "total_purchase", empty())?),
                ("total_sold", field_or(&item, "total_sold", empty())?),
                (
                    "profit_above_900_percent_num",
                    field_or(&item, "profit_above_900_percent_num", zero())?,
                ),
                (
                    "profit_300_500_percent_num",
                    field_or(&item, "profit_300_500_percent_num", zero())?,
                ),
                (
                    "profit_500_900_percent_num",
                    field_or(&item, "profit_500_900_percent_num", zero())?,
                ),
                (
                    "profit_300_900_percent_num",
                    field_or(&item, "profit_300_900_percent_num", zero())?,
                ),
                (
                    "profit_100_300_percent_num",
                    field_or(&item, "profit_100_300_percent_num", zero())?,
                ),
                (
                    "profit_10_100_percent_num",
                    field_or(&item, "profit_10_100_percent_num", zero())?,
                ),
                (
                    "profit_neg10_10_percent_num",
                    field_or(&item, "profit_neg10_10_percent_num", zero())?,
                ),
                (
                    "profit_neg50_neg10_percent_num",
                    field_or(&item, "profit_neg50_neg10_percent_num", zero())?,
                ),
                (
                    "profit_neg100_neg50_percent_num",
                    field_or(&item, "profit_neg100_neg50_percent_num", zero())?,
                ),
                ("last_trade_time", field_or(&item, "last_trade_time", empty())?),
                ("remark", field_or(&item, "remark", empty())?),
            ]));
        }
        Ok(Value::Array(wallets))
    }
}

#[allow(dead_code)]
fn _keep_or_value(v: Option<&Value>) -> Value {
    or_value(v, Value::Null)
}
