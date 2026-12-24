//! BaseTrader config defaults / deepMerge / validateConfig (traders-live §4.2.1).

use serde_json::{json, Map, Value};

use crate::traders::uint::U256;

/// Recovery provider pool (deliberately excludes the primary
/// bsc-dataseed1.binance.org).
pub const BSC_RECOVERY_RPC_URLS: [&str; 4] = [
    "https://bsc-dataseed2.binance.org/",
    "https://bsc-dataseed3.binance.org/",
    "https://bsc-dataseed1.defibit.io/",
    "https://bsc-dataseed2.defibit.io/",
];

pub fn default_config() -> Value {
    json!({
        "network": {
            "name": "BSC",
            "chainId": 56,
            "rpcUrl": "https://bsc-dataseed1.binance.org/",
            "blockExplorer": "https://bscscan.com"
        },
        "trading": {
            "maxGasPrice": 10,
            "maxGasLimit": 500000,
            "defaultSlippage": 0.02,
            "maxSlippage": 0.05,
            "confirmations": 1
        },
        "minAmount": "0.001",
        "maxAmount": "0.1",
        "enabled": false
    })
}

fn is_plain_object(v: &Value) -> bool {
    matches!(v, Value::Object(_))
}

/// `deepMerge(target, source)` — recursive for plain objects, arrays / null /
/// primitives overwrite. Key order: target keys first, then new source keys.
pub fn deep_merge(target: &Value, source: &Value) -> Value {
    let src = match source.as_object() {
        Some(m) => m,
        None => return source.clone(),
    };
    let mut result: Map<String, Value> = match target.as_object() {
        Some(m) => m.clone(),
        None => Map::new(),
    };
    for (k, v) in src {
        if is_plain_object(v) {
            let prev = result.get(k).cloned().unwrap_or_else(|| json!({}));
            result.insert(k.clone(), deep_merge(&prev, v));
        } else {
            result.insert(k.clone(), v.clone());
        }
    }
    Value::Object(result)
}

/// `validateAndMergeConfig(config)`.
pub fn validate_and_merge_config(config: &Value) -> Value {
    let merged = deep_merge(&default_config(), config);
    let _ = validate_config(&merged);
    merged
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigValidation {
    pub valid: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

fn as_f64(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => richer_core::jsnum::string_to_number(s),
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Value::Null => 0.0,
        _ => f64::NAN,
    }
}

/// JS `parseFloat(value)` for strings/numbers used by min/max amount checks.
fn parse_float_js(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => richer_core::jsnum::parse_float(s),
        _ => f64::NAN,
    }
}

/// `validateConfig(config)` — computes errors but never throws (O-4 parity).
pub fn validate_config(config: &Value) -> ConfigValidation {
    let mut errors = Vec::new();
    let warnings = Vec::new();

    let network_present = config.get("network").map(|v| !v.is_null()).unwrap_or(false);
    let trading = config.get("trading");
    let trading_present = trading.map(|v| !v.is_null()).unwrap_or(false);
    if !network_present {
        errors.push("Network configuration is required".to_string());
    }
    if !trading_present {
        errors.push("Trading configuration is required".to_string());
    }
    if let Some(t) = trading {
        if let Some(mgp) = t.get("maxGasPrice") {
            if as_f64(mgp) <= 0.0 {
                errors.push("Max gas price must be greater than 0".to_string());
            }
        }
        if let Some(mgl) = t.get("maxGasLimit") {
            if as_f64(mgl) <= 0.0 {
                errors.push("Max gas limit must be greater than 0".to_string());
            }
        }
    }
    let min_amount = config.get("minAmount").filter(|v| is_truthy(v));
    let max_amount = config.get("maxAmount").filter(|v| is_truthy(v));
    if let Some(minv) = min_amount {
        if parse_float_js(minv) <= 0.0 {
            errors.push("Min amount must be greater than 0".to_string());
        }
    }
    if let Some(maxv) = max_amount {
        let min_parse = min_amount.map(parse_float_js).unwrap_or(f64::NAN);
        if parse_float_js(maxv) <= min_parse {
            errors.push("Max amount must be greater than min amount".to_string());
        }
    }
    ConfigValidation {
        valid: errors.is_empty(),
        errors,
        warnings,
    }
}

fn is_truthy(v: &Value) -> bool {
    crate::entities::js_truthy(v)
}

fn num_or(v: Option<&Value>, default: f64) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(default),
        Some(Value::String(s)) => {
            let f = richer_core::jsnum::string_to_number(s);
            if f.is_finite() {
                f
            } else {
                default
            }
        }
        _ => default,
    }
}

fn string_nonempty(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// Resolved base trader behavior settings derived from the merged config.
#[derive(Debug, Clone)]
pub struct BaseSettings {
    pub network_name: String,
    pub chain_id: f64,
    pub rpc_url: String,
    pub max_gas_price: f64,
    pub max_gas_limit: f64,
    pub default_slippage: f64,
    pub max_slippage: f64,
    pub confirmations: u64,
    pub gas_strategy: String,
    pub gas_limit_strategy: String,
    pub gas_bid_multiplier: f64,
    pub gas_bid_min_gwei: f64,
}

impl BaseSettings {
    pub fn from_merged(config: &Value) -> Self {
        let network = config.get("network");
        let trading = config.get("trading");
        let network_name = string_nonempty(network.and_then(|n| n.get("name")))
            .unwrap_or_else(|| "BSC".to_string());
        let chain_id = num_or(network.and_then(|n| n.get("chainId")), 56.0);
        let rpc_url = string_nonempty(network.and_then(|n| n.get("rpcUrl")))
            .unwrap_or_else(|| "https://bsc-dataseed1.binance.org/".to_string());
        let max_gas_price = num_or(trading.and_then(|t| t.get("maxGasPrice")), 10.0);
        let max_gas_limit = num_or(trading.and_then(|t| t.get("maxGasLimit")), 500000.0);
        let default_slippage = num_or(trading.and_then(|t| t.get("defaultSlippage")), 0.02);
        let max_slippage = num_or(trading.and_then(|t| t.get("maxSlippage")), 0.05);
        let confirmations = num_or(trading.and_then(|t| t.get("confirmations")), 1.0) as u64;

        let gas_strategy = string_nonempty(trading.and_then(|t| t.get("gasStrategy")))
            .or_else(|| string_nonempty(config.get("gasStrategy")))
            .unwrap_or_else(|| "dynamic".to_string());
        let gas_limit_strategy = string_nonempty(trading.and_then(|t| t.get("gasLimitStrategy")))
            .or_else(|| string_nonempty(config.get("gasLimitStrategy")))
            .unwrap_or_else(|| "fixed".to_string());

        let raw_bid_multiplier = trading
            .and_then(|t| t.get("gasBidMultiplier"))
            .filter(|v| !v.is_null())
            .or_else(|| config.get("gasBidMultiplier").filter(|v| !v.is_null()))
            .cloned()
            .unwrap_or_else(|| json!(4));
        let raw_bid_min = trading
            .and_then(|t| t.get("gasBidMinGwei"))
            .filter(|v| !v.is_null())
            .or_else(|| config.get("gasBidMinGwei").filter(|v| !v.is_null()))
            .cloned()
            .unwrap_or_else(|| json!(0.2));
        let bid_multiplier = num_or(Some(&raw_bid_multiplier), f64::NAN);
        let bid_min = num_or(Some(&raw_bid_min), f64::NAN);
        let gas_bid_multiplier = if bid_multiplier.is_finite() && bid_multiplier > 0.0 {
            bid_multiplier
        } else {
            0.0
        };
        let gas_bid_min_gwei = if bid_min.is_finite() && bid_min > 0.0 {
            bid_min
        } else {
            0.0
        };

        Self {
            network_name,
            chain_id,
            rpc_url,
            max_gas_price,
            max_gas_limit,
            default_slippage,
            max_slippage,
            confirmations,
            gas_strategy,
            gas_limit_strategy,
            gas_bid_multiplier,
            gas_bid_min_gwei,
        }
    }
}

pub fn parse_gwei(gwei: f64) -> Result<U256, String> {
    crate::traders::uint::parse_units(&richer_core::js::js_number_to_string(gwei), 9)
}
