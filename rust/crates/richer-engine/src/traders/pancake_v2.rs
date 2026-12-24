//! `PancakeSwapV2Trader` (traders-live §4.6) — graduation-token external
//! selling (plus standalone buy path), parity with JS (O-10: no extra
//! hardening; no L1 assertMinOut / no balance-settle re-read / no WSS fast
//! receipt / `wait()` without timeout; fixed sleeps via injected clock).

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::r#abstract::live::adapters::{RpcError, ThreeArgLogger};
use crate::traders::abi;
use crate::traders::base::{BaseTrader, TraderDeps};
use crate::traders::config::deep_merge;
use crate::traders::fast_nonce::SendTxRequest;
use crate::traders::uint::{format_ether, format_units, parse_ether, parse_units, U256};
use crate::traders::util::hex_encode_lower;
use crate::traders::{AmountInput, ITrader, TradeOptions, TraderResult};

pub const PANCAKE_V2_ROUTER: &str = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
pub const PANCAKE_V2_FACTORY: &str = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
pub const WBNB_ADDRESS: &str = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const WBNB_LC: &str = "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c";
const ZERO_ADDRESS_LC: &str = "0x0000000000000000000000000000000000000000";
const TRANSFER_TOPIC: &str =
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

pub const QUOTE_CANDIDATES: [&str; 10] = [
    WBNB_LC,
    "0x55d398326f99059ff775485246999027b3197955",
    "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c",
    "0x7130d2a12f9bd5362f08013cd8c9bbe410505c1c",
    "0x2170ed0880ac9c78564b509826e207999377226f",
    "0xe9e7cea3dedca5984780bafc599bd69add087d56",
    "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
    "0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1",
    "0x205812cdbed920aff76c6580abd681a46d11efc7",
    "0x7138b48df7d98d7e3cc221bfe7192d0a178182d8",
];

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PcsContracts {
    pub router: String,
    pub factory: String,
    pub wbnb: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Route {
    pub pair: String,
    pub quote: String,
    pub buy_path: Vec<String>,
    pub sell_path: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PairReserves {
    pub reserve0: U256,
    pub reserve1: U256,
    pub token0: String,
    pub token1: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ApproveResult {
    pub success: bool,
    pub tx_hash: Option<String>,
    pub gas_used: Option<U256>,
    pub error: Option<String>,
}

pub struct PancakeSwapV2Trader {
    pub base: BaseTrader,
    pub contracts: PcsContracts,
    pub pair_cache: BTreeMap<String, String>,
    pub token_info_cache: BTreeMap<String, U256>,
    pub route_cache: BTreeMap<String, Route>,
    pub pair_addr_cache: BTreeMap<String, String>,
    pub default_gas_limit: U256,
    pub default_slippage: f64,
    pub max_slippage: f64,
    pub default_deadline: f64,
}

fn config_num(v: Option<&Value>, default: f64) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().filter(|x| *x != 0.0).unwrap_or(default),
        Some(Value::String(s)) => {
            let f = richer_core::jsnum::string_to_number(s);
            if f.is_finite() && f != 0.0 {
                f
            } else {
                default
            }
        }
        _ => default,
    }
}

impl PancakeSwapV2Trader {
    pub fn new(config: &Value, deps: TraderDeps) -> Self {
        let extra = json!({
            "name": "PancakeSwap V2 Trader",
            "type": "pancake-v2",
            "description": "Constant product AMM with simple liquidity pools",
            "riskLevel": 2
        });
        let cfg = deep_merge(&extra, config);
        let base = BaseTrader::new(&cfg, deps, "PancakeSwapV2Trader", None);
        let default_gas_limit = U256::from_u64(
            config_num(config.get("gasLimit"), 300_000.0).max(0.0) as u64,
        );
        let default_slippage = config_num(config.get("slippage"), 0.01);
        let max_slippage = config_num(config.get("maxSlippage"), 0.05);
        let default_deadline = config_num(config.get("deadline"), 300.0);
        let trader = Self {
            base,
            contracts: PcsContracts {
                router: PANCAKE_V2_ROUTER.to_string(),
                factory: PANCAKE_V2_FACTORY.to_string(),
                wbnb: WBNB_ADDRESS.to_string(),
            },
            pair_cache: BTreeMap::new(),
            token_info_cache: BTreeMap::new(),
            route_cache: BTreeMap::new(),
            pair_addr_cache: BTreeMap::new(),
            default_gas_limit,
            default_slippage,
            max_slippage,
            default_deadline,
        };
        trader.base.log_info("📜 PancakeSwapV2Trader: Contract instances created");
        trader.base.log_info("🥞 PancakeSwap V2 交易器初始化完成");
        trader
    }

    pub fn from_factory(config: &Value, deps: TraderDeps) -> Result<Box<dyn ITrader>, String> {
        Ok(Box::new(Self::new(config, deps)))
    }

    pub fn set_logger(&mut self, logger: Arc<dyn ThreeArgLogger>, experiment_id: Option<String>) {
        self.base.set_logger(logger, experiment_id);
    }

    pub fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        match self.base.set_wallet(private_key) {
            Ok(()) => {
                let addr = self.base.wallet_address().unwrap_or_default();
                // JS console.log (not this.log) after super.setWallet
                self.base.deps.logger.info(
                    &self.base.exp_id(),
                    &self.base.module,
                    &format!("👛 钱包已设置: {}", addr),
                );
                Ok(())
            }
            Err(e) => Err(format!("Failed to set wallet: {}", e)),
        }
    }

    // ───────────────────────────── factory / pair / route ─────────────────────────────

    fn factory_get_pair(&self, a: &str, b: &str) -> Result<String, RpcError> {
        let data = abi::encode_get_pair(a, b).map_err(RpcError::new)?;
        let out = self
            .base
            .deps
            .provider
            .call(&self.contracts.factory, &data, None)?;
        abi::decode_address_at(&out, 0).map_err(RpcError::new)
    }

    pub fn get_pair_address(&mut self, token_a: &str, token_b: &str) -> Result<String, RpcError> {
        let a = token_a.to_lowercase();
        let b = token_b.to_lowercase();
        let key = if a < b {
            format!("{}|{}", a, b)
        } else {
            format!("{}|{}", b, a)
        };
        if let Some(p) = self.pair_addr_cache.get(&key) {
            return Ok(p.clone());
        }
        let pair = self.factory_get_pair(token_a, token_b)?;
        self.pair_addr_cache.insert(key, pair.clone());
        Ok(pair)
    }

    pub fn discover_pair(&mut self, token_address: &str) -> Result<String, String> {
        self.discover_pair_with_quote(token_address, WBNB_ADDRESS)
    }

    pub fn discover_pair_with_quote(
        &mut self,
        token_address: &str,
        quote_address: &str,
    ) -> Result<String, String> {
        let cache_key = format!(
            "{}:{}",
            token_address.to_lowercase(),
            quote_address.to_lowercase()
        );
        if let Some(p) = self.pair_cache.get(&cache_key) {
            return Ok(p.clone());
        }
        let pair = match self.factory_get_pair(token_address, quote_address) {
            Ok(p) => p,
            Err(e) => return Err(format!("发现交易对失败: {}", e.message)),
        };
        if pair.eq_ignore_ascii_case(ZERO_ADDRESS_LC) {
            return Err(format!(
                "发现交易对失败: 未找到代币 {} 与 {} 的交易对",
                token_address, quote_address
            ));
        }
        self.pair_cache.insert(cache_key, pair.clone());
        self.base.log_info(&format!("🔍 发现交易对: {}", pair));
        Ok(pair)
    }

    /// `buildSellPath(tokenAddress, quoteToken=null)` (pure helper kept).
    pub fn build_sell_path(token_address: &str, quote_token: Option<&str>) -> Vec<String> {
        if let Some(q) = quote_token {
            if !q.is_empty() && q.to_lowercase() != WBNB_LC {
                return vec![
                    token_address.to_string(),
                    q.to_string(),
                    WBNB_ADDRESS.to_string(),
                ];
            }
        }
        vec![token_address.to_string(), WBNB_ADDRESS.to_string()]
    }

    pub fn router_get_amounts_out(
        &self,
        amount_in: &U256,
        path: &[String],
    ) -> Result<Vec<U256>, RpcError> {
        let data = abi::encode_get_amounts_out(amount_in, path).map_err(RpcError::new)?;
        let out = self
            .base
            .deps
            .provider
            .call(&self.contracts.router, &data, None)?;
        abi::decode_u256_array(&out).map_err(RpcError::new)
    }

    /// `_resolveRoute(tokenAddress, amountIn, options)`.
    pub fn resolve_route(
        &mut self,
        token_address: &str,
        amount_in: Option<&U256>,
        quote_address: Option<&str>,
        quote_token: Option<&str>,
    ) -> Result<Route, String> {
        let token_lc = token_address.to_lowercase();
        let raw_preferred = quote_address
            .filter(|s| !s.is_empty())
            .or_else(|| quote_token.filter(|s| !s.is_empty()));
        let preferred = raw_preferred.map(|s| s.trim().to_lowercase());
        let preferred_lc = preferred.filter(|s| !s.is_empty() && s != ZERO_ADDRESS_LC);

        if let Some(cached) = self.route_cache.get(&token_lc).cloned() {
            if preferred_lc.is_none() || Some(cached.quote.clone()) == preferred_lc {
                return Ok(cached);
            }
        }

        let mut candidates: Vec<String> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        if let Some(p) = preferred_lc.clone() {
            seen.push(p.clone());
            candidates.push(p);
        }
        for q in QUOTE_CANDIDATES.iter() {
            let qs = q.to_string();
            if !seen.iter().any(|s| s == &qs) {
                seen.push(qs.clone());
                candidates.push(qs);
            }
        }

        let mut quotes_with_pair: Vec<(String, String)> = Vec::new();
        for q in &candidates {
            let pair = self
                .get_pair_address(&token_lc, q)
                .map_err(|e| e.message)?;
            if !pair.eq_ignore_ascii_case(ZERO_ADDRESS_LC) {
                quotes_with_pair.push((pair, q.clone()));
            }
        }
        if quotes_with_pair.is_empty() {
            return Err(format!(
                "未找到代币 {} 与任何候选 quote（WBNB/USDT/BTCB/CAKE 等）的 V2 交易对",
                token_address
            ));
        }

        let mut routes: Vec<Route> = Vec::new();
        for (pair, quote) in quotes_with_pair {
            if quote == WBNB_LC {
                routes.push(Route {
                    pair,
                    quote,
                    buy_path: vec![WBNB_ADDRESS.to_string(), token_lc.clone()],
                    sell_path: vec![token_lc.clone(), WBNB_ADDRESS.to_string()],
                });
                continue;
            }
            let leg_pair = self
                .get_pair_address(WBNB_ADDRESS, &quote)
                .map_err(|e| e.message)?;
            if leg_pair.eq_ignore_ascii_case(ZERO_ADDRESS_LC) {
                continue;
            }
            routes.push(Route {
                pair,
                quote: quote.clone(),
                buy_path: vec![WBNB_ADDRESS.to_string(), quote.clone(), token_lc.clone()],
                sell_path: vec![token_lc.clone(), quote, WBNB_ADDRESS.to_string()],
            });
        }
        if routes.is_empty() {
            return Err(format!(
                "代币 {} 的候选主池 quote 均无 WBNB 中转池，BNB 无法路由到达",
                token_address
            ));
        }

        let mut chosen: Option<Route> = None;
        if let Some(p) = preferred_lc.as_ref() {
            chosen = routes.iter().find(|r| &r.quote == p).cloned();
        }
        if chosen.is_none() {
            let default_probe = parse_ether("0.01").unwrap_or(U256::from_u64(10_000_000_000_000_000));
            let probe = match amount_in {
                Some(v) if !v.is_zero() => *v,
                _ => default_probe,
            };
            let mut best_out: Option<U256> = None;
            for r in &routes {
                match self.router_get_amounts_out(&probe, &r.buy_path) {
                    Ok(amounts) => {
                        if let Some(out) = amounts.last().copied() {
                            let better = match best_out {
                                None => true,
                                Some(b) => out > b,
                            };
                            if better {
                                best_out = Some(out);
                                chosen = Some(r.clone());
                            }
                        }
                    }
                    Err(e) => self.base.log_warn(&format!(
                        "⚠️ 路径试算失败跳过（quote={}）: {}",
                        r.quote, e.message
                    )),
                }
            }
            if chosen.is_none() {
                return Err(format!(
                    "代币 {} 全部候选路径 getAmountsOut 均失败",
                    token_address
                ));
            }
        }
        let chosen = match chosen {
            Some(c) => c,
            None => {
                return Err(format!(
                    "代币 {} 全部候选路径 getAmountsOut 均失败",
                    token_address
                ))
            }
        };
        self.route_cache.insert(token_lc, chosen.clone());
        Ok(chosen)
    }

    pub fn get_pair_reserves(&self, pair_address: &str) -> Result<PairReserves, String> {
        let provider = &self.base.deps.provider;
        let res_data = abi::encode_get_reserves();
        let res_out = provider
            .call(pair_address, &res_data, None)
            .map_err(|e| format!("获取储备量失败: {}", e.message))?;
        let (r0, r1, _ts) = abi::decode_three_u112(&res_out)
            .map_err(|e| format!("获取储备量失败: {}", e))?;
        let t0_out = provider
            .call(pair_address, &abi::encode_token0(), None)
            .map_err(|e| format!("获取储备量失败: {}", e.message))?;
        let token0 = abi::decode_address_at(&t0_out, 0)
            .map_err(|e| format!("获取储备量失败: {}", e))?;
        let t1_out = provider
            .call(pair_address, &abi::encode_token1(), None)
            .map_err(|e| format!("获取储备量失败: {}", e.message))?;
        let token1 = abi::decode_address_at(&t1_out, 0)
            .map_err(|e| format!("获取储备量失败: {}", e))?;
        Ok(PairReserves {
            reserve0: r0,
            reserve1: r1,
            token0,
            token1,
        })
    }

    pub fn get_token_decimals(&mut self, token_address: &str) -> U256 {
        if let Some(v) = self.token_info_cache.get(token_address) {
            return *v;
        }
        let res = self
            .base
            .deps
            .provider
            .call(token_address, &abi::encode_decimals(), None)
            .and_then(|out| abi::decode_u256_at(&out, 0).map_err(RpcError::new));
        match res {
            Ok(v) => {
                self.token_info_cache
                    .insert(token_address.to_string(), v);
                v
            }
            Err(e) => {
                self.base.log_warn(&format!(
                    "获取代币精度失败，使用默认值 18: {}",
                    e.message
                ));
                U256::from_u64(18)
            }
        }
    }

    fn decimals_u32(v: &U256) -> u32 {
        v.as_u64().map(|x| x as u32).unwrap_or(18)
    }

    pub fn calculate_amount_out(
        amount_in: &U256,
        reserve_in: &U256,
        reserve_out: &U256,
    ) -> Option<U256> {
        let in_fee = amount_in.checked_mul(&U256::from_u64(997))?;
        let denom = reserve_in
            .checked_mul(&U256::from_u64(1000))?
            .checked_add(&in_fee)?;
        in_fee.mul_div_floor(reserve_out, &denom)
    }

    pub fn calculate_amount_in(
        amount_out: &U256,
        reserve_in: &U256,
        reserve_out: &U256,
    ) -> Option<U256> {
        let ro_minus = reserve_out.checked_sub(amount_out)?;
        let denom = ro_minus.checked_mul(&U256::from_u64(997))?;
        let num_factor = amount_out.checked_mul(&U256::from_u64(1000))?;
        let q = reserve_in.mul_div_floor(&num_factor, &denom)?;
        q.checked_add(&U256::ONE)
    }

    // ───────────────────────────── balances / allowance / gas ─────────────────────────────

    pub fn get_bnb_balance(&self) -> Result<String, String> {
        match self.base.get_bnb_balance() {
            Ok(v) => Ok(v),
            Err(e) => Err(format!("Failed to get BNB balance: {}", e)),
        }
    }

    pub fn get_pool_info(&mut self, token_address: &str) -> Result<Value, String> {
        let pair = self
            .discover_pair(token_address)
            .map_err(|e| format!("Failed to get pool info: {}", e))?;
        let reserves = self
            .get_pair_reserves(&pair)
            .map_err(|e| format!("Failed to get pool info: {}", e))?;
        let (wbnb_reserve, token_reserve) =
            if reserves.token0.to_lowercase() == self.contracts.wbnb.to_lowercase() {
                (reserves.reserve0, reserves.reserve1)
            } else {
                (reserves.reserve1, reserves.reserve0)
            };
        let total_liquidity = format_ether(&wbnb_reserve)
            .parse::<f64>()
            .unwrap_or(0.0)
            * 2.0;
        Ok(json!({
            "address": pair,
            "token0": reserves.token0,
            "token1": reserves.token1,
            "bnbReserve": wbnb_reserve.to_dec_string(),
            "tokenReserve": token_reserve.to_dec_string(),
            "totalLiquidity": total_liquidity,
            "isActive": !wbnb_reserve.is_zero() && !token_reserve.is_zero(),
            "fee": "3000"
        }))
    }

    pub fn get_token_balance(&mut self, token_address: &str) -> Result<String, String> {
        if self.base.wallet.is_none() {
            return Err("钱包未设置".to_string());
        }
        let addr = self.base.wallet_address().unwrap_or_default();
        let dec = self.get_token_decimals(token_address);
        match self.base.erc20_balance_of(token_address, &addr) {
            Ok(bal) => Ok(format_units(&bal, Self::decimals_u32(&dec))),
            Err(e) => {
                self.base
                    .log_error(&format!("获取代币余额失败: {}", e.message));
                Ok("0".to_string())
            }
        }
    }

    pub fn check_allowance(&self, token_address: &str) -> Result<U256, String> {
        let addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };
        self.base
            .erc20_allowance(token_address, &addr, PANCAKE_V2_ROUTER)
            .map_err(|e| format!("检查授权失败: {}", e.message))
    }

    pub fn approve_token(
        &mut self,
        token_address: &str,
        amount: Option<U256>,
    ) -> Result<ApproveResult, String> {
        let addr = match self.base.wallet_address() {
            Some(a) => a,
            None => return Err("钱包未设置".to_string()),
        };
        let approve_amount = match amount {
            Some(v) if !v.is_zero() => v,
            _ => U256::max_value(),
        };
        let res: Result<ApproveResult, String> = (|| {
            let data = abi::encode_approve(PANCAKE_V2_ROUTER, &approve_amount)?;
            let estimated = self
                .safe_estimate_gas(Some(&addr), token_address, &data, U256::ZERO)
                .map_err(|e| e)?;
            let buffered = estimated
                .mul_div_floor(&U256::from_u64(120), &U256::from_u64(100))
                .unwrap_or(estimated);
            self.base.log_info("🔐 授权交易详情:");
            self.base.log_info(&format!("  from: {}", addr));
            self.base.log_info(&format!("  to: {}", token_address));
            self.base.log_info(&format!("  spender: {}", PANCAKE_V2_ROUTER));
            self.base
                .log_info(&format!("  amount: {}", approve_amount));
            let approve_gas_price = self.get_optimal_gas_price();
            let signer = match self.base.signer.as_ref() {
                Some(s) => s.clone(),
                None => return Err("钱包未设置".to_string()),
            };
            let token = token_address.to_string();
            let data_for_tx = data.clone();
            let tx = self
                .base
                .nonce_guard(
                    || {
                        signer.send_transaction(&SendTxRequest {
                            to: Some(token.clone()),
                            value: None,
                            data: Some(data_for_tx.clone()),
                            gas_limit: Some(buffered),
                            gas_price: Some(approve_gas_price),
                        })
                    },
                    "交易",
                )
                .map_err(|e| e.message)?;
            let receipt = self
                .base
                .deps
                .provider
                .wait_for_transaction(&tx.hash, 1, f64::INFINITY)
                .map_err(|e| e.message)?;
            if receipt.status != Some(1) {
                return Err("交易执行失败".to_string());
            }
            Ok(ApproveResult {
                success: true,
                tx_hash: Some(tx.hash.clone()),
                gas_used: Some(receipt.gas_used),
                error: None,
            })
        })();
        match res {
            Ok(r) => {
                self.base.log_info(&format!(
                    "✅ 代币授权成功: {}",
                    r.tx_hash.clone().unwrap_or_default()
                ));
                Ok(r)
            }
            Err(msg) => {
                self.base
                    .log_error(&format!("❌ 代币授权失败: {}", msg));
                Ok(ApproveResult {
                    success: false,
                    tx_hash: None,
                    gas_used: None,
                    error: Some(msg),
                })
            }
        }
    }

    pub fn ensure_allowance(&mut self, token_address: &str, amount: &U256) -> bool {
        let inner = (|| -> Result<bool, String> {
            let current_allowance = self.check_allowance(token_address)?;
            let amount_bigint = *amount;
            self.base.log_info(&format!(
                "🔍 当前授权额度: {}",
                current_allowance
            ));
            self.base
                .log_info(&format!("🔍 需要授权金额: {}", amount_bigint));
            let ge = current_allowance >= amount_bigint;
            self.base.log_info(&format!(
                "🔍 授权比较: {} >= {} = {}",
                current_allowance, amount_bigint, ge
            ));
            let buffer_amount = amount_bigint
                .mul_div_floor(&U256::from_u64(110), &U256::from_u64(100))
                .unwrap_or(amount_bigint);
            if current_allowance >= buffer_amount {
                self.base
                    .log_info("✅ 当前授权额度已足够（含缓冲）");
                self.base.deps.clock.sleep_ms(1000.0);
                let final_allowance = self.check_allowance(token_address)?;
                if final_allowance >= buffer_amount {
                    self.base.log_info("✅ 授权状态确认有效");
                    return Ok(true);
                }
                self.base.log_warn("⚠️ 授权状态不一致，重新授权...");
            }
            self.base
                .log_info("🔄 授权最大额度以避免后续问题...");
            let result = self.approve_token(token_address, Some(U256::max_value()))?;
            if !result.success {
                self.base.log_error("❌ 代币授权失败");
                return Ok(false);
            }
            self.base
                .log_info("✅ 代币授权交易已发送，等待确认...");
            self.base
                .log_info("⏳ 等待授权交易完全确认...");
            self.base.deps.clock.sleep_ms(3000.0);
            let mut last_allowance = U256::ZERO;
            for i in 0..10 {
                let new_allowance = self.check_allowance(token_address)?;
                last_allowance = new_allowance;
                self.base.log_info(&format!(
                    "🔍 授权后检查 #{}: {}",
                    i + 1,
                    new_allowance
                ));
                if !new_allowance.is_zero() && new_allowance >= amount_bigint {
                    self.base.log_info("✅ 授权验证成功");
                    self.base.deps.clock.sleep_ms(2000.0);
                    let final_confirm = self.check_allowance(token_address)?;
                    if final_confirm >= amount_bigint {
                        self.base.log_info("✅ 最终授权确认完成");
                        return Ok(true);
                    }
                }
                if i < 9 {
                    self.base.deps.clock.sleep_ms(2000.0);
                }
            }
            self.base
                .log_error("❌ 授权验证失败：多次检查后额度仍不足");
            self.base.log_error(&format!(
                "❌ 期望至少: {}, 实际: {}",
                amount_bigint, last_allowance
            ));
            Ok(false)
        })();
        match inner {
            Ok(v) => v,
            Err(msg) => {
                self.base
                    .log_error(&format!("确保授权失败: {}", msg));
                false
            }
        }
    }

    pub fn safe_estimate_gas(
        &self,
        from: Option<&str>,
        to: &str,
        data: &[u8],
        value: U256,
    ) -> Result<U256, String> {
        self.base.log_info("🔍 开始安全估算Gas...");
        let mut last_error = RpcError::new("unknown");
        for attempt in 1..=3 {
            self.base
                .log_info(&format!("🔍 Gas估算尝试 #{}...", attempt));
            match self.base.deps.provider.estimate_gas(&crate::r#abstract::live::adapters::TxRequest {
                from: from.map(|s| s.to_string()),
                to: Some(to.to_string()),
                data: data.to_vec(),
                value,
                gas_limit: None,
                gas_price: None,
            }) {
                Ok(v) => {
                    self.base
                        .log_info(&format!("⛽ Gas估算成功: {}", v));
                    return Ok(v);
                }
                Err(e) => {
                    self.base.log_warn(&format!(
                        "⚠️ Gas估算尝试 #{} 失败: {}",
                        attempt, e.message
                    ));
                    last_error = e;
                    if attempt < 3 {
                        self.base.log_info("⏳ 等待2秒后重试...");
                        self.base.deps.clock.sleep_ms(2000.0);
                    }
                }
            }
        }
        self.base
            .log_error(&format!("❌ Gas估算最终失败: {}", last_error.message));
        let lower = last_error.message.to_lowercase();
        if lower.contains("transfer_from_failed")
            || lower.contains("transfer helper")
            || lower.contains("insufficient allowance")
            || lower.contains("unauthorized")
            || lower.contains("permit")
        {
            return Err(format!(
                "Gas估算失败 - 授权问题: {}",
                last_error.message
            ));
        }
        if lower.contains("execution reverted")
            || lower.contains("revert")
            || lower.contains("invalid opcode")
        {
            return Err(format!(
                "Gas估算失败 - 交易执行错误: {}",
                last_error.message
            ));
        }
        self.base
            .log_warn("⚠️ Gas估算失败，但错误类型允许继续执行，使用保守默认值");
        let conservative = self.default_gas_limit;
        self.base
            .log_info(&format!("⛽ 使用保守Gas限制: {}", conservative));
        self.base
            .log_warn("⚠️ 注意：使用默认Gas值可能导致交易失败，请检查交易参数");
        Ok(conservative)
    }

    pub fn get_optimal_gas_price(&self) -> U256 {
        match self.base.deps.provider.get_fee_data() {
            Ok(fee) => {
                let gp = fee.gas_price.unwrap_or(U256::ZERO);
                self.base
                    .log_info(&format!("🔍 获取到Gas价格: {}", gp));
                gp
            }
            Err(e) => {
                self.base
                    .log_warn(&format!("获取 Gas 价格失败，使用默认值: {}", e.message));
                let default = parse_units("5", 9).unwrap_or(U256::from_u64(5_000_000_000));
                self.base
                    .log_info(&format!("🔍 使用默认Gas价格: {}", default));
                default
            }
        }
    }

    // ───────────────────────────── buy / sell ─────────────────────────────

    /// JS-style inherent wrapper: buy throws (Err) on wallet/decimals gate.
    pub fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        self.try_buy_token(token_address, amount_in, options)
    }

    /// JS-style inherent wrapper: sell never throws (returns failure result).
    pub fn sell_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> TraderResult {
        self.sell_token_checked(token_address, amount_in, options)
    }

    /// Buy entry: wallet-missing and decimals-18 failure THROW (Err); internal
    /// failures return `{success:false}` (JS parity).
    pub fn try_buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        if self.base.wallet.is_none() {
            return Err("钱包未设置".to_string());
        }
        self.base.assert_decimals_18(token_address)?;
        Ok(self.buy_token_internal(token_address, amount_in, options))
    }

    fn buy_token_internal(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> TraderResult {
        let inner = (|| -> Result<TraderResult, String> {
            self.base
                .log_info(&format!("🛒 开始购买代币: {}", token_address));
            let bnb_amount_str = amount_in.js_display();
            self.base.log_info(&format!("💰 BNB 数量: {}", bnb_amount_str));
            let slippage = options.slippage.unwrap_or(self.default_slippage);
            let gas_limit = options.gas_limit.unwrap_or(self.default_gas_limit);
            let deadline = options.deadline.unwrap_or(self.default_deadline);

            let pair = self.discover_pair(token_address)?;
            let reserves = self.get_pair_reserves(&pair)?;
            let (wbnb_reserve, token_reserve) =
                if reserves.token0.to_lowercase() == self.contracts.wbnb.to_lowercase() {
                    (reserves.reserve0, reserves.reserve1)
                } else {
                    (reserves.reserve1, reserves.reserve0)
                };
            let amount_in_wei = parse_ether(&bnb_amount_str)?;
            let expected_out = Self::calculate_amount_out(
                &amount_in_wei,
                &wbnb_reserve,
                &token_reserve,
            )
            .ok_or_else(|| "calculateAmountOut overflow".to_string())?;
            let slippage_bps = pcs_slippage_bps(slippage)?;
            let amount_out_min = expected_out
                .mul_div_floor(&slippage_bps, &U256::from_u64(10_000))
                .ok_or_else(|| "amountOutMin overflow".to_string())?;
            let dec = self.get_token_decimals(token_address);
            let dec_u32 = Self::decimals_u32(&dec);
            self.base.log_info(&format!(
                "📊 预期输出: {} tokens",
                format_units(&expected_out, dec_u32)
            ));
            self.base.log_info(&format!(
                "📉 最小输出: {} tokens",
                format_units(&amount_out_min, dec_u32)
            ));
            let path = vec![WBNB_ADDRESS.to_string(), token_address.to_string()];
            let deadline_ts = deadline_u256(&self.base, deadline)?;
            let tx_data = abi::encode_swap_exact_eth_for_tokens(
                &amount_out_min,
                &path,
                &self.base.wallet_address().unwrap_or_default(),
                &deadline_ts,
            )?;
            let estimated_gas =
                self.safe_estimate_gas(None, PANCAKE_V2_ROUTER, &tx_data, amount_in_wei)?;
            let gas_price = self.get_optimal_gas_price();
            let buffered = estimated_gas
                .mul_div_floor(&U256::from_u64(120), &U256::from_u64(100))
                .unwrap_or(estimated_gas);
            let _ = gas_limit;
            let signer = match self.base.signer.as_ref() {
                Some(s) => s.clone(),
                None => return Err("钱包未设置".to_string()),
            };
            let tx = self
                .base
                .nonce_guard(
                    || {
                        signer.send_transaction(&SendTxRequest {
                            to: Some(PANCAKE_V2_ROUTER.to_string()),
                            value: Some(amount_in_wei),
                            data: Some(tx_data.clone()),
                            gas_limit: Some(buffered),
                            gas_price: Some(gas_price),
                        })
                    },
                    "交易",
                )
                .map_err(|e| e.message)?;
            self.base
                .log_info(&format!("📤 交易已发送: {}", tx.hash));
            self.base.log_info("⏳ 等待交易确认...");
            let receipt = self
                .base
                .deps
                .provider
                .wait_for_transaction(&tx.hash, 1, f64::INFINITY)
                .map_err(|e| e.message)?;
            if receipt.status == Some(1) {
                self.base
                    .log_info(&format!("✅ 交易成功! Gas 使用: {}", receipt.gas_used));
                let token_received = self.verify_token_transfer(&receipt, token_address);
                return Ok(TraderResult {
                    success: true,
                    tx_hash: Some(tx.hash.clone()),
                    amount_out: Some(expected_out.to_dec_string()),
                    amount_out_min: Some(amount_out_min.to_dec_string()),
                    gas_used: Some(receipt.gas_used.to_dec_string()),
                    token_received: Some(token_received),
                    error: None,
                    ..Default::default()
                });
            }
            Err("交易执行失败".to_string())
        })();
        match inner {
            Ok(r) => r,
            Err(msg) => {
                self.base.log_error(&format!("❌ 购买失败: {}", msg));
                TraderResult {
                    success: false,
                    tx_hash: None,
                    error: Some(msg),
                    ..Default::default()
                }
            }
        }
    }

    pub fn sell_token_checked(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> TraderResult {
        match self.sell_inner(token_address, amount_out, options) {
            Ok(r) => r,
            Err(msg) => {
                self.base.log_error(&format!("❌ 卖出失败: {}", msg));
                TraderResult {
                    success: false,
                    tx_hash: None,
                    error: Some(msg),
                    ..Default::default()
                }
            }
        }
    }

    fn sell_inner(
        &mut self,
        token_address: &str,
        token_amount: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        if self.base.wallet.is_none() {
            return Err("钱包未设置".to_string());
        }
        self.base.assert_decimals_18(token_address)?;
        let slippage = options.slippage.unwrap_or(self.default_slippage);
        let gas_limit = options.gas_limit.unwrap_or(self.default_gas_limit);
        let deadline = options.deadline.unwrap_or(self.default_deadline);
        let _ = gas_limit;

        self.base
            .log_info(&format!("💰 开始卖出代币: {}", token_address));
        self.base
            .log_info(&format!("🪙 代币数量: {}", token_amount.js_display()));

        let mut amount_in = match token_amount {
            AmountInput::Wei(v) => *v,
            AmountInput::Str(s) => parse_units(s, 18)?,
            AmountInput::Num(n) => {
                parse_units(&richer_core::js::js_number_to_string(*n), 18)?
            }
        };

        let wallet_addr = self.base.wallet_address().unwrap_or_default();
        self.base
            .log_info(&format!("🔍 钱包地址: {}", wallet_addr));
        if wallet_addr.is_empty() || wallet_addr.eq_ignore_ascii_case(ZERO_ADDRESS_LC) {
            self.base.log_warn("⚠️ 钱包地址异常，尝试重新设置...");
            let pk = self
                .base
                .config
                .get("privateKey")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            match pk {
                Some(key) if !key.is_empty() => {
                    self.set_wallet(&key)?;
                    let new_addr = self.base.wallet_address().unwrap_or_default();
                    self.base
                        .log_info(&format!("✅ 钱包重新设置完成，新地址: {}", new_addr));
                }
                _ => return Err("无法重新设置钱包：缺少私钥配置".to_string()),
            }
        }
        let wallet_addr = self.base.wallet_address().unwrap_or_default();

        let decimals = self.get_token_decimals(token_address);
        let decimals_u32 = Self::decimals_u32(&decimals);
        let token_balance = self.get_token_balance(token_address)?;
        self.base
            .log_info(&format!("💰 当前代币余额: {}", token_balance));
        let token_balance_bigint = parse_units(
            if token_balance.is_empty() {
                "0"
            } else {
                &token_balance
            },
            decimals_u32,
        )?;
        if amount_in > token_balance_bigint {
            let difference = amount_in
                .checked_sub(&token_balance_bigint)
                .unwrap_or(U256::ZERO);
            if difference > U256::ONE {
                let adjusted = if token_balance_bigint > U256::from_u64(1000) {
                    token_balance_bigint
                        .checked_sub(&U256::from_u64(1000))
                        .unwrap_or(U256::ZERO)
                } else {
                    token_balance_bigint
                };
                let adjusted_fmt = format_units(&adjusted, decimals_u32);
                self.base
                    .log_warn("⚠️ 代币余额略不足，自动调整交易金额:");
                self.base.log_warn(&format!(
                    "   原始请求: {}",
                    format_units(&amount_in, 18)
                ));
                self.base
                    .log_warn(&format!("   实际余额: {}", token_balance));
                self.base
                    .log_warn(&format!("   调整后: {}", adjusted_fmt));
                if !adjusted.is_zero() {
                    self.base
                        .log_info(&format!("✅ 使用调整后的交易金额: {}", adjusted_fmt));
                    amount_in = adjusted;
                } else {
                    return Err(format!(
                        "代币余额严重不足: 实际 {}, 差额 {}",
                        token_balance,
                        format_units(&difference, decimals_u32)
                    ));
                }
            } else {
                self.base.log_info("✅ 代币余额充足");
            }
        } else {
            self.base.log_info("✅ 代币余额充足");
        }

        let bnb_balance = self.get_bnb_balance()?;
        self.base
            .log_info(&format!("💰 当前BNB余额: {}", bnb_balance));
        let min_bnb = parse_ether("0.001")?;
        let bnb_parsed = parse_ether(if bnb_balance.is_empty() {
            "0"
        } else {
            &bnb_balance
        })
        .unwrap_or(U256::ZERO);
        if bnb_parsed < min_bnb {
            return Err(format!(
                "BNB余额不足以支付Gas: 当前 {}, 建议至少 0.001 BNB",
                bnb_balance
            ));
        }
        self.base.log_info("✅ BNB余额充足");

        let allowance_ok = self.ensure_allowance(token_address, &amount_in);
        if !allowance_ok {
            return Err("代币授权失败".to_string());
        }

        let route = self.resolve_route(
            token_address,
            Some(&amount_in),
            options.quote_address.as_deref(),
            options.quote_token.as_deref(),
        )?;
        let pair_reserves = self.get_pair_reserves(&route.pair)?;
        let token_reserve = if pair_reserves.token0.to_lowercase() == token_address.to_lowercase() {
            pair_reserves.reserve0
        } else {
            pair_reserves.reserve1
        };
        if token_reserve < amount_in {
            self.base.log_warn(&format!(
                "⚠️ 池子流动性可能不足: 储备 {}, 交易 {}",
                format_units(&token_reserve, decimals_u32),
                format_units(&amount_in, 18)
            ));
        }
        let path = route.sell_path.clone();
        let quote_amounts = self
            .router_get_amounts_out(&amount_in, &path)
            .map_err(|e| e.message)?;
        let expected_out = match quote_amounts.last().copied() {
            Some(v) => v,
            None => return Err("getAmountsOut 返回空数组".to_string()),
        };
        let slippage_bps = pcs_slippage_bps(slippage)?;
        let bps_times_96 = slippage_bps
            .checked_mul(&U256::from_u64(96))
            .ok_or_else(|| "slippage overflow".to_string())?;
        let amount_out_min = expected_out
            .mul_div_floor(&bps_times_96, &U256::from_u64(1_000_000))
            .ok_or_else(|| "amountOutMin overflow".to_string())?;
        self.base.log_info(&format!(
            "📊 预期 BNB 输出: {}",
            format_ether(&expected_out)
        ));
        self.base.log_info(&format!(
            "📉 最小 BNB 输出: {}",
            format_ether(&amount_out_min)
        ));
        let deadline_ts = deadline_u256(&self.base, deadline)?;
        self.base.log_info("🔍 进行交易前验证...");
        self.pre_transaction_validation(token_address, &amount_in, PANCAKE_V2_ROUTER)?;

        let bnb_before = self
            .base
            .deps
            .provider
            .get_balance(&wallet_addr)
            .map_err(|e| e.message)?;
        let swap_data = abi::encode_swap_exact_tokens_for_eth_supporting(
            &amount_in,
            &amount_out_min,
            &path,
            &wallet_addr,
            &deadline_ts,
        )?;
        let estimated_gas = self.safe_estimate_gas(
            Some(&wallet_addr),
            PANCAKE_V2_ROUTER,
            &swap_data,
            U256::ZERO,
        )?;
        let gas_price = self.get_optimal_gas_price();
        let buffered = estimated_gas
            .mul_div_floor(&U256::from_u64(120), &U256::from_u64(100))
            .unwrap_or(estimated_gas);
        let signer = match self.base.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err("钱包未设置".to_string()),
        };
        let tx = self
            .base
            .nonce_guard(
                || {
                    signer.send_transaction(&SendTxRequest {
                        to: Some(PANCAKE_V2_ROUTER.to_string()),
                        value: None,
                        data: Some(swap_data.clone()),
                        gas_limit: Some(buffered),
                        gas_price: Some(gas_price),
                    })
                },
                "交易",
            )
            .map_err(|e| e.message)?;
        self.base
            .log_info(&format!("📤 交易已发送: {}", tx.hash));
        self.base.log_info("⏳ 等待交易确认...");
        let receipt = self
            .base
            .deps
            .provider
            .wait_for_transaction(&tx.hash, 1, f64::INFINITY)
            .map_err(|e| e.message)?;
        if receipt.status == Some(1) {
            self.base
                .log_info(&format!("✅ 交易成功! Gas 使用: {}", receipt.gas_used));
            let bnb_after = self
                .base
                .deps
                .provider
                .get_balance(&wallet_addr)
                .map_err(|e| e.message)?;
            let eff_gas_price = receipt
                .gas_price
                .filter(|v| !v.is_zero())
                .unwrap_or(gas_price);
            let gas_cost = receipt
                .gas_used
                .checked_mul(&eff_gas_price)
                .unwrap_or(U256::ZERO);
            let diff = if bnb_after >= bnb_before {
                bnb_after.checked_sub(&bnb_before).unwrap_or(U256::ZERO)
            } else {
                U256::ZERO
            };
            let actual = diff.checked_add(&gas_cost).unwrap_or(diff);
            Ok(TraderResult {
                success: true,
                tx_hash: Some(tx.hash.clone()),
                amount_out: Some(expected_out.to_dec_string()),
                amount_out_min: Some(amount_out_min.to_dec_string()),
                actual_received: Some(format_ether(&actual)),
                gas_used: Some(receipt.gas_used.to_dec_string()),
                error: None,
                ..Default::default()
            })
        } else {
            Err("交易执行失败".to_string())
        }
    }

    pub fn pre_transaction_validation(
        &mut self,
        token_address: &str,
        amount: &U256,
        _spender: &str,
    ) -> Result<(), String> {
        let inner = (|| -> Result<(), String> {
            self.base.log_info("🔍 执行交易前验证...");
            let current_allowance = self.check_allowance(token_address)?;
            self.base.log_info(&format!(
                "🔍 交易前授权检查: {}",
                current_allowance
            ));
            if current_allowance < *amount {
                return Err(format!(
                    "交易前授权验证失败: 需要 {}, 当前 {}",
                    amount, current_allowance
                ));
            }
            // ethers v6 Contract has no `callStatic` → JS returns right after
            // the allowance check (paused check is swallowed; no simulation).
            self.base.log_warn("⚠️ 合约实例没有callStatic方法，跳过模拟验证");
            self.base.log_info("✅ 跳过模拟验证，继续交易流程");
            Ok(())
        })();
        match inner {
            Ok(()) => Ok(()),
            Err(msg) => {
                self.base
                    .log_error(&format!("❌ 交易前验证失败: {}", msg));
                Err(msg)
            }
        }
    }

    pub fn verify_token_transfer(
        &mut self,
        receipt: &crate::r#abstract::live::adapters::TxReceipt,
        token_address: &str,
    ) -> bool {
        let inner = (|| -> Result<bool, String> {
            let decimals = self.get_token_decimals(token_address);
            let dec_u32 = Self::decimals_u32(&decimals);
            let wallet_addr = self.base.wallet_address().unwrap_or_default();
            for log in &receipt.logs {
                if log.address.to_lowercase() != token_address.to_lowercase() {
                    continue;
                }
                let topic0 = log.topics.first().map(|s| s.as_str()).unwrap_or("");
                if topic0 != TRANSFER_TOPIC {
                    continue;
                }
                let amount = u256_from_be_bytes(&log.data);
                let topic2 = match log.topics.get(2) {
                    Some(t) => t,
                    None => continue,
                };
                let last40: String = {
                    let chars: Vec<char> = topic2.chars().collect();
                    if chars.len() < 40 {
                        topic2.clone()
                    } else {
                        chars[chars.len() - 40..].iter().collect()
                    }
                };
                let recipient = format!("0x{}", last40);
                if recipient.to_lowercase() == wallet_addr.to_lowercase() && !amount.is_zero() {
                    self.base.log_info(&format!(
                        "✅ 确认收到代币: {}",
                        format_units(&amount, dec_u32)
                    ));
                    return Ok(true);
                }
            }
            self.base.log_warn("⚠️ 未检测到代币转账记录");
            Ok(false)
        })();
        match inner {
            Ok(v) => v,
            Err(msg) => {
                self.base
                    .log_error(&format!("验证代币转账失败: {}", msg));
                false
            }
        }
    }

    pub fn get_token_price(&mut self, token_address: &str) -> String {
        let inner = (|| -> Result<String, String> {
            let pair = self.discover_pair(token_address)?;
            let reserves = self.get_pair_reserves(&pair)?;
            let (wbnb_reserve, token_reserve) =
                if reserves.token0.to_lowercase() == self.contracts.wbnb.to_lowercase() {
                    (reserves.reserve0, reserves.reserve1)
                } else {
                    (reserves.reserve1, reserves.reserve0)
                };
            let decimals = self.get_token_decimals(token_address);
            let dec_u32 = Self::decimals_u32(&decimals);
            let one_token = parse_units("1", dec_u32)?;
            let bnb_amount = Self::calculate_amount_in(&one_token, &token_reserve, &wbnb_reserve)
                .ok_or_else(|| "calculateAmountIn overflow".to_string())?;
            Ok(format_ether(&bnb_amount))
        })();
        match inner {
            Ok(v) => v,
            Err(msg) => {
                self.base
                    .log_error(&format!("获取代币价格失败: {}", msg));
                "0".to_string()
            }
        }
    }

    pub fn check_liquidity(&mut self, token_address: &str, amount: &str, is_buy: bool) -> Value {
        let inner = (|| -> Result<bool, String> {
            let pair = self.discover_pair(token_address)?;
            let reserves = self.get_pair_reserves(&pair)?;
            let reserve = if is_buy {
                if reserves.token0.to_lowercase() == token_address.to_lowercase() {
                    reserves.reserve0
                } else {
                    reserves.reserve1
                }
            } else if reserves.token0.to_lowercase() == WBNB_ADDRESS.to_lowercase() {
                reserves.reserve0
            } else {
                reserves.reserve1
            };
            let threshold = reserve.to_f64_lossy() * 0.1;
            let trade_amount = if is_buy {
                let decimals = self.get_token_decimals(token_address);
                parse_units(amount, Self::decimals_u32(&decimals))?
            } else {
                parse_ether(amount)?
            };
            Ok(trade_amount.to_f64_lossy() < threshold)
        })();
        match inner {
            Ok(v) => Value::Bool(v),
            Err(msg) => {
                self.base
                    .log_error(&format!("检查流动性失败: {}", msg));
                Value::Bool(false)
            }
        }
    }

    pub fn get_info(&self) -> Value {
        let mut v = self.base.get_info();
        if let Some(obj) = v.as_object_mut() {
            obj.insert(
                "contracts".to_string(),
                json!({
                    "router": self.contracts.router,
                    "factory": self.contracts.factory,
                    "wbnb": self.contracts.wbnb
                }),
            );
            obj.insert("type".to_string(), json!("PancakeSwap V2"));
            obj.insert(
                "description".to_string(),
                json!("Constant product AMM with simple liquidity pools"),
            );
        }
        v
    }
}

impl ITrader for PancakeSwapV2Trader {
    fn base(&self) -> &BaseTrader {
        &self.base
    }
    fn base_mut(&mut self) -> &mut BaseTrader {
        &mut self.base
    }
    fn kind(&self) -> &'static str {
        "pancakeswap-v2"
    }
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        PancakeSwapV2Trader::set_wallet(self, private_key)
    }
    fn check_liquidity(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        flag: bool,
    ) -> Value {
        PancakeSwapV2Trader::check_liquidity(self, token_address, &amount_in.js_display(), flag)
    }
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        self.try_buy_token(token_address, amount_in, options)
    }
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        Ok(self.sell_token_checked(token_address, amount_out, options))
    }
    fn get_token_price(&mut self, token_address: &str) -> String {
        PancakeSwapV2Trader::get_token_price(self, token_address)
    }
    fn get_info(&self) -> Value {
        PancakeSwapV2Trader::get_info(self)
    }
}

fn pcs_slippage_bps(slippage: f64) -> Result<U256, String> {
    let f = richer_core::jsnum::floor((1.0 - slippage) * 10000.0);
    if !f.is_finite() || f < 0.0 {
        return Err(format!(
            "invalid slippage: {}",
            richer_core::js::js_number_to_string(slippage)
        ));
    }
    Ok(U256::from_u64(f as u64))
}

fn deadline_u256(base: &BaseTrader, deadline: f64) -> Result<U256, String> {
    let now_s = richer_core::jsnum::floor(base.deps.clock.now_ms() / 1000.0);
    let ts = now_s + deadline;
    if !ts.is_finite() || ts < 0.0 {
        return Err("invalid deadline".to_string());
    }
    Ok(U256::from_u64(ts as u64))
}

fn u256_from_be_bytes(bytes: &[u8]) -> U256 {
    if bytes.is_empty() {
        return U256::ZERO;
    }
    let hex = hex_encode_lower(bytes);
    U256::from_hex_str(&hex).unwrap_or(U256::ZERO)
}

pub fn _format_hex(data: &[u8]) -> String {
    hex_encode_lower(data)
}
