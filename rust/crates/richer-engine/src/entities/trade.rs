//! `Trade` entity (`src/trading-engine/entities/Trade.js`).

use crate::entities::{
    js_nullish_or, js_or, js_truthy, ordered_map, parse_date_ms, prop,
    truthy_to_string_or_null, js_to_string,
};
use crate::traits::{iso_from_ms, Clock, IdGenerator};
use serde_json::{Map, Value};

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
    pub success: bool,
    pub is_virtual_trade: bool,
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
    pub created_at_ms: f64,
    pub executed_at_ms: Option<f64>,
}

impl Trade {
    /// JS constructor from an arbitrary input object (`data.*`), generating a
    /// uuid when `id` is falsy.
    pub fn from_js(data: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let id = match prop(data, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let metadata = match prop(data, "metadata") {
            Some(v) if v.is_object() => v.clone(),
            _ => Value::Object(Map::new()),
        };
        let direction = match prop(data, "tradeDirection") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => prop(data, "direction").cloned().unwrap_or(Value::Null),
        };
        let status = match prop(data, "tradeStatus") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => match prop(data, "status") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::String("pending".to_string()),
            },
        };
        let success = match prop(data, "success") {
            Some(Value::Null) | None => false,
            Some(Value::Bool(b)) => *b,
            Some(other) => js_truthy(other),
        };
        let is_virtual = match prop(data, "isVirtualTrade") {
            None => true,
            Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(other) => js_truthy(other),
        };
        // createdAt = (data.createdAt || data.metadata?.timestamp) ? new Date(...) : new Date()
        let ts_source = match prop(data, "createdAt") {
            Some(v) if js_truthy(v) => Some(v),
            _ => match prop(&metadata, "timestamp") {
                Some(v) if js_truthy(v) => Some(v),
                _ => None,
            },
        };
        let created_at_ms = match ts_source.and_then(parse_date_ms) {
            Some(ms) => ms,
            None => clock.now_ms(),
        };
        let executed_at_ms = match prop(data, "executedAt") {
            Some(v) if js_truthy(v) => parse_date_ms(v),
            _ => None,
        };
        Self {
            id,
            experiment_id: prop(data, "experimentId").cloned().unwrap_or(Value::Null),
            signal_id: js_or(prop(data, "signalId"), Value::Null),
            token_address: prop(data, "tokenAddress").cloned().unwrap_or(Value::Null),
            token_symbol: prop(data, "tokenSymbol").cloned().unwrap_or(Value::Null),
            token_id: js_or(prop(data, "tokenId"), Value::Null),
            chain: js_or(prop(data, "chain"), Value::String("bsc".to_string())),
            trade_direction: direction,
            trade_status: status,
            success,
            is_virtual_trade: is_virtual,
            input_currency: prop(data, "inputCurrency").cloned().unwrap_or(Value::Null),
            output_currency: prop(data, "outputCurrency").cloned().unwrap_or(Value::Null),
            input_amount: prop(data, "inputAmount").cloned().unwrap_or(Value::Null),
            output_amount: prop(data, "outputAmount").cloned().unwrap_or(Value::Null),
            unit_price: prop(data, "unitPrice").cloned().unwrap_or(Value::Null),
            error_message: prop(data, "errorMessage").cloned().unwrap_or(Value::Null),
            tx_hash: prop(data, "txHash").cloned().unwrap_or(Value::Null),
            gas_used: prop(data, "gasUsed").cloned().unwrap_or(Value::Null),
            gas_price: prop(data, "gasPrice").cloned().unwrap_or(Value::Null),
            metadata,
            created_at_ms,
            executed_at_ms,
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
            success,
            is_virtual_trade,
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
        }
    }

    pub fn from_database_format(row: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let data = serde_json::json!({
            "id": prop(row, "id").cloned().unwrap_or(Value::Null),
            "experimentId": prop(row, "experiment_id").cloned().unwrap_or(Value::Null),
            "signalId": prop(row, "signal_id").cloned().unwrap_or(Value::Null),
            "tokenAddress": prop(row, "token_address").cloned().unwrap_or(Value::Null),
            "tokenSymbol": prop(row, "token_symbol").cloned().unwrap_or(Value::Null),
            "tokenId": prop(row, "token_id").cloned().unwrap_or(Value::Null),
            "chain": prop(row, "chain").cloned().unwrap_or(Value::Null),
            "tradeDirection": prop(row, "trade_direction").cloned().unwrap_or(Value::Null),
            "tradeStatus": prop(row, "trade_status").cloned().unwrap_or(Value::Null),
            "success": prop(row, "success").cloned().unwrap_or(Value::Null),
            "isVirtualTrade": prop(row, "is_virtual_trade").cloned().unwrap_or(Value::Null),
            "inputCurrency": prop(row, "input_currency").cloned().unwrap_or(Value::Null),
            "outputCurrency": prop(row, "output_currency").cloned().unwrap_or(Value::Null),
            "inputAmount": prop(row, "input_amount").cloned().unwrap_or(Value::Null),
            "outputAmount": prop(row, "output_amount").cloned().unwrap_or(Value::Null),
            "unitPrice": prop(row, "unit_price").cloned().unwrap_or(Value::Null),
            "createdAt": prop(row, "created_at").cloned().unwrap_or(Value::Null),
            "executedAt": prop(row, "executed_at").cloned().unwrap_or(Value::Null),
            "metadata": prop(row, "metadata").cloned().unwrap_or(Value::Null),
        });
        Self::from_js(&data, ids, clock)
    }

    /// `toDatabaseFormat()` — exact key order and truthy-to-null amount rules.
    pub fn to_database_format(&self) -> Value {
        Value::Object(ordered_map(vec![
            ("id", Value::String(self.id.clone())),
            ("experiment_id", self.experiment_id.clone()),
            ("signal_id", self.signal_id.clone()),
            ("token_address", self.token_address.clone()),
            ("token_symbol", self.token_symbol.clone()),
            ("token_id", self.token_id.clone()),
            ("chain", self.chain.clone()),
            ("trade_direction", self.trade_direction.clone()),
            ("trade_status", self.trade_status.clone()),
            ("input_currency", self.input_currency.clone()),
            ("output_currency", self.output_currency.clone()),
            ("input_amount", truthy_to_string_or_null(Some(&self.input_amount))),
            ("output_amount", truthy_to_string_or_null(Some(&self.output_amount))),
            ("unit_price", truthy_to_string_or_null(Some(&self.unit_price))),
            ("success", Value::Bool(self.success)),
            ("is_virtual_trade", Value::Bool(self.is_virtual_trade)),
            ("created_at", Value::String(iso_from_ms(self.created_at_ms))),
            (
                "executed_at",
                match self.executed_at_ms {
                    Some(ms) => Value::String(iso_from_ms(ms)),
                    None => Value::Null,
                },
            ),
            ("metadata", self.metadata.clone()),
        ]))
    }

    pub fn mark_as_success(&mut self, clock: &dyn Clock) {
        self.trade_status = Value::String("success".to_string());
        self.success = true;
        if self.executed_at_ms.is_none() {
            self.executed_at_ms = Some(clock.now_ms());
        }
    }

    pub fn mark_as_failed(&mut self, message: &str) {
        self.trade_status = Value::String("failed".to_string());
        self.success = false;
        self.error_message = Value::String(message.to_string());
    }

    /// `fromDatabaseFormat` mapping convenience (alias).
    pub fn js_nullish_default_check(&self) -> Value {
        js_nullish_or(Some(&self.chain), Value::String("bsc".to_string()))
    }
}
