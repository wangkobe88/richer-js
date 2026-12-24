//! `FourMemeDirectTrader` (traders-live §4.4).
//!
//! DIV-M5-LIVE-001 safety contract: on first-send failure of `buyTokenAMAP`
//! or the 4-param `sellToken`, NEVER fall back to `buyToken` / 7-param
//! `sellToken` and NEVER send a second transaction.

use std::sync::Arc;

use serde_json::{json, Value};

use crate::r#abstract::live::adapters::{RpcError, ThreeArgLogger};
use crate::traders::abi;
use crate::traders::base::{BaseTrader, PreApproveOptions, TraderDeps};
use crate::traders::config::deep_merge;
use crate::traders::fast_nonce::{SendTxRequest, StageHook};
use crate::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use crate::traders::uint::{format_ether, format_units, U256};
use crate::traders::util::{get_address, hex_encode_0x, short_addr};
use crate::traders::{AmountInput, ITrader, TradeOptions, TraderResult};

pub const V1_PLATFORM_ADDRESS: &str = "0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC";
pub const V2_PLATFORM_ADDRESS: &str = "0x5c952063c7fc8610FFDB798152D69F0B9550762b";
pub const HELPER_ADDRESS: &str = "0xF251F83e40a78868FcfA3FA4599Dad6494E46034";
pub const WBNB_ADDRESS: &str = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
pub const GAS_LIMIT: u64 = 600_000;
pub const GAS_LIMIT_HARD_CAP: u64 = 900_000;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct QuotePriceResult {
    pub success: bool,
    pub amount_out: U256,
    pub price: f64,
    pub estimated_cost: U256,
    pub estimated_fee: U256,
    pub amount_msg_value: U256,
    pub quote: String,
    pub error: Option<String>,
}

pub struct FourMemeDirectTrader {
    pub base: BaseTrader,
    pub current_platform_address: Option<String>,
    pub current_version: Option<u8>,
}

impl FourMemeDirectTrader {
    pub fn new(config: &Value, deps: TraderDeps) -> Self {
        let extra = json!({
            "name": "FourMeme TokenManager2",
            "type": "fourmeme-tm2",
            "description": "FourMeme TokenManager2 V2 - 支持通过 BNB 购买和卖出代币",
            "riskLevel": 3
        });
        let cfg = deep_merge(&extra, config);
        Self {
            base: BaseTrader::new(&cfg, deps, "FourMemeDirectTrader", None),
            current_platform_address: None,
            current_version: None,
        }
    }

    /// Factory entry point matching `TraderCtor`.
    pub fn from_factory(
        config: &Value,
        deps: TraderDeps,
    ) -> Result<Box<dyn ITrader>, String> {
        Ok(Box::new(Self::new(config, deps)))
    }

    pub fn set_logger(&mut self, logger: Arc<dyn ThreeArgLogger>, experiment_id: Option<String>) {
        self.base.set_logger(logger, experiment_id);
    }

    pub fn validate(&self) -> Value {
        let rpc = self.base.config.get("network").and_then(|n| n.get("rpcUrl"));
        if !rpc.map(|v| crate::entities::js_truthy(v)).unwrap_or(false) {
            return json!({"valid": false, "error": "网络 RPC URL 未配置"});
        }
        match self.base.deps.provider.get_chain_id() {
            Ok(cid) => {
                let n = cid.to_f64_lossy();
                if n != 56.0 {
                    return json!({
                        "valid": false,
                        "error": format!("网络不匹配，期望 BSC (56)，实际 ({})", cid.to_dec_string())
                    });
                }
                json!({"valid": true, "network": "bnb"})
            }
            Err(e) => json!({"valid": false, "error": e.message}),
        }
    }

    pub fn prepare(&self) -> Value {
        let provider = &self.base.deps.provider;
        let helper_code = match provider.get_code(HELPER_ADDRESS) {
            Ok(c) => c,
            Err(e) => {
                return json!({"success": false, "error": e.message});
            }
        };
        if helper_code == "0x" {
            return json!({
                "success": false,
                "error": format!("FourMeme TokenManagerHelper3 合约不存在于地址: {}", HELPER_ADDRESS)
            });
        }
        let v1_code = provider.get_code(V1_PLATFORM_ADDRESS);
        let v2_code = provider.get_code(V2_PLATFORM_ADDRESS);
        match v1_code {
            Ok(c) if c == "0x" => self.base.log_warn(&format!(
                "⚠️ FourMeme TokenManager1 合约不存在: {}",
                V1_PLATFORM_ADDRESS
            )),
            Err(e) => {
                return json!({"success": false, "error": e.message});
            }
            _ => {}
        }
        match v2_code {
            Ok(c) if c == "0x" => self.base.log_warn(&format!(
                "⚠️ FourMeme TokenManager2 合约不存在: {}",
                V2_PLATFORM_ADDRESS
            )),
            Err(e) => {
                return json!({"success": false, "error": e.message});
            }
            _ => {}
        }
        self.base.log_info("✅ FourMeme 合约连接成功");
        self.base
            .log_info(&format!("   TokenManagerHelper3: {}", HELPER_ADDRESS));
        self.base
            .log_info(&format!("   TokenManager1: {}", V1_PLATFORM_ADDRESS));
        self.base
            .log_info(&format!("   TokenManager2: {}", V2_PLATFORM_ADDRESS));
        json!({"success": true, "message": "FourMeme Direct Trader 准备完成"})
    }

    pub fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        match self.base.set_wallet(private_key) {
            Ok(()) => {}
            Err(e) => return Err(format!("Failed to set wallet: {}", e)),
        }
        let prepared = self.prepare();
        if prepared.get("success").and_then(|v| v.as_bool()) != Some(true) {
            let err = prepared
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            return Err(format!(
                "Failed to set wallet: Failed to prepare trader: {}",
                err
            ));
        }
        self.base
            .log_info("✅ FourMemeDirectTrader 钱包和合约初始化完成");
        Ok(())
    }

    fn try_buy_call(
        &self,
        token_address: &str,
        amount_in_wei: &U256,
    ) -> Result<abi::TryBuyQuote, RpcError> {
        let data = abi::encode_call(
            "tryBuy(address,uint256,uint256)",
            &[
                abi::Arg::Address(token_address.to_string()),
                abi::Arg::Uint(U256::ZERO),
                abi::Arg::Uint(*amount_in_wei),
            ],
        )
        .map_err(RpcError::new)?;
        let out = self.base.deps.provider.call(HELPER_ADDRESS, &data, None)?;
        abi::TryBuyQuote::decode(&out).map_err(RpcError::new)
    }

    fn try_sell_call(
        &self,
        token_address: &str,
        amount_out_wei: &U256,
    ) -> Result<abi::TrySellQuote, RpcError> {
        let data = abi::encode_call(
            "trySell(address,uint256)",
            &[
                abi::Arg::Address(token_address.to_string()),
                abi::Arg::Uint(*amount_out_wei),
            ],
        )
        .map_err(RpcError::new)?;
        let out = self.base.deps.provider.call(HELPER_ADDRESS, &data, None)?;
        abi::TrySellQuote::decode(&out).map_err(RpcError::new)
    }

    /// `quotePrice(tokenAddress, amountIn)`.
    pub fn quote_price(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
    ) -> Result<QuotePriceResult, String> {
        let amount_in_wei = amount_in.to_wei_fourmeme_buy()?;
        match self.try_buy_call(token_address, &amount_in_wei) {
            Ok(q) => {
                self.base
                    .log_info(&format!("检测到 TokenManager: {}", q.token_manager));
                if q.token_manager != V1_PLATFORM_ADDRESS
                    && q.token_manager != V2_PLATFORM_ADDRESS
                {
                    return Ok(QuotePriceResult {
                        success: false,
                        error: Some(format!("价格查询失败: 不支持的 TokenManager: {}", q.token_manager)),
                        ..Default::default()
                    });
                }
                self.current_platform_address = Some(q.token_manager.clone());
                self.base.log_info("价格报价成功:");
                self.base.log_info(&format!(
                    "   输入 BNB: {} BNB",
                    format_ether(&amount_in_wei)
                ));
                self.base.log_info(&format!(
                    "   预估代币: {} tokens",
                    format_units(&q.estimated_amount, 18)
                ));
                self.base.log_info(&format!(
                    "   预估成本: {} BNB",
                    format_ether(&q.estimated_cost)
                ));
                self.base.log_info(&format!(
                    "   预估费用: {} BNB",
                    format_ether(&q.estimated_fee)
                ));
                self.base.log_info(&format!(
                    "   实际需发送: {} BNB",
                    format_ether(&q.amount_msg_value)
                ));
                let price = q.estimated_cost.to_f64_lossy() / q.estimated_amount.to_f64_lossy();
                Ok(QuotePriceResult {
                    success: true,
                    amount_out: q.estimated_amount,
                    price,
                    estimated_cost: q.estimated_cost,
                    estimated_fee: q.estimated_fee,
                    amount_msg_value: q.amount_msg_value,
                    quote: q.quote,
                    error: None,
                })
            }
            Err(e) => Ok(QuotePriceResult {
                success: false,
                error: Some(format!("价格查询失败: {}", e.message)),
                ..Default::default()
            }),
        }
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

    fn buy_inner(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        let amount_in_wei = amount_in.to_wei_fourmeme_buy()?;
        self.base.log_info(&format!(
            "准备通过 FourMeme TokenManager2 购买代币: {}",
            token_address
        ));
        self.base.log_info(&format!(
            "购买金额: {} BNB",
            format_ether(&amount_in_wei)
        ));

        let token_contract_addr = self
            .base
            .deps
            .address_codec
            .get_address(token_address)?;
        let wallet_addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };

        // Sequential sync equivalent of Promise.all([decimals, quote, gasPrice, balanceOf])
        let _ = self.base.assert_decimals_18(token_address)?;
        let price_quote = self.quote_price(token_address, amount_in)?;
        let gas_price = self.base.resolve_gas_price(options.max_gas_price)?;
        let token_balance_before = self
            .base
            .erc20_balance_of(&token_contract_addr, &wallet_addr)
            .map_err(|e| e.message)?;
        let prelude_done = self.base.deps.clock.now_ms();
        for name in [
            "preludeDoneAt",
            "decimalsDoneAt",
            "quoteDoneAt",
            "gasPriceDoneAt",
            "balanceBeforeDoneAt",
        ] {
            self.base.deps.latency.mark_active(token_address, name, prelude_done);
        }
        if !price_quote.success {
            return Err(format!(
                "无法获取价格报价: {}",
                price_quote.error.clone().unwrap_or_default()
            ));
        }
        let min_out_ratio = options.min_out_ratio.unwrap_or(0.5);
        let assert_res = assert_min_out(
            &options.expected_token_out,
            &AssertArg::Number(18.0),
            &QuoteOutRaw::U256(price_quote.amount_out),
            &AssertArg::Number(min_out_ratio),
            &format!("buyToken {}", token_address),
        )?;
        self.base.log_info(&format!(
            "[预成交校验通过] ratio={} 报价到手={}（minOutRatio={}）",
            assert_res.ratio,
            assert_res.quote_out_ui,
            richer_core::js::js_number_to_string(min_out_ratio)
        ));

        let platform_address = self
            .current_platform_address
            .clone()
            .unwrap_or_else(|| V2_PLATFORM_ADDRESS.to_string());
        let version = self.current_version.unwrap_or(2);
        self.base.log_info(&format!(
            "使用 TokenManager{} 合约: {}",
            version, platform_address
        ));

        let min_amount_out = match options.slippage_tolerance {
            Some(slip) if slip != 0.0 && !slip.is_nan() => {
                let factor = slippage_factor_bps(slip)?;
                price_quote
                    .amount_out
                    .mul_div_floor(&factor, &U256::from_u64(10_000))
                    .ok_or_else(|| "minAmountOut overflow".to_string())?
            }
            _ => price_quote
                .amount_out
                .mul_div_floor(&U256::from_u64(9500), &U256::from_u64(10_000))
                .ok_or_else(|| "minAmountOut overflow".to_string())?,
        };

        let amount_msg_value = if price_quote.amount_msg_value.is_zero() {
            amount_in_wei
        } else {
            price_quote.amount_msg_value
        };
        let buy_data =
            abi::encode_buy_token_amap(token_address, &amount_msg_value, &min_amount_out)?;
        let gas_limit = self.base.resolve_gas_limit(
            &platform_address,
            &buy_data,
            &amount_msg_value,
            options.gas_limit.unwrap_or(U256::from_u64(GAS_LIMIT)),
            U256::from_u64(GAS_LIMIT_HARD_CAP),
        );
        self.base
            .mark_latency(token_address, "estimateDoneAt");

        self.base.log_info("执行购买:");
        self.base.log_info(&format!(
            "   预期获得: {} tokens",
            format_units(&price_quote.amount_out, 18)
        ));
        self.base.log_info(&format!(
            "   最小获得: {} tokens",
            format_units(&min_amount_out, 18)
        ));
        self.base.log_info(&format!(
            "   实际需发送: {} BNB",
            format_ether(&amount_msg_value)
        ));

        self.base
            .mark_latency(token_address, "signStartAt");
        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let platform_for_tx = platform_address.clone();
        let token_contract_for_call = token_contract_addr.clone();
        let tx = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(platform_for_tx.clone()),
                        value: Some(amount_msg_value),
                        data: Some(buy_data.clone()),
                        gas_limit: Some(gas_limit),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| {
                let msg = e.message;
                // DIV-M5-LIVE-001: never fall back to buyToken / no second tx.
                self.base.log_error(&format!(
                    "buyTokenAMAP 发送失败（DIV-M5-LIVE-001 禁止自动二次发单）: {}",
                    msg
                ));
                msg
            })?;
        let _ = token_contract_for_call;
        self.base.mark_latency(token_address, "broadcastAt");
        self.base
            .log_info(&format!("交易已发送，哈希: {}", tx.hash));
        self.base.log_info("等待交易确认...");

        let receipt = self.base.await_receipt(&tx.hash, "买入")?;
        self.base.mark_latency(token_address, "receiptAt");
        let effective_gas_price = receipt
            .gas_price
            .filter(|v| !v.is_zero())
            .unwrap_or(gas_price);

        self.base.log_info("✅ 购买成功！");
        self.base
            .log_info(&format!("   区块号: {}", receipt.block_number));
        self.base
            .log_info(&format!("   Gas 使用: {}", receipt.gas_used));
        self.base.log_info(&format!(
            "   Gas 价格: {} Gwei",
            format_units(&effective_gas_price, 9)
        ));

        let base_ref = &self.base;
        let balance_after = base_ref.settle_balance_read(
            || {
                base_ref
                    .erc20_balance_of(&token_contract_for_call, &wallet_addr)
                    .map_err(|e| e.message)
            },
            |after| *after > token_balance_before,
            &format!("买入 token 余额差 {}", short_addr(token_address)),
        )?;
        let (actual_neg, actual_mag) = if balance_after >= token_balance_before {
            (false, balance_after.checked_sub(&token_balance_before).unwrap_or(U256::ZERO))
        } else {
            (true, token_balance_before.checked_sub(&balance_after).unwrap_or(U256::ZERO))
        };
        let actual_amount_out_str = if actual_neg {
            format!("-{}", format_units(&actual_mag, 18))
        } else {
            format_units(&actual_mag, 18)
        };
        self.base
            .log_info(&format!("   实得: {} tokens", actual_amount_out_str));

        self.base.start_pre_approve(
            token_address,
            &platform_address,
            &PreApproveOptions {
                max_gas_price: options.max_gas_price,
                gas_limit: None,
            },
        )?;

        Ok(TraderResult {
            success: true,
            transaction_hash: Some(receipt.hash.clone()),
            tx_hash: Some(receipt.hash.clone()),
            block_number: Some(receipt.block_number),
            gas_used: Some(receipt.gas_used.to_dec_string()),
            gas_price: Some(format_units(&effective_gas_price, 9)),
            amount_in: Some(format_ether(&amount_msg_value)),
            actual_amount_out: Some(actual_amount_out_str),
            expected_amount: Some(format_units(&price_quote.amount_out, 18)),
            protocol: Some("FourMeme TokenManager2".to_string()),
            method: Some("buyTokenAMAP".to_string()),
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
                TraderResult::failure(msg, "FourMeme TokenManager2")
            }
        }
    }

    fn sell_inner(
        &mut self,
        token_address_raw: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        let token_address = get_address(token_address_raw)?;
        let mut amount_out_wei = amount_out.to_wei_fourmeme_sell()?;
        // 6-decimal downward truncation (contract requires).
        let step = U256::from_u64(1_000_000_000_000); // 10^12
        let rem = amount_out_wei
            .rem(&step)
            .ok_or_else(|| "rounding error".to_string())?;
        amount_out_wei = amount_out_wei
            .checked_sub(&rem)
            .unwrap_or(U256::ZERO);

        self.base.log_info(&format!(
            "准备通过 FourMeme TokenManager2 卖出代币: {}",
            token_address
        ));
        self.base.log_info(&format!(
            "卖出数量: {} tokens (假设18位小数)",
            format_units(&amount_out_wei, 18)
        ));

        let platform_address = self
            .current_platform_address
            .clone()
            .unwrap_or_else(|| V2_PLATFORM_ADDRESS.to_string());
        self.base
            .log_info(&format!("使用的 platformAddress: {}", platform_address));
        let wallet_addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };
        self.base
            .log_info(&format!("钱包地址: {}", wallet_addr));

        let _ = self.base.assert_decimals_18(&token_address)?;
        let token_balance = self
            .base
            .erc20_balance_of(&token_address, &wallet_addr)
            .map_err(|e| e.message)?;
        let gas_price = self.base.resolve_gas_price(options.max_gas_price)?;
        let prelude_done = self.base.deps.clock.now_ms();
        for name in ["preludeDoneAt", "decimalsDoneAt", "balanceBeforeDoneAt"] {
            self.base.deps.latency.mark_active(&token_address, name, prelude_done);
        }
        self.base.log_info(&format!(
            "代币余额: {} ({} tokens)",
            token_balance,
            format_units(&token_balance, 18)
        ));

        if amount_out_wei > token_balance {
            self.base
                .log_warn("⚠️ 卖出数量超过余额，调整为余额数量");
            self.base.log_warn(&format!(
                "   原始卖出数量: {} tokens",
                format_units(&amount_out_wei, 18)
            ));
            self.base.log_warn(&format!(
                "   实际余额: {} tokens",
                format_units(&token_balance, 18)
            ));
            amount_out_wei = token_balance;
            self.base.log_warn(&format!(
                "   调整后卖出数量: {} tokens",
                format_units(&amount_out_wei, 18)
            ));
        }
        if amount_out_wei.is_zero() && !token_balance.is_zero() {
            amount_out_wei = token_balance;
            self.base.log_warn(&format!(
                "⚠️ 6位舍入后为 0，改卖链上全额 {} tokens（残仓整清）",
                format_units(&token_balance, 18)
            ));
        }
        if amount_out_wei.is_zero() {
            return Err("卖出数量钳制/舍入后为 0（链上无余额）".to_string());
        }

        // Join any in-flight pre-approve (sync runner completes inline; seam kept).
        let _ = self
            .base
            .join_pre_approve_if_in_flight(&token_address, &platform_address);
        let current_allowance = self
            .base
            .erc20_allowance(&token_address, &wallet_addr, &platform_address)
            .map_err(|e| e.message)?;
        self.base
            .mark_latency(&token_address, "allowanceDoneAt");

        if current_allowance < amount_out_wei {
            self.base
                .log_info("授权 TokenManager2 使用代币（MaxUint256 一次授权）...");
            let approve_data = abi::encode_approve(&platform_address, &U256::max_value())?;
            let approve_gas_limit = self.base.resolve_gas_limit(
                &token_address,
                &approve_data,
                &U256::ZERO,
                U256::from_u64(100_000),
                U256::from_u64(500_000),
            );
            let approve_tx = self
                .base
                .send_approve(&token_address, &platform_address, approve_gas_limit, gas_price)
                .map_err(|e| e.message)?;
            self.base
                .await_approve_receipt(&approve_tx.hash, "approve")?;
            self.base.log_info("✅ 授权完成");
        } else {
            self.base.log_info("✅ 授权额度充足，无需重新授权");
        }

        let bnb_before = self
            .base
            .deps
            .provider
            .get_balance(&wallet_addr)
            .map_err(|e| e.message)?;

        let mut sell_estimate: Option<abi::TrySellQuote> = None;
        match self.try_sell_call(&token_address, &amount_out_wei) {
            Ok(est) => {
                self.base.log_info(&format!(
                    "调用 trySell | token={}, amountOutWei={}",
                    token_address, amount_out_wei
                ));
                self.base.log_info("trySell 原始返回:");
                self.base
                    .log_info(&format!("   tokenManager: {}", est.token_manager));
                self.base.log_info(&format!("   quote: {}", est.quote));
                self.base.log_info(&format!("   funds: {}", est.funds));
                self.base.log_info(&format!("   fee: {}", est.fee));
                sell_estimate = Some(est.clone());
                if est.token_manager.to_lowercase() != platform_address.to_lowercase() {
                    let err = format!("代币由不同的 TokenManager 管理: {}", est.token_manager);
                    if !matches!(
                        options.expected_native_out,
                        AssertArg::Missing | AssertArg::Null
                    ) {
                        self.base.log_error(&format!(
                            "❌ trySell 预估失败且引擎提供了预期锚，fail-closed 拒绝卖出: {}",
                            err
                        ));
                        return Err(format!(
                            "trySell 预估失败（fail-closed 拒绝裸奔卖出）: {}",
                            err
                        ));
                    }
                    self.base.log_warn(&format!("预估失败: {}", err));
                } else {
                    self.base.log_info("卖出预估:");
                    self.base.log_info(&format!(
                        "   预估获得 BNB: {} BNB",
                        format_ether(&est.funds)
                    ));
                    self.base.log_info(&format!(
                        "   预估费用: {} BNB",
                        format_ether(&est.fee)
                    ));
                    let net = est.funds.checked_sub(&est.fee).unwrap_or(U256::ZERO);
                    self.base
                        .log_info(&format!("   净收入: {} BNB", format_ether(&net)));
                    if net.is_zero() {
                        self.base
                            .log_warn("⚠️ 警告: 卖出预估净收入 <= 0，但将继续尝试卖出");
                        self.base.log_warn("   预估可能不准确，让合约执行决定");
                    }
                }
            }
            Err(e) => {
                let has_anchor = !matches!(
                    options.expected_native_out,
                    AssertArg::Missing | AssertArg::Null
                );
                if has_anchor {
                    self.base.log_error(&format!(
                        "❌ trySell 预估失败且引擎提供了预期锚，fail-closed 拒绝卖出: {}",
                        e.message
                    ));
                    return Err(format!(
                        "trySell 预估失败（fail-closed 拒绝裸奔卖出）: {}",
                        e.message
                    ));
                }
                self.base.log_warn(&format!("预估失败: {}", e.message));
            }
        }
        self.base
            .mark_latency(&token_address, "estimateDoneAt");

        let has_expected_anchor = !matches!(
            options.expected_native_out,
            AssertArg::Missing | AssertArg::Null
        );
        let net_income_estimate = sell_estimate
            .as_ref()
            .map(|e| e.funds.checked_sub(&e.fee).unwrap_or(U256::ZERO));
        if has_expected_anchor {
            if let Some(net) = net_income_estimate.as_ref().filter(|v| !v.is_zero()) {
                let min_out_ratio = options.min_out_ratio.unwrap_or(0.5);
                let res = assert_min_out(
                    &options.expected_native_out,
                    &AssertArg::Number(18.0),
                    &QuoteOutRaw::U256(*net),
                    &AssertArg::Number(min_out_ratio),
                    &format!("sellToken {}", token_address),
                )?;
                self.base.log_info(&format!(
                    "[预成交校验通过] ratio={} 报价净得={} BNB（minOutRatio={}）",
                    res.ratio,
                    res.quote_out_ui,
                    richer_core::js::js_number_to_string(min_out_ratio)
                ));
            }
        }

        let min_funds = if let Some(est) = sell_estimate.as_ref() {
            if !est.funds.is_zero() {
                let slip = match options.slippage_tolerance {
                    Some(v) if v != 0.0 && !v.is_nan() => v,
                    _ => 5.0,
                };
                let factor = slippage_factor_bps(slip)?;
                let mf = est
                    .funds
                    .mul_div_floor(&factor, &U256::from_u64(10_000))
                    .ok_or_else(|| "minFunds overflow".to_string())?;
                if mf.is_zero() {
                    U256::ONE
                } else {
                    mf
                }
            } else {
                self.base
                    .log_warn("⚠️ 预估获得 0 BNB，代币可能已饱和，将尝试卖出");
                U256::ONE
            }
        } else {
            U256::ONE
        };

        let sell_data = abi::encode_sell_token_4(
            &U256::ZERO,
            &token_address,
            &amount_out_wei,
            &min_funds,
        )?;
        let gas_limit = self.base.resolve_gas_limit(
            &platform_address,
            &sell_data,
            &U256::ZERO,
            options.gas_limit.unwrap_or(U256::from_u64(GAS_LIMIT)),
            U256::from_u64(GAS_LIMIT_HARD_CAP),
        );
        self.base.log_info("执行卖出:");
        self.base
            .log_info(&format!("   最小接收: {} BNB", format_ether(&min_funds)));
        self.base
            .log_info(&format!("   使用平台合约: {}", platform_address));
        self.base.log_info(&format!("   Gas Limit: {}", gas_limit));
        self.base.log_info(&format!(
            "   Gas Price: {} ({} Gwei)",
            gas_price,
            format_units(&gas_price, 9)
        ));
        self.base.log_info("调用参数 (4参数版本):");
        self.base.log_info("   origin: 0");
        self.base.log_info(&format!("   token: {}", token_address));
        self.base.log_info(&format!(
            "   amount: {} ({} tokens)",
            amount_out_wei,
            format_units(&amount_out_wei, 18)
        ));
        self.base.log_info(&format!(
            "   minFunds: {} ({} BNB)",
            min_funds,
            format_ether(&min_funds)
        ));

        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let platform_for_tx = platform_address.clone();
        let tx = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(platform_for_tx.clone()),
                        value: None,
                        data: Some(sell_data.clone()),
                        gas_limit: Some(gas_limit),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| {
                let msg = e.message;
                // DIV-M5-LIVE-001: never call 7-param sellToken / no second tx.
                self.base.log_error(&format!(
                    "4参数 sellToken 发送失败（DIV-M5-LIVE-001 禁止自动二次发单）: {}",
                    msg
                ));
                msg
            })?;
        self.base.log_info("✅ 4参数版本调用成功");
        self.base
            .log_info(&format!("交易已发送，哈希: {}", tx.hash));
        self.base.log_info("等待交易确认...");
        self.base.mark_latency(&token_address, "broadcastAt");
        let receipt = self.base.await_receipt(&tx.hash, "卖出")?;
        self.base.mark_latency(&token_address, "receiptAt");

        self.base.log_info("✅ 卖出成功！");
        self.base
            .log_info(&format!("   区块号: {}", receipt.block_number));
        self.base
            .log_info(&format!("   Gas 使用: {}", receipt.gas_used));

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
        // actualBnbReceived = bnbAfter - bnbBefore + gasCost
        let diff = if bnb_after >= bnb_before {
            bnb_after.checked_sub(&bnb_before).unwrap_or(U256::ZERO)
        } else {
            // JS BigInt supports negative; keep semantically via wrapping? For parity
            // in the expected direction (after > before) this branch is unused.
            U256::ZERO
        };
        let actual_bnb_received = diff.checked_add(&gas_cost).unwrap_or(diff);
        self.base.log_info(&format!(
            "   实收: {} BNB",
            format_ether(&actual_bnb_received)
        ));

        Ok(TraderResult {
            success: true,
            transaction_hash: Some(receipt.hash.clone()),
            tx_hash: Some(receipt.hash.clone()),
            block_number: Some(receipt.block_number),
            gas_used: Some(receipt.gas_used.to_dec_string()),
            gas_price: None,
            amount_out: Some(format_units(&amount_out_wei, 18)),
            actual_received: Some(format_ether(&actual_bnb_received)),
            protocol: Some("FourMeme TokenManager2".to_string()),
            method: Some("sellToken".to_string()),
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
        self.base.log_info("========== sellToken 被调用 ==========");
        self.base.log_info(&format!(
            "tokenAddress={}, amountOut={}, options={}",
            token_address,
            amount_out.js_display(),
            options.to_json()
        ));
        match self.sell_inner(token_address, amount_out, options) {
            Ok(r) => r,
            Err(msg) => {
                self.base.log_error("❌ 卖出失败 ==========");
                self.base.log_error("错误类型: Error");
                self.base.log_error(&format!("错误消息: {}", msg));
                self.base.log_error("错误堆栈: 无堆栈信息");
                TraderResult::failure(msg, "FourMeme TokenManager2")
            }
        }
    }

    fn token_metadata(&self, token_address: &str) -> (String, String, i64, String) {
        let name_data = abi::encode_call("name()", &[]).unwrap_or_default();
        let symbol_data = abi::encode_call("symbol()", &[]).unwrap_or_default();
        let decimals_data = abi::encode_decimals();
        let supply_data = abi::encode_call("totalSupply()", &[]).unwrap_or_default();
        let p = &self.base.deps.provider;
        let mut first_err: Option<String> = None;
        let mut note_err = |msg: String| {
            if first_err.is_none() {
                first_err = Some(msg);
            }
        };
        let name = match p.call(token_address, &name_data, None) {
            Ok(b) => match abi::decode_string(&b) {
                Ok(v) => Some(v),
                Err(e) => {
                    note_err(e);
                    None
                }
            },
            Err(e) => {
                note_err(e.message);
                None
            }
        };
        let symbol = match p.call(token_address, &symbol_data, None) {
            Ok(b) => match abi::decode_string(&b) {
                Ok(v) => Some(v),
                Err(e) => {
                    note_err(e);
                    None
                }
            },
            Err(e) => {
                note_err(e.message);
                None
            }
        };
        let decimals = match p.call(token_address, &decimals_data, None) {
            Ok(b) => match abi::decode_u8_at(&b, 0) {
                Ok(v) => Some(v),
                Err(e) => {
                    note_err(e);
                    None
                }
            },
            Err(e) => {
                note_err(e.message);
                None
            }
        };
        let supply = match p.call(token_address, &supply_data, None) {
            Ok(b) => match abi::decode_u256_at(&b, 0) {
                Ok(v) => Some(v),
                Err(e) => {
                    note_err(e);
                    None
                }
            },
            Err(e) => {
                note_err(e.message);
                None
            }
        };
        match (name, symbol, decimals, supply) {
            (Some(n), Some(s), Some(d), Some(sup)) => (n, s, d as i64, sup.to_dec_string()),
            _ => {
                let msg = first_err.unwrap_or_else(|| "missing return data".to_string());
                self.base
                    .log_warn(&format!("代币基本信息获取失败: {}", msg));
                (
                    "Unknown Token".to_string(),
                    "UNKNOWN".to_string(),
                    18,
                    "0".to_string(),
                )
            }
        }
    }

    /// `getPoolInfo(tokenAddress)`.
    pub fn get_pool_info(&mut self, token_address: &str) -> Value {
        let addr = match self.base.deps.address_codec.get_address(token_address) {
            Ok(a) => a,
            Err(e) => return json!({"success": false, "error": e}),
        };
        let (name, symbol, decimals, total_supply) = self.token_metadata(&addr);
        let mut token_info: Option<Value> = None;
        let mut is_supported = false;

        let data = abi::encode_call("getTokenInfo(address)", &[abi::Arg::Address(addr.clone())]);
        let helper_res = data.and_then(|d| {
            self.base
                .deps
                .provider
                .call(HELPER_ADDRESS, &d, None)
                .map_err(|e| e.message)
        });
        match helper_res.and_then(|out| decode_token_info(&out)) {
            Ok(info) => {
                let tm = info
                    .get("tokenManager")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if tm.eq_ignore_ascii_case("0x0000000000000000000000000000000000000000") {
                    self.base.log_warn("代币未在 FourMeme 平台注册");
                    is_supported = false;
                } else {
                    is_supported = tm.eq_ignore_ascii_case(V1_PLATFORM_ADDRESS)
                        || tm.eq_ignore_ascii_case(V2_PLATFORM_ADDRESS);
                    if is_supported {
                        if tm.eq_ignore_ascii_case(V1_PLATFORM_ADDRESS) {
                            self.current_platform_address =
                                Some(V1_PLATFORM_ADDRESS.to_string());
                            self.current_version = Some(1);
                            self.base.log_info("✅ 检测到 TokenManager V1 合约");
                        } else {
                            self.current_platform_address =
                                Some(V2_PLATFORM_ADDRESS.to_string());
                            self.current_version = Some(2);
                            self.base.log_info("✅ 检测到 TokenManager V2 合约");
                        }
                    }
                }
                self.base.log_info("代币信息查询成功:");
                self.base
                    .log_info(&format!("   代币名称: {} ({})", name, symbol));
                self.base.log_info(&format!(
                    "   版本: {}",
                    info.get("version").and_then(|v| v.as_str()).unwrap_or("0")
                ));
                self.base.log_info(&format!("   TokenManager: {}", tm));
                let quote = info
                    .get("quote")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                self.base.log_info(&format!(
                    "   报价代币: {}",
                    if quote.eq_ignore_ascii_case("0x0000000000000000000000000000000000000000") {
                        "BNB"
                    } else {
                        quote
                    }
                ));
                let last_price = info
                    .get("lastPrice")
                    .and_then(|v| v.as_str())
                    .unwrap_or("0");
                let lp = U256::from_dec_str(last_price).unwrap_or(U256::ZERO);
                self.base.log_info(&format!(
                    "   最后价格: {} BNB",
                    format_ether(&lp)
                ));
                let rate = info
                    .get("tradingFeeRate")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0);
                self.base.log_info(&format!(
                    "   交易费率: {}%",
                    richer_core::js::js_number_to_string(rate / 10000.0)
                ));
                self.base.log_info(&format!(
                    "   是否支持: {}",
                    if is_supported { "✅" } else { "❌" }
                ));
                token_info = Some(info);
            }
            Err(msg) => {
                self.base
                    .log_warn(&format!("TokenManagerHelper3 查询失败: {}", msg));
                // Fallback: direct lastPrice on V1 then V2.
                let mut found = false;
                let lp_data = abi::encode_call("lastPrice(address)", &[abi::Arg::Address(addr.clone())]);
                match lp_data
                    .ok()
                    .and_then(|d| self.base.deps.provider.call(V1_PLATFORM_ADDRESS, &d, None).ok())
                    .and_then(|b| abi::decode_u256_at(&b, 0).ok())
                {
                    Some(v) => {
                        if !v.is_zero() {
                            token_info = Some(json!({
                                "lastPrice": v.to_dec_string(),
                                "version": "1",
                                "tokenManager": V1_PLATFORM_ADDRESS,
                                "quote": "0x0000000000000000000000000000000000000000"
                            }));
                            found = true;
                            is_supported = true;
                            self.current_platform_address =
                                Some(V1_PLATFORM_ADDRESS.to_string());
                            self.current_version = Some(1);
                            self.base.log_info("✅ 找到 TokenManager V1 合约中的代币信息");
                            self.base.log_info(&format!(
                                "   最后价格: {} BNB",
                                format_ether(&v)
                            ));
                        }
                    }
                    None => {
                        self.base
                            .log_warn(&format!("TokenManager1 查询失败: {}", msg));
                    }
                }
                if !found {
                    let lp_data = abi::encode_call("lastPrice(address)", &[abi::Arg::Address(addr.clone())]);
                    match lp_data
                        .ok()
                        .and_then(|d| self.base.deps.provider.call(V2_PLATFORM_ADDRESS, &d, None).ok())
                        .and_then(|b| abi::decode_u256_at(&b, 0).ok())
                    {
                        Some(v) => {
                            if !v.is_zero() {
                                token_info = Some(json!({
                                    "lastPrice": v.to_dec_string(),
                                    "version": "2",
                                    "tokenManager": V2_PLATFORM_ADDRESS,
                                    "quote": "0x0000000000000000000000000000000000000000"
                                }));
                                found = true;
                                is_supported = true;
                                self.current_platform_address =
                                    Some(V2_PLATFORM_ADDRESS.to_string());
                                self.current_version = Some(2);
                                self.base
                                    .log_info("✅ 找到 TokenManager V2 合约中的代币信息");
                                self.base.log_info(&format!(
                                    "   最后价格: {} BNB",
                                    format_ether(&v)
                                ));
                            }
                        }
                        None => {
                            self.base
                                .log_warn(&format!("TokenManager2 查询失败: {}", msg));
                            is_supported = false;
                        }
                    }
                }
                if !found {
                    self.base
                        .log_warn("⚠️ 该代币不在任何 FourMeme TokenManager 合约中");
                    is_supported = false;
                }
            }
        }

        json!({
            "success": true,
            "token": {
                "address": token_address,
                "name": name,
                "symbol": symbol,
                "decimals": decimals,
                "totalSupply": total_supply,
                "isSupported": is_supported,
                "tokenInfo": token_info.unwrap_or(Value::Null)
            },
            "platform": "FourMeme TokenManager2",
            "type": "bonding_curve"
        })
    }

    pub fn get_token_decimals(&self, token_address: &str) -> U256 {
        match self
            .base
            .deps
            .provider
            .call(token_address, &abi::encode_decimals(), None)
        {
            Ok(out) => abi::decode_u256_at(&out, 0).unwrap_or(U256::from_u64(18)),
            Err(e) => {
                self.base.log_warn(&format!(
                    "获取代币精度失败，使用默认值 18: {}",
                    e.message
                ));
                U256::from_u64(18)
            }
        }
    }

    pub fn get_token_price(&self, token_address: &str) -> String {
        let data = abi::encode_call("getTokenInfo(address)", &[abi::Arg::Address(token_address.to_string())]);
        match data
            .ok()
            .and_then(|d| self.base.deps.provider.call(HELPER_ADDRESS, &d, None).ok())
            .and_then(|out| decode_token_info(&out).ok())
        {
            Some(info) => info
                .get("lastPrice")
                .and_then(|v| v.as_str())
                .unwrap_or("0")
                .to_string(),
            None => {
                self.base.log_warn("获取代币价格失败: TokenManagerHelper3 查询失败");
                "0".to_string()
            }
        }
    }

    pub fn check_liquidity(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        is_buy: bool,
    ) -> Value {
        if !is_buy {
            return json!({
                "hasLiquidity": false,
                "message": "卖出前流动性检查不适用于 bonding curve（按余额+trySell 预估走 sellToken）",
                "suggestion": "直接调用 sellToken（trySell 预估 + minFunds 滑点锚）"
            });
        }
        let pool_info = self.get_pool_info(token_address);
        if pool_info.get("success").and_then(|v| v.as_bool()) != Some(true) {
            return json!({
                "hasLiquidity": false,
                "message": format!(
                    "无法获取代币信息: {}",
                    pool_info.get("error").and_then(|v| v.as_str()).unwrap_or("")
                )
            });
        }
        if pool_info
            .get("token")
            .and_then(|t| t.get("isSupported"))
            .and_then(|v| v.as_bool())
            != Some(true)
        {
            return json!({
                "hasLiquidity": false,
                "message": "该代币不被 FourMeme 平台支持"
            });
        }
        match self.quote_price(token_address, amount_in) {
            Ok(q) if q.success => json!({
                "hasLiquidity": true,
                "message": "代币可以通过 FourMeme 平台购买",
                "price": q.price,
                "estimatedAmountOut": format_units(&q.amount_out, 18)
            }),
            Ok(q) => json!({
                "hasLiquidity": false,
                "message": format!("无法获取价格: {}", q.error.unwrap_or_default())
            }),
            Err(e) => json!({
                "hasLiquidity": false,
                "message": format!("流动性检查失败: {}", e)
            }),
        }
    }

    pub fn get_info(&self) -> Value {
        let mut v = self.base.get_info();
        if let Some(obj) = v.as_object_mut() {
            obj.insert("v1PlatformAddress".to_string(), json!(V1_PLATFORM_ADDRESS));
            obj.insert("v2PlatformAddress".to_string(), json!(V2_PLATFORM_ADDRESS));
            obj.insert("helperAddress".to_string(), json!(HELPER_ADDRESS));
            obj.insert("supportedOperations".to_string(), json!(["buy", "sell"]));
            obj.insert("contractVersion".to_string(), json!("TokenManager2 V2"));
            obj.insert(
                "notes".to_string(),
                json!("FourMeme TokenManager2 V2 - 支持通过 BNB 购买和卖出代币，使用官方 ABI"),
            );
        }
        v
    }

    pub fn get_version(&self) -> &'static str {
        "1.0.0"
    }
}

impl ITrader for FourMemeDirectTrader {
    fn base(&self) -> &BaseTrader {
        &self.base
    }
    fn base_mut(&mut self) -> &mut BaseTrader {
        &mut self.base
    }
    fn kind(&self) -> &'static str {
        "fourmeme"
    }
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        FourMemeDirectTrader::set_wallet(self, private_key)
    }
    fn check_liquidity(&mut self, token_address: &str, amount_in: &AmountInput, flag: bool) -> Value {
        FourMemeDirectTrader::check_liquidity(self, token_address, amount_in, flag)
    }
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        Ok(FourMemeDirectTrader::buy_token(self, token_address, amount_in, options))
    }
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        Ok(FourMemeDirectTrader::sell_token(self, token_address, amount_out, options))
    }
    fn get_token_price(&mut self, token_address: &str) -> String {
        FourMemeDirectTrader::get_token_price(self, token_address)
    }
    fn get_info(&self) -> Value {
        FourMemeDirectTrader::get_info(self)
    }
}

fn slippage_factor_bps(slip: f64) -> Result<U256, String> {
    let factor = 10000.0 - slip * 100.0;
    if !factor.is_finite() || factor.fract() != 0.0 || factor < 0.0 {
        return Err(format!(
            "Cannot convert {} to a BigInt",
            richer_core::js::js_number_to_string(factor)
        ));
    }
    Ok(U256::from_u64(factor as u64))
}

fn decode_token_info(out: &[u8]) -> Result<Value, String> {
    if out.len() < 12 * 32 {
        return Err("ABI data too short".to_string());
    }
    Ok(json!({
        "version": abi::decode_u256_at(out, 0)?.to_dec_string(),
        "tokenManager": abi::decode_address_at(out, 1)?,
        "quote": abi::decode_address_at(out, 2)?,
        "lastPrice": abi::decode_u256_at(out, 3)?.to_dec_string(),
        "tradingFeeRate": abi::decode_u256_at(out, 4)?.to_dec_string(),
        "minTradingFee": abi::decode_u256_at(out, 5)?.to_dec_string(),
        "launchTime": abi::decode_u256_at(out, 6)?.to_dec_string(),
        "offers": abi::decode_u256_at(out, 7)?.to_dec_string(),
        "maxOffers": abi::decode_u256_at(out, 8)?.to_dec_string(),
        "funds": abi::decode_u256_at(out, 9)?.to_dec_string(),
        "maxFunds": abi::decode_u256_at(out, 10)?.to_dec_string(),
        "liquidityAdded": abi::decode_bool_at(out, 11)?
    }))
}

pub fn _format_hex(data: &[u8]) -> String {
    hex_encode_0x(data)
}
