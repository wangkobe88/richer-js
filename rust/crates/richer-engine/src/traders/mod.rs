//! `richer-engine::traders` — M5 live trader interfaces, factory and shared
//! value types (traders-live.md §3–§4.7; abstract §15.1 frozen tree).

pub mod abi;
pub mod approve;
pub mod base;
pub mod config;
pub mod fast_nonce;
pub mod flap;
pub mod four_meme;
pub mod fourmeme;
pub mod gas;
pub mod nonce;
pub mod pancake_v2;
pub mod pre_trade_check;
pub mod receipt;
pub mod signer;
pub mod uint;
pub mod util;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};

use indexmap::IndexMap;
use serde_json::{json, Map, Value};

use crate::r#abstract::live::adapters::{ThreeArgLogger, TxSeenSource};
use crate::traders::base::BaseTrader;
use crate::traders::pre_trade_check::AssertArg;
use crate::traders::uint::{format_units, parse_ether, parse_units, U256};

pub use base::TraderDeps as LiveTraderDeps;
pub use base::TraderDeps;
pub use config::{deep_merge, default_config, validate_config, validate_and_merge_config};
pub use pre_trade_check::{assert_min_out, assert_min_out_f64, AssertArg as MinOutArg, QuoteOutRaw};
pub use uint::U256 as Wei;

/// Flexible JS-like amount input (bigint / string / number).
#[derive(Clone, Debug, PartialEq)]
pub enum AmountInput {
    Str(String),
    Num(f64),
    Wei(U256),
}

impl AmountInput {
    pub fn wei(v: U256) -> Self {
        AmountInput::Wei(v)
    }
    pub fn wei_str(s: &str) -> Self {
        AmountInput::Str(s.to_string())
    }
    pub fn num(v: f64) -> Self {
        AmountInput::Num(v)
    }
    pub fn js_display(&self) -> String {
        match self {
            AmountInput::Str(s) => s.clone(),
            AmountInput::Num(n) => richer_core::js::js_number_to_string(*n),
            AmountInput::Wei(v) => v.to_dec_string(),
        }
    }
    /// FourMeme buy/quote normalization: string → BigInt else parseEther;
    /// number → parseEther(String(number)).
    pub fn to_wei_fourmeme_buy(&self) -> Result<U256, String> {
        match self {
            AmountInput::Wei(v) => Ok(*v),
            AmountInput::Str(s) => {
                let t = s.trim();
                if t.is_empty() {
                    return Ok(U256::ZERO);
                }
                match U256::from_dec_str(t) {
                    Ok(v) => Ok(v),
                    Err(_) => parse_ether(s),
                }
            }
            AmountInput::Num(n) => parse_ether(&richer_core::js::js_number_to_string(*n)),
        }
    }
    /// FourMeme sell normalization: string → BigInt else parseUnits(str,18);
    /// number → parseUnits(toFixed(18),18).
    pub fn to_wei_fourmeme_sell(&self) -> Result<U256, String> {
        match self {
            AmountInput::Wei(v) => Ok(*v),
            AmountInput::Str(s) => {
                let t = s.trim();
                if t.is_empty() {
                    return Ok(U256::ZERO);
                }
                match U256::from_dec_str(t) {
                    Ok(v) => Ok(v),
                    Err(_) => parse_units(s, 18),
                }
            }
            AmountInput::Num(n) => {
                let fixed = richer_core::jsnum::to_fixed(
                    *n,
                    Some(&richer_core::jsnum::JsValue::Number(18.0)),
                )
                .map_err(|e| e.message().to_string())?;
                parse_units(&fixed, 18)
            }
        }
    }
    /// Strict `BigInt(amount.toString())` (Flap): fractional/exponent throws.
    pub fn to_wei_strict_bigint(&self) -> Result<U256, String> {
        match self {
            AmountInput::Wei(v) => Ok(*v),
            AmountInput::Str(s) => {
                let t = s.trim();
                if t.is_empty() {
                    return Ok(U256::ZERO);
                }
                if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                    return U256::from_hex_str(hex);
                }
                U256::from_dec_str(t)
                    .map_err(|_| format!("Cannot convert {} to a BigInt", t))
            }
            AmountInput::Num(n) => {
                let s = richer_core::js::js_number_to_string(*n);
                U256::from_dec_str(&s)
                    .map_err(|_| format!("Cannot convert {} to a BigInt", s))
            }
        }
    }
}

/// Unified JS `options` bag for `buyToken` / `sellToken` calls.
#[derive(Clone, Debug, Default)]
pub struct TradeOptions {
    /// FourMeme/Flap percent slippage (0..100; e.g. 20 → 8000 bps).
    pub slippage_tolerance: Option<f64>,
    /// PCS ratio slippage (0..1; e.g. 0.2 → 8000 bps).
    pub slippage: Option<f64>,
    pub max_gas_price: Option<f64>,
    pub min_out_ratio: Option<f64>,
    pub expected_token_out: AssertArg,
    pub expected_native_out: AssertArg,
    pub gas_limit: Option<U256>,
    /// PCS deadline seconds (default 300).
    pub deadline: Option<f64>,
    pub quote_address: Option<String>,
    pub quote_token: Option<String>,
}

impl TradeOptions {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        if let Some(v) = self.slippage_tolerance {
            m.insert("slippageTolerance".to_string(), json!(v));
        }
        if let Some(v) = self.slippage {
            m.insert("slippage".to_string(), json!(v));
        }
        if let Some(v) = self.max_gas_price {
            m.insert("maxGasPrice".to_string(), json!(v));
        }
        if let Some(v) = self.min_out_ratio {
            m.insert("minOutRatio".to_string(), json!(v));
        }
        if !matches!(self.expected_token_out, AssertArg::Missing) {
            m.insert(
                "expectedTokenOut".to_string(),
                assert_arg_json(&self.expected_token_out),
            );
        }
        if !matches!(self.expected_native_out, AssertArg::Missing) {
            m.insert(
                "expectedNativeOut".to_string(),
                assert_arg_json(&self.expected_native_out),
            );
        }
        if let Some(v) = &self.gas_limit {
            m.insert("gasLimit".to_string(), Value::String(v.to_dec_string()));
        }
        if let Some(v) = self.deadline {
            m.insert("deadline".to_string(), json!(v));
        }
        if let Some(v) = &self.quote_address {
            m.insert("quoteAddress".to_string(), Value::String(v.clone()));
        }
        if let Some(v) = &self.quote_token {
            m.insert("quoteToken".to_string(), Value::String(v.clone()));
        }
        Value::Object(m)
    }
}

fn assert_arg_json(a: &AssertArg) -> Value {
    match a {
        AssertArg::Missing => Value::Null,
        AssertArg::Null => Value::Null,
        AssertArg::Number(n) => json!(n),
        AssertArg::Str(s) => Value::String(s.clone()),
        AssertArg::BigInt(s) => Value::String(s.clone()),
    }
}

/// Unified result shape across the four traders (JS objects vary slightly;
/// unused fields stay None).
#[derive(Clone, Debug, Default)]
pub struct TraderResult {
    pub success: bool,
    /// `transactionHash` (FourMeme/Flap) or `txHash` (PCS).
    pub transaction_hash: Option<String>,
    pub tx_hash: Option<String>,
    pub block_number: Option<i64>,
    pub gas_used: Option<String>,
    pub gas_price: Option<String>,
    pub amount_in: Option<String>,
    pub amount_out: Option<String>,
    pub amount_out_min: Option<String>,
    pub actual_amount_out: Option<String>,
    pub expected_amount: Option<String>,
    pub actual_received: Option<String>,
    pub token_received: Option<bool>,
    pub protocol: Option<String>,
    pub method: Option<String>,
    pub error: Option<String>,
    pub preflight_reject: bool,
    pub quote_token: Option<String>,
    pub tx_hashes: Option<BTreeMap<String, String>>,
}

impl TraderResult {
    pub fn failure(error: impl Into<String>, protocol: &str) -> Self {
        Self {
            success: false,
            error: Some(error.into()),
            protocol: Some(protocol.to_string()),
            ..Default::default()
        }
    }
}

pub fn format_ether_dec(v: &U256) -> String {
    crate::traders::uint::format_ether(v)
}

pub fn format_units_dec(v: &U256, decimals: u32) -> String {
    format_units(v, decimals)
}

/// Trader interface (ITrader.js §3.1) extended with engine wiring hooks
/// (BaseTrader methods).
pub trait ITrader {
    fn base(&self) -> &BaseTrader;
    fn base_mut(&mut self) -> &mut BaseTrader;
    fn kind(&self) -> &'static str;

    fn set_wallet(&mut self, private_key: &str) -> Result<(), String>;
    fn get_native_balance(&self) -> Result<String, String> {
        self.base().get_native_balance()
    }
    fn check_liquidity(&mut self, token_address: &str, amount_in: &AmountInput, flag: bool) -> Value;
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String>;
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String>;
    fn get_token_price(&mut self, token_address: &str) -> String;
    fn get_info(&self) -> Value {
        self.base().get_info()
    }

    // Engine hooks (BaseTrader)
    fn wallet_address(&self) -> Option<String> {
        self.base().wallet_address()
    }
    fn network_rpc_url(&self) -> String {
        self.base().network_rpc_url()
    }
    fn set_logger(&mut self, logger: Arc<dyn ThreeArgLogger>, experiment_id: Option<String>) {
        self.base_mut().set_logger(logger, experiment_id);
    }
    fn set_tx_seen_signal(&mut self, source: Option<Arc<dyn TxSeenSource>>) {
        self.base_mut().set_tx_seen_signal(source);
    }
    fn set_tx_wait_timeout_ms(&mut self, ms: f64) {
        self.base_mut().tunables.tx_wait_timeout_ms = ms;
    }
    fn share_signer_from(&mut self, other: &dyn ITrader) -> Result<(), String> {
        let other_base = other.base();
        self.base_mut().share_signer_from(other_base)
    }
}

// ───────────────────────────── TraderFactory ─────────────────────────────

pub type TraderCtor = fn(&Value, TraderDeps) -> Result<Box<dyn ITrader>, String>;

#[derive(Clone)]
pub struct RegisteredTrader {
    pub default_config: Value,
    pub ctor: TraderCtor,
}

pub struct TraderFactory {
    registered: IndexMap<String, RegisteredTrader>,
    logs: Vec<String>,
}

impl Default for TraderFactory {
    fn default() -> Self {
        Self::new_default()
    }
}

impl TraderFactory {
    pub fn new_empty() -> Self {
        let mut f = Self {
            registered: IndexMap::new(),
            logs: Vec::new(),
        };
        f.push_log("🏭 TraderFactory initialized (简化版)");
        f
    }

    pub fn new_default() -> Self {
        let mut f = Self::new_empty();
        let _ = f.register_trader(
            "fourmeme",
            fourmeme::FourMemeDirectTrader::from_factory,
            json!({
                "name": "FourMeme Direct Trader",
                "description": "FourMeme 平台直接交易器 - 用于 FourMeme 内盘代币交易",
                "riskLevel": 3,
                "priority": 10,
                "enabled": true
            }),
        );
        let _ = f.register_trader(
            "pancakeswap-v2",
            pancake_v2::PancakeSwapV2Trader::from_factory,
            json!({
                "name": "PancakeSwap V2 Trader",
                "description": "PancakeSwap V2 AMM 交易器 - 用于已出盘代币的外部交易",
                "riskLevel": 2,
                "priority": 20,
                "enabled": true
            }),
        );
        let _ = f.register_trader(
            "flap",
            flap::FlapPortalTrader::from_factory,
            json!({
                "name": "Flap Portal Trader",
                "description": "Flap.sh Portal 交易器 - 用于 flap 内盘代币交易（BNB 计价盘）",
                "riskLevel": 3,
                "priority": 10,
                "enabled": true
            }),
        );
        f
    }

    fn push_log(&mut self, msg: &str) {
        self.logs.push(msg.to_string());
    }

    pub fn logs(&self) -> Vec<String> {
        self.logs.clone()
    }

    pub fn register_trader(
        &mut self,
        type_name: &str,
        ctor: TraderCtor,
        default_config: Value,
    ) -> Result<(), String> {
        let key = type_name.to_lowercase();
        let copied = match default_config {
            Value::Object(m) => Value::Object(m),
            _ => json!({}),
        };
        self.registered.insert(
            key,
            RegisteredTrader {
                default_config: copied,
                ctor,
            },
        );
        self.push_log(&format!("✅ Registered trader: {}", type_name));
        Ok(())
    }

    pub fn create_trader(
        &mut self,
        type_name: &str,
        config: Option<&Value>,
        deps: TraderDeps,
    ) -> Result<Box<dyn ITrader>, String> {
        let normalized = type_name.to_lowercase();
        self.push_log(&format!("🏭 TraderFactory: 创建交易器 {}", normalized));
        let keys: Vec<String> = self.registered.keys().cloned().collect();
        let entry = match self.registered.get(&normalized) {
            Some(e) => e.clone(),
            None => {
                return Err(format!(
                    "不支持的交易器类型: {}. 支持的类型: {}",
                    type_name,
                    keys.join(", ")
                ))
            }
        };
        let mut final_config = entry.default_config.clone();
        if let Some(cfg) = config {
            if let (Some(dst), Some(src)) = (final_config.as_object_mut(), cfg.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            } else if !cfg.is_null() {
                final_config = cfg.clone();
            }
        }
        self.push_log(&format!("🏭 创建 {} 交易器", normalized));
        match (entry.ctor)(&final_config, deps) {
            Ok(t) => {
                self.push_log(&format!("✅ 成功创建 {} 交易器", normalized));
                Ok(t)
            }
            Err(e) => {
                self.push_log(&format!("❌ 创建 {} 交易器失败: {}", normalized, e));
                Err(format!("创建交易器失败: {}", e))
            }
        }
    }

    pub fn get_supported_amms(&self) -> Vec<String> {
        self.registered.keys().cloned().collect()
    }

    pub fn get_amm_config(&self, type_name: &str) -> Result<Value, String> {
        let normalized = type_name.to_lowercase();
        self.registered
            .get(&normalized)
            .map(|r| r.default_config.clone())
            .ok_or_else(|| format!("Unsupported AMM type: {}", type_name))
    }

    pub fn validate_trader_config(&self, _type_name: &str, config: &Value) -> Value {
        let mut errors: Vec<String> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();
        let obj = config.as_object();
        let get = |k: &str| obj.and_then(|m| m.get(k));
        if get("enabled").is_none() {
            warnings.push("enabled 未设置，将使用默认值 true".to_string());
        }
        let has_network = ["network", "chain", "blockchain"]
            .iter()
            .any(|k| get(k).map(|v| crate::entities::js_truthy(v)).unwrap_or(false));
        if !has_network {
            errors.push("必须提供 network、chain 或 blockchain 配置".to_string());
        }
        if let Some(trading) = get("trading") {
            let val = |k: &str| trading.get(k).and_then(|v| v.as_f64());
            if let Some(ds) = val("defaultSlippage") {
                if ds != 0.0 && (ds < 0.0 || ds > 1.0) {
                    errors.push("defaultSlippage 必须在 0-1 之间".to_string());
                }
            }
            if let Some(ms) = val("maxSlippage") {
                if ms != 0.0 && (ms < 0.0 || ms > 1.0) {
                    errors.push("maxSlippage 必须在 0-1 之间".to_string());
                }
            }
        }
        json!({
            "valid": errors.is_empty(),
            "errors": errors,
            "warnings": warnings
        })
    }

    pub fn get_factory_info(&self) -> Value {
        let registered: Vec<Value> = self
            .registered
            .iter()
            .map(|(t, reg)| {
                json!({
                    "type": t,
                    "name": reg.default_config.get("name").cloned().unwrap_or(Value::Null),
                    "description": reg.default_config.get("description").cloned().unwrap_or(Value::Null)
                })
            })
            .collect();
        json!({
            "registeredTraders": registered,
            "totalRegistered": self.registered.len(),
            "version": "1.0.0 (简化版)"
        })
    }

    pub fn unregister_trader(&mut self, type_name: &str) -> bool {
        let normalized = type_name.to_lowercase();
        if self.registered.shift_remove(&normalized).is_some() {
            self.push_log(&format!("🗑️ Unregistered trader: {}", type_name));
            true
        } else {
            false
        }
    }
}

static GLOBAL_FACTORY: OnceLock<Mutex<TraderFactory>> = OnceLock::new();

pub fn global_factory() -> &'static Mutex<TraderFactory> {
    GLOBAL_FACTORY.get_or_init(|| Mutex::new(TraderFactory::new_default()))
}

pub fn create_trader(
    type_name: &str,
    config: Option<&Value>,
    deps: TraderDeps,
) -> Result<Box<dyn ITrader>, String> {
    let mut guard = match global_factory().lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    guard.create_trader(type_name, config, deps)
}

pub fn get_supported_trader_types() -> Vec<String> {
    let guard = match global_factory().lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    guard.get_supported_amms()
}

pub fn get_factory_info() -> Value {
    let guard = match global_factory().lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    guard.get_factory_info()
}

pub fn validate_trader_config(type_name: &str, config: &Value) -> Value {
    let guard = match global_factory().lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    guard.validate_trader_config(type_name, config)
}

/// Exported set matches `index.js` minus `GangBawTrader` (Gate 0 E1).
pub fn exported_trader_names() -> Vec<&'static str> {
    vec![
        "fourmeme",
        "pancakeswap-v2",
        "flap",
        "ITrader",
        "TraderFactory",
        "BaseTrader",
    ]
}
