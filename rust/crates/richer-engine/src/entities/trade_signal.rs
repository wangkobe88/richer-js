//! `TradeSignal` entity (`src/trading-engine/entities/TradeSignal.js`).

use crate::entities::{js_or, js_truthy, ordered_map, parse_date_ms, prop, js_to_string};
use crate::traits::{iso_from_ms, Clock, IdGenerator};
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct TradeSignal {
    pub id: String,
    pub experiment_id: Value,
    pub token_address: Value,
    pub token_symbol: Value,
    pub chain: Value,
    pub signal_type: Value,
    pub action: Value,
    pub confidence: Value,
    pub reason: Value,
    pub metadata: Value,
    pub gmgn_security_raw_data: Value,
    pub gmgn_token_info_raw_data: Value,
    pub executed: bool,
    pub created_at_ms: f64,
}

impl TradeSignal {
    pub fn from_js(data: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let id = match prop(data, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let signal_type = prop(data, "signalType").cloned().unwrap_or(Value::Null);
        let action = match prop(data, "action") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => match &signal_type {
                Value::String(s) => Value::String(s.to_lowercase()),
                _ => Value::Null,
            },
        };
        let created_ms = match prop(data, "createdAt") {
            Some(v) if js_truthy(v) => parse_date_ms(v).unwrap_or_else(|| clock.now_ms()),
            _ => clock.now_ms(),
        };
        Self {
            id,
            experiment_id: prop(data, "experimentId").cloned().unwrap_or(Value::Null),
            token_address: prop(data, "tokenAddress").cloned().unwrap_or(Value::Null),
            token_symbol: prop(data, "tokenSymbol").cloned().unwrap_or(Value::Null),
            chain: js_or(prop(data, "chain"), Value::String("bsc".to_string())),
            signal_type,
            action,
            confidence: prop(data, "confidence").cloned().unwrap_or(Value::Null),
            reason: prop(data, "reason").cloned().unwrap_or(Value::Null),
            metadata: match prop(data, "metadata") {
                Some(v) if v.is_object() => v.clone(),
                _ => Value::Object(Map::new()),
            },
            gmgn_security_raw_data: js_or(prop(data, "gmgn_security_raw_data"), Value::Null),
            gmgn_token_info_raw_data: js_or(prop(data, "gmgn_token_info_raw_data"), Value::Null),
            executed: match prop(data, "executed") {
                Some(v) => js_truthy(v),
                None => false,
            },
            created_at_ms: created_ms,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new_basic(
        id: String,
        experiment_id: &str,
        token_address: &str,
        token_symbol: &str,
        chain: &str,
        signal_type: &str,
        action: &str,
        confidence: Value,
        reason: &str,
        metadata: Value,
        created_at_ms: f64,
    ) -> Self {
        Self {
            id,
            experiment_id: Value::String(experiment_id.to_string()),
            token_address: Value::String(token_address.to_string()),
            token_symbol: Value::String(token_symbol.to_string()),
            chain: Value::String(chain.to_string()),
            signal_type: Value::String(signal_type.to_string()),
            action: Value::String(action.to_string()),
            confidence,
            reason: Value::String(reason.to_string()),
            metadata,
            gmgn_security_raw_data: Value::Null,
            gmgn_token_info_raw_data: Value::Null,
            executed: false,
            created_at_ms,
        }
    }

    pub fn from_database_format(row: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let data = serde_json::json!({
            "id": prop(row, "id").cloned().unwrap_or(Value::Null),
            "experimentId": prop(row, "experiment_id").cloned().unwrap_or(Value::Null),
            "tokenAddress": prop(row, "token_address").cloned().unwrap_or(Value::Null),
            "tokenSymbol": prop(row, "token_symbol").cloned().unwrap_or(Value::Null),
            "chain": prop(row, "chain").cloned().unwrap_or(Value::Null),
            "signalType": prop(row, "signal_type").cloned().unwrap_or(Value::Null),
            "action": prop(row, "action").cloned().unwrap_or(Value::Null),
            "confidence": prop(row, "confidence").cloned().unwrap_or(Value::Null),
            "reason": prop(row, "reason").cloned().unwrap_or(Value::Null),
            "metadata": prop(row, "metadata").cloned().unwrap_or(Value::Null),
            "gmgn_security_raw_data": prop(row, "gmgn_security_raw_data").cloned().unwrap_or(Value::Null),
            "gmgn_token_info_raw_data": prop(row, "gmgn_token_info_raw_data").cloned().unwrap_or(Value::Null),
            "executed": prop(row, "executed").cloned().unwrap_or(Value::Null),
            "createdAt": prop(row, "created_at").cloned().unwrap_or(Value::Null),
        });
        Self::from_js(&data, ids, clock)
    }

    /// `toDatabaseFormat()` — exact key order.
    pub fn to_database_format(&self) -> Value {
        Value::Object(ordered_map(vec![
            ("id", Value::String(self.id.clone())),
            ("experiment_id", self.experiment_id.clone()),
            ("token_address", self.token_address.clone()),
            ("token_symbol", self.token_symbol.clone()),
            ("chain", self.chain.clone()),
            ("signal_type", self.signal_type.clone()),
            ("action", self.action.clone()),
            ("confidence", self.confidence.clone()),
            ("reason", self.reason.clone()),
            ("metadata", self.metadata.clone()),
            ("gmgn_security_raw_data", self.gmgn_security_raw_data.clone()),
            ("gmgn_token_info_raw_data", self.gmgn_token_info_raw_data.clone()),
            ("executed", Value::Bool(self.executed)),
            ("created_at", Value::String(iso_from_ms(self.created_at_ms))),
        ]))
    }

    pub fn mark_as_executed(&mut self, trade_result: Option<&Value>) {
        self.executed = true;
        if let Some(tr) = trade_result {
            let mut meta = match &self.metadata {
                Value::Object(m) => m.clone(),
                _ => Map::new(),
            };
            let mut out = Map::new();
            out.insert(
                "success".to_string(),
                prop(tr, "success").cloned().unwrap_or(Value::Null),
            );
            out.insert(
                "trade".to_string(),
                prop(tr, "trade").cloned().unwrap_or(Value::Null),
            );
            meta.insert("tradeResult".to_string(), Value::Object(out));
            self.metadata = Value::Object(meta);
        }
    }

    pub fn get_unique_key(&self) -> String {
        format!(
            "{}_{}_{}_{}",
            crate::entities::js_to_string(&self.experiment_id),
            crate::entities::js_to_string(&self.token_address),
            crate::entities::js_to_string(&self.signal_type),
            self.created_at_ms.trunc() as i64
        )
    }
}
