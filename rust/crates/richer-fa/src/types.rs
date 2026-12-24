//! Public input/output types for the M1-T4a richer-fa slice.

use std::fmt;

use indexmap::IndexMap;
use richer_core::jsnum::{self, JsValue};
use serde_json::Value;

use crate::util::{
    js_or_zero, value_is_nullish, value_strict_number_opt, value_string_opt, value_to_opt_f64,
    value_to_opt_i64,
};

/// T4a 38 factor keys (spec §1.1, insertion order = spec table order).
pub const T4A_KEYS: [&str; 38] = [
    "platform",
    "age",
    "tokenAgeSec",
    "sinceFirstTradeSec",
    "currentPrice",
    "currentPriceBnb",
    "firstPrice",
    "firstPriceBnb",
    "highestPrice",
    "highestPriceTimestamp",
    "drawdownFromHighest",
    "earlyReturn",
    "riseSpeed",
    "collectionPrice",
    "launchPrice",
    "marketCap",
    "fdv",
    "txVolumeU24h",
    "tvl",
    "tradeCount",
    "buyCount",
    "sellCount",
    "uniqueTraderCount",
    "buyVolumeBnb",
    "buyWallets",
    "lifetimeBuyVolumeBnb",
    "lifetimeTradeVolumeBnb",
    "freshWalletHoldPct",
    "holders",
    "holdersExDust",
    "holdersExSybil",
    "graduationProgress",
    "tweetAuthorType",
    "dataCollectionRound",
    "buyCountRatioPct",
    "washWalletCount",
    "sinceLaunchTrades",
    "tradesPerSecSinceLaunch",
];

/// Explicit gradual trend/holderTrend keys always merged by `getFactorKeys`.
pub const GRADUAL_KEYS: [&str; 23] = [
    "trendTotalReturn",
    "trendRiseRatio",
    "trendCV",
    "trendRecentDownCount",
    "trendRecentDownRatio",
    "trendConsecutiveDowns",
    "trendDrawdownFromWindowHigh",
    "trendPriceUp",
    "trendMedianUp",
    "trendSlope",
    "trendStrengthScore",
    "holderTrendGrowthRatio",
    "holderTrendRiseRatio",
    "holderTrendCV",
    "holderTrendRecentDecreaseCount",
    "holderTrendRecentDecreaseRatio",
    "holderTrendConsecutiveDecreases",
    "holderTrendHolderCountUp",
    "holderTrendMedianUp",
    "holderTrendSlope",
    "holderTrendStrengthScore",
    "holderTrendSlopeExSniper",
    "holderTrendRecent4RiseCount",
];

/// JS error equivalent for `applyWalletTick` without state (`$jsThrow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FaError {
    WalletTickWithoutState { token: String },
    UnsupportedNeededKeys,
    UnknownStateField(String),
}

impl FaError {
    pub fn name(&self) -> &'static str {
        "Error"
    }

    pub fn message(&self) -> String {
        match self {
            FaError::WalletTickWithoutState { token } => format!(
                "[FA] applyWalletTick: token {} 无 state——价格段必须先行（processTick deferWallet）",
                token
            ),
            FaError::UnsupportedNeededKeys => {
                "buildTriggerFactorMap(neededKeys != null) is implemented in M1-T4i".to_string()
            }
            FaError::UnknownStateField(f) => format!("unknown state field: {}", f),
        }
    }
}

impl fmt::Display for FaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for FaError {}

/// Tick input shape. Numeric fields that JS reads via `x || 0` are normalized
/// at construction (`price_bnb`, `bnb_amount`, `token_amount`); optional raw
/// fields keep missing/null as `None` and `NaN` as `Some(NaN)`.
#[derive(Debug, Clone, Default)]
pub struct FaTick {
    pub token_address: String,
    pub trade_type: Option<JsValue>,
    pub trader_address: Option<String>,
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub offers: Option<f64>,
    pub funds_bnb: Option<f64>,
    pub block_number: Option<i64>,
    pub timestamp: Option<i64>,
    pub tx_hash: Option<String>,
    pub log_index: Option<i64>,
    pub platform: Option<String>,
    pub quote_token: Option<String>,
    pub price_outlier: Option<bool>,
    pub price_accepted: Option<bool>,
}

impl FaTick {
    pub fn from_json(v: &Value) -> Self {
        let get = |k: &str| v.get(k);
        let raw_or_zero = |k: &str| -> f64 {
            let x = value_to_opt_f64(get(k)).unwrap_or(0.0);
            js_or_zero(x)
        };
        FaTick {
            token_address: match get("token_address") {
                Some(Value::String(s)) => s.clone(),
                _ => String::new(),
            },
            trade_type: get("trade_type").map(jsnum::decode_value),
            trader_address: value_string_opt(get("trader_address")),
            sender_address: value_string_opt(get("sender_address")),
            price_bnb: raw_or_zero("price_bnb"),
            price_usd: value_to_opt_f64(get("price_usd")),
            bnb_amount: raw_or_zero("bnb_amount"),
            token_amount: raw_or_zero("token_amount"),
            offers: value_to_opt_f64(get("offers")),
            funds_bnb: value_to_opt_f64(get("funds_bnb")),
            block_number: value_to_opt_i64(get("block_number")),
            timestamp: value_to_opt_i64(get("timestamp")),
            tx_hash: value_string_opt(get("tx_hash")),
            log_index: value_to_opt_i64(get("log_index")),
            platform: value_string_opt(get("platform")),
            quote_token: value_string_opt(get("quote_token")),
            price_outlier: match get("price_outlier") {
                Some(Value::Bool(b)) => Some(*b),
                _ => None,
            },
            price_accepted: match get("price_accepted") {
                Some(Value::Bool(b)) => Some(*b),
                _ => None,
            },
        }
    }

    /// JS `tick.price_usd || null` for the event payload.
    pub fn event_price_usd(&self) -> Option<f64> {
        self.price_usd.filter(|v| !v.is_nan() && *v != 0.0)
    }

    /// JS `tick.trade_type === 'buy'`.
    pub fn is_buy(&self) -> bool {
        matches!(&self.trade_type, Some(JsValue::Str(s)) if s == "buy")
    }

    /// JS `tick.tx_hash || null`.
    pub fn event_tx_hash(&self) -> Option<String> {
        self.tx_hash
            .as_ref()
            .filter(|s| !s.is_empty())
            .cloned()
    }
}

/// `registerToken` info payload (typed subset of spec §2.1).
#[derive(Debug, Clone, Default)]
pub struct TokenInfo {
    pub created_at_ms: Option<i64>,
    pub total_supply: Option<f64>,
    pub name: Option<String>,
    pub symbol: Option<String>,
    pub creator_address: Option<String>,
    pub create_tx_hash: Option<String>,
    pub platform: Option<String>,
    pub launch_price_bnb: Option<f64>,
    pub graduation_threshold_bnb: Option<f64>,
}

impl TokenInfo {
    pub fn from_json(v: Option<&Value>) -> Self {
        let obj = match v {
            Some(Value::Object(m)) => Some(m),
            _ => None,
        };
        let get = |k: &str| obj.and_then(|m| m.get(k));
        TokenInfo {
            created_at_ms: value_to_opt_i64(get("createdAtMs")),
            total_supply: value_to_opt_f64(get("totalSupply")),
            name: value_string_opt(get("name")),
            symbol: value_string_opt(get("symbol")),
            creator_address: value_string_opt(get("creatorAddress")),
            create_tx_hash: value_string_opt(get("createTxHash")),
            platform: value_string_opt(get("platform")),
            launch_price_bnb: value_strict_number_opt(get("launchPriceBnb")),
            graduation_threshold_bnb: value_strict_number_opt(get("graduationThresholdBnb")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessOptions {
    pub emit_factors: bool,
    pub defer_wallet: bool,
}

impl Default for ProcessOptions {
    fn default() -> Self {
        Self::js_default()
    }
}

impl ProcessOptions {
    /// JS defaults: `emitFactors !== false` -> true, `deferWallet === true` -> false.
    pub fn js_default() -> Self {
        Self {
            emit_factors: true,
            defer_wallet: false,
        }
    }

    pub fn from_json(v: Option<&Value>) -> Self {
        let obj = match v {
            Some(Value::Object(m)) => Some(m),
            _ => None,
        };
        let emit_factors = !matches!(
            obj.and_then(|m| m.get("emitFactors")),
            Some(Value::Bool(false))
        );
        let defer_wallet = matches!(
            obj.and_then(|m| m.get("deferWallet")),
            Some(Value::Bool(true))
        );
        Self {
            emit_factors,
            defer_wallet,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum FactorValue {
    Number(f64),
    Str(&'static str),
    StrOwned(String),
    Null,
}

impl FactorValue {
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            FactorValue::Number(x) => Some(*x),
            _ => None,
        }
    }

    pub fn is_null(&self) -> bool {
        matches!(self, FactorValue::Null)
    }
}

/// Ordered factor map: insertion order mirrors JS object emission order.
#[derive(Debug, Clone, Default)]
pub struct FactorMap {
    pub fields: IndexMap<String, FactorValue>,
}

impl FactorMap {
    pub fn new() -> Self {
        Self {
            fields: IndexMap::new(),
        }
    }

    pub fn insert_number(&mut self, key: &str, value: f64) {
        self.fields.insert(key.to_string(), FactorValue::Number(value));
    }

    pub fn insert_null(&mut self, key: &str) {
        self.fields.insert(key.to_string(), FactorValue::Null);
    }

    pub fn insert_str(&mut self, key: &str, value: &'static str) {
        self.fields
            .insert(key.to_string(), FactorValue::Str(value));
    }

    pub fn insert_string(&mut self, key: &str, value: String) {
        self.fields
            .insert(key.to_string(), FactorValue::StrOwned(value));
    }

    pub fn get(&self, key: &str) -> Option<&FactorValue> {
        self.fields.get(key)
    }

    pub fn keys(&self) -> impl Iterator<Item = &String> {
        self.fields.keys()
    }

    pub fn len(&self) -> usize {
        self.fields.len()
    }

    pub fn is_empty(&self) -> bool {
        self.fields.is_empty()
    }

    /// Encode for fixture parity output.
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        for (k, v) in &self.fields {
            let enc = match v {
                FactorValue::Number(x) => jsnum::encode_number(*x),
                FactorValue::Str(s) => Value::String((*s).to_string()),
                FactorValue::StrOwned(s) => Value::String(s.clone()),
                FactorValue::Null => Value::Null,
            };
            out.insert(k.clone(), enc);
        }
        Value::Object(out)
    }
}

/// `processTick` return value.
#[derive(Debug, Clone)]
pub struct ProcessResult {
    pub factors: Option<FactorMap>,
    pub price_accepted: bool,
    pub price_outlier: bool,
}

/// Tick payload of a `factorsUpdated` event.
#[derive(Debug, Clone)]
pub struct EventTick {
    pub token_address: String,
    pub trade_type: Option<JsValue>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub block_number: Option<i64>,
    pub timestamp: i64,
    pub tx_hash: Option<String>,
    pub log_index: Option<i64>,
}

impl EventTick {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "token_address".to_string(),
            Value::String(self.token_address.clone()),
        );
        m.insert(
            "trade_type".to_string(),
            match &self.trade_type {
                Some(v) => jsnum::encode_value(v),
                None => jsnum::encode_value(&JsValue::Undefined),
            },
        );
        m.insert("price_bnb".to_string(), jsnum::encode_number(self.price_bnb));
        m.insert(
            "price_usd".to_string(),
            match self.price_usd {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        m.insert(
            "block_number".to_string(),
            match self.block_number {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        m.insert(
            "timestamp".to_string(),
            Value::Number(self.timestamp.into()),
        );
        m.insert(
            "tx_hash".to_string(),
            match &self.tx_hash {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            },
        );
        m.insert(
            "log_index".to_string(),
            match self.log_index {
                Some(x) => Value::Number(x.into()),
                None => Value::Null,
            },
        );
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct FactorsUpdatedEvent {
    pub token_address: String,
    pub factors: FactorMap,
    pub tick: EventTick,
}

/// Tick entry stored in `state._launchFitTicks` and passed to `_fitFlapP0`.
/// Each field keeps its original JS value (missing -> undefined, null -> null,
/// numbers/strings as-is) so fingerprint stringification and fit coercion match
/// JS `t.trade_type + ',' + t.bnb_amount + ...`.
#[derive(Debug, Clone)]
pub struct FlapFitTick {
    pub trade_type: JsValue,
    pub bnb_amount: JsValue,
    pub token_amount: JsValue,
    pub price_bnb: JsValue,
    /// Original encoded JSON object for patch/snapshot round-trips (keeps
    /// missing own keys distinct from explicit `$jsUndefined`).
    pub(crate) raw_json: Option<Value>,
}

impl FlapFitTick {
    pub fn from_json(v: &Value) -> Self {
        let get = |k: &str| match v.get(k) {
            Some(val) => jsnum::decode_value(val),
            None => JsValue::Undefined,
        };
        Self {
            trade_type: get("trade_type"),
            bnb_amount: get("bnb_amount"),
            token_amount: get("token_amount"),
            price_bnb: get("price_bnb"),
            raw_json: Some(v.clone()),
        }
    }

    /// Convenience constructor for processTick-produced ticks.
    pub fn new(
        trade_type: Option<&str>,
        bnb_amount: f64,
        token_amount: f64,
        price_bnb: f64,
    ) -> Self {
        Self {
            trade_type: match trade_type {
                Some(s) => JsValue::Str(s.to_string()),
                None => JsValue::Undefined,
            },
            bnb_amount: JsValue::Number(bnb_amount),
            token_amount: JsValue::Number(token_amount),
            price_bnb: JsValue::Number(price_bnb),
            raw_json: None,
        }
    }

    /// Constructor preserving arbitrary JS values (used by processTick where
    /// `tick.trade_type` may be null/missing/string/other).
    pub fn from_js_values(
        trade_type: JsValue,
        bnb_amount: f64,
        token_amount: f64,
        price_bnb: f64,
    ) -> Self {
        Self {
            trade_type,
            bnb_amount: JsValue::Number(bnb_amount),
            token_amount: JsValue::Number(token_amount),
            price_bnb: JsValue::Number(price_bnb),
            raw_json: None,
        }
    }

    pub fn is_buy(&self) -> bool {
        matches!(&self.trade_type, JsValue::Str(s) if s == "buy")
    }

    pub fn to_js_value(&self) -> JsValue {
        JsValue::Object(vec![
            ("trade_type".to_string(), self.trade_type.clone()),
            ("bnb_amount".to_string(), self.bnb_amount.clone()),
            ("token_amount".to_string(), self.token_amount.clone()),
            ("price_bnb".to_string(), self.price_bnb.clone()),
        ])
    }

    /// Fixture-encoded object for state snapshots: raw patch roundtrip when
    /// available, otherwise encode the four JS fields.
    pub fn to_json_encoded(&self) -> Value {
        if let Some(raw) = &self.raw_json {
            return raw.clone();
        }
        let mut m = serde_json::Map::new();
        m.insert(
            "trade_type".to_string(),
            jsnum::encode_value(&self.trade_type),
        );
        m.insert("bnb_amount".to_string(), jsnum::encode_value(&self.bnb_amount));
        m.insert(
            "token_amount".to_string(),
            jsnum::encode_value(&self.token_amount),
        );
        m.insert("price_bnb".to_string(), jsnum::encode_value(&self.price_bnb));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TradedBlockPrice {
    pub block_number: Option<i64>,
    pub ts: i64,
    pub price: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WashDir {
    pub b: bool,
    pub s: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct LifetimeVolume {
    pub buy: f64,
    pub sell: f64,
}

/// Stats counters. `chain_late_ticks` / `wallet_deferred_applied` are dynamic
/// JS keys: absent until first occurrence (`None` -> omitted in JSON).
#[derive(Debug, Clone, Default)]
pub struct Stats {
    pub ticks_processed: i64,
    pub prices_accepted: i64,
    pub prices_rejected_outlier: i64,
    pub factors_emitted: i64,
    pub tokens_registered: i64,
    pub pruned_tokens: i64,
    pub chain_late_ticks: Option<i64>,
    pub wallet_deferred_applied: Option<i64>,
}

impl Stats {
    pub fn to_json(&self, tracked_tokens: usize) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "ticksProcessed".to_string(),
            Value::Number(self.ticks_processed.into()),
        );
        m.insert(
            "pricesAccepted".to_string(),
            Value::Number(self.prices_accepted.into()),
        );
        m.insert(
            "pricesRejectedOutlier".to_string(),
            Value::Number(self.prices_rejected_outlier.into()),
        );
        m.insert(
            "factorsEmitted".to_string(),
            Value::Number(self.factors_emitted.into()),
        );
        m.insert(
            "tokensRegistered".to_string(),
            Value::Number(self.tokens_registered.into()),
        );
        m.insert(
            "prunedTokens".to_string(),
            Value::Number(self.pruned_tokens.into()),
        );
        if let Some(v) = self.chain_late_ticks {
            m.insert("chainLateTicks".to_string(), Value::Number(v.into()));
        }
        if let Some(v) = self.wallet_deferred_applied {
            m.insert(
                "walletDeferredApplied".to_string(),
                Value::Number(v.into()),
            );
        }
        m.insert(
            "trackedTokens".to_string(),
            Value::Number((tracked_tokens as i64).into()),
        );
        Value::Object(m)
    }
}

/// JS `value_to_opt_f64` helper re-export for callers decoding fixture ticks.
pub fn decode_opt_number(v: Option<&Value>) -> Option<f64> {
    value_to_opt_f64(v)
}

/// Whether a fixture value is JS nullish (null/undefined).
pub fn decode_is_nullish(v: &Value) -> bool {
    value_is_nullish(v)
}
