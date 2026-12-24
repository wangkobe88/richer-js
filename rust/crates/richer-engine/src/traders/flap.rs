//! `FlapPortalTrader` (traders-live §4.5): Portal direct path + non-BNB quote
//! two-stage conversion via PancakeSwap V2 Router.
//!
//! Rust safety contract DIV-M5-LIVE-002 applies to both traders: WSS receipt
//! poll exceptions fall back to waitForTransaction (implemented in receipt.rs).

use std::collections::BTreeMap;
use std::sync::Arc;

use richer_core::decimal::{Decimal, DECIMAL20};
use serde_json::{json, Value};

use crate::r#abstract::live::adapters::{RpcError, ThreeArgLogger};
use crate::traders::abi;
use crate::traders::base::{BaseTrader, PreApproveOptions, TraderDeps};
use crate::traders::config::deep_merge;
use crate::traders::fast_nonce::{SendTxRequest, StageHook};
use crate::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use crate::traders::uint::{format_ether, format_units, parse_ether, U256};
use crate::traders::util::{get_address, short_addr};
use crate::traders::{AmountInput, ITrader, TradeOptions, TraderResult};

pub const BNB_ADDRESS: &str = "0x0000000000000000000000000000000000000000";
pub const WBNB_ADDRESS: &str = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
pub const PCS_V2_ROUTER: &str = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
pub const DEFAULT_PORTAL_ADDRESS: &str = "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0";
pub const GAS_LIMIT: u64 = 1_500_000;
pub const GAS_LIMIT_HARD_CAP: u64 = 2_000_000;

#[derive(Debug, Clone)]
pub struct FlapConfig {
    pub portal_address: String,
    pub pcs_router: String,
    pub wbnb: String,
    pub gas_limit: u64,
    pub gas_limit_hard_cap: u64,
}

// ───────────────────────────── tax guard (null→0 quirk) ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum TaxVal {
    Absent,
    Null,
    Num(f64),
    Str(String),
    Bool(bool),
    BigInt(U256),
}

impl TaxVal {
    pub fn is_nullish(&self) -> bool {
        matches!(self, TaxVal::Absent | TaxVal::Null)
    }
    pub fn to_number(&self) -> f64 {
        match self {
            TaxVal::Absent => f64::NAN,
            TaxVal::Null => 0.0,
            TaxVal::Num(v) => *v,
            TaxVal::Str(s) => richer_core::jsnum::string_to_number(s),
            TaxVal::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            TaxVal::BigInt(v) => v.to_f64_lossy(),
        }
    }
    pub fn js_string(&self) -> String {
        match self {
            TaxVal::Absent => "undefined".to_string(),
            TaxVal::Null => "null".to_string(),
            TaxVal::Num(n) => richer_core::js::js_number_to_string(*n),
            TaxVal::Str(s) => s.clone(),
            TaxVal::Bool(b) => b.to_string(),
            TaxVal::BigInt(v) => v.to_dec_string(),
        }
    }
}

/// JS tokenState object shape for `_evaluateBuyTax` (ethers Result is an
/// object with named + numeric-index properties; null is handled separately).
#[derive(Debug, Clone, PartialEq)]
pub enum TaxTokenState {
    Null,
    Object {
        buy_tax_rate: TaxVal,
        sell_tax_rate: TaxVal,
        idx12: TaxVal,
        idx13: TaxVal,
    },
}

impl TaxTokenState {
    pub fn object(
        buy_tax_rate: TaxVal,
        sell_tax_rate: TaxVal,
        idx12: TaxVal,
        idx13: TaxVal,
    ) -> Self {
        TaxTokenState::Object {
            buy_tax_rate,
            sell_tax_rate,
            idx12,
            idx13,
        }
    }
    pub fn from_v8(st: &abi::TokenV8State) -> Self {
        TaxTokenState::Object {
            buy_tax_rate: TaxVal::BigInt(st.buy_tax_rate),
            sell_tax_rate: TaxVal::BigInt(st.sell_tax_rate),
            idx12: TaxVal::BigInt(st.buy_tax_rate),
            idx13: TaxVal::BigInt(st.sell_tax_rate),
        }
    }
    /// Build from raw JSON-like fields (None = key absent, Value::Null = null).
    pub fn from_fields(
        buy_tax_rate: Option<&Value>,
        sell_tax_rate: Option<&Value>,
        idx12: Option<&Value>,
        idx13: Option<&Value>,
    ) -> Self {
        fn conv(v: Option<&Value>) -> TaxVal {
            match v {
                None => TaxVal::Absent,
                Some(Value::Null) => TaxVal::Null,
                Some(Value::Number(n)) => TaxVal::Num(n.as_f64().unwrap_or(f64::NAN)),
                Some(Value::String(s)) => TaxVal::Str(s.clone()),
                Some(Value::Bool(b)) => TaxVal::Bool(*b),
                Some(_) => TaxVal::Str("[object Object]".to_string()),
            }
        }
        TaxTokenState::Object {
            buy_tax_rate: conv(buy_tax_rate),
            sell_tax_rate: conv(sell_tax_rate),
            idx12: conv(idx12),
            idx13: conv(idx13),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TaxCheck {
    pub allowed: bool,
    pub buy_tax_rate: Option<f64>,
    pub sell_tax_rate: Option<f64>,
    pub error: Option<String>,
}

/// `_evaluateBuyTax(tokenAddress, tokenState)` (JS null→0 quirk reproduced).
pub fn evaluate_buy_tax(
    token_address: &str,
    token_state: &TaxTokenState,
    max_tax_bps: f64,
) -> TaxCheck {
    let (raw_buy, raw_sell) = match token_state {
        TaxTokenState::Null => (TaxVal::Null, TaxVal::Null),
        TaxTokenState::Object {
            buy_tax_rate,
            sell_tax_rate,
            idx12,
            idx13,
        } => {
            let buy = if buy_tax_rate.is_nullish() {
                idx12.clone()
            } else {
                buy_tax_rate.clone()
            };
            let sell = if sell_tax_rate.is_nullish() {
                idx13.clone()
            } else {
                sell_tax_rate.clone()
            };
            (buy, sell)
        }
    };
    let buy_tax_rate = raw_buy.to_number();
    let sell_tax_rate = raw_sell.to_number();
    if !buy_tax_rate.is_finite() || !sell_tax_rate.is_finite() {
        return TaxCheck {
            allowed: false,
            buy_tax_rate: None,
            sell_tax_rate: None,
            error: Some(format!(
                "税率字段缺失/非法（buyTax={} sellTax={}），拒绝买入: {}",
                raw_buy.js_string(),
                raw_sell.js_string(),
                token_address
            )),
        };
    }
    if buy_tax_rate > max_tax_bps || sell_tax_rate > max_tax_bps {
        return TaxCheck {
            allowed: false,
            buy_tax_rate: Some(buy_tax_rate),
            sell_tax_rate: Some(sell_tax_rate),
            error: Some(format!(
                "高税代币拒绝买入（buyTax={}bps sellTax={}bps > 上限 {}bps）: {}",
                richer_core::js::js_number_to_string(buy_tax_rate),
                richer_core::js::js_number_to_string(sell_tax_rate),
                richer_core::js::js_number_to_string(max_tax_bps),
                token_address
            )),
        };
    }
    TaxCheck {
        allowed: true,
        buy_tax_rate: Some(buy_tax_rate),
        sell_tax_rate: Some(sell_tax_rate),
        error: None,
    }
}

/// `_keepBps(options)`.
pub fn keep_bps(options: &TradeOptions) -> Result<U256, String> {
    match options.slippage_tolerance {
        None => Ok(U256::from_u64(9900)),
        Some(slip) => {
            if !slip.is_finite() || slip <= 0.0 || slip >= 100.0 {
                return Err(format!(
                    "slippageTolerance 非法: {}（须 ∈ (0,100)）",
                    richer_core::js::js_number_to_string(slip)
                ));
            }
            let rounded = richer_core::jsnum::round(slip * 100.0);
            let bps = 10000.0 - rounded;
            if !bps.is_finite() || bps < 0.0 {
                return Err(format!(
                    "slippageTolerance 非法: {}（须 ∈ (0,100)）",
                    richer_core::js::js_number_to_string(slip)
                ));
            }
            Ok(U256::from_u64(bps as u64))
        }
    }
}

pub struct FlapPortalTrader {
    pub base: BaseTrader,
    pub flap_config: FlapConfig,
    pub max_tax_bps: f64,
    pub prepared: bool,
}

impl FlapPortalTrader {
    pub fn new(config: &Value, deps: TraderDeps) -> Result<Self, String> {
        let extra = json!({
            "name": "Flap Portal",
            "type": "flap-portal",
            "description": "Flap.sh Portal swapExactInput - BSC 内盘直连交易器",
            "riskLevel": 3
        });
        let cfg = deep_merge(&extra, config);

        // Contracts are read from the raw config (JS `config.contracts`);
        // pre-merge raw user config over the default extras.
        let raw_contracts = config.get("contracts").and_then(|c| c.as_object());
        let str_opt = |key: &str| -> Option<String> {
            raw_contracts
                .and_then(|m| m.get(key))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
        };
        let portal_address = str_opt("portal").unwrap_or_else(|| DEFAULT_PORTAL_ADDRESS.to_string());
        let pcs_router = str_opt("pancakeV2Router")
            .or_else(|| raw_contracts.and_then(|m| m.get("pancakeV2Router")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string()))
            .unwrap_or_else(|| PCS_V2_ROUTER.to_string());
        let wbnb = str_opt("wbnb").unwrap_or_else(|| WBNB_ADDRESS.to_string());

        let base = BaseTrader::new(&cfg, deps, "FlapPortalTrader", None);
        let merged_cfg = &base.config;
        let raw_max_tax = merged_cfg
            .get("maxTaxBps")
            .filter(|v| !v.is_null())
            .or_else(|| {
                merged_cfg
                    .get("trading")
                    .and_then(|t| t.get("maxTaxBps"))
                    .filter(|v| !v.is_null())
            });
        let max_tax_bps = match raw_max_tax {
            None => 300.0,
            Some(v) => {
                let n = match v {
                    Value::Number(num) => num.as_f64().unwrap_or(f64::NAN),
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
                };
                if !n.is_finite() || n < 0.0 {
                    return Err(format!(
                        "maxTaxBps 非法: {}（须为 ≥0 的 bps 数字）",
                        js_value_display(v)
                    ));
                }
                n
            }
        };
        Ok(Self {
            base,
            flap_config: FlapConfig {
                portal_address,
                pcs_router,
                wbnb,
                gas_limit: GAS_LIMIT,
                gas_limit_hard_cap: GAS_LIMIT_HARD_CAP,
            },
            max_tax_bps,
            prepared: false,
        })
    }

    pub fn from_factory(config: &Value, deps: TraderDeps) -> Result<Box<dyn ITrader>, String> {
        Ok(Box::new(Self::new(config, deps)?))
    }

    pub fn set_logger(&mut self, logger: Arc<dyn ThreeArgLogger>, experiment_id: Option<String>) {
        self.base.set_logger(logger, experiment_id);
    }

    pub fn validate(&self) -> Value {
        let rpc = self.base.config.get("network").and_then(|n| n.get("rpcUrl"));
        if !rpc.map(|v| crate::entities::js_truthy(v)).unwrap_or(false) {
            return json!({"valid": false, "error": "网络 RPC URL 未配置"});
        }
        match self.base.deps.provider.get_code(&self.flap_config.portal_address) {
            Ok(code) if code == "0x" => json!({
                "valid": false,
                "error": format!("Portal 合约不存在: {}", self.flap_config.portal_address)
            }),
            Ok(_) => json!({"valid": true}),
            Err(e) => json!({"valid": false, "error": e.message}),
        }
    }

    pub fn prepare_check(&self) -> Result<(), String> {
        let code = self
            .base
            .deps
            .provider
            .get_code(&self.flap_config.portal_address)
            .map_err(|e| e.message)?;
        if code == "0x" {
            return Err(format!(
                "Flap Portal 合约不存在于地址: {}",
                self.flap_config.portal_address
            ));
        }
        Ok(())
    }

    pub fn prepare(&mut self) -> Result<Value, String> {
        self.prepare_check()?;
        self.prepared = true;
        self.base.log_info(&format!(
            "✅ Flap Portal 连接成功: {}",
            self.flap_config.portal_address
        ));
        Ok(json!({"success": true, "message": "Flap Portal Trader 准备完成"}))
    }

    pub fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        self.base.set_wallet(private_key)?;
        self.prepare()?;
        Ok(())
    }

    pub fn share_signer_from(&mut self, other: &BaseTrader) -> Result<(), String> {
        self.base.share_signer_from(other)?;
        self.prepare()?;
        Ok(())
    }

    fn stage_hook_for(&self, token_address: &str) -> StageHook {
        let latency = self.base.deps.latency.clone();
        let token = token_address.to_string();
        Arc::new(move |stage: &str, at: f64| {
            let name = match stage {
                "nonceReady" => "nonceReadyAt",
                "signed" => "signedAt",
                "broadcasted" => "broadcastResponseAt",
                _ => return,
            };
            latency.mark_active(&token, name, at);
        })
    }

    // ───────────────────────────── Portal quotes / state ─────────────────────────────

    pub fn quote_tokens(
        &self,
        input_token: &str,
        output_token: &str,
        amount_in_wei: &U256,
    ) -> Result<U256, RpcError> {
        let data = abi::encode_quote_exact_input(input_token, output_token, amount_in_wei)
            .map_err(RpcError::new)?;
        let out = self
            .base
            .deps
            .provider
            .call(&self.flap_config.portal_address, &data, None)?;
        abi::decode_single_u256(&out).map_err(RpcError::new)
    }

    pub fn quote(
        &self,
        token_address: &str,
        amount_in_wei: &U256,
        direction: &str,
    ) -> Result<U256, RpcError> {
        if direction == "buy" {
            self.quote_tokens(BNB_ADDRESS, token_address, amount_in_wei)
        } else {
            self.quote_tokens(token_address, BNB_ADDRESS, amount_in_wei)
        }
    }

    pub fn get_token_v8_safe(&self, token_address: &str) -> Result<abi::TokenV8State, RpcError> {
        let data = abi::encode_get_token_v8_safe(token_address).map_err(RpcError::new)?;
        let out = self
            .base
            .deps
            .provider
            .call(&self.flap_config.portal_address, &data, None)?;
        abi::TokenV8State::decode(&out).map_err(RpcError::new)
    }

    fn get_token_quote_state(
        &self,
        token_address: &str,
        prefetched: Option<&abi::TokenV8State>,
    ) -> Result<(String, bool), String> {
        let st = match prefetched {
            Some(s) => s.clone(),
            None => self
                .get_token_v8_safe(token_address)
                .map_err(|e| e.message)?,
        };
        let q = st.quote_token_address.clone();
        if q.is_empty() || q.eq_ignore_ascii_case(BNB_ADDRESS) {
            return Err(format!(
                "Portal getTokenV8Safe 无 quoteTokenAddress: {}",
                token_address
            ));
        }
        let quote_token = get_address(&q)?;
        Ok((quote_token, st.native_to_quote_swap_enabled))
    }

    fn approve_max_if_needed(
        &self,
        token_address: &str,
        spender: &str,
        current_allowance: &U256,
        gas_price: U256,
        label: &str,
    ) -> Result<(), String> {
        if *current_allowance >= U256::max_value() {
            return Ok(());
        }
        self.base.log_info(&format!(
            "授权 {}（MaxUint256 一次授权）: {}… → {}…",
            label,
            short_addr(token_address),
            short_addr(spender)
        ));
        let approve_data = abi::encode_approve(spender, &U256::max_value())?;
        let approve_gas_limit = self.base.resolve_gas_limit(
            token_address,
            &approve_data,
            &U256::ZERO,
            U256::from_u64(100_000),
            U256::from_u64(500_000),
        );
        let tx = self
            .base
            .send_approve(token_address, spender, approve_gas_limit, gas_price)
            .map_err(|e| e.message)?;
        self.base.await_approve_receipt(&tx.hash, label)?;
        self.base.log_info(&format!("✅ 授权完成（{}）", label));
        Ok(())
    }

    fn router_get_amounts_out(
        &self,
        amount_in: &U256,
        path: &[String],
    ) -> Result<Vec<U256>, RpcError> {
        let data = abi::encode_get_amounts_out(amount_in, path).map_err(RpcError::new)?;
        let out = self
            .base
            .deps
            .provider
            .call(&self.flap_config.pcs_router, &data, None)?;
        abi::decode_u256_array(&out).map_err(RpcError::new)
    }

    // ───────────────────────────── buy ─────────────────────────────

    fn buy_inner(
        &mut self,
        token_address_raw: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        let token_address = get_address(token_address_raw)?;
        let amount_in_wei = amount_in.to_wei_strict_bigint()?;
        self.base.log_info(&format!(
            "准备通过 Flap Portal 购买: {} 金额 {} BNB",
            token_address,
            format_ether(&amount_in_wei)
        ));
        let wallet_addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };

        let quote_res = self.quote(&token_address, &amount_in_wei, "buy");
        let token_state_res = self.get_token_v8_safe(&token_address);
        let decimals_res = self.base.assert_decimals_18(&token_address);
        let gas_price_res = self.base.resolve_gas_price(options.max_gas_price);
        let balance_before_res = self
            .base
            .erc20_balance_of(&token_address, &wallet_addr);
        self.base
            .mark_latency(&token_address, "preludeDoneAt");

        let _ = decimals_res?;
        let gas_price = gas_price_res?;
        let balance_before = match balance_before_res {
            Ok(v) => v,
            Err(e) => return Err(e.message),
        };
        let token_state = match token_state_res {
            Ok(st) => st,
            Err(e) => {
                let msg = format!(
                    "税率查询失败（getTokenV8Safe），拒绝买入: {} {}",
                    token_address, e.message
                );
                self.base.log_error(&format!("❌ {}", msg));
                return Ok(TraderResult {
                    success: false,
                    preflight_reject: true,
                    error: Some(msg),
                    protocol: Some("Flap Portal".to_string()),
                    ..Default::default()
                });
            }
        };
        let tax_check = evaluate_buy_tax(
            &token_address,
            &TaxTokenState::from_v8(&token_state),
            self.max_tax_bps,
        );
        if !tax_check.allowed {
            let msg = tax_check.error.unwrap_or_default();
            self.base.log_error(&format!("❌ {}", msg));
            return Ok(TraderResult {
                success: false,
                preflight_reject: true,
                error: Some(msg),
                protocol: Some("Flap Portal".to_string()),
                ..Default::default()
            });
        }
        let quote_out = match quote_res {
            Ok(v) => v,
            Err(e) => {
                if e.is_native_to_quote_swap_not_supported() {
                    return self.buy_via_non_native_quote(
                        &token_address,
                        &amount_in_wei,
                        options,
                        gas_price,
                        &balance_before,
                        &token_state,
                    );
                }
                return Err(e.message);
            }
        };
        let min_out_ratio = options.min_out_ratio.unwrap_or(0.5);
        let res = assert_min_out(
            &options.expected_token_out,
            &AssertArg::Number(18.0),
            &QuoteOutRaw::U256(quote_out),
            &AssertArg::Number(min_out_ratio),
            &format!("flap buyToken {}", token_address),
        )?;
        self.base.log_info(&format!(
            "[预成交校验通过] ratio={} 报价到手={}（minOutRatio={}）",
            res.ratio,
            res.quote_out_ui,
            richer_core::js::js_number_to_string(min_out_ratio)
        ));

        let expected_out_raw = expected_token_out_raw(&options.expected_token_out);
        let min_out_anchor = match expected_out_raw {
            Some(e) if e < quote_out => {
                self.base.log_warn(&format!(
                    "minOut 锚取较低者（quote 滞后块虚高防 revert）: quote={} expected={}",
                    format_units(&quote_out, 18),
                    format_units(&e, 18)
                ));
                e
            }
            _ => quote_out,
        };
        let min_output_amount = match options.slippage_tolerance {
            Some(slip) if slip != 0.0 && !slip.is_nan() => {
                let rounded = richer_core::jsnum::round(slip * 100.0);
                let factor = 10000.0 - rounded;
                if !factor.is_finite() || factor < 0.0 {
                    return Err(format!(
                        "slippageTolerance 非法: {}（须 ∈ (0,100)）",
                        richer_core::js::js_number_to_string(slip)
                    ));
                }
                min_out_anchor
                    .mul_div_floor(&U256::from_u64(factor as u64), &U256::from_u64(10_000))
                    .ok_or_else(|| "minOutputAmount overflow".to_string())?
            }
            _ => min_out_anchor
                .mul_div_floor(&U256::from_u64(9900), &U256::from_u64(10_000))
                .ok_or_else(|| "minOutputAmount overflow".to_string())?,
        };

        let buy_swap_data = abi::encode_swap_exact_input(
            BNB_ADDRESS,
            &token_address,
            &amount_in_wei,
            &min_output_amount,
            &[],
        )?;
        let gas_limit = self.base.resolve_gas_limit(
            &self.flap_config.portal_address.clone(),
            &buy_swap_data,
            &amount_in_wei,
            options.gas_limit.unwrap_or(U256::from_u64(self.flap_config.gas_limit)),
            U256::from_u64(self.flap_config.gas_limit_hard_cap),
        );
        self.base
            .mark_latency(&token_address, "estimateDoneAt");
        self.base
            .mark_latency(&token_address, "signStartAt");
        self.base.log_info(&format!(
            "执行 swapExactInput: BNB→token value={} minOut={}",
            format_ether(&amount_in_wei),
            format_units(&min_output_amount, 18)
        ));
        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let portal = self.flap_config.portal_address.clone();
        let tx = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(portal.clone()),
                        value: Some(amount_in_wei),
                        data: Some(buy_swap_data.clone()),
                        gas_limit: Some(gas_limit),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| e.message)?;
        self.base
            .mark_latency(&token_address, "broadcastAt");
        self.base
            .log_info(&format!("交易已发送，哈希: {}", tx.hash));
        let receipt = self.base.await_receipt(&tx.hash, "买入")?;
        self.base
            .mark_latency(&token_address, "receiptAt");

        let base_ref = &self.base;
        let balance_after = base_ref.settle_balance_read(
            || {
                base_ref
                    .erc20_balance_of(&token_address, &wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > balance_before,
            &format!("买入 token 余额差 {}", short_addr(&token_address)),
        )?;
        let (actual_neg, actual_mag) = if balance_after >= balance_before {
            (false, balance_after.checked_sub(&balance_before).unwrap_or(U256::ZERO))
        } else {
            (true, balance_before.checked_sub(&balance_after).unwrap_or(U256::ZERO))
        };
        let actual_str = if actual_neg {
            format!("-{}", format_units(&actual_mag, 18))
        } else {
            format_units(&actual_mag, 18)
        };
        self.base.log_info(&format!(
            "✅ 购买成功 | 区块 {} 实得 {}",
            receipt.block_number, actual_str
        ));
        let portal_addr = self.flap_config.portal_address.clone();
        self.base.start_pre_approve(
            &token_address,
            &portal_addr,
            &PreApproveOptions {
                max_gas_price: options.max_gas_price,
                gas_limit: None,
            },
        )?;
        let effective_gas_price = receipt
            .gas_price
            .filter(|v| !v.is_zero())
            .unwrap_or(gas_price);
        Ok(TraderResult {
            success: true,
            transaction_hash: Some(receipt.hash.clone()),
            tx_hash: Some(receipt.hash.clone()),
            block_number: Some(receipt.block_number),
            gas_used: Some(receipt.gas_used.to_dec_string()),
            gas_price: Some(format_units(&effective_gas_price, 9)),
            amount_in: Some(format_ether(&amount_in_wei)),
            actual_amount_out: Some(actual_str),
            expected_amount: Some(format_units(&quote_out, 18)),
            protocol: Some("Flap Portal".to_string()),
            method: Some("swapExactInput".to_string()),
            ..Default::default()
        })
    }

    pub fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> TraderResult {
        self.base
            .mark_latency(token_address, "traderBuyStartAt");
        if let Some(signer) = self.base.signer.clone() {
            signer.set_stage_hook(Some(self.stage_hook_for(token_address)));
        }
        match self.buy_inner(token_address, amount_in, options) {
            Ok(r) => r,
            Err(msg) => {
                self.base.log_error(&format!("❌ 购买失败: {}", msg));
                TraderResult::failure(msg, "Flap Portal")
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn buy_via_non_native_quote(
        &mut self,
        token_address: &str,
        amount_in_wei: &U256,
        options: &TradeOptions,
        gas_price: U256,
        balance_before: &U256,
        token_state: &abi::TokenV8State,
    ) -> Result<TraderResult, String> {
        if !self.prepared {
            return Err("PCS V2 Router 未初始化（prepare 未执行）".to_string());
        }
        let (quote_token, native_enabled) =
            self.get_token_quote_state(token_address, Some(token_state))?;
        if quote_token.eq_ignore_ascii_case(BNB_ADDRESS) || native_enabled {
            return Err(format!(
                "NativeToQuoteSwapNotSupported 与 Portal 状态矛盾: quote={} nativeToQuoteSwapEnabled={}",
                quote_token, native_enabled
            ));
        }
        self.base.log_info(&format!(
            "非 BNB 计价盘（{}）nativeToQuoteSwap 未启用 → 走 PCS V2 换算: BNB→quote→token",
            quote_token
        ));
        let min_out_ratio = options.min_out_ratio.unwrap_or(0.5);
        let keep = keep_bps(options)?;
        let quote_path = vec![self.flap_config.wbnb.clone(), quote_token.clone()];
        let wallet_addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };

        let _ = self.base.assert_decimals_18(&quote_token)?;
        let quote_balance_before = self
            .base
            .erc20_balance_of(&quote_token, &wallet_addr)
            .map_err(|e| e.message)?;
        let router_out = self
            .router_get_amounts_out(amount_in_wei, &quote_path)
            .map_err(|e| e.message)?;
        let quote_allowance = self
            .base
            .erc20_allowance(&quote_token, &wallet_addr, &self.flap_config.portal_address)
            .map_err(|e| e.message)?;
        let predicted_quote_out = router_out.last().copied();
        let predicted_quote_out = match predicted_quote_out {
            Some(v) if !v.is_zero() => v,
            other => {
                return Err(format!(
                    "PCS 路由无有效报价（{}）: {}",
                    quote_path.join("→"),
                    other.map(|v| v.to_dec_string()).unwrap_or_else(|| "undefined".to_string())
                ));
            }
        };
        let pcs_min_out = predicted_quote_out
            .mul_div_floor(&keep, &U256::from_u64(10_000))
            .ok_or_else(|| "pcsMinOut overflow".to_string())?;
        if pcs_min_out.is_zero() {
            return Err("PCS 买入换算 minOut 为 0，拒绝执行".to_string());
        }

        let predicted_token_out = self
            .quote_tokens(&quote_token, token_address, &predicted_quote_out)
            .map_err(|e| e.message)?;
        let res = assert_min_out(
            &options.expected_token_out,
            &AssertArg::Number(18.0),
            &QuoteOutRaw::U256(predicted_token_out),
            &AssertArg::Number(min_out_ratio),
            &format!("flap buyToken(quote={}) {}", quote_token, token_address),
        )?;
        self.base.log_info(&format!(
            "[预成交校验通过] ratio={} 报价到手={}（minOutRatio={}，quote 域）",
            res.ratio,
            res.quote_out_ui,
            richer_core::js::js_number_to_string(min_out_ratio)
        ));
        let expected_out_raw = expected_token_out_raw(&options.expected_token_out);

        let portal_addr = self.flap_config.portal_address.clone();
        self.approve_max_if_needed(
            &quote_token,
            &portal_addr,
            &quote_allowance,
            gas_price,
            "quote→Portal",
        )?;

        let deadline = now_plus_300_secs(&self.base)?;
        let pcs_buy_data = abi::encode_swap_exact_eth_for_tokens_supporting(
            &pcs_min_out,
            &quote_path,
            &wallet_addr,
            &deadline,
        )?;
        let pcs_gas_limit = self.base.resolve_gas_limit(
            &self.flap_config.pcs_router.clone(),
            &pcs_buy_data,
            amount_in_wei,
            U256::from_u64(300_000),
            U256::from_u64(800_000),
        );
        self.base.log_info(&format!(
            "执行 PCS 换算: BNB→quote value={} minOut={}",
            format_ether(amount_in_wei),
            format_units(&pcs_min_out, 18)
        ));
        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let router = self.flap_config.pcs_router.clone();
        let tx1 = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(router.clone()),
                        value: Some(*amount_in_wei),
                        data: Some(pcs_buy_data.clone()),
                        gas_limit: Some(pcs_gas_limit),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| e.message)?;
        self.base
            .log_info(&format!("换算交易已发送，哈希: {}", tx1.hash));
        let receipt1 = self.base.await_receipt(&tx1.hash, "买入换算")?;
        let quote_after = self.base.settle_balance_read(
            || {
                self.base
                    .erc20_balance_of(&quote_token, &wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > quote_balance_before,
            &format!("买入 quote 余额差 {}", short_addr(&quote_token)),
        )?;
        let quote_received = quote_after
            .checked_sub(&quote_balance_before)
            .unwrap_or(U256::ZERO);
        if quote_received.is_zero() {
            return Err(format!(
                "买入换算 quote 到账为 0（tx={}）",
                receipt1.hash
            ));
        }

        let quote_out_tokens = {
            let inner = (|| -> Result<U256, String> {
                let q = self
                    .quote_tokens(&quote_token, token_address, &quote_received)
                    .map_err(|e| e.message)?;
                if q.is_zero() {
                    return Err(format!(
                        "Portal quote→token 报价为 0（quote={}，quoteReceived={}）",
                        quote_token, quote_received
                    ));
                }
                Ok(q)
            })();
            match inner {
                Ok(v) => v,
                Err(e) => {
                    return Err(format!(
                        "买入换算第 2 段失败（PCS 已换得 {} {} 留存钱包）: {}",
                        format_units(&quote_received, 18),
                        quote_token,
                        e
                    ));
                }
            }
        };
        let min_out_anchor = match expected_out_raw {
            Some(e) if e < quote_out_tokens => {
                self.base.log_warn(&format!(
                    "minOut 锚取较低者（quote 域）: quote={} expected={}",
                    format_units(&quote_out_tokens, 18),
                    format_units(&e, 18)
                ));
                e
            }
            _ => quote_out_tokens,
        };
        let min_output_amount = min_out_anchor
            .mul_div_floor(&keep, &U256::from_u64(10_000))
            .ok_or_else(|| "minOutputAmount overflow".to_string())?;
        let portal_swap_data = abi::encode_swap_exact_input(
            &quote_token,
            token_address,
            &quote_received,
            &min_output_amount,
            &[],
        )?;
        let portal_gas_limit = self.base.resolve_gas_limit(
            &portal_addr,
            &portal_swap_data,
            &U256::ZERO,
            options.gas_limit.unwrap_or(U256::from_u64(self.flap_config.gas_limit)),
            U256::from_u64(self.flap_config.gas_limit_hard_cap),
        );
        self.base.log_info(&format!(
            "执行 swapExactInput: quote→token input={} minOut={}",
            format_units(&quote_received, 18),
            format_units(&min_output_amount, 18)
        ));
        let receipt2 = {
            let inner = (|| -> Result<crate::r#abstract::live::adapters::TxReceipt, String> {
                let tx2 = self
                    .base
                    .nonce_guard(
                        || {
                            signer.send_transaction(&SendTxRequest {
                                to: Some(portal_addr.clone()),
                                value: None,
                                data: Some(portal_swap_data.clone()),
                                gas_limit: Some(portal_gas_limit),
                                gas_price: Some(gas_price),
                            })
                        },
                        "交易",
                    )
                    .map_err(|e| e.message)?;
                self.base
                    .log_info(&format!("交易已发送，哈希: {}", tx2.hash));
                self.base.await_receipt(&tx2.hash, "买入")
            })();
            match inner {
                Ok(r) => r,
                Err(e) => {
                    return Err(format!(
                        "买入换算第 2 段失败（PCS 已换得 {} {} 留存钱包）: {}",
                        format_units(&quote_received, 18),
                        quote_token,
                        e
                    ));
                }
            }
        };

        let balance_after = self.base.settle_balance_read(
            || {
                self.base
                    .erc20_balance_of(token_address, &wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > *balance_before,
            &format!("买入 token 余额差 {}", short_addr(token_address)),
        )?;
        let (actual_neg, actual_mag) = if balance_after >= *balance_before {
            (false, balance_after.checked_sub(balance_before).unwrap_or(U256::ZERO))
        } else {
            (true, balance_before.checked_sub(&balance_after).unwrap_or(U256::ZERO))
        };
        let actual_str = if actual_neg {
            format!("-{}", format_units(&actual_mag, 18))
        } else {
            format_units(&actual_mag, 18)
        };
        self.base.log_info(&format!(
            "✅ 购买成功（quote 换算）| 区块 {} 实得 {}",
            receipt2.block_number, actual_str
        ));
        self.base.start_pre_approve(
            token_address,
            &portal_addr,
            &PreApproveOptions {
                max_gas_price: options.max_gas_price,
                gas_limit: None,
            },
        )?;
        let total_gas_used = receipt1
            .gas_used
            .checked_add(&receipt2.gas_used)
            .unwrap_or(receipt2.gas_used);
        let effective_gas_price = receipt2
            .gas_price
            .filter(|v| !v.is_zero())
            .unwrap_or(gas_price);
        let mut tx_hashes = BTreeMap::new();
        tx_hashes.insert("pcsSwap".to_string(), receipt1.hash.clone());
        tx_hashes.insert("portalSwap".to_string(), receipt2.hash.clone());
        Ok(TraderResult {
            success: true,
            transaction_hash: Some(receipt2.hash.clone()),
            tx_hash: Some(receipt2.hash.clone()),
            block_number: Some(receipt2.block_number),
            gas_used: Some(total_gas_used.to_dec_string()),
            gas_price: Some(format_units(&effective_gas_price, 9)),
            amount_in: Some(format_ether(amount_in_wei)),
            actual_amount_out: Some(actual_str),
            expected_amount: Some(format_units(&quote_out_tokens, 18)),
            protocol: Some("Flap Portal".to_string()),
            method: Some("swapExactInput(PCS quote conversion)".to_string()),
            quote_token: Some(quote_token),
            tx_hashes: Some(tx_hashes),
            ..Default::default()
        })
    }

    // ───────────────────────────── sell ─────────────────────────────

    fn sell_inner(
        &mut self,
        token_address_raw: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        let token_address = get_address(token_address_raw)?;
        let mut amount_out_wei = amount_out.to_wei_strict_bigint()?;
        self.base.log_info(&format!(
            "准备通过 Flap Portal 卖出: {} 数量 {}",
            token_address,
            format_units(&amount_out_wei, 18)
        ));
        let wallet_addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };

        let _ = self.base.assert_decimals_18(&token_address)?;
        let token_balance = self
            .base
            .erc20_balance_of(&token_address, &wallet_addr)
            .map_err(|e| e.message)?;
        let gas_price = self.base.resolve_gas_price(options.max_gas_price)?;
        self.base
            .mark_latency(&token_address, "preludeDoneAt");

        if amount_out_wei > token_balance {
            self.base.log_warn(&format!(
                "⚠️ 卖出数量超过余额，钳制为余额 | 请求 {} 余额 {}",
                format_units(&amount_out_wei, 18),
                format_units(&token_balance, 18)
            ));
            amount_out_wei = token_balance;
        }
        if amount_out_wei.is_zero() {
            return Err("卖出数量钳制后为 0（链上无余额）".to_string());
        }

        let _ = self
            .base
            .join_pre_approve_if_in_flight(&token_address, &self.flap_config.portal_address);
        let current_allowance = self
            .base
            .erc20_allowance(&token_address, &wallet_addr, &self.flap_config.portal_address)
            .map_err(|e| e.message)?;
        self.base
            .mark_latency(&token_address, "allowanceDoneAt");
        if current_allowance < amount_out_wei {
            self.base
                .log_info("授权 Portal 使用代币（MaxUint256 一次授权）...");
            let approve_data =
                abi::encode_approve(&self.flap_config.portal_address, &U256::max_value())?;
            let approve_gas_limit = self.base.resolve_gas_limit(
                &token_address,
                &approve_data,
                &U256::ZERO,
                U256::from_u64(100_000),
                U256::from_u64(500_000),
            );
            let approve_tx = self
                .base
                .send_approve(
                    &token_address,
                    &self.flap_config.portal_address,
                    approve_gas_limit,
                    gas_price,
                )
                .map_err(|e| e.message)?;
            self.base
                .await_approve_receipt(&approve_tx.hash, "approve")?;
            self.base.log_info("✅ 授权完成");
        }

        let has_expected_anchor = !matches!(
            options.expected_native_out,
            AssertArg::Missing | AssertArg::Null
        );
        let quote_res = self.quote(&token_address, &amount_out_wei, "sell");
        let bnb_before = self
            .base
            .deps
            .provider
            .get_balance(&wallet_addr)
            .map_err(|e| e.message)?;
        let quote_out: Option<U256> = match quote_res {
            Ok(v) => Some(v),
            Err(e) => {
                if e.is_native_to_quote_swap_not_supported() {
                    return self.sell_via_non_native_quote(
                        &token_address,
                        &amount_out_wei,
                        options,
                        gas_price,
                    );
                }
                if has_expected_anchor {
                    self.base.log_error(&format!(
                        "❌ quoteExactInput 失败且引擎提供了预期锚，fail-closed 拒绝卖出: {}",
                        e.message
                    ));
                    return Err(format!(
                        "quoteExactInput 失败（fail-closed 拒绝裸奔卖出）: {}",
                        e.message
                    ));
                }
                self.base.log_warn(&format!(
                    "预估失败（无预期锚，独立工具路径继续）: {}",
                    e.message
                ));
                None
            }
        };

        if has_expected_anchor {
            if let Some(q) = quote_out.filter(|v| !v.is_zero()) {
                let min_out_ratio = options.min_out_ratio.unwrap_or(0.5);
                let res = assert_min_out(
                    &options.expected_native_out,
                    &AssertArg::Number(18.0),
                    &QuoteOutRaw::U256(q),
                    &AssertArg::Number(min_out_ratio),
                    &format!("flap sellToken {}", token_address),
                )?;
                self.base.log_info(&format!(
                    "[预成交校验通过] ratio={} 报价净得={} BNB（minOutRatio={}）",
                    res.ratio,
                    res.quote_out_ui,
                    richer_core::js::js_number_to_string(min_out_ratio)
                ));
            }
        }

        let min_output_amount = match quote_out.filter(|v| !v.is_zero()) {
            Some(q) => match options.slippage_tolerance {
                Some(slip) if slip != 0.0 && !slip.is_nan() => {
                    let rounded = richer_core::jsnum::round(slip * 100.0);
                    let factor = 10000.0 - rounded;
                    if !factor.is_finite() || factor < 0.0 {
                        return Err(format!(
                            "slippageTolerance 非法: {}（须 ∈ (0,100)）",
                            richer_core::js::js_number_to_string(slip)
                        ));
                    }
                    q.mul_div_floor(&U256::from_u64(factor as u64), &U256::from_u64(10_000))
                        .ok_or_else(|| "minOutputAmount overflow".to_string())?
                }
                _ => q
                    .mul_div_floor(&U256::from_u64(9900), &U256::from_u64(10_000))
                    .ok_or_else(|| "minOutputAmount overflow".to_string())?,
            },
            None => U256::ONE,
        };

        let sell_swap_data = abi::encode_swap_exact_input(
            &token_address,
            BNB_ADDRESS,
            &amount_out_wei,
            &min_output_amount,
            &[],
        )?;
        let portal_addr = self.flap_config.portal_address.clone();
        let gas_limit = self.base.resolve_gas_limit(
            &portal_addr,
            &sell_swap_data,
            &U256::ZERO,
            options.gas_limit.unwrap_or(U256::from_u64(self.flap_config.gas_limit)),
            U256::from_u64(self.flap_config.gas_limit_hard_cap),
        );
        self.base
            .mark_latency(&token_address, "estimateDoneAt");
        self.base
            .mark_latency(&token_address, "signStartAt");
        self.base.log_info(&format!(
            "执行 swapExactInput: token→BNB amount={} minOut={}",
            format_units(&amount_out_wei, 18),
            format_ether(&min_output_amount)
        ));
        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let tx = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(portal_addr.clone()),
                        value: None,
                        data: Some(sell_swap_data.clone()),
                        gas_limit: Some(gas_limit),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| e.message)?;
        self.base
            .mark_latency(&token_address, "broadcastAt");
        self.base
            .log_info(&format!("交易已发送，哈希: {}", tx.hash));
        let receipt = self.base.await_receipt(&tx.hash, "卖出")?;
        self.base
            .mark_latency(&token_address, "receiptAt");

        let effective_gas_price = receipt
            .gas_price
            .filter(|v| !v.is_zero())
            .unwrap_or(gas_price);
        let gas_cost = receipt
            .gas_used
            .checked_mul(&effective_gas_price)
            .unwrap_or(U256::ZERO);
        let base_ref = &self.base;
        let bnb_after = base_ref.settle_balance_read(
            || {
                base_ref
                    .deps
                    .provider
                    .get_balance(&wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > bnb_before,
            &format!("卖出 BNB 余额差 {}", short_addr(&token_address)),
        )?;
        let diff = if bnb_after >= bnb_before {
            bnb_after.checked_sub(&bnb_before).unwrap_or(U256::ZERO)
        } else {
            U256::ZERO
        };
        let actual_bnb_received = diff.checked_add(&gas_cost).unwrap_or(diff);
        self.base.log_info(&format!(
            "✅ 卖出成功 | 区块 {} 实收 {} BNB",
            receipt.block_number,
            format_ether(&actual_bnb_received)
        ));
        Ok(TraderResult {
            success: true,
            transaction_hash: Some(receipt.hash.clone()),
            tx_hash: Some(receipt.hash.clone()),
            block_number: Some(receipt.block_number),
            gas_used: Some(receipt.gas_used.to_dec_string()),
            gas_price: Some(format_units(&effective_gas_price, 9)),
            amount_out: Some(format_units(&amount_out_wei, 18)),
            actual_received: Some(format_ether(&actual_bnb_received)),
            protocol: Some("Flap Portal".to_string()),
            method: Some("swapExactInput".to_string()),
            ..Default::default()
        })
    }

    pub fn sell_token(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> TraderResult {
        self.base
            .mark_latency(token_address, "traderSellStartAt");
        if let Some(signer) = self.base.signer.clone() {
            signer.set_stage_hook(Some(self.stage_hook_for(token_address)));
        }
        match self.sell_inner(token_address, amount_out, options) {
            Ok(r) => r,
            Err(msg) => {
                self.base.log_error(&format!("❌ 卖出失败: {}", msg));
                TraderResult::failure(msg, "Flap Portal")
            }
        }
    }

    fn sell_via_non_native_quote(
        &mut self,
        token_address: &str,
        amount_out_wei: &U256,
        options: &TradeOptions,
        gas_price: U256,
    ) -> Result<TraderResult, String> {
        if !self.prepared {
            return Err("PCS V2 Router 未初始化（prepare 未执行）".to_string());
        }
        let (quote_token, native_enabled) = self.get_token_quote_state(token_address, None)?;
        if quote_token.eq_ignore_ascii_case(BNB_ADDRESS) || native_enabled {
            return Err(format!(
                "NativeToQuoteSwapNotSupported 与 Portal 状态矛盾: quote={} nativeToQuoteSwapEnabled={}",
                quote_token, native_enabled
            ));
        }
        self.base.log_info(&format!(
            "非 BNB 计价盘（{}）nativeToQuoteSwap 未启用 → 走 quote 域卖出 + PCS 换算: token→quote→BNB",
            quote_token
        ));
        let keep = keep_bps(options)?;
        let has_expected_anchor = !matches!(
            options.expected_native_out,
            AssertArg::Missing | AssertArg::Null
        );
        let quote_out_quote = self
            .quote_tokens(token_address, &quote_token, amount_out_wei)
            .map_err(|e| e.message)?;
        if quote_out_quote.is_zero() {
            return Err(format!(
                "Portal token→quote 报价为 0（quote={}）",
                quote_token
            ));
        }
        let wallet_addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };
        let quote_path = vec![quote_token.clone(), self.flap_config.wbnb.clone()];
        let _ = self.base.assert_decimals_18(&quote_token)?;
        let quote_balance_before = self
            .base
            .erc20_balance_of(&quote_token, &wallet_addr)
            .map_err(|e| e.message)?;
        let quote_router_allowance = self
            .base
            .erc20_allowance(&quote_token, &wallet_addr, &self.flap_config.pcs_router)
            .map_err(|e| e.message)?;
        let router_out = self
            .router_get_amounts_out(&quote_out_quote, &quote_path)
            .map_err(|e| e.message)?;
        let bnb_out_est = match router_out.last().copied() {
            Some(v) if !v.is_zero() => v,
            other => {
                return Err(format!(
                    "PCS 路由无有效报价（{}）: {}",
                    quote_path.join("→"),
                    other.map(|v| v.to_dec_string()).unwrap_or_else(|| "undefined".to_string())
                ));
            }
        };
        if has_expected_anchor {
            let min_out_ratio = options.min_out_ratio.unwrap_or(0.5);
            let res = assert_min_out(
                &options.expected_native_out,
                &AssertArg::Number(18.0),
                &QuoteOutRaw::U256(bnb_out_est),
                &AssertArg::Number(min_out_ratio),
                &format!("flap sellToken(quote={}) {}", quote_token, token_address),
            )?;
            self.base.log_info(&format!(
                "[预成交校验通过] ratio={} 报价净得={} BNB（quote 域换算，minOutRatio={}）",
                res.ratio,
                res.quote_out_ui,
                richer_core::js::js_number_to_string(min_out_ratio)
            ));
        }

        let router_addr = self.flap_config.pcs_router.clone();
        self.approve_max_if_needed(
            &quote_token,
            &router_addr,
            &quote_router_allowance,
            gas_price,
            "quote→PCS",
        )?;
        let bnb_before = self
            .base
            .deps
            .provider
            .get_balance(&wallet_addr)
            .map_err(|e| e.message)?;

        let min_output_quote = quote_out_quote
            .mul_div_floor(&keep, &U256::from_u64(10_000))
            .ok_or_else(|| "minOutputQuote overflow".to_string())?;
        if min_output_quote.is_zero() {
            return Err("Portal token→quote minOut 为 0，拒绝执行".to_string());
        }
        let sell_swap_data = abi::encode_swap_exact_input(
            token_address,
            &quote_token,
            amount_out_wei,
            &min_output_quote,
            &[],
        )?;
        let portal_addr = self.flap_config.portal_address.clone();
        let portal_gas_limit = self.base.resolve_gas_limit(
            &portal_addr,
            &sell_swap_data,
            &U256::ZERO,
            options.gas_limit.unwrap_or(U256::from_u64(self.flap_config.gas_limit)),
            U256::from_u64(self.flap_config.gas_limit_hard_cap),
        );
        self.base.log_info(&format!(
            "执行 swapExactInput: token→quote amount={} minOut={}",
            format_units(amount_out_wei, 18),
            format_units(&min_output_quote, 18)
        ));
        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let tx1 = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(portal_addr.clone()),
                        value: None,
                        data: Some(sell_swap_data.clone()),
                        gas_limit: Some(portal_gas_limit),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| e.message)?;
        self.base
            .log_info(&format!("交易已发送，哈希: {}", tx1.hash));
        let receipt1 = self.base.await_receipt(&tx1.hash, "卖出")?;
        let quote_after = self.base.settle_balance_read(
            || {
                self.base
                    .erc20_balance_of(&quote_token, &wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > quote_balance_before,
            &format!("卖出 quote 余额差 {}", short_addr(&quote_token)),
        )?;
        let quote_received = quote_after
            .checked_sub(&quote_balance_before)
            .unwrap_or(U256::ZERO);
        if quote_received.is_zero() {
            return Err(format!(
                "卖出换算 quote 到账为 0（tx={}）",
                receipt1.hash
            ));
        }

        let receipt2 = {
            let inner = (|| -> Result<crate::r#abstract::live::adapters::TxReceipt, String> {
                let router_out_sell = self
                    .router_get_amounts_out(&quote_received, &quote_path)
                    .map_err(|e| e.message)?;
                let bnb_min_out = match router_out_sell.last().copied() {
                    Some(v) if !v.is_zero() => v,
                    other => {
                        return Err(format!(
                            "PCS 路由无有效报价（{}，quoteReceived={}）: {}",
                            quote_path.join("→"),
                            quote_received,
                            other.map(|v| v.to_dec_string()).unwrap_or_else(|| "undefined".to_string())
                        ));
                    }
                };
                let min_out_bnb = bnb_min_out
                    .mul_div_floor(&keep, &U256::from_u64(10_000))
                    .ok_or_else(|| "minOutBnb overflow".to_string())?;
                if min_out_bnb.is_zero() {
                    return Err("PCS 卖出换算 minOut 为 0，拒绝执行".to_string());
                }
                let deadline = now_plus_300_secs(&self.base)?;
                let pcs_sell_data = abi::encode_swap_exact_tokens_for_eth_supporting(
                    &quote_received,
                    &min_out_bnb,
                    &quote_path,
                    &wallet_addr,
                    &deadline,
                )?;
                let pcs_gas_limit = self.base.resolve_gas_limit(
                    &router_addr,
                    &pcs_sell_data,
                    &U256::ZERO,
                    U256::from_u64(300_000),
                    U256::from_u64(800_000),
                );
                self.base.log_info(&format!(
                    "执行 PCS 换算: quote→BNB amount={} minOut={}",
                    format_units(&quote_received, 18),
                    format_units(&min_out_bnb, 18)
                ));
                let tx2 = self
                    .base
                    .nonce_guard(
                        || {
                            signer.send_transaction(&SendTxRequest {
                                to: Some(router_addr.clone()),
                                value: None,
                                data: Some(pcs_sell_data.clone()),
                                gas_limit: Some(pcs_gas_limit),
                                gas_price: Some(gas_price),
                            })
                        },
                        "交易",
                    )
                    .map_err(|e| e.message)?;
                self.base
                    .log_info(&format!("换算交易已发送，哈希: {}", tx2.hash));
                self.base.await_receipt(&tx2.hash, "卖出换算")
            })();
            match inner {
                Ok(r) => r,
                Err(e) => {
                    return Err(format!(
                        "卖出换算第 2 段失败（Portal 已卖出，钱包留存 {} {} 未换回 BNB）: {}",
                        format_units(&quote_received, 18),
                        quote_token,
                        e
                    ));
                }
            }
        };

        let eff1 = receipt1.gas_price.filter(|v| !v.is_zero()).unwrap_or(gas_price);
        let eff2 = receipt2.gas_price.filter(|v| !v.is_zero()).unwrap_or(gas_price);
        let gas_cost1 = receipt1.gas_used.checked_mul(&eff1).unwrap_or(U256::ZERO);
        let gas_cost2 = receipt2.gas_used.checked_mul(&eff2).unwrap_or(U256::ZERO);
        let total_gas_wei = gas_cost1.checked_add(&gas_cost2).unwrap_or(gas_cost2);
        let bnb_after = self.base.settle_balance_read(
            || {
                self.base
                    .deps
                    .provider
                    .get_balance(&wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > bnb_before,
            &format!("卖出 BNB 余额差 {}", short_addr(token_address)),
        )?;
        let diff = if bnb_after >= bnb_before {
            bnb_after.checked_sub(&bnb_before).unwrap_or(U256::ZERO)
        } else {
            U256::ZERO
        };
        let actual_bnb_received = diff.checked_add(&total_gas_wei).unwrap_or(diff);
        self.base.log_info(&format!(
            "✅ 卖出成功（quote 换算）| 区块 {} 实收 {} BNB",
            receipt2.block_number,
            format_ether(&actual_bnb_received)
        ));
        let total_gas_used = receipt1
            .gas_used
            .checked_add(&receipt2.gas_used)
            .unwrap_or(receipt2.gas_used);
        let mut tx_hashes = BTreeMap::new();
        tx_hashes.insert("portalSell".to_string(), receipt1.hash.clone());
        tx_hashes.insert("pcsSwap".to_string(), receipt2.hash.clone());
        Ok(TraderResult {
            success: true,
            transaction_hash: Some(receipt2.hash.clone()),
            tx_hash: Some(receipt2.hash.clone()),
            block_number: Some(receipt2.block_number),
            gas_used: Some(total_gas_used.to_dec_string()),
            gas_price: Some(format_units(&eff2, 9)),
            amount_out: Some(format_units(amount_out_wei, 18)),
            actual_received: Some(format_ether(&actual_bnb_received)),
            protocol: Some("Flap Portal".to_string()),
            method: Some("swapExactInput(PCS quote conversion)".to_string()),
            quote_token: Some(quote_token),
            tx_hashes: Some(tx_hashes),
            ..Default::default()
        })
    }

    pub fn check_liquidity(
        &self,
        token_address: &str,
        amount_in: &AmountInput,
        _for_estimate: bool,
    ) -> Value {
        let amount_in_wei = match amount_in {
            AmountInput::Wei(v) => Ok(*v),
            AmountInput::Str(s) => parse_ether(s),
            AmountInput::Num(n) => parse_ether(&richer_core::js::js_number_to_string(*n)),
        };
        let amount_in_wei = match amount_in_wei {
            Ok(v) => v,
            Err(e) => {
                return json!({
                    "hasLiquidity": false,
                    "message": format!("Flap Portal 报价失败（毕业盘或不可交易）: {}", e)
                })
            }
        };
        match self.quote(token_address, &amount_in_wei, "buy") {
            Ok(q) => json!({
                "hasLiquidity": !q.is_zero(),
                "message": "Flap Portal 内盘报价可用",
                "estimatedAmountOut": format_units(&q, 18)
            }),
            Err(e) => json!({
                "hasLiquidity": false,
                "message": format!("Flap Portal 报价失败（毕业盘或不可交易）: {}", e.message)
            }),
        }
    }

    pub fn try_get_token_price(&self, token_address: &str) -> Result<String, String> {
        let one = parse_ether("1")?;
        let quote_out = self
            .quote(token_address, &one, "buy")
            .map_err(|e| e.message)?;
        if quote_out.is_zero() {
            return Ok("0".to_string());
        }
        let price_wei = one
            .div_rem(&quote_out)
            .map(|(q, _)| q)
            .ok_or_else(|| "division error".to_string())?;
        Ok(format_ether(&price_wei))
    }

    pub fn get_token_price(&self, token_address: &str) -> String {
        self.try_get_token_price(token_address)
            .unwrap_or_else(|_| "0".to_string())
    }

    pub fn get_info(&self) -> Value {
        let name = self
            .base
            .config
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Flap Portal");
        let description = self
            .base
            .config
            .get("description")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Flap.sh Portal 内盘直连交易器（swapExactInput）");
        json!({
            "name": name,
            "type": "flap-portal",
            "platform": "flap",
            "chain": "bsc",
            "portalAddress": self.flap_config.portal_address,
            "description": description
        })
    }
}

impl ITrader for FlapPortalTrader {
    fn base(&self) -> &BaseTrader {
        &self.base
    }
    fn base_mut(&mut self) -> &mut BaseTrader {
        &mut self.base
    }
    fn kind(&self) -> &'static str {
        "flap"
    }
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        FlapPortalTrader::set_wallet(self, private_key)
    }
    fn check_liquidity(&mut self, token_address: &str, amount_in: &AmountInput, flag: bool) -> Value {
        FlapPortalTrader::check_liquidity(self, token_address, amount_in, flag)
    }
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        Ok(FlapPortalTrader::buy_token(self, token_address, amount_in, options))
    }
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        Ok(FlapPortalTrader::sell_token(self, token_address, amount_out, options))
    }
    fn get_token_price(&mut self, token_address: &str) -> String {
        FlapPortalTrader::get_token_price(self, token_address)
    }
    fn get_info(&self) -> Value {
        FlapPortalTrader::get_info(self)
    }
    fn share_signer_from(&mut self, other: &dyn ITrader) -> Result<(), String> {
        let other_base = other.base();
        FlapPortalTrader::share_signer_from(self, other_base)
    }
}

fn js_value_display(v: &Value) -> String {
    crate::entities::js_to_string(v)
}

fn expected_token_out_raw(arg: &AssertArg) -> Option<U256> {
    let dec = match arg {
        AssertArg::Missing | AssertArg::Null => return None,
        AssertArg::Number(n) => {
            if !n.is_finite() || *n <= 0.0 {
                return None;
            }
            Decimal::from_f64_with(DECIMAL20, *n)
        }
        AssertArg::Str(s) => {
            let d = Decimal::from_str_with(DECIMAL20, s).ok()?;
            let zero = Decimal::zero(DECIMAL20);
            if !d.is_finite() || !d.gt(&zero) {
                return None;
            }
            d
        }
        AssertArg::BigInt(s) => {
            let u = U256::from_dec_str(s).ok()?;
            Decimal::from_str_with(DECIMAL20, &u.to_dec_string()).ok()?
        }
    };
    let scale = Decimal::from_str_with(DECIMAL20, "1000000000000000000").ok()?;
    let scaled = dec.times(&scale);
    let fixed = scaled.to_fixed(0);
    U256::from_dec_str(&fixed).ok()
}

fn now_plus_300_secs(base: &BaseTrader) -> Result<U256, String> {
    let secs = richer_core::jsnum::floor(base.deps.clock.now_ms() / 1000.0) + 300.0;
    if !secs.is_finite() || secs < 0.0 {
        return Err("invalid deadline".to_string());
    }
    Ok(U256::from_u64(secs as u64))
}
