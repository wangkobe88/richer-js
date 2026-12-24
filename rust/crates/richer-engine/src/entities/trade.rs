//! `Trade` entity (`src/trading-engine/entities/Trade.js`).

use std::collections::BTreeSet;

use crate::entities::{
    iso_checked, js_new_date_ms, js_or, js_to_string, js_truthy, prop,
    truthy_to_string_or_null, date_json_value,
};
use crate::traits::{Clock, IdGenerator};
use serde_json::{Map, Value};

fn mark_undefined(set: &mut BTreeSet<String>, key: &str) {
    set.insert(key.to_string());
}

#[derive(Debug, Clone, PartialEq)]
pub struct Trade {
    pub id: String,
    pub experiment_id: Value,
    pub signal_id: Value,
    pub token_address: Value,
    pub token_symbol: Value,
    pub token_id: Value,
    pub chain: Value,
    pub trade_direction: Value,
    pub trade_status: Value,
    pub success: Value,
    pub is_virtual_trade: Value,
    pub input_currency: Value,
    pub output_currency: Value,
    pub input_amount: Value,
    pub output_amount: Value,
    pub unit_price: Value,
    pub error_message: Value,
    pub tx_hash: Value,
    pub gas_used: Value,
    pub gas_price: Value,
    pub metadata: Value,
    /// `created_at` epoch ms (`NaN` = JS Invalid Date).
    pub created_at_ms: f64,
    /// `executed_at` epoch ms (`Some(NaN)` = Invalid Date / non-date value).
    pub executed_at_ms: Option<f64>,
    /// JS properties whose value is `undefined` (JSON serialization omits them).
    pub undefined: BTreeSet<String>,
}

impl Trade {
    /// JS constructor from an arbitrary input object (`data.*`), generating a
    /// uuid when `id` is falsy.
    pub fn from_js(data: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let mut undefined = BTreeSet::new();
        let id = match prop(data, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let metadata = match prop(data, "metadata") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Object(Map::new()),
        };
        let direction = match prop(data, "tradeDirection") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => match prop(data, "direction") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => {
                    mark_undefined(&mut undefined, "tradeDirection");
                    Value::Null
                }
            },
        };
        let status = match prop(data, "tradeStatus") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => match prop(data, "status") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::String("pending".to_string()),
            },
        };
        // `data.success ?? false` (nullish only; 0/""/"yes" raw preserved)
        let success = match prop(data, "success") {
            None | Some(Value::Null) => Value::Bool(false),
            Some(v) => v.clone(),
        };
        // `data.isVirtualTrade !== undefined ? data.isVirtualTrade : true`
        let is_virtual = match prop(data, "isVirtualTrade") {
            None => Value::Bool(true),
            Some(v) => v.clone(),
        };
        // createdAt = (data.createdAt || data.metadata?.timestamp) ? new Date(...) : new Date()
        let ts_source = match prop(data, "createdAt") {
            Some(v) if js_truthy(v) => Some(v),
            _ => match prop(&metadata, "timestamp") {
                Some(v) if js_truthy(v) => Some(v),
                _ => None,
            },
        };
        let created_at_ms = match ts_source {
            Some(v) => js_new_date_ms(v),
            None => clock.now_ms(),
        };
        // `this.executedAt = data.executedAt || null` — Date object/string later
        // `.toISOString()`; non-date truthy values produce an invalid marker.
        let executed_at_ms = match prop(data, "executedAt") {
            Some(v) if js_truthy(v) => Some(js_new_date_ms(v)),
            _ => None,
        };
        let mut raw = |key: &str, undef_name: &str| -> Value {
            match prop(data, key) {
                Some(v) => v.clone(),
                None => {
                    mark_undefined(&mut undefined, undef_name);
                    Value::Null
                }
            }
        };
        let experiment_id = raw("experimentId", "experimentId");
        let token_address = raw("tokenAddress", "tokenAddress");
        let token_symbol = raw("tokenSymbol", "tokenSymbol");
        let input_currency = raw("inputCurrency", "inputCurrency");
        let output_currency = raw("outputCurrency", "outputCurrency");
        let input_amount = raw("inputAmount", "inputAmount");
        let output_amount = raw("outputAmount", "outputAmount");
        let unit_price = raw("unitPrice", "unitPrice");
        let error_message = raw("errorMessage", "errorMessage");
        let tx_hash = raw("txHash", "txHash");
        let gas_used = raw("gasUsed", "gasUsed");
        let gas_price = raw("gasPrice", "gasPrice");
        Self {
            id,
            experiment_id,
            signal_id: js_or(prop(data, "signalId"), Value::Null),
            token_address,
            token_symbol,
            token_id: js_or(prop(data, "tokenId"), Value::Null),
            chain: js_or(prop(data, "chain"), Value::String("bsc".to_string())),
            trade_direction: direction,
            trade_status: status,
            success,
            is_virtual_trade: is_virtual,
            input_currency,
            output_currency,
            input_amount,
            output_amount,
            unit_price,
            error_message,
            tx_hash,
            gas_used,
            gas_price,
            metadata,
            created_at_ms,
            executed_at_ms,
            undefined,
        }
    }

    /// Programmatic constructor used by `executeTrade` / live execution paths.
    #[allow(clippy::too_many_arguments)]
    pub fn new_basic(
        id: String,
        experiment_id: &str,
        signal_id: Option<String>,
        token_address: &str,
        token_symbol: &str,
        trade_direction: &str,
        trade_status: &str,
        success: bool,
        is_virtual_trade: bool,
        input_currency: &str,
        output_currency: &str,
        input_amount: &str,
        output_amount: &str,
        unit_price: &str,
        tx_hash: Option<String>,
        metadata: Value,
        created_at_ms: f64,
        executed_at_ms: Option<f64>,
    ) -> Self {
        Self {
            id,
            experiment_id: Value::String(experiment_id.to_string()),
            signal_id: signal_id.map(Value::String).unwrap_or(Value::Null),
            token_address: Value::String(token_address.to_string()),
            token_symbol: Value::String(token_symbol.to_string()),
            token_id: Value::Null,
            chain: Value::String("bsc".to_string()),
            trade_direction: Value::String(trade_direction.to_string()),
            trade_status: Value::String(trade_status.to_string()),
            success: Value::Bool(success),
            is_virtual_trade: Value::Bool(is_virtual_trade),
            input_currency: Value::String(input_currency.to_string()),
            output_currency: Value::String(output_currency.to_string()),
            input_amount: Value::String(input_amount.to_string()),
            output_amount: Value::String(output_amount.to_string()),
            unit_price: Value::String(unit_price.to_string()),
            error_message: Value::Null,
            tx_hash: tx_hash.map(Value::String).unwrap_or(Value::Null),
            gas_used: Value::Null,
            gas_price: Value::Null,
            metadata,
            created_at_ms,
            executed_at_ms,
            undefined: BTreeSet::new(),
        }
    }

    /// `Trade.fromDatabaseFormat(dbRow)` — note JS passes `new Date(dbRow.created_at)`
    /// directly (null → epoch 0, missing/invalid → Invalid Date) and
    /// `executed_at ? new Date(...) : null`; errorMessage/txHash/gasUsed/gasPrice
    /// are not mapped in JS → `undefined`.
    pub fn from_database_format(row: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let mut undefined = BTreeSet::new();
        let id = match prop(row, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let created_at_ms = match prop(row, "created_at") {
            Some(v) => js_new_date_ms(v),
            None => f64::NAN,
        };
        let executed_at_ms = match prop(row, "executed_at") {
            Some(v) if js_truthy(v) => Some(js_new_date_ms(v)),
            _ => None,
        };
        let metadata = match prop(row, "metadata") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Object(Map::new()),
        };
        let mut raw_db = |col: &str, undef_name: &str| -> Value {
            match prop(row, col) {
                Some(v) => v.clone(),
                None => {
                    mark_undefined(&mut undefined, undef_name);
                    Value::Null
                }
            }
        };
        let experiment_id = raw_db("experiment_id", "experimentId");
        let token_address = raw_db("token_address", "tokenAddress");
        let token_symbol = raw_db("token_symbol", "tokenSymbol");
        let input_currency = raw_db("input_currency", "inputCurrency");
        let output_currency = raw_db("output_currency", "outputCurrency");
        let input_amount = raw_db("input_amount", "inputAmount");
        let output_amount = raw_db("output_amount", "outputAmount");
        let unit_price = raw_db("unit_price", "unitPrice");
        let success = match prop(row, "success") {
            None | Some(Value::Null) => Value::Bool(false),
            Some(v) => v.clone(),
        };
        let is_virtual = match prop(row, "is_virtual_trade") {
            None => Value::Bool(true),
            Some(v) => v.clone(),
        };
        let direction = match prop(row, "trade_direction") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => {
                mark_undefined(&mut undefined, "tradeDirection");
                Value::Null
            }
        };
        let status = match prop(row, "trade_status") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::String("pending".to_string()),
        };
        let chain = match prop(row, "chain") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::String("bsc".to_string()),
        };
        for name in ["errorMessage", "txHash", "gasUsed", "gasPrice"] {
            mark_undefined(&mut undefined, name);
        }
        let _ = clock;
        Self {
            id,
            experiment_id,
            signal_id: js_or(prop(row, "signal_id"), Value::Null),
            token_address,
            token_symbol,
            token_id: js_or(prop(row, "token_id"), Value::Null),
            chain,
            trade_direction: direction,
            trade_status: status,
            success,
            is_virtual_trade: is_virtual,
            input_currency,
            output_currency,
            input_amount,
            output_amount,
            unit_price,
            error_message: Value::Null,
            tx_hash: Value::Null,
            gas_used: Value::Null,
            gas_price: Value::Null,
            metadata,
            created_at_ms,
            executed_at_ms,
            undefined,
        }
    }

    /// `toDatabaseFormat()` — exact key order; JS `undefined` properties are
    /// omitted by JSON serialization; `0` / `""` amounts → null. Invalid dates
    /// throw `RangeError` in JS → `Err`.
    pub fn to_database_format(&self) -> Result<Value, String> {
        let mut m = Map::new();
        let mut put = |k: &str, v: Value| {
            m.insert(k.to_string(), v);
        };
        put("id", Value::String(self.id.clone()));
        if !self.undefined.contains("experimentId") {
            put("experiment_id", self.experiment_id.clone());
        }
        put("signal_id", self.signal_id.clone());
        if !self.undefined.contains("tokenAddress") {
            put("token_address", self.token_address.clone());
        }
        if !self.undefined.contains("tokenSymbol") {
            put("token_symbol", self.token_symbol.clone());
        }
        put("token_id", self.token_id.clone());
        put("chain", self.chain.clone());
        if !self.undefined.contains("tradeDirection") {
            put("trade_direction", self.trade_direction.clone());
        }
        put("trade_status", self.trade_status.clone());
        if !self.undefined.contains("inputCurrency") {
            put("input_currency", self.input_currency.clone());
        }
        if !self.undefined.contains("outputCurrency") {
            put("output_currency", self.output_currency.clone());
        }
        put(
            "input_amount",
            truthy_to_string_or_null(Some(&self.input_amount)),
        );
        put(
            "output_amount",
            truthy_to_string_or_null(Some(&self.output_amount)),
        );
        put("unit_price", truthy_to_string_or_null(Some(&self.unit_price)));
        put("success", self.success.clone());
        put("is_virtual_trade", self.is_virtual_trade.clone());
        put("created_at", Value::String(iso_checked(self.created_at_ms)?));
        put(
            "executed_at",
            match self.executed_at_ms {
                Some(ms) => Value::String(iso_checked(ms)?),
                None => Value::Null,
            },
        );
        put("metadata", self.metadata.clone());
        Ok(Value::Object(m))
    }

    pub fn mark_as_success(&mut self, clock: &dyn Clock) {
        self.trade_status = Value::String("success".to_string());
        self.success = Value::Bool(true);
        if self.executed_at_ms.is_none() {
            self.executed_at_ms = Some(clock.now_ms());
        }
    }

    pub fn mark_as_failed(&mut self, message: &str) {
        self.trade_status = Value::String("failed".to_string());
        self.success = Value::Bool(false);
        self.error_message = Value::String(message.to_string());
    }

    /// `validate()`.
    pub fn validate(&self) -> Value {
        let mut errors: Vec<Value> = Vec::new();
        if !self.experiment_id.as_str().map(|s| !s.is_empty()).unwrap_or(false)
            && !js_truthy(&self.experiment_id)
        {
            errors.push(Value::String("experimentId is required".into()));
        }
        if !js_truthy(&self.token_address) {
            errors.push(Value::String("tokenAddress is required".into()));
        }
        if !js_truthy(&self.token_symbol) {
            errors.push(Value::String("tokenSymbol is required".into()));
        }
        if !js_truthy(&self.trade_direction) {
            errors.push(Value::String("tradeDirection is required".into()));
        }
        let dir = self.trade_direction.as_str();
        if dir != Some("buy") && dir != Some("sell") && js_truthy(&self.trade_direction) {
            errors.push(Value::String("tradeDirection must be buy or sell".into()));
        }
        if !js_truthy(&self.input_currency) {
            errors.push(Value::String("inputCurrency is required".into()));
        }
        if !js_truthy(&self.output_currency) {
            errors.push(Value::String("outputCurrency is required".into()));
        }
        if matches!(self.input_amount, Value::Null) || self.undefined.contains("inputAmount") {
            errors.push(Value::String("inputAmount is required".into()));
        }
        serde_json::json!({"valid": errors.is_empty(), "errors": errors})
    }

    /// `toJSON()` (API response shape).
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        let mut put = |k: &str, v: Value| {
            m.insert(k.to_string(), v);
        };
        put("id", Value::String(self.id.clone()));
        if !self.undefined.contains("experimentId") {
            put("experiment_id", self.experiment_id.clone());
        }
        put("signal_id", self.signal_id.clone());
        if !self.undefined.contains("tokenAddress") {
            put("token_address", self.token_address.clone());
        }
        if !self.undefined.contains("tokenSymbol") {
            put("token_symbol", self.token_symbol.clone());
        }
        put("token_id", self.token_id.clone());
        put("chain", self.chain.clone());
        if !self.undefined.contains("tradeDirection") {
            put("trade_direction", self.trade_direction.clone());
            put("direction", self.trade_direction.clone());
        }
        put("trade_status", self.trade_status.clone());
        put("status", self.trade_status.clone());
        if !self.undefined.contains("inputCurrency") {
            put("input_currency", self.input_currency.clone());
        }
        if !self.undefined.contains("outputCurrency") {
            put("output_currency", self.output_currency.clone());
        }
        put("input_amount", self.input_amount.clone());
        put("output_amount", self.output_amount.clone());
        put("unit_price", self.unit_price.clone());
        put("success", self.success.clone());
        put("is_virtual_trade", self.is_virtual_trade.clone());
        if !self.undefined.contains("errorMessage") {
            put("error_message", self.error_message.clone());
        }
        if !self.undefined.contains("txHash") {
            put("tx_hash", self.tx_hash.clone());
        }
        if !self.undefined.contains("gasUsed") {
            put("gas_used", self.gas_used.clone());
        }
        if !self.undefined.contains("gasPrice") {
            put("gas_price", self.gas_price.clone());
        }
        put("metadata", self.metadata.clone());
        let created = date_json_value(self.created_at_ms);
        put("created_at", created.clone());
        put(
            "executed_at",
            match self.executed_at_ms {
                Some(ms) => date_json_value(ms),
                None => Value::Null,
            },
        );
        put("timestamp", created);
        Value::Object(m)
    }

    pub fn to_log_format(&self) -> Value {
        serde_json::json!({
            "id": self.id,
            "symbol": self.token_symbol,
            "tokenAddress": self.token_address,
            "direction": self.trade_direction,
            "inputCurrency": self.input_currency,
            "outputCurrency": self.output_currency,
            "inputAmount": self.input_amount,
            "outputAmount": self.output_amount,
            "unitPrice": self.unit_price,
            "status": self.trade_status,
            "success": self.success,
            "errorMessage": self.error_message,
            "executedAt": self.executed_at_ms.map(date_json_value).unwrap_or(Value::Null),
        })
    }

    /// `fromVirtualTrade` / `fromLiveTrade` factory (truthy defaults match JS).
    #[allow(clippy::too_many_arguments)]
    pub fn from_trade_result(
        trade_result: &Value,
        experiment_id: &str,
        signal_id: Option<&str>,
        native_currency: &str,
        is_virtual: bool,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Self {
        let is_buy = prop(trade_result, "direction").and_then(|v| v.as_str()) == Some("buy");
        let token_symbol = prop(trade_result, "symbol")
            .filter(|v| js_truthy(v))
            .cloned()
            .unwrap_or_else(|| Value::String("UNKNOWN".into()));
        let amount = prop(trade_result, "amount")
            .filter(|v| js_truthy(v))
            .cloned()
            .unwrap_or_else(|| Value::from(0));
        let price = prop(trade_result, "price")
            .filter(|v| js_truthy(v))
            .cloned()
            .unwrap_or_else(|| Value::from(0));
        let amt_f = js_num_value(&amount);
        let pr_f = js_num_value(&price);
        let prod = Value::from(amt_f * pr_f);
        let (input_currency, output_currency, input_amount, output_amount) = if is_buy {
            (
                Value::String(native_currency.to_string()),
                token_symbol.clone(),
                prod,
                amount.clone(),
            )
        } else {
            (
                token_symbol.clone(),
                Value::String(native_currency.to_string()),
                amount.clone(),
                prod,
            )
        };
        let mut metadata: Map<String, Value> = match prop(trade_result, "metadata") {
            Some(Value::Object(m)) => m.clone(),
            _ => Map::new(),
        };
        if let Some(v) = prop(trade_result, "cards") {
            metadata.insert("cards".into(), v.clone());
        }
        if let Some(v) = prop(trade_result, "cardConfig") {
            metadata.insert("cardConfig".into(), v.clone());
        }
        let success = prop(trade_result, "success").map(js_truthy).unwrap_or(false);
        let mut data = Map::new();
        data.insert("experimentId".into(), Value::String(experiment_id.to_string()));
        data.insert(
            "signalId".into(),
            signal_id.map(|s| Value::String(s.to_string())).unwrap_or(Value::Null),
        );
        if let Some(v) = prop(trade_result, "tokenAddress") {
            data.insert("tokenAddress".into(), v.clone());
        }
        data.insert("tokenSymbol".into(), token_symbol);
        data.insert(
            "chain".into(),
            prop(trade_result, "chain")
                .filter(|v| js_truthy(v))
                .cloned()
                .unwrap_or_else(|| Value::String("bsc".into())),
        );
        if let Some(v) = prop(trade_result, "direction") {
            data.insert("tradeDirection".into(), v.clone());
        }
        data.insert(
            "tradeStatus".into(),
            Value::String(if success { "success" } else { "failed" }.into()),
        );
        data.insert("success".into(), Value::Bool(success));
        data.insert("isVirtualTrade".into(), Value::Bool(is_virtual));
        data.insert("inputCurrency".into(), input_currency);
        data.insert("outputCurrency".into(), output_currency);
        data.insert("inputAmount".into(), input_amount);
        data.insert("outputAmount".into(), output_amount);
        data.insert("unitPrice".into(), price);
        if let Some(v) = prop(trade_result, "error") {
            data.insert("errorMessage".into(), v.clone());
        }
        for key in ["txHash", "gasUsed", "gasPrice"] {
            if let Some(v) = prop(trade_result, key) {
                data.insert(key.into(), v.clone());
            }
        }
        let executed_at = prop(trade_result, "executedAt")
            .filter(|v| js_truthy(v))
            .cloned()
            .unwrap_or_else(|| Value::String(clock.now_iso()));
        data.insert("executedAt".into(), executed_at);
        if is_virtual {
            if let Some(v) = prop(trade_result, "timestamp") {
                data.insert("createdAt".into(), v.clone());
            }
        }
        data.insert("metadata".into(), Value::Object(metadata));
        Self::from_js(&Value::Object(data), ids, clock)
    }

    /// `fromDatabaseFormat` mapping convenience (alias).
    pub fn js_nullish_default_check(&self) -> Value {
        js_or(Some(&self.chain), Value::String("bsc".to_string()))
    }
}

fn js_num_value(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => s.parse::<f64>().unwrap_or(f64::NAN),
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => f64::NAN,
    }
}
