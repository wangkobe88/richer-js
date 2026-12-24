//! `RoundSummary` — parity stub (abstract-engine-mechanisms.md §9.5, OQ-M5-7).
//!
//! The JS `RoundSummary` has NO `totalSignals/buySignals/sellSignals/
//! executedTrades` properties (so `getMetrics().summary` and stop logs read
//! `undefined`). Per Lead quirk-parity ruling we deliberately do not add them.

use serde_json::{Map, Value};

#[derive(Debug, Clone)]
pub struct RoundSummary {
    pub experiment_id: String,
    pub blockchain: String,
    pub native_currency: String,
    pub round_data: Map<String, Value>,
}

impl RoundSummary {
    pub fn new(experiment_id: impl Into<String>, blockchain: impl Into<String>) -> Self {
        let blockchain = blockchain.into();
        let native_currency = if blockchain == "bsc" {
            "BNB".to_string()
        } else {
            "BNB".to_string()
        };
        Self {
            experiment_id: experiment_id.into(),
            blockchain,
            native_currency,
            round_data: Map::new(),
        }
    }

    pub fn start_round(&mut self, now_ms: f64) {
        self.round_data.insert(
            "startedAt".to_string(),
            Value::from(now_ms),
        );
    }

    pub fn record_signal(&mut self, signal: &Value) {
        let list = self
            .round_data
            .entry("signals".to_string())
            .or_insert_with(|| Value::Array(Vec::new()));
        if let Some(arr) = list.as_array_mut() {
            arr.push(signal.clone());
        }
    }

    pub fn record_signal_execution(&mut self, execution: &Value) {
        let list = self
            .round_data
            .entry("executions".to_string())
            .or_insert_with(|| Value::Array(Vec::new()));
        if let Some(arr) = list.as_array_mut() {
            arr.push(execution.clone());
        }
    }

    pub fn record_collector_stats(&mut self, stats: &Value) {
        self.round_data
            .insert("collectorStats".to_string(), stats.clone());
    }

    pub fn record_token_indicators(&mut self, indicators: &Value) {
        self.round_data
            .insert("tokenIndicators".to_string(), indicators.clone());
    }

    pub fn record_position(&mut self, position: &Value) {
        self.round_data
            .insert("position".to_string(), position.clone());
    }

    pub fn record_portfolio(&mut self, portfolio: &Value) {
        self.round_data
            .insert("portfolio".to_string(), portfolio.clone());
    }

    pub fn get_round_data(&self) -> Value {
        Value::Object(self.round_data.clone())
    }
}
