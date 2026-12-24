//! `RoundSummary` — port of `src/trading-engine/utils/RoundSummary.js`
//! (abstract-engine-mechanisms.md §9.5, OQ-M5-7).
//!
//! The JS `RoundSummary` has NO `totalSignals/buySignals/sellSignals/
//! executedTrades` properties (so `getMetrics().summary` and stop logs read
//! `undefined`). Per Lead quirk-parity ruling we deliberately do not add them.

use indexmap::IndexMap;
use serde_json::{Map, Value};

use crate::entities::{js_or, js_truthy, prop};
use crate::traits::iso_from_ms;

#[derive(Debug, Clone)]
pub struct RoundSummary {
    pub experiment_id: String,
    pub blockchain: String,
    pub native_currency: String,
    /// JS `roundData`:
    /// `{timestamp, loopCount, tokens (Map), portfolio, signals, collectorStats}`
    /// (insertion order preserved).
    pub round_data: Map<String, Value>,
    tokens: IndexMap<String, Value>,
    signals: Vec<Value>,
}

impl RoundSummary {
    pub fn new(experiment_id: impl Into<String>, blockchain: impl Into<String>) -> Self {
        let blockchain = blockchain.into();
        // BlockchainConfig.NATIVE_TOKENS only has bsc → BNB; unknown falls
        // back to 'BNB' in getNativeTokenSymbol.
        let native_currency = "BNB".to_string();
        let mut round_data = Map::new();
        round_data.insert("timestamp".into(), Value::Null);
        round_data.insert("loopCount".into(), Value::from(0));
        round_data.insert("tokens".into(), Value::Object(Map::new()));
        round_data.insert("portfolio".into(), Value::Null);
        round_data.insert("signals".into(), Value::Array(Vec::new()));
        round_data.insert("collectorStats".into(), Value::Null);
        Self {
            experiment_id: experiment_id.into(),
            blockchain,
            native_currency,
            round_data,
            tokens: IndexMap::new(),
            signals: Vec::new(),
        }
    }

    fn sync_round_data(&mut self) {
        let mut tokens_obj = Map::new();
        for (k, v) in &self.tokens {
            tokens_obj.insert(k.clone(), v.clone());
        }
        self.round_data
            .insert("tokens".to_string(), Value::Object(tokens_obj));
        self.round_data
            .insert("signals".to_string(), Value::Array(self.signals.clone()));
    }

    /// `startRound(loopCount)` — resets roundData and sets `timestamp = new Date()`.
    pub fn start_round(&mut self, loop_count: f64, now_ms: f64) {
        self.tokens.clear();
        self.signals.clear();
        self.round_data = Map::new();
        self.round_data.insert(
            "timestamp".into(),
            Value::String(iso_from_ms(now_ms)),
        );
        let loop_val = if loop_count.is_finite() {
            if loop_count.fract() == 0.0 && loop_count.abs() < 9.0e15 {
                Value::from(loop_count as i64)
            } else {
                Value::from(loop_count)
            }
        } else {
            Value::Null
        };
        self.round_data.insert("loopCount".into(), loop_val);
        self.round_data.insert("tokens".into(), Value::Object(Map::new()));
        self.round_data.insert("portfolio".into(), Value::Null);
        self.round_data.insert("signals".into(), Value::Array(Vec::new()));
        self.round_data.insert("collectorStats".into(), Value::Null);
    }

    pub fn record_collector_stats(&mut self, stats: &Value) {
        self.round_data
            .insert("collectorStats".to_string(), stats.clone());
    }

    /// `recordTokenIndicators(tokenAddress, tokenSymbol, indicators,
    /// currentPrice, tokenInfo = {})`.
    #[allow(clippy::too_many_arguments)]
    pub fn record_token_indicators(
        &mut self,
        token_address: &str,
        token_symbol: &str,
        indicators: &Value,
        current_price: &Value,
        token_info: &Value,
        now_ms: f64,
    ) {
        let platform = js_or(prop(token_info, "platform"), Value::String("fourmeme".into()));
        let first_price = js_or(prop(token_info, "firstPrice"), Value::Null);
        let created_at = js_or(prop(token_info, "createdAt"), Value::Null);
        let added_at = match prop(token_info, "addedAt") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::from(now_ms),
        };
        let status = js_or(prop(token_info, "status"), Value::String("monitoring".into()));
        let mut entry = Map::new();
        entry.insert("address".into(), Value::String(token_address.to_string()));
        entry.insert("symbol".into(), Value::String(token_symbol.to_string()));
        entry.insert("platform".into(), platform);
        entry.insert("indicators".into(), indicators.clone());
        entry.insert("currentPrice".into(), current_price.clone());
        entry.insert("firstPrice".into(), first_price);
        entry.insert("signal".into(), Value::Null);
        entry.insert("signalExecuted".into(), Value::Bool(false));
        entry.insert("executionReason".into(), Value::Null);
        entry.insert("position".into(), Value::Null);
        entry.insert("createdAt".into(), created_at);
        entry.insert("addedAt".into(), added_at);
        entry.insert("status".into(), status);
        self.tokens
            .insert(token_address.to_string(), Value::Object(entry));
        self.sync_round_data();
    }

    /// `recordSignal(tokenAddress, signal)`.
    pub fn record_signal(&mut self, token_address: &str, signal: &Value) {
        if let Some(tok) = self.tokens.get_mut(token_address) {
            if let Value::Object(m) = tok {
                m.insert("signal".to_string(), signal.clone());
            }
        }
        let mut item = Map::new();
        item.insert(
            "tokenAddress".to_string(),
            Value::String(token_address.to_string()),
        );
        item.insert("signal".to_string(), signal.clone());
        self.signals.push(Value::Object(item));
        self.sync_round_data();
    }

    /// `recordSignalExecution(tokenAddress, executed, reason = null)`.
    pub fn record_signal_execution(
        &mut self,
        token_address: &str,
        executed: &Value,
        reason: Option<&Value>,
    ) {
        if let Some(tok) = self.tokens.get_mut(token_address) {
            if let Value::Object(m) = tok {
                m.insert("signalExecuted".to_string(), executed.clone());
                m.insert(
                    "executionReason".to_string(),
                    reason.cloned().unwrap_or(Value::Null),
                );
            }
        }
        self.sync_round_data();
    }

    pub fn record_position(&mut self, token_address: &str, position: &Value) {
        if let Some(tok) = self.tokens.get_mut(token_address) {
            if let Value::Object(m) = tok {
                m.insert("position".to_string(), position.clone());
            }
        }
        self.sync_round_data();
    }

    pub fn record_portfolio(&mut self, portfolio_data: &Value) {
        self.round_data
            .insert("portfolio".to_string(), portfolio_data.clone());
    }

    /// `getRoundData()` returns tokens as an array + `signalCount`.
    pub fn get_round_data(&self) -> Value {
        let tokens: Vec<Value> = self.tokens.values().cloned().collect();
        let mut m = Map::new();
        m.insert(
            "timestamp".into(),
            self.round_data
                .get("timestamp")
                .cloned()
                .unwrap_or(Value::Null),
        );
        m.insert(
            "loopCount".into(),
            self.round_data
                .get("loopCount")
                .cloned()
                .unwrap_or(Value::from(0)),
        );
        m.insert("tokens".into(), Value::Array(tokens));
        m.insert(
            "portfolio".into(),
            self.round_data
                .get("portfolio")
                .cloned()
                .unwrap_or(Value::Null),
        );
        m.insert("signalCount".into(), Value::from(self.signals.len()));
        m.insert(
            "collectorStats".into(),
            self.round_data
                .get("collectorStats")
                .cloned()
                .unwrap_or(Value::Null),
        );
        Value::Object(m)
    }

    /// Plain-text summary lines (`_formatForLog` equivalent; console/log sink
    /// is injected by the caller).
    pub fn format_for_log(&self) -> Vec<String> {
        let mut lines = Vec::new();
        let loop_count = self
            .round_data
            .get("loopCount")
            .map(crate::entities::js_to_string)
            .unwrap_or_else(|| "0".into());
        lines.push(format!("轮次 #{} 摘要", loop_count));
        let ts = self
            .round_data
            .get("timestamp")
            .and_then(|v| v.as_str())
            .unwrap_or("Invalid Date");
        lines.push(format!("   时间: {}", ts));
        lines.push(format!("   监控代币: {}个", self.tokens.len()));
        for tok in self.tokens.values() {
            if let (Some(symbol), Some(addr)) = (
                prop(tok, "symbol").and_then(|v| v.as_str()),
                prop(tok, "address").and_then(|v| v.as_str()),
            ) {
                lines.push(format!("   代币: {} ({})", symbol, addr));
            }
        }
        lines
    }
}
