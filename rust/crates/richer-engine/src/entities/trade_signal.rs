//! `TradeSignal` entity (`src/trading-engine/entities/TradeSignal.js`).

use std::collections::BTreeSet;

use crate::entities::{date_json_value, iso_checked, js_new_date_ms, js_or, js_to_string, js_truthy, ordered_map, prop};
use crate::traits::{Clock, IdGenerator};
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
    pub executed: Value,
    /// `created_at` epoch ms (`NaN` = JS Invalid Date).
    pub created_at_ms: f64,
    /// JS properties whose value is `undefined`.
    pub undefined: BTreeSet<String>,
}

impl TradeSignal {
    /// JS constructor. `action = data.action || data.signalType?.toLowerCase()`
    /// throws TypeError when `action` is falsy and `signalType` is non-nullish
    /// non-string.
    pub fn from_js(data: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Result<Self, String> {
        let mut undefined = BTreeSet::new();
        let id = match prop(data, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let signal_type_val = prop(data, "signalType");
        let (signal_type, st_undefined) = match signal_type_val {
            Some(v) => (v.clone(), false),
            None => (Value::Null, true),
        };
        if st_undefined {
            undefined.insert("signalType".to_string());
        }
        let action = match prop(data, "action") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => match signal_type_val {
                None | Some(Value::Null) => {
                    undefined.insert("action".to_string());
                    Value::Null
                }
                Some(Value::String(s)) => Value::String(s.to_lowercase()),
                Some(_) => {
                    return Err(
                        "TypeError: signalData.signalType?.toLowerCase is not a function".to_string()
                    )
                }
            },
        };
        let created_ms = match prop(data, "createdAt") {
            Some(v) if js_truthy(v) => js_new_date_ms(v),
            _ => clock.now_ms(),
        };
        let raw = |key: &str, undef: &mut BTreeSet<String>| -> Value {
            match prop(data, key) {
                Some(v) => v.clone(),
                None => {
                    undef.insert(key.to_string());
                    Value::Null
                }
            }
        };
        let experiment_id = raw("experimentId", &mut undefined);
        let token_address = raw("tokenAddress", &mut undefined);
        let token_symbol = raw("tokenSymbol", &mut undefined);
        let confidence = raw("confidence", &mut undefined);
        let reason = raw("reason", &mut undefined);
        let executed = match prop(data, "executed") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Bool(false),
        };
        let metadata = match prop(data, "metadata") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Object(Map::new()),
        };
        Ok(Self {
            id,
            experiment_id,
            token_address,
            token_symbol,
            chain: js_or(prop(data, "chain"), Value::String("bsc".to_string())),
            signal_type,
            action,
            confidence,
            reason,
            metadata,
            gmgn_security_raw_data: js_or(prop(data, "gmgn_security_raw_data"), Value::Null),
            gmgn_token_info_raw_data: js_or(prop(data, "gmgn_token_info_raw_data"), Value::Null),
            executed,
            created_at_ms: created_ms,
            undefined,
        })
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
            executed: Value::Bool(false),
            created_at_ms,
            undefined: BTreeSet::new(),
        }
    }

    /// `TradeSignal.fromDatabaseFormat(dbRow)`.
    pub fn from_database_format(row: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Result<Self, String> {
        let mut undefined = BTreeSet::new();
        let id = match prop(row, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let created_at_ms = match prop(row, "created_at") {
            Some(v) => js_new_date_ms(v),
            None => f64::NAN,
        };
        let raw = |col: &str, undef_name: &str, undef: &mut BTreeSet<String>| -> Value {
            match prop(row, col) {
                Some(v) => v.clone(),
                None => {
                    undef.insert(undef_name.to_string());
                    Value::Null
                }
            }
        };
        let experiment_id = raw("experiment_id", "experimentId", &mut undefined);
        let token_address = raw("token_address", "tokenAddress", &mut undefined);
        let token_symbol = raw("token_symbol", "tokenSymbol", &mut undefined);
        let confidence = raw("confidence", "confidence", &mut undefined);
        let reason = raw("reason", "reason", &mut undefined);
        let signal_type = raw("signal_type", "signalType", &mut undefined);
        let action_raw = prop(row, "action");
        let action = match action_raw {
            Some(v) if js_truthy(v) => v.clone(),
            _ => match signal_type.as_str() {
                Some(s) => Value::String(s.to_lowercase()),
                None => {
                    if js_truthy(&signal_type) {
                        return Err(
                            "TypeError: signalData.signalType?.toLowerCase is not a function".to_string()
                        );
                    }
                    undefined.insert("action".to_string());
                    Value::Null
                }
            },
        };
        let metadata = match prop(row, "metadata") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Object(Map::new()),
        };
        let executed = match prop(row, "executed") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Bool(false),
        };
        let _ = clock;
        Ok(Self {
            id,
            experiment_id,
            token_address,
            token_symbol,
            chain: js_or(prop(row, "chain"), Value::String("bsc".to_string())),
            signal_type,
            action,
            confidence,
            reason,
            metadata,
            gmgn_security_raw_data: js_or(prop(row, "gmgn_security_raw_data"), Value::Null),
            gmgn_token_info_raw_data: js_or(prop(row, "gmgn_token_info_raw_data"), Value::Null),
            executed,
            created_at_ms,
            undefined,
        })
    }

    /// `toDatabaseFormat()` — exact key order; `undefined` keys omitted;
    /// invalid `createdAt` → `RangeError` Err.
    pub fn to_database_format(&self) -> Result<Value, String> {
        Self::assemble_database_format(
            self.id.clone(),
            &self.undefined,
            self.experiment_id.clone(),
            self.token_address.clone(),
            self.token_symbol.clone(),
            self.chain.clone(),
            self.signal_type.clone(),
            self.action.clone(),
            self.confidence.clone(),
            self.reason.clone(),
            self.metadata.clone(),
            self.gmgn_security_raw_data.clone(),
            self.gmgn_token_info_raw_data.clone(),
            self.executed.clone(),
            self.created_at_ms,
        )
    }

    /// Same as `to_database_format` but consumes the signal (moves `metadata`
    /// and the other owned fields instead of deep-cloning the large metadata
    /// object).
    pub fn into_database_format(self) -> Result<Value, String> {
        Self::assemble_database_format(
            self.id,
            &self.undefined,
            self.experiment_id,
            self.token_address,
            self.token_symbol,
            self.chain,
            self.signal_type,
            self.action,
            self.confidence,
            self.reason,
            self.metadata,
            self.gmgn_security_raw_data,
            self.gmgn_token_info_raw_data,
            self.executed,
            self.created_at_ms,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn assemble_database_format(
        id: String,
        undefined: &BTreeSet<String>,
        experiment_id: Value,
        token_address: Value,
        token_symbol: Value,
        chain: Value,
        signal_type: Value,
        action: Value,
        confidence: Value,
        reason: Value,
        metadata: Value,
        gmgn_security_raw_data: Value,
        gmgn_token_info_raw_data: Value,
        executed: Value,
        created_at_ms: f64,
    ) -> Result<Value, String> {
        let mut m = Map::new();
        let mut put = |k: &str, v: Value| {
            m.insert(k.to_string(), v);
        };
        put("id", Value::String(id));
        if !undefined.contains("experimentId") {
            put("experiment_id", experiment_id);
        }
        if !undefined.contains("tokenAddress") {
            put("token_address", token_address);
        }
        if !undefined.contains("tokenSymbol") {
            put("token_symbol", token_symbol);
        }
        put("chain", chain);
        if !undefined.contains("signalType") {
            put("signal_type", signal_type);
        }
        if !undefined.contains("action") {
            put("action", action);
        }
        if !undefined.contains("confidence") {
            put("confidence", confidence);
        }
        if !undefined.contains("reason") {
            put("reason", reason);
        }
        put("metadata", metadata);
        put("gmgn_security_raw_data", gmgn_security_raw_data);
        put("gmgn_token_info_raw_data", gmgn_token_info_raw_data);
        put("executed", executed);
        put("created_at", Value::String(iso_checked(created_at_ms)?));
        Ok(Value::Object(m))
    }

    /// `markAsExecuted(tradeResult = null)` — falsy tradeResult is a no-op
    /// (including `Some(Null)`); `tradeResult.trade || null`.
    pub fn mark_as_executed(&mut self, trade_result: Option<&Value>) {
        self.executed = Value::Bool(true);
        let tr = match trade_result {
            Some(v) if js_truthy(v) => v,
            _ => return,
        };
        let success = prop(tr, "success").cloned().unwrap_or(Value::Null);
        let trade = match prop(tr, "trade") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Null,
        };
        if let Value::Object(meta) = &mut self.metadata {
            let mut out = Map::new();
            out.insert("success".to_string(), success);
            out.insert("trade".to_string(), trade);
            meta.insert("tradeResult".to_string(), Value::Object(out));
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

    /// `validate()`.
    pub fn validate(&self) -> Value {
        let mut errors: Vec<Value> = Vec::new();
        if !js_truthy(&self.experiment_id) {
            errors.push(Value::String("experimentId is required".into()));
        }
        if !js_truthy(&self.token_address) {
            errors.push(Value::String("tokenAddress is required".into()));
        }
        if !js_truthy(&self.token_symbol) {
            errors.push(Value::String("tokenSymbol is required".into()));
        }
        if !js_truthy(&self.signal_type) {
            errors.push(Value::String("signalType is required".into()));
        }
        let st = self.signal_type.as_str();
        if js_truthy(&self.signal_type) && !matches!(st, Some("BUY") | Some("SELL") | Some("OBSERVE")) {
            errors.push(Value::String("signalType must be BUY, SELL, or OBSERVE".into()));
        }
        let act = self.action.as_str();
        if !js_truthy(&self.action) || !matches!(act, Some("buy") | Some("sell") | Some("hold")) {
            errors.push(Value::String("action must be buy, sell, or hold".into()));
        }
        serde_json::json!({"valid": errors.is_empty(), "errors": errors})
    }

    pub fn to_log_format(&self) -> Value {
        serde_json::json!({
            "id": self.id,
            "signalType": self.signal_type,
            "action": self.action,
            "symbol": self.token_symbol,
            "tokenAddress": self.token_address,
            "confidence": self.confidence,
            "reason": self.reason,
            "executed": self.executed,
            "timestamp": date_json_value(self.created_at_ms),
        })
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
        if !self.undefined.contains("tokenAddress") {
            put("token_address", self.token_address.clone());
        }
        if !self.undefined.contains("tokenSymbol") {
            put("token_symbol", self.token_symbol.clone());
        }
        put("chain", self.chain.clone());
        if !self.undefined.contains("signalType") {
            put("signal_type", self.signal_type.clone());
        }
        if !self.undefined.contains("action") {
            put("action", self.action.clone());
        }
        if !self.undefined.contains("confidence") {
            put("confidence", self.confidence.clone());
        }
        if !self.undefined.contains("reason") {
            put("reason", self.reason.clone());
        }
        put("metadata", self.metadata.clone());
        put("executed", self.executed.clone());
        let exec_reason = match prop(&self.metadata, "execution_reason") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Null,
        };
        put("execution_reason", exec_reason);
        let status = match prop(&self.metadata, "execution_status") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::Null,
        };
        put("execution_status", status);
        put(
            "executed_at",
            match prop(&self.metadata, "executed_at") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::Null,
            },
        );
        put("created_at", date_json_value(self.created_at_ms));
        Value::Object(m)
    }

    /// `fromStrategySignal` factory.
    pub fn from_strategy_signal(
        strategy_signal: &Value,
        experiment_id: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<Self, String> {
        let mut base = Map::new();
        base.insert(
            "price".into(),
            prop(strategy_signal, "price")
                .filter(|v| js_truthy(v))
                .cloned()
                .unwrap_or(Value::Null),
        );
        for key in [
            "earlyReturn", "buyPrice", "currentPrice", "firstPrice", "sellRatio",
            "profitPercent", "holdDuration",
        ] {
            if let Some(v) = prop(strategy_signal, key) {
                base.insert(key.to_string(), v.clone());
            } else {
                // JS object literal sets key to undefined; JSON omits
            }
        }
        for key in ["strategyId", "strategyName"] {
            base.insert(
                key.into(),
                prop(strategy_signal, key)
                    .filter(|v| js_truthy(v))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
        }
        if let Some(Value::Object(factors)) = prop(strategy_signal, "factors") {
            for (k, v) in factors {
                base.insert(k.clone(), v.clone());
            }
        }
        if let Some(v) = prop(strategy_signal, "sellCalculatedRatio") {
            base.insert("sellCalculatedRatio".into(), v.clone());
        }
        let signal_type = match prop(strategy_signal, "signalType") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => {
                let act = prop(strategy_signal, "action").and_then(|v| v.as_str());
                Value::String(if act == Some("buy") { "BUY" } else { "SELL" }.into())
            }
        };
        let mut data = Map::new();
        data.insert("experimentId".into(), Value::String(experiment_id.to_string()));
        if let Some(v) = prop(strategy_signal, "tokenAddress") {
            data.insert("tokenAddress".into(), v.clone());
        }
        if let Some(v) = prop(strategy_signal, "symbol") {
            data.insert("tokenSymbol".into(), v.clone());
        }
        data.insert(
            "chain".into(),
            prop(strategy_signal, "chain")
                .filter(|v| js_truthy(v))
                .cloned()
                .unwrap_or_else(|| Value::String("bsc".into())),
        );
        data.insert("signalType".into(), signal_type);
        if let Some(v) = prop(strategy_signal, "action") {
            data.insert("action".into(), v.clone());
        }
        if let Some(v) = prop(strategy_signal, "confidence") {
            data.insert("confidence".into(), v.clone());
        }
        if let Some(v) = prop(strategy_signal, "reason") {
            data.insert("reason".into(), v.clone());
        }
        data.insert("metadata".into(), Value::Object(base));
        data.insert("executed".into(), Value::Bool(false));
        if let Some(v) = prop(strategy_signal, "timestamp").filter(|v| js_truthy(v)) {
            data.insert("createdAt".into(), v.clone());
        }
        Self::from_js(&Value::Object(data), ids, clock)
    }

    #[allow(dead_code)]
    fn _ordered(_: Map<String, Value>) -> Value {
        Value::Object(ordered_map(vec![]))
    }
}
