//! Shared domain primitives. Field names mirror JS/DB snake_case contracts.
//! Extended incrementally as M1+ specs are extracted from JS.

use serde::{Deserialize, Serialize};

/// One trade tick fed into FA / backtest replay.
/// Mirror of the JS tick object fields documented in FourMemeFactorAggregator.processTick.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tick {
    pub token_address: String,
    pub trade_type: String,
    #[serde(default)]
    pub trader_address: Option<String>,
    #[serde(default)]
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    #[serde(default)]
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    #[serde(default)]
    pub block_number: Option<i64>,
    #[serde(default)]
    pub timestamp: Option<i64>,
    #[serde(default)]
    pub tx_hash: Option<String>,
    #[serde(default)]
    pub log_index: Option<i64>,
    #[serde(default)]
    pub platform: Option<String>,
}

/// Raw WSS / external event envelope placeholder (M4).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawEvent {
    pub kind: String,
    pub platform: String,
    pub payload: serde_json::Value,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tick_roundtrip_minimal() {
        let v = serde_json::json!({
            "token_address": "0xabc7777",
            "trade_type": "buy",
            "price_bnb": 1e-8,
            "bnb_amount": 0.1,
            "token_amount": 1000.0
        });
        let t: Tick = serde_json::from_value(v).unwrap();
        assert_eq!(t.trade_type, "buy");
        assert_eq!(t.token_address, "0xabc7777");
    }
}
