//! `TokenPool` (`src/core/token-pool.js`, abstract-engine-mechanisms.md §9.1).
//!
//! Single implementation owned by `richer-engine` (M2/M5 reuse). Zero DB /
//! network / wall clock: `Date.now()` sites take an injected `Clock`.
//!
//! Parity notes:
//! - pool key = `${token}-${chain || 'bsc'}` (address NOT lowercased)
//! - `config.stagnationCheck` key (N5), defaults: enabled true / 5 min /
//!   15 data points / threshold 1.0
//! - `addToken` parses `current_price_usd` with `parseFloat`; non-positive/NaN → null
//! - `markAsBought` respects injected `buyTime` (backtest virtual clock) while
//!   `highest*SinceLastBuyTimestamp` uses `Date.now()` (clock here)
//! - `removeLastCompletedPair` only accepts the single completed pair within 5min

use std::collections::VecDeque;

use indexmap::IndexMap;
use serde_json::{Map, Value};

use crate::traits::{Clock, TimeMs};

pub const DEFAULT_OBSERVATION_WINDOW_MINUTES: f64 = 20.0;
pub const DEFAULT_STAGNATION_MIN_DURATION_MINUTES: f64 = 5.0;
pub const DEFAULT_STAGNATION_MIN_DATA_POINTS: f64 = 15.0;
pub const DEFAULT_STAGNATION_THRESHOLD: f64 = 1.0;

#[derive(Debug, Clone, PartialEq)]
pub struct TokenPoolConfig {
    pub observation_window_minutes: f64,
    pub stagnation_check_enabled: bool,
    pub stagnation_min_duration_minutes: f64,
    pub stagnation_min_data_points: f64,
    pub stagnation_price_change_threshold: f64,
}

impl Default for TokenPoolConfig {
    fn default() -> Self {
        Self {
            observation_window_minutes: DEFAULT_OBSERVATION_WINDOW_MINUTES,
            stagnation_check_enabled: true,
            stagnation_min_duration_minutes: DEFAULT_STAGNATION_MIN_DURATION_MINUTES,
            stagnation_min_data_points: DEFAULT_STAGNATION_MIN_DATA_POINTS,
            stagnation_price_change_threshold: DEFAULT_STAGNATION_THRESHOLD,
        }
    }
}

impl TokenPoolConfig {
    /// Parse optional `config` object (`observationWindowMinutes`,
    /// `stagnationCheck` — NOT `stagnation`).
    pub fn from_value(config: Option<&Value>) -> Self {
        let mut out = Self::default();
        let cfg = match config {
            Some(v) if v.is_object() => v,
            _ => return out,
        };
        if let Some(w) = cfg.get("observationWindowMinutes").and_then(js_f64_truthy) {
            out.observation_window_minutes = w;
        }
        if let Some(st) = cfg.get("stagnationCheck").filter(|v| v.is_object()) {
            out.stagnation_check_enabled = !matches!(st.get("enabled"), Some(Value::Bool(false)));
            if let Some(v) = st.get("minDurationMinutes").and_then(js_f64_truthy) {
                out.stagnation_min_duration_minutes = v;
            }
            if let Some(v) = st.get("minDataPoints").and_then(js_f64_truthy) {
                out.stagnation_min_data_points = v;
            }
            if let Some(v) = st.get("priceChangeThreshold") {
                if !v.is_null() {
                    if let Some(f) = to_number(v) {
                        out.stagnation_price_change_threshold = f;
                    }
                }
            }
        }
        out
    }
}

fn js_f64_truthy(v: &Value) -> Option<f64> {
    let n = to_number(v)?;
    if n == 0.0 || n.is_nan() {
        None
    } else {
        Some(n)
    }
}

fn to_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => Some(parse_float_prefix(s)),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        _ => None,
    }
}

/// JS `parseFloat` prefix semantics (leading whitespace, sign, digits, '.', exp).
fn parse_float_prefix(s: &str) -> f64 {
    let t = s.trim_start();
    let bytes = t.as_bytes();
    let mut i = 0usize;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let mut seen_digit = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        seen_digit = true;
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            seen_digit = true;
            i += 1;
        }
    }
    if !seen_digit {
        return f64::NAN;
    }
    let mut end = i;
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        let mut j = i + 1;
        if j < bytes.len() && (bytes[j] == b'+' || bytes[j] == b'-') {
            j += 1;
        }
        let mut exp_digit = false;
        while j < bytes.len() && bytes[j].is_ascii_digit() {
            exp_digit = true;
            j += 1;
        }
        if exp_digit {
            end = j;
        }
    }
    t[..end].parse::<f64>().unwrap_or(f64::NAN)
}

/// JS `parseInt(str)` (base 10 unless 0x prefix).
fn parse_int_prefix(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().map(|f| f.trunc()).unwrap_or(f64::NAN),
        Value::String(s) => {
            let t = s.trim_start();
            let lower = t.to_ascii_lowercase();
            let (neg, body) = if let Some(r) = lower.strip_prefix('-') {
                (true, r)
            } else if let Some(r) = lower.strip_prefix('+') {
                (false, r)
            } else {
                (false, lower.as_str())
            };
            let (radix, digits_part) = if let Some(hex) = body.strip_prefix("0x") {
                (16u32, hex)
            } else {
                (10u32, body)
            };
            let mut end = 0usize;
            for (idx, ch) in digits_part.char_indices() {
                let ok = if radix == 16 {
                    ch.is_ascii_hexdigit()
                } else {
                    ch.is_ascii_digit()
                };
                if !ok {
                    break;
                }
                end = idx + ch.len_utf8();
            }
            if end == 0 {
                return f64::NAN;
            }
            match i64::from_str_radix(&digits_part[..end], radix) {
                Ok(n) => {
                    let n = if neg { -n } else { n };
                    n as f64
                }
                Err(_) => f64::NAN,
            }
        }
        _ => f64::NAN,
    }
}

fn parse_float_or_zero(v: Option<&Value>) -> f64 {
    let n = match v {
        Some(v) => parse_float_prefix(&js_to_primitive_string(v)),
        None => f64::NAN,
    };
    if n.is_finite() && n != 0.0 {
        n
    } else if n == 0.0 && !n.is_nan() {
        0.0
    } else {
        0.0
    }
}

fn parse_int_or_zero(v: Option<&Value>) -> f64 {
    match v {
        Some(v) => {
            let n = parse_int_prefix(v);
            if n.is_finite() {
                n
            } else {
                0.0
            }
        }
        None => 0.0,
    }
}

fn js_to_primitive_string(v: &Value) -> String {
    crate::entities::js_to_string(v)
}

#[derive(Debug, Clone, PartialEq)]
pub struct PricePoint {
    pub price: f64,
    pub timestamp: f64,
}

impl PricePoint {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("price".to_string(), Value::from(self.price));
        m.insert("timestamp".to_string(), Value::from(self.timestamp));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct StrategyExecution {
    pub count: u64,
    pub last_executed: Option<f64>,
}

impl StrategyExecution {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("count".to_string(), Value::from(self.count));
        m.insert(
            "lastExecuted".to_string(),
            self.last_executed
                .map(Value::from)
                .unwrap_or(Value::Null),
        );
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompletedPair {
    pub buy_time: Option<f64>,
    pub sell_time: Option<f64>,
    pub return_rate: Option<f64>,
    pub pnl: Option<f64>,
}

impl CompletedPair {
    pub fn to_json(&self) -> Value {
        let num = |v: Option<f64>| match v {
            Some(x) => Value::from(x),
            None => Value::Null,
        };
        let mut m = Map::new();
        m.insert("buyTime".to_string(), num(self.buy_time));
        m.insert("sellTime".to_string(), num(self.sell_time));
        m.insert("returnRate".to_string(), num(self.return_rate));
        m.insert("pnl".to_string(), num(self.pnl));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BuyDecision {
    pub buy_price: Option<f64>,
    pub buy_time: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PriceExtra {
    pub tx_volume_u_24h: Option<f64>,
    pub holders: Option<f64>,
    pub tvl: Option<f64>,
    pub fdv: Option<f64>,
    pub market_cap: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct PoolToken {
    pub token: String,
    pub token_address: String,
    pub chain: String,
    pub raw_chain: Option<String>,
    pub raw_chain_value: Option<Value>,
    pub name: Option<String>,
    pub symbol: Option<String>,
    pub platform: String,
    pub data_source: Option<String>,
    pub pair_address: Option<String>,
    pub created_at: f64,
    pub added_at: f64,
    pub kline_data: Vec<Value>,
    pub status: String,
    pub buy_decision: Option<BuyDecision>,
    pub buy_price: Option<f64>,
    pub buy_time: Option<f64>,
    pub current_price: Option<f64>,
    pub first_price: Option<f64>,
    pub collection_time: f64,
    pub price_history: VecDeque<PricePoint>,
    pub highest_price: Option<f64>,
    pub highest_price_timestamp: f64,
    pub highest_price_since_last_buy: Option<f64>,
    pub highest_price_since_last_buy_timestamp: Option<f64>,
    pub highest_holder_count_since_last_buy: Option<f64>,
    pub highest_holder_count_since_last_buy_timestamp: Option<f64>,
    pub entry_metrics: Option<Value>,
    pub raw_api_data: Value,
    pub tx_volume_u_24h: f64,
    pub holders: f64,
    pub tvl: f64,
    pub fdv: f64,
    pub market_cap: f64,
    pub contract_security: Value,
    pub creator_address: Option<String>,
    pub strategy_executions: IndexMap<String, StrategyExecution>,
    pub completed_pairs: Vec<CompletedPair>,
    pub sold_at: Option<f64>,
}

impl PoolToken {
    fn opt_num(v: Option<f64>) -> Value {
        match v {
            Some(x) => Value::from(x),
            None => Value::Null,
        }
    }

    /// JS poolData projection (key order).
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("token".to_string(), Value::String(self.token.clone()));
        m.insert(
            "tokenAddress".to_string(),
            Value::String(self.token_address.clone()),
        );
        if let Some(raw) = &self.raw_chain_value {
            m.insert("chain".to_string(), raw.clone());
        }
        m.insert(
            "name".to_string(),
            self.name.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert(
            "symbol".to_string(),
            self.symbol.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert("platform".to_string(), Value::String(self.platform.clone()));
        m.insert(
            "dataSource".to_string(),
            self.data_source
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        m.insert(
            "pairAddress".to_string(),
            self.pair_address
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        m.insert("createdAt".to_string(), Value::from(self.created_at));
        m.insert("addedAt".to_string(), Value::from(self.added_at));
        m.insert(
            "klineData".to_string(),
            Value::Array(self.kline_data.clone()),
        );
        m.insert("status".to_string(), Value::String(self.status.clone()));
        m.insert(
            "buyDecision".to_string(),
            match &self.buy_decision {
                Some(bd) => {
                    let mut d = Map::new();
                    d.insert(
                        "buyPrice".to_string(),
                        bd.buy_price.map(Value::from).unwrap_or(Value::Null),
                    );
                    if let Some(t) = bd.buy_time {
                        d.insert("buyTime".to_string(), Value::from(t));
                    }
                    Value::Object(d)
                }
                None => Value::Null,
            },
        );
        m.insert(
            "buyPrice".to_string(),
            Self::opt_num(self.buy_price),
        );
        m.insert("buyTime".to_string(), Self::opt_num(self.buy_time));
        m.insert("currentPrice".to_string(), Self::opt_num(self.current_price));
        m.insert("firstPrice".to_string(), Self::opt_num(self.first_price));
        m.insert("collectionTime".to_string(), Value::from(self.collection_time));
        m.insert(
            "priceHistory".to_string(),
            Value::Array(self.price_history.iter().map(|p| p.to_json()).collect()),
        );
        m.insert("highestPrice".to_string(), Self::opt_num(self.highest_price));
        m.insert(
            "highestPriceTimestamp".to_string(),
            Value::from(self.highest_price_timestamp),
        );
        m.insert(
            "highestPriceSinceLastBuy".to_string(),
            Self::opt_num(self.highest_price_since_last_buy),
        );
        m.insert(
            "highestPriceSinceLastBuyTimestamp".to_string(),
            Self::opt_num(self.highest_price_since_last_buy_timestamp),
        );
        m.insert(
            "highestHolderCountSinceLastBuy".to_string(),
            Self::opt_num(self.highest_holder_count_since_last_buy),
        );
        m.insert(
            "highestHolderCountSinceLastBuyTimestamp".to_string(),
            Self::opt_num(self.highest_holder_count_since_last_buy_timestamp),
        );
        m.insert(
            "entryMetrics".to_string(),
            self.entry_metrics.clone().unwrap_or(Value::Null),
        );
        m.insert("rawApiData".to_string(), self.raw_api_data.clone());
        m.insert(
            "txVolumeU24h".to_string(),
            Value::from(self.tx_volume_u_24h),
        );
        m.insert("holders".to_string(), Value::from(self.holders));
        m.insert("tvl".to_string(), Value::from(self.tvl));
        m.insert("fdv".to_string(), Value::from(self.fdv));
        m.insert("marketCap".to_string(), Value::from(self.market_cap));
        m.insert(
            "contractSecurity".to_string(),
            self.contract_security.clone(),
        );
        m.insert(
            "creatorAddress".to_string(),
            self.creator_address
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        let mut ex = Map::new();
        for (k, v) in &self.strategy_executions {
            ex.insert(k.clone(), v.to_json());
        }
        m.insert("strategyExecutions".to_string(), Value::Object(ex));
        m.insert(
            "completedPairs".to_string(),
            Value::Array(self.completed_pairs.iter().map(|p| p.to_json()).collect()),
        );
        if let Some(s) = self.sold_at {
            m.insert("soldAt".to_string(), Value::from(s));
        }
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct InactiveTokenInfo {
    pub address: String,
    pub symbol: Option<String>,
    pub chain: Option<String>,
    pub reason: &'static str,
    pub pool_time_minutes: i64,
    pub early_return: f64,
}

impl InactiveTokenInfo {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("address".to_string(), Value::String(self.address.clone()));
        m.insert(
            "symbol".to_string(),
            self.symbol.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert(
            "chain".to_string(),
            self.chain.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert(
            "reason".to_string(),
            Value::String(self.reason.to_string()),
        );
        m.insert(
            "poolTimeMinutes".to_string(),
            Value::from(self.pool_time_minutes),
        );
        m.insert("earlyReturn".to_string(), Value::from(self.early_return));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TokenToRemove {
    pub key: String,
    pub reason: String,
    pub symbol: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TokenPoolStats {
    pub total: usize,
    pub monitoring: usize,
    pub bought: usize,
    pub selling: usize,
    pub sold: usize,
    pub exited: usize,
}

impl TokenPoolStats {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("total".to_string(), Value::Number((self.total as i64).into()));
        m.insert(
            "monitoring".to_string(),
            Value::Number((self.monitoring as i64).into()),
        );
        m.insert(
            "bought".to_string(),
            Value::Number((self.bought as i64).into()),
        );
        m.insert(
            "selling".to_string(),
            Value::Number((self.selling as i64).into()),
        );
        m.insert("sold".to_string(), Value::Number((self.sold as i64).into()));
        m.insert(
            "exited".to_string(),
            Value::Number((self.exited as i64).into()),
        );
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct TokenPool {
    pub pool: IndexMap<String, PoolToken>,
    pub config: TokenPoolConfig,
    pub max_age: f64,
    pub observation_window_ms: f64,
    pub stagnation_min_duration_ms: f64,
    pub stagnation_min_data_points: f64,
    pub stagnation_price_change_threshold: f64,
    pub stagnation_enabled: bool,
}

impl Default for TokenPool {
    fn default() -> Self {
        Self::new(TokenPoolConfig::default())
    }
}

impl TokenPool {
    pub fn new(config: TokenPoolConfig) -> Self {
        let max_age = config.observation_window_minutes * 60.0 * 1000.0;
        let stagnation_min_duration_ms = config.stagnation_min_duration_minutes * 60.0 * 1000.0;
        Self {
            pool: IndexMap::new(),
            observation_window_ms: config.observation_window_minutes * 60.0 * 1000.0,
            max_age,
            stagnation_min_duration_ms,
            stagnation_min_data_points: config.stagnation_min_data_points,
            stagnation_price_change_threshold: config.stagnation_price_change_threshold,
            stagnation_enabled: config.stagnation_check_enabled,
            config,
        }
    }

    /// `getTokenKey(tokenData)` = `${token}-${chain || 'bsc'}`.
    pub fn token_key(token: &str, chain: Option<&str>) -> String {
        let chain = match chain {
            Some(c) if !c.is_empty() => c,
            _ => "bsc",
        };
        format!("{}-{}", token, chain)
    }

    /// `addToken(tokenData)`.
    pub fn add_token(&mut self, token_data: &Value, clock: &dyn Clock) -> bool {
        let token = match token_data.get("token").and_then(|v| v.as_str()) {
            Some(t) => t.to_string(),
            None => {
                // JS `${undefined}-bsc` still keys a token; keep parity by string form.
                match token_data.get("token") {
                    Some(v) => crate::entities::js_to_string(v),
                    None => "undefined".to_string(),
                }
            }
        };
        let chain_val = token_data.get("chain").cloned();
        let raw_chain = chain_val
            .as_ref()
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| {
                chain_val.as_ref().and_then(|v| {
                    if v.is_null() || matches!(v, Value::Bool(false)) {
                        None
                    } else {
                        Some(crate::entities::js_to_string(v))
                    }
                })
            });
        let chain_for_key = match &chain_val {
            Some(v) if crate::entities::js_truthy(v) => Some(crate::entities::js_to_string(v)),
            _ => None,
        };
        let key = Self::token_key(&token, chain_for_key.as_deref());
        if self.pool.contains_key(&key) {
            return false;
        }

        // current_price_usd: truthy → parseFloat; !isNaN && >0 → Some else None
        let current_price = match token_data.get("current_price_usd") {
            Some(v) if crate::entities::js_truthy(v) => {
                let p = parse_float_prefix(&js_to_primitive_string(v));
                if !p.is_nan() && p > 0.0 {
                    Some(p)
                } else {
                    None
                }
            }
            _ => None,
        };
        let collection_time = clock.now_ms();
        let created_at = match token_data.get("created_at") {
            Some(v) if crate::entities::js_truthy(v) => to_number(v).unwrap_or(collection_time / 1000.0),
            _ => collection_time / 1000.0,
        };
        let status = match token_data.get("status") {
            Some(v) if crate::entities::js_truthy(v) => crate::entities::js_to_string(v),
            _ => "monitoring".to_string(),
        };
        let platform = match token_data.get("platform") {
            Some(v) if crate::entities::js_truthy(v) => crate::entities::js_to_string(v),
            _ => "fourmeme".to_string(),
        };
        let opt_string = |key: &str| -> Option<String> {
            match token_data.get(key) {
                Some(v) if crate::entities::js_truthy(v) => Some(crate::entities::js_to_string(v)),
                _ => None,
            }
        };
        let token_meta = PoolToken {
            token: token.clone(),
            token_address: token,
            chain: match chain_for_key.clone() {
                Some(c) => c,
                None => "bsc".to_string(),
            },
            raw_chain: if chain_val.is_some() { raw_chain } else { None },
            raw_chain_value: chain_val.clone(),
            name: match token_data.get("name") {
                Some(v) if crate::entities::js_truthy(v) => Some(crate::entities::js_to_string(v)),
                _ => None,
            },
            symbol: match token_data.get("symbol") {
                Some(v) if crate::entities::js_truthy(v) => Some(crate::entities::js_to_string(v)),
                _ => None,
            },
            platform,
            data_source: opt_string("data_source"),
            pair_address: opt_string("pairAddress"),
            created_at,
            added_at: collection_time,
            kline_data: Vec::new(),
            status,
            buy_decision: None,
            buy_price: None,
            buy_time: None,
            current_price,
            first_price: current_price,
            collection_time,
            price_history: VecDeque::new(),
            highest_price: current_price,
            highest_price_timestamp: collection_time,
            highest_price_since_last_buy: None,
            highest_price_since_last_buy_timestamp: None,
            highest_holder_count_since_last_buy: None,
            highest_holder_count_since_last_buy_timestamp: None,
            entry_metrics: None,
            raw_api_data: token_data.clone(),
            tx_volume_u_24h: parse_float_or_zero(token_data.get("tx_volume_u_24h")),
            holders: parse_int_or_zero(token_data.get("holders")),
            tvl: parse_float_or_zero(token_data.get("tvl")),
            fdv: parse_float_or_zero(token_data.get("fdv")),
            market_cap: parse_float_or_zero(token_data.get("market_cap")),
            contract_security: match token_data.get("contract_security_raw_data") {
                Some(v) if crate::entities::js_truthy(v) => v.clone(),
                _ => Value::Null,
            },
            creator_address: opt_string("creator_address"),
            strategy_executions: IndexMap::new(),
            completed_pairs: Vec::new(),
            sold_at: None,
        };
        self.pool.insert(key, token_meta);
        true
    }

    pub fn get_token(&self, token_address: &str, chain: Option<&str>) -> Option<&PoolToken> {
        let key = Self::token_key(token_address, chain);
        self.pool.get(&key)
    }

    pub fn get_token_mut(&mut self, token_address: &str, chain: Option<&str>) -> Option<&mut PoolToken> {
        let key = Self::token_key(token_address, chain);
        self.pool.get_mut(&key)
    }

    /// `markAsBought(tokenAddress, chain, buyDecision)`.
    /// `buy_time` respects caller value (virtual clock); fallback clock.now_ms.
    pub fn mark_as_bought(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        buy_decision: &BuyDecision,
        clock: &dyn Clock,
    ) {
        let now = clock.now_ms();
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.status = "bought".to_string();
            token.buy_decision = Some(buy_decision.clone());
            token.buy_price = buy_decision.buy_price;
            token.buy_time = Some(buy_decision.buy_time.unwrap_or(now));
            token.current_price = buy_decision.buy_price;
            token.highest_price_since_last_buy = buy_decision.buy_price;
            token.highest_price_since_last_buy_timestamp = Some(now);
            token.highest_holder_count_since_last_buy = Some(token.holders);
            token.highest_holder_count_since_last_buy_timestamp = Some(now);
        }
    }

    pub fn update_current_price(&mut self, token_address: &str, chain: Option<&str>, price: f64) {
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.current_price = Some(price);
        }
    }

    /// `updatePrice(tokenAddress, chain, price, timestamp, extraData)`.
    pub fn update_price(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        price: f64,
        timestamp: f64,
        extra: &PriceExtra,
    ) {
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.current_price = Some(price);
            if price > 0.0 && token.first_price.is_none() {
                token.first_price = Some(price);
            }
            if let Some(v) = extra.tx_volume_u_24h {
                token.tx_volume_u_24h = v;
            }
            if let Some(v) = extra.holders {
                token.holders = v;
            }
            if let Some(v) = extra.tvl {
                token.tvl = v;
            }
            if let Some(v) = extra.fdv {
                token.fdv = v;
            }
            if let Some(v) = extra.market_cap {
                token.market_cap = v;
            }
            if price > token.highest_price.unwrap_or(0.0) {
                token.highest_price = Some(price);
                token.highest_price_timestamp = timestamp;
            }
            token.price_history.push_back(PricePoint { price, timestamp });
            while token.price_history.len() > 100 {
                token.price_history.pop_front();
            }
            let buy_time_truthy = token.buy_time.map(|t| t != 0.0 && !t.is_nan()).unwrap_or(false);
            if buy_time_truthy {
                if let Some(h) = extra.holders {
                    let should_update = match token.highest_holder_count_since_last_buy {
                        None => true,
                        Some(cur) => h > cur,
                    };
                    if should_update {
                        token.highest_holder_count_since_last_buy = Some(h);
                        token.highest_holder_count_since_last_buy_timestamp = Some(timestamp);
                    }
                }
            }
        }
    }

    pub fn get_price_history(&self, token_address: &str, chain: Option<&str>) -> Vec<PricePoint> {
        self.get_token(token_address, chain)
            .map(|t| t.price_history.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn mark_as_exited(&mut self, token_address: &str, chain: Option<&str>) {
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.status = "exited".to_string();
        }
    }

    pub fn mark_token_status(&mut self, token_address: &str, chain: Option<&str>, status: &str) {
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.status = status.to_string();
        }
    }

    pub fn mark_as_sold(&mut self, token_address: &str, chain: Option<&str>, clock: &dyn Clock) {
        let now = clock.now_ms();
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.status = "sold".to_string();
            token.sold_at = Some(now);
        }
    }

    pub fn remove_token(&mut self, token_address: &str, chain: Option<&str>) -> Option<PoolToken> {
        let key = Self::token_key(token_address, chain);
        self.pool.shift_remove(&key)
    }

    pub fn get_all_tokens(&self) -> Vec<&PoolToken> {
        self.pool.values().collect()
    }

    pub fn get_tokens_by_status(&self, status: &str) -> Vec<&PoolToken> {
        self.pool
            .values()
            .filter(|t| t.status == status)
            .collect()
    }

    pub fn get_monitoring_tokens(&self) -> Vec<&PoolToken> {
        self.pool
            .values()
            .filter(|t| matches!(t.status.as_str(), "monitoring" | "bought" | "sold"))
            .collect()
    }

    /// `cleanupInactiveTokens(factorResultsMap)` where map token → earlyReturn.
    pub fn cleanup_inactive_tokens(
        &mut self,
        factor_returns: &std::collections::HashMap<String, f64>,
        clock: &dyn Clock,
    ) -> Vec<InactiveTokenInfo> {
        let now = clock.now_ms();
        let min_pool_time = 5.0 * 60.0 * 1000.0;
        let max_early_return = 5.0;
        let mut removed = Vec::new();
        for token in self.pool.values_mut() {
            if token.status != "monitoring" {
                continue;
            }
            let pool_time = now - token.added_at;
            if pool_time < min_pool_time {
                continue;
            }
            let early = match factor_returns.get(&token.token) {
                Some(v) => *v,
                None => continue,
            };
            if early >= max_early_return {
                continue;
            }
            token.status = "inactive".to_string();
            removed.push(InactiveTokenInfo {
                address: token.token.clone(),
                symbol: token.symbol.clone(),
                chain: token.raw_chain.clone(),
                reason: "low_return_no_trade",
                pool_time_minutes: (pool_time / 60000.0).floor() as i64,
                early_return: early,
            });
        }
        removed
    }

    fn is_price_stagnant(&self, token: &PoolToken) -> bool {
        let sold_at = match token.sold_at {
            Some(t) if t != 0.0 && !t.is_nan() => t,
            _ => return false,
        };
        let post_sale: Vec<&PricePoint> = token
            .price_history
            .iter()
            .filter(|entry| entry.timestamp >= sold_at)
            .collect();
        if (post_sale.len() as f64) < self.stagnation_min_data_points {
            return false;
        }
        let first_price = post_sale[0].price;
        let last_price = post_sale[post_sale.len() - 1].price;
        if first_price == 0.0 || first_price < 1e-15 {
            let all_zero = post_sale
                .iter()
                .all(|p| p.price == 0.0 || p.price < 1e-15);
            if all_zero {
                return true;
            }
        }
        if first_price > 0.0 {
            let pct_change = ((last_price - first_price) / first_price * 100.0).abs();
            if pct_change <= self.stagnation_price_change_threshold {
                return true;
            }
        }
        if post_sale.len() >= 10 {
            let recent_n = &post_sale[post_sale.len() - 10..];
            let p0 = recent_n[0].price;
            let denom = p0.max(1e-15);
            let all_same = recent_n
                .iter()
                .all(|p| (p.price - p0).abs() / denom < 0.001);
            if all_same {
                return true;
            }
        }
        false
    }

    /// `getTokensToRemove()`.
    pub fn get_tokens_to_remove(&self, clock: &dyn Clock) -> Vec<TokenToRemove> {
        let now = clock.now_ms();
        let mut out = Vec::new();
        for (key, token) in self.pool.iter() {
            if token.status == "bought" || token.status == "selling" {
                continue;
            }
            let mut should_remove = false;
            let mut reason = String::new();
            match token.status.as_str() {
                "inactive" => {
                    should_remove = true;
                    reason = "低收益无交易".to_string();
                }
                "sold" => {
                    let elapsed = match token.sold_at {
                        Some(t) if t != 0.0 => now - t,
                        _ => f64::INFINITY,
                    };
                    if self.stagnation_enabled && elapsed >= self.stagnation_min_duration_ms {
                        if self.is_price_stagnant(token) {
                            should_remove = true;
                            reason = format!(
                                "价格停滞提前结束(观察{}分钟)",
                                fixed1(elapsed / 60000.0)
                            );
                        }
                    }
                    if !should_remove && elapsed >= self.observation_window_ms {
                        should_remove = true;
                        reason = format!(
                            "交易后观察结束({}分钟)",
                            fixed1(elapsed / 60000.0)
                        );
                    }
                }
                "exited" => {
                    should_remove = true;
                    reason = "已退出交易".to_string();
                }
                "monitoring" => {
                    let age = now - token.created_at * 1000.0;
                    if age > self.max_age {
                        should_remove = true;
                        reason = format!("监控超时({}分钟)", fixed1(age / 60000.0));
                    }
                }
                _ => {}
            }
            if should_remove {
                out.push(TokenToRemove {
                    key: key.clone(),
                    reason,
                    symbol: token.symbol.clone(),
                });
            }
        }
        out
    }

    pub fn cleanup(&mut self, clock: &dyn Clock) -> Vec<String> {
        let to_remove = self.get_tokens_to_remove(clock);
        let mut removed = Vec::new();
        for item in to_remove {
            self.pool.shift_remove(&item.key);
            removed.push(item.key);
        }
        removed
    }

    pub fn get_stats(&self) -> TokenPoolStats {
        let mut stats = TokenPoolStats::default();
        for t in self.pool.values() {
            stats.total += 1;
            match t.status.as_str() {
                "monitoring" => stats.monitoring += 1,
                "bought" => stats.bought += 1,
                "selling" => stats.selling += 1,
                "sold" => stats.sold += 1,
                "exited" => stats.exited += 1,
                _ => {}
            }
        }
        stats
    }

    pub fn init_strategy_executions(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        strategy_ids: &[String],
    ) {
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.strategy_executions.clear();
            for id in strategy_ids {
                token.strategy_executions.insert(
                    id.clone(),
                    StrategyExecution {
                        count: 0,
                        last_executed: None,
                    },
                );
            }
        }
    }

    pub fn record_strategy_execution(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        strategy_id: &str,
        timestamp: Option<TimeMs>,
        clock: &dyn Clock,
    ) -> bool {
        let ts = timestamp.unwrap_or_else(|| clock.now_ms());
        let token = match self.get_token_mut(token_address, chain) {
            Some(t) => t,
            None => return false,
        };
        let entry = token
            .strategy_executions
            .entry(strategy_id.to_string())
            .or_insert(StrategyExecution {
                count: 0,
                last_executed: None,
            });
        entry.count += 1;
        entry.last_executed = Some(ts);
        true
    }

    /// `touchStrategyCooldown`: only writes `lastExecuted`, count untouched.
    pub fn touch_strategy_cooldown(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        strategy_id: &str,
        timestamp: Option<TimeMs>,
        clock: &dyn Clock,
    ) -> bool {
        let ts = timestamp.unwrap_or_else(|| clock.now_ms());
        let token = match self.get_token_mut(token_address, chain) {
            Some(t) => t,
            None => return false,
        };
        let entry = token
            .strategy_executions
            .entry(strategy_id.to_string())
            .or_insert(StrategyExecution {
                count: 0,
                last_executed: None,
            });
        entry.last_executed = Some(ts);
        true
    }

    pub fn get_strategy_execution(
        &self,
        token_address: &str,
        chain: Option<&str>,
        strategy_id: &str,
    ) -> Option<StrategyExecution> {
        self.get_token(token_address, chain)
            .and_then(|t| t.strategy_executions.get(strategy_id).cloned())
    }

    pub fn can_execute_strategy(
        &self,
        token_address: &str,
        chain: Option<&str>,
        strategy_id: &str,
        max_executions: Option<f64>,
    ) -> bool {
        let max = match max_executions {
            Some(m) if m != 0.0 && !m.is_nan() => m,
            _ => return true,
        };
        match self.get_strategy_execution(token_address, chain, strategy_id) {
            None => true,
            Some(ex) => (ex.count as f64) < max,
        }
    }

    pub fn get_all_strategy_executions(
        &self,
        token_address: &str,
        chain: Option<&str>,
    ) -> IndexMap<String, StrategyExecution> {
        self.get_token(token_address, chain)
            .map(|t| t.strategy_executions.clone())
            .unwrap_or_default()
    }

    pub fn get_current_round(&self, token_address: &str, chain: Option<&str>) -> usize {
        self.get_token(token_address, chain)
            .map(|t| t.completed_pairs.len())
            .unwrap_or(0)
    }

    pub fn get_last_pair_return_rate(
        &self,
        token_address: &str,
        chain: Option<&str>,
    ) -> Option<f64> {
        self.get_token(token_address, chain)
            .and_then(|t| t.completed_pairs.last())
            .and_then(|p| p.return_rate)
    }

    /// `removeLastCompletedPair(tokenAddress, chain, sellTimeMs)`: only exactly
    /// one completed pair and `last.sellTime <= sellTimeMs && diff <= 300000`.
    pub fn remove_last_completed_pair(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        sell_time_ms: f64,
    ) -> bool {
        let token = match self.get_token_mut(token_address, chain) {
            Some(t) => t,
            None => return false,
        };
        if token.completed_pairs.len() != 1 {
            return false;
        }
        let last = match token.completed_pairs.last() {
            Some(p) => p,
            None => return false,
        };
        if !sell_time_ms.is_finite() {
            return false;
        }
        let last_sell = match last.sell_time {
            Some(t) => t,
            None => return false,
        };
        if !(last_sell <= sell_time_ms && sell_time_ms - last_sell <= 300000.0) {
            return false;
        }
        token.completed_pairs.pop();
        true
    }

    pub fn add_completed_pair(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        pair: CompletedPair,
    ) {
        if let Some(token) = self.get_token_mut(token_address, chain) {
            token.completed_pairs.push(pair);
        }
    }

    pub fn get_completed_pairs(
        &self,
        token_address: &str,
        chain: Option<&str>,
    ) -> Vec<CompletedPair> {
        self.get_token(token_address, chain)
            .map(|t| t.completed_pairs.clone())
            .unwrap_or_default()
    }
}

fn fixed1(x: f64) -> String {
    if !x.is_finite() {
        // JS: (Infinity).toFixed(1) === "Infinity"; (-Infinity) === "-Infinity"; NaN === "NaN"
        return crate::js_format::js_to_fixed(x, 1);
    }
    crate::js_format::js_to_fixed(x, 1)
}
