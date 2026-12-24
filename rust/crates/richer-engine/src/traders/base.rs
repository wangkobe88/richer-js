//! `BaseTrader` core (traders-live §4.2): config, wallet/signer sharing, nonce
//! guard/recovery, decimals=18 guard, balance-settle re-read, pre-approve,
//! gas helpers and misc utility methods.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::r#abstract::live::adapters::{
    AddressCodec, ChainRpc, LatencySink, LiveClock, RpcError, ThreeArgLogger, TxReceipt,
    TxResponse, Wallet, WalletFactory,
};
use crate::traders::abi;
use crate::traders::approve::{await_approve_receipt, PreApproveTracker};
use crate::traders::config::{validate_and_merge_config, BaseSettings};
use crate::traders::fast_nonce::{FastLegacyNonceManager, SendTxRequest};
use crate::traders::gas::{resolve_gas_limit, resolve_gas_price, GasPriceParams};
use crate::traders::receipt::{await_receipt, ReceiptRuntime, ReceiptTunables};
use crate::traders::uint::{format_ether, format_units, parse_units, U256};
use crate::traders::util::{hex_decode, hex_encode_lower, keccak256, short_addr};
use crate::traits::LogLevel;

/// Dependencies injected into every trader instance.
#[derive(Clone)]
pub struct TraderDeps {
    pub provider: Arc<dyn ChainRpc>,
    pub recovery_providers: Vec<Arc<dyn ChainRpc>>,
    pub clock: Arc<dyn LiveClock>,
    pub logger: Arc<dyn ThreeArgLogger>,
    pub latency: Arc<dyn LatencySink>,
    pub address_codec: Arc<dyn AddressCodec>,
    pub wallet_factory: Arc<dyn WalletFactory>,
}

impl TraderDeps {
    pub fn new(
        provider: Arc<dyn ChainRpc>,
        clock: Arc<dyn LiveClock>,
        logger: Arc<dyn ThreeArgLogger>,
        latency: Arc<dyn LatencySink>,
        address_codec: Arc<dyn AddressCodec>,
        wallet_factory: Arc<dyn WalletFactory>,
    ) -> Self {
        Self {
            provider,
            recovery_providers: Vec::new(),
            clock,
            logger,
            latency,
            address_codec,
            wallet_factory,
        }
    }
    pub fn with_recovery_providers(mut self, providers: Vec<Arc<dyn ChainRpc>>) -> Self {
        self.recovery_providers = providers;
        self
    }
}

#[derive(Debug, Clone, Default)]
pub struct PreApproveOptions {
    pub max_gas_price: Option<f64>,
    pub gas_limit: Option<U256>,
}

#[derive(Clone)]
pub struct BaseTrader {
    pub config: Value,
    pub settings: BaseSettings,
    pub deps: TraderDeps,
    pub module: String,
    pub experiment_id: Option<String>,
    pub tx_seen: Option<Arc<dyn crate::r#abstract::live::adapters::TxSeenSource>>,
    pub tunables: ReceiptTunables,
    pub balance_settle_retry_ms: Option<f64>,
    pub balance_settle_poll_ms: Option<f64>,
    pub wallet: Option<Arc<dyn Wallet>>,
    pub wallet_private_key: Option<String>,
    pub signer: Option<Arc<FastLegacyNonceManager>>,
    pub token_decimals_cache: HashMap<String, i64>,
    pub approve_tracker: Arc<PreApproveTracker>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ProbeNonceResult {
    /// `_errorRawTx` found no raw (JS undefined).
    Undefined,
    /// Polled all endpoints and did not see the tx (JS null).
    NotFound,
    Found(TxResponse),
}

impl BaseTrader {
    pub fn new(config: &Value, deps: TraderDeps, module: &str, config_extra: Option<Value>) -> Self {
        let merged_base = validate_and_merge_config(config);
        let merged = if let Some(extra) = config_extra {
            crate::traders::config::deep_merge(&extra, &merged_base)
        } else {
            merged_base
        };
        let settings = BaseSettings::from_merged(&merged);
        Self {
            config: merged,
            settings,
            deps,
            module: module.to_string(),
            experiment_id: None,
            tx_seen: None,
            tunables: ReceiptTunables::default(),
            balance_settle_retry_ms: None,
            balance_settle_poll_ms: None,
            wallet: None,
            wallet_private_key: None,
            signer: None,
            token_decimals_cache: HashMap::new(),
            approve_tracker: Arc::new(PreApproveTracker::new()),
        }
    }

    pub fn exp_id(&self) -> String {
        self.experiment_id
            .clone()
            .unwrap_or_else(|| "trader".to_string())
    }

    pub fn set_logger(&mut self, logger: Arc<dyn ThreeArgLogger>, experiment_id: Option<String>) {
        self.deps.logger = logger;
        self.experiment_id = experiment_id;
    }

    pub fn set_tx_seen_signal(&mut self, source: Option<Arc<dyn crate::r#abstract::live::adapters::TxSeenSource>>) {
        self.tx_seen = source;
    }

    pub fn log_at(&self, level: LogLevel, message: &str) {
        let exp = self.exp_id();
        match level {
            LogLevel::Error => self.deps.logger.error(&exp, &self.module, message),
            LogLevel::Warn => self.deps.logger.warn(&exp, &self.module, message),
            LogLevel::Debug => self.deps.logger.debug(&exp, &self.module, message),
            LogLevel::Info => self.deps.logger.info(&exp, &self.module, message),
        }
    }

    /// Trader `log(message, type='info')` (`error`/`success`/`warning`).
    pub fn log(&self, message: &str, kind: &str) {
        let level = match kind {
            "error" => LogLevel::Error,
            "warning" => LogLevel::Warn,
            _ => LogLevel::Info,
        };
        self.log_at(level, message);
    }

    pub fn log_info(&self, message: &str) {
        self.log_at(LogLevel::Info, message);
    }
    pub fn log_warn(&self, message: &str) {
        self.log_at(LogLevel::Warn, message);
    }
    pub fn log_error(&self, message: &str) {
        self.log_at(LogLevel::Error, message);
    }

    pub fn log_emit_fn(&self) -> impl Fn(LogLevel, &str) + '_ {
        let logger = self.deps.logger.clone();
        let exp = self.exp_id();
        let module = self.module.clone();
        move |level: LogLevel, msg: &str| match level {
            LogLevel::Error => logger.error(&exp, &module, msg),
            LogLevel::Warn => logger.warn(&exp, &module, msg),
            LogLevel::Debug => logger.debug(&exp, &module, msg),
            LogLevel::Info => logger.info(&exp, &module, msg),
        }
    }

    pub fn mark_latency(&self, token_address: &str, name: &str) {
        let at = self.deps.clock.now_ms();
        self.deps.latency.mark_active(token_address, name, at);
    }

    pub fn wallet_address(&self) -> Option<String> {
        self.wallet.as_ref().map(|w| w.address())
    }
    pub fn wallet_private_key(&self) -> Option<String> {
        self.wallet_private_key.clone()
    }
    pub fn network_rpc_url(&self) -> String {
        self.settings.rpc_url.clone()
    }
    pub fn provider(&self) -> Arc<dyn ChainRpc> {
        self.deps.provider.clone()
    }
    pub fn signer(&self) -> Option<Arc<FastLegacyNonceManager>> {
        self.signer.clone()
    }

    // ───────────────────────────── wallet / signer ─────────────────────────────

    pub fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        if private_key.is_empty() {
            return Err("Failed to set wallet: Private key is required and must be a string".to_string());
        }
        let pk = if private_key.starts_with("0x") {
            private_key.to_string()
        } else {
            format!("0x{}", private_key)
        };
        if pk.len() != 66 {
            return Err("Failed to set wallet: Invalid private key length".to_string());
        }
        if let Err(e) = self.deps.address_codec.parse_private_key(&pk) {
            return Err(format!("Failed to set wallet: {}", e));
        }
        let wallet = match self.deps.wallet_factory.create(&pk, self.deps.provider.clone()) {
            Ok(w) => w,
            Err(e) => return Err(format!("Failed to set wallet: {}", e)),
        };
        let signer = match FastLegacyNonceManager::new(
            wallet.clone(),
            self.deps.provider.clone(),
            self.deps.clock.clone(),
            self.settings.chain_id,
        ) {
            Ok(s) => Arc::new(s),
            Err(e) => return Err(format!("Failed to set wallet: {}", e)),
        };
        let addr = wallet.address();
        self.wallet = Some(wallet);
        self.wallet_private_key = Some(pk);
        self.signer = Some(signer);
        self.log_info(&format!("👛 Wallet set: {}", addr));
        self.verify_wallet_connection();
        Ok(())
    }

    pub fn share_signer_from(&mut self, other: &BaseTrader) -> Result<(), String> {
        match (other.wallet.as_ref(), other.signer.as_ref()) {
            (Some(w), Some(s)) => {
                self.wallet = Some(w.clone());
                self.signer = Some(s.clone());
                self.wallet_private_key = other.wallet_private_key.clone();
                Ok(())
            }
            _ => Err("shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）".to_string()),
        }
    }

    pub fn verify_wallet_connection(&self) {
        let addr = match self.wallet.as_ref() {
            Some(w) => w.address(),
            None => return,
        };
        match self.deps.provider.get_balance(&addr) {
            Ok(bal) => self.log_info(&format!("💰 Wallet balance: {} BNB", format_ether(&bal))),
            Err(e) => self.log_warn(&format!(
                "⚠️ {}: Could not verify wallet connection: {}",
                self.module, e.message
            )),
        }
    }

    pub fn get_bnb_balance(&self) -> Result<String, String> {
        let addr = match self.wallet.as_ref() {
            Some(w) => w.address(),
            None => return Err("Wallet not set. Please call setWallet() first.".to_string()),
        };
        match self.deps.provider.get_balance(&addr) {
            Ok(bal) => Ok(format_ether(&bal)),
            Err(e) => Err(format!("Failed to get BNB balance: {}", e.message)),
        }
    }

    pub fn get_native_balance(&self) -> Result<String, String> {
        self.get_bnb_balance()
    }

    // ───────────────────────────── nonce guard / recovery ─────────────────────────────

    pub fn is_nonce_error(message: &str) -> bool {
        let m = message.to_lowercase();
        m.contains("nonce too low")
            || m.contains("nonce has already been used")
            || m.contains("replacement transaction")
            || m.contains("incorrect nonce")
    }

    pub fn is_already_known_error(message: &str) -> bool {
        message.to_lowercase().contains("already known")
    }

    pub fn error_raw_tx(error: &RpcError) -> Option<String> {
        error.raw_tx_candidate()
    }

    fn raw_tx_hash(raw_hex: &str) -> Option<String> {
        let bytes = hex_decode(raw_hex).ok()?;
        let h = keccak256(&bytes);
        Some(format!("0x{}", hex_encode_lower(&h)))
    }

    pub fn recovery_providers(&self) -> Vec<Arc<dyn ChainRpc>> {
        let mut v = vec![self.deps.provider.clone()];
        v.extend(self.deps.recovery_providers.iter().cloned());
        v
    }

    /// `_pollTxResponse(hash, label, context)` — 12 rounds × 500ms across all
    /// providers; returns None on exhaustion (logs warning).
    pub fn poll_tx_response(&self, hash: &str, label: &str, context: &str) -> Option<TxResponse> {
        let providers = self.recovery_providers();
        for _ in 0..12 {
            for p in &providers {
                if let Ok(Some(tx)) = p.get_transaction(hash) {
                    return Some(tx);
                }
            }
            self.deps.clock.sleep_ms(500.0);
        }
        let prefix = if context.is_empty() { label } else { context };
        self.log_warn(&format!(
            "{}取证轮询超时：tx {} 全部端点未见",
            prefix, hash
        ));
        None
    }

    fn recover_tx_from_already_known(&self, error: &RpcError, label: &str) -> Option<TxResponse> {
        let raw = Self::error_raw_tx(error)?;
        let hash = Self::raw_tx_hash(&raw)?;
        self.log_warn(&format!(
            "already known=已在 mempool：恢复 {} tx {} 追踪回执（不重签不重发）",
            label, hash
        ));
        self.poll_tx_response(&hash, label, "")
    }

    fn probe_nonce_error_tx(&self, error: &RpcError, label: &str) -> ProbeNonceResult {
        let raw = match Self::error_raw_tx(error) {
            Some(r) => r,
            None => return ProbeNonceResult::Undefined,
        };
        let hash = match Self::raw_tx_hash(&raw) {
            Some(h) => h,
            None => return ProbeNonceResult::Undefined,
        };
        match self.poll_tx_response(&hash, label, "nonce 错误") {
            Some(tx) => ProbeNonceResult::Found(tx),
            None => ProbeNonceResult::NotFound,
        }
    }

    /// `_nonceGuard(fn, label)`.
    pub fn nonce_guard<F>(&self, mut f: F, label: &str) -> Result<TxResponse, RpcError>
    where
        F: FnMut() -> Result<TxResponse, RpcError>,
    {
        match f() {
            Ok(tx) => Ok(tx),
            Err(error) => {
                if Self::is_already_known_error(&error.message) {
                    if let Some(tx) = self.recover_tx_from_already_known(&error, label) {
                        return Ok(tx);
                    }
                    return Err(error);
                }
                if !Self::is_nonce_error(&error.message) {
                    return Err(error);
                }
                match self.probe_nonce_error_tx(&error, label) {
                    ProbeNonceResult::Undefined => {
                        self.log_warn(&format!(
                            "nonce 错误但无法提取首发 raw（无法证明未上链），fail-closed 不重试: {}",
                            error.message
                        ));
                        Err(error)
                    }
                    ProbeNonceResult::Found(tx) => {
                        self.log_warn(&format!(
                            "nonce 错误但首发 tx {} 已在链上/入池（已执行或待打包）：恢复追踪，不重发（重发=nonce+1 双卖）",
                            tx.hash
                        ));
                        Ok(tx)
                    }
                    ProbeNonceResult::NotFound => {
                        self.log_warn(&format!(
                            "🔁 {}: nonce 冲突拒收（首发确认未上链），reset 后重试一次",
                            self.module
                        ));
                        if let Some(s) = &self.signer {
                            s.reset();
                        }
                        f()
                    }
                }
            }
        }
    }

    // ───────────────────────────── gas ─────────────────────────────

    pub fn gas_price_params(&self) -> GasPriceParams {
        GasPriceParams {
            class_name: self.module.clone(),
            gas_strategy: self.settings.gas_strategy.clone(),
            gas_bid_multiplier: self.settings.gas_bid_multiplier,
            gas_bid_min_gwei: self.settings.gas_bid_min_gwei,
            trading_max_gas_price: self.settings.max_gas_price,
        }
    }

    pub fn resolve_gas_price(&self, max_gas_price_gwei: Option<f64>) -> Result<U256, String> {
        let emit = self.log_emit_fn();
        let mut emit_fn = emit;
        resolve_gas_price(
            self.deps.provider.as_ref(),
            &self.gas_price_params(),
            max_gas_price_gwei,
            &mut emit_fn,
        )
    }

    pub fn resolve_gas_limit(
        &self,
        tx_to: &str,
        tx_data: &[u8],
        tx_value: &U256,
        fallback_limit: U256,
        hard_cap_limit: U256,
    ) -> U256 {
        let from = self.wallet_address().unwrap_or_default();
        let emit = self.log_emit_fn();
        let mut emit_fn = emit;
        resolve_gas_limit(
            self.deps.provider.as_ref(),
            &from,
            tx_to,
            tx_data,
            tx_value,
            fallback_limit,
            hard_cap_limit,
            &self.settings.gas_limit_strategy,
            &mut emit_fn,
        )
    }

    // ───────────────────────────── token decimals / balance helpers ─────────────────────────────

    pub fn assert_decimals_18(&mut self, token_address: &str) -> Result<i64, String> {
        let addr = self.deps.address_codec.get_address(token_address)?;
        if let Some(dec) = self.token_decimals_cache.get(&addr).copied() {
            if dec != 18 {
                return Err(format!(
                    "代币 decimals={} ≠ 18（全链按 18 假设换算，拒绝交易防数量错乱）: {}",
                    dec, addr
                ));
            }
            return Ok(18);
        }
        let data = abi::encode_decimals();
        let result = match self.deps.provider.call(&addr, &data, None) {
            Ok(bytes) => bytes,
            Err(e) => {
                return Err(format!(
                    "decimals 查询失败（fail-closed 拒绝交易）: {} {}",
                    addr, e.message
                ))
            }
        };
        let dec = match abi::decode_u8_at(&result, 0) {
            Ok(v) => v as i64,
            Err(e) => {
                return Err(format!(
                    "decimals 查询失败（fail-closed 拒绝交易）: {} {}",
                    addr, e
                ))
            }
        };
        self.token_decimals_cache.insert(addr.clone(), dec);
        if dec != 18 {
            return Err(format!(
                "代币 decimals={} ≠ 18（全链按 18 假设换算，拒绝交易防数量错乱）: {}",
                dec, addr
            ));
        }
        Ok(18)
    }

    pub fn erc20_balance_of(&self, token_address: &str, owner: &str) -> Result<U256, RpcError> {
        let data = abi::encode_balance_of(owner).map_err(RpcError::new)?;
        let out = self.deps.provider.call(token_address, &data, None)?;
        abi::decode_u256_at(&out, 0).map_err(RpcError::new)
    }

    pub fn erc20_allowance(
        &self,
        token_address: &str,
        owner: &str,
        spender: &str,
    ) -> Result<U256, RpcError> {
        let data = abi::encode_allowance(owner, spender).map_err(RpcError::new)?;
        let out = self.deps.provider.call(token_address, &data, None)?;
        abi::decode_u256_at(&out, 0).map_err(RpcError::new)
    }

    /// `_settleBalanceRead(readAfter, isOk, label)`.
    pub fn settle_balance_read<R, K>(
        &self,
        mut read_after: R,
        is_ok: K,
        label: &str,
    ) -> Result<U256, String>
    where
        R: FnMut() -> Result<U256, String>,
        K: Fn(&U256) -> bool,
    {
        let mut after = read_after()?;
        if is_ok(&after) {
            return Ok(after);
        }
        let budget_ms = self.balance_settle_retry_ms.unwrap_or(1500.0);
        let interval_ms = self.balance_settle_poll_ms.unwrap_or(150.0);
        self.log_warn(&format!(
            "⚠️ {} 读零疑似 RPC 滞后，{}ms 间隔重读（总预算 {}ms）",
            label,
            richer_core::js::js_number_to_string(interval_ms),
            richer_core::js::js_number_to_string(budget_ms)
        ));
        let deadline = self.deps.clock.now_ms() + budget_ms;
        loop {
            let remain = deadline - self.deps.clock.now_ms();
            let wait_ms = if remain < 0.0 {
                0.0
            } else if interval_ms < remain {
                interval_ms
            } else {
                remain
            };
            if wait_ms > 0.0 {
                self.deps.clock.sleep_ms(wait_ms);
            }
            after = read_after()?;
            if is_ok(&after) {
                return Ok(after);
            }
            if !(self.deps.clock.now_ms() < deadline) {
                break;
            }
        }
        self.log_error(&format!(
            "❌ {} 重读仍无效（after={}），原始值保留交引擎估算兜底",
            label, after
        ));
        Ok(after)
    }

    // ───────────────────────────── receipts / approve ─────────────────────────────

    pub fn with_receipt_emit<F, T>(&self, f: F) -> T
    where
        F: FnOnce(&mut dyn FnMut(LogLevel, &str), &dyn Fn()) -> T,
    {
        let logger = self.deps.logger.clone();
        let exp = self.exp_id();
        let module = self.module.clone();
        let mut emit = move |level: LogLevel, msg: &str| match level {
            LogLevel::Error => logger.error(&exp, &module, msg),
            LogLevel::Warn => logger.warn(&exp, &module, msg),
            LogLevel::Debug => logger.debug(&exp, &module, msg),
            LogLevel::Info => logger.info(&exp, &module, msg),
        };
        let signer = self.signer.clone();
        let on_reset = move || {
            if let Some(s) = &signer {
                s.reset();
            }
        };
        let emit_ref: &mut dyn FnMut(LogLevel, &str) = &mut emit;
        f(emit_ref, &on_reset)
    }

    pub fn await_receipt(&self, tx_hash: &str, label: &str) -> Result<TxReceipt, String> {
        let tx_seen = self.tx_seen.clone();
        let tunables = self.tunables;
        self.with_receipt_emit(|emit, on_reset| {
            let mut runtime = ReceiptRuntime {
                provider: self.deps.provider.as_ref(),
                tx_seen: tx_seen.as_deref(),
                clock: self.deps.clock.as_ref(),
                tunables,
                on_reset,
                emit,
            };
            await_receipt(&mut runtime, tx_hash, label)
        })
    }

    pub fn await_approve_receipt(&self, tx_hash: &str, label: &str) -> Result<TxReceipt, String> {
        let tx_seen = self.tx_seen.clone();
        let tunables = self.tunables;
        self.with_receipt_emit(|emit, on_reset| {
            let mut runtime = ReceiptRuntime {
                provider: self.deps.provider.as_ref(),
                tx_seen: tx_seen.as_deref(),
                clock: self.deps.clock.as_ref(),
                tunables,
                on_reset,
                emit,
            };
            await_approve_receipt(self.deps.provider.as_ref(), &mut runtime, tx_hash, label)
        })
    }

    /// Send an ERC20 `approve(spender, MaxUint256)` via the shared signer with
    /// explicit gas + `_nonceGuard`.
    pub fn send_approve(
        &self,
        token_address: &str,
        spender: &str,
        gas_limit: U256,
        gas_price: U256,
    ) -> Result<TxResponse, RpcError> {
        let data = abi::encode_approve(spender, &U256::max_value()).map_err(RpcError::new)?;
        let signer = match self.signer.as_ref() {
            Some(s) => s.clone(),
            None => return Err(RpcError::new("钱包未初始化")),
        };
        // signer identity for guard (cloned Arc)
        let closure_signer = signer.clone();
        let token = token_address.to_string();
        self.nonce_guard(
            move || {
                closure_signer.send_transaction(&SendTxRequest {
                    to: Some(token.clone()),
                    value: None,
                    data: Some(data.clone()),
                    gas_limit: Some(gas_limit),
                    gas_price: Some(gas_price),
                })
            },
            "approve",
        )
    }

    /// `_startPreApprove(tokenAddress, spender, options)` — fire-and-forget
    /// background job (JS async IIFE): returns immediately, never rejects;
    /// same `(token, spender)` joins the same in-flight job (one approve).
    /// Internal failures are caught and logged as warnings.
    pub fn start_pre_approve(
        &mut self,
        token_address: &str,
        spender: &str,
        options: &PreApproveOptions,
    ) -> Result<(), String> {
        let addr = self.deps.address_codec.get_address(token_address)?;
        let spender_addr = self.deps.address_codec.get_address(spender)?;
        let (owner, job) = self.approve_tracker.begin_job(&addr, &spender_addr);
        if !owner {
            // in-flight join: same promise, one approve
            return Ok(());
        }
        let runner = self.clone();
        let opts = options.clone();
        let tracker = self.approve_tracker.clone();
        let addr_t = addr.clone();
        let spender_t = spender_addr.clone();
        std::thread::spawn(move || {
            let t0 = runner.deps.clock.now_ms();
            let result = runner.run_pre_approve(&addr_t, &spender_t, &opts);
            match result {
                Ok(true) => {
                    let elapsed = runner.deps.clock.now_ms() - t0;
                    runner.log_info(&format!(
                        "✅ 预授权完成 | {}… | 耗时 {}ms",
                        short_addr(&addr_t),
                        richer_core::js::js_number_to_string(elapsed)
                    ));
                }
                Ok(false) => {}
                Err(msg) => {
                    runner.log_warn(&format!(
                        "⚠️ 预授权失败（不影响持仓，卖出时走同步补授权）| {}… {}",
                        short_addr(&addr_t),
                        msg
                    ));
                }
            }
            tracker.finish_job(&addr_t, &spender_t, &job);
        });
        Ok(())
    }

    fn run_pre_approve(
        &self,
        addr: &str,
        spender: &str,
        options: &PreApproveOptions,
    ) -> Result<bool, String> {
        let wallet = match self.wallet.as_ref() {
            Some(w) => w.clone(),
            None => return Err("钱包未初始化".to_string()),
        };
        if self.signer.is_none() {
            return Err("钱包未初始化".to_string());
        }
        let allowance = self
            .erc20_allowance(addr, &wallet.address(), spender)
            .map_err(|e| e.message)?;
        if allowance >= U256::max_value() {
            return Ok(false);
        }
        let gas_price = self
            .resolve_gas_price(options.max_gas_price)
            .map_err(|e| format!("gasPrice 解析失败: {}", e))?;
        let approve_data = abi::encode_approve(spender, &U256::max_value()).map_err(|e| e)?;
        let gas_limit = self.resolve_gas_limit(
            addr,
            &approve_data,
            &U256::ZERO,
            options.gas_limit.unwrap_or(U256::from_u64(100_000)),
            U256::from_u64(500_000),
        );
        self.log_info(&format!(
            "预授权（MaxUint256 一次授权，买入后后台）: {}… → {}…",
            short_addr(addr),
            short_addr(spender)
        ));
        let tx = self
            .send_approve(addr, spender, gas_limit, gas_price)
            .map_err(|e| e.message)?;
        self.await_approve_receipt(&tx.hash, "预授权")
            .map_err(|e| e)?;
        Ok(true)
    }

    /// In sell paths: await/join any in-flight background pre-approve for
    /// this `(token, spender)` (JS `if (inflightApprove) await inflightApprove`).
    /// Returns true when an in-flight job was joined and awaited.
    pub fn join_pre_approve_if_in_flight(&self, token_address: &str, spender: &str) -> bool {
        self.approve_tracker.wait_job(token_address, spender)
    }

    // ───────────────────────────── misc utilities (parity) ─────────────────────────────

    pub fn calculate_recommended_amount(
        &self,
        token_info: Option<&Value>,
        max_amount: &str,
    ) -> String {
        let max_f = richer_core::jsnum::parse_float(max_amount);
        // JS `this.config.minAmount || 0.001`: falsy values (0, false, "",
        // null) fall back to 0.001; truthy values are parsed as floats.
        let min_raw = self
            .config
            .get("minAmount")
            .filter(|v| crate::entities::js_truthy(v))
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                other => crate::entities::js_to_string(other),
            })
            .unwrap_or_else(|| "0.001".to_string());
        let min_f = richer_core::jsnum::parse_float(&min_raw);
        let mut recommended = max_f * 0.2;
        if let Some(info) = token_info {
            if let Some(mc_v) = info.get("marketCap").filter(|v| crate::entities::js_truthy(v)) {
                let mc = parse_float_value(mc_v);
                if mc < 50000.0 {
                    recommended *= 0.5;
                } else if mc > 1000000.0 {
                    recommended *= 1.2;
                }
            }
            if let Some(tvl_v) = info.get("tvl").filter(|v| crate::entities::js_truthy(v)) {
                let tvl = parse_float_value(tvl_v);
                if tvl < 10000.0 {
                    recommended *= 0.7;
                } else if tvl > 100000.0 {
                    recommended *= 1.1;
                }
            }
        }
        let lo = if min_f > recommended { min_f } else { recommended };
        let clamped = if max_f < lo { max_f } else { lo };
        richer_core::js::js_number_to_string(clamped)
    }

    pub fn estimate_gas(&self, _token_address: &str, _amount_in: &str, _trade_type: &str) -> Value {
        match self.deps.provider.get_fee_data() {
            Ok(fee) => {
                let gas_limit = self.settings.max_gas_limit as u64;
                let gas_price = fee.gas_price.unwrap_or(U256::ZERO);
                let cost = gas_price
                    .checked_mul(&U256::from_u64(gas_limit))
                    .unwrap_or(U256::ZERO);
                json!({
                    "success": true,
                    "gasFee": {
                        "gasPrice": gas_price.to_dec_string(),
                        "gasLimit": gas_limit,
                        "maxFeePerGas": fee.max_fee_per_gas.map(|v| v.to_dec_string()),
                        "maxPriorityFeePerGas": fee.max_priority_fee_per_gas.map(|v| v.to_dec_string()),
                        "estimatedCost": format_ether(&cost)
                    },
                    "estimatedWeiCost": cost.to_dec_string()
                })
            }
            Err(e) => json!({
                "success": false,
                "error": e.message,
                "estimatedCost": "0"
            }),
        }
    }

    pub fn check_transaction_status(&self, tx_hash: &str) -> Value {
        match self.deps.provider.get_transaction_receipt(tx_hash) {
            Ok(None) => json!({
                "success": false,
                "status": "pending",
                "hash": tx_hash
            }),
            Ok(Some(r)) => {
                let ok = r.status == Some(1);
                json!({
                    "success": ok,
                    "status": if ok { "success" } else { "failed" },
                    "hash": tx_hash,
                    "blockNumber": if r.block_number != 0 { Some(r.block_number.to_string()) } else { None },
                    "gasUsed": r.gas_used.to_dec_string(),
                    "logs": r.logs.len()
                })
            }
            Err(e) => json!({
                "success": false,
                "status": "error",
                "hash": tx_hash,
                "error": e.message
            }),
        }
    }

    pub fn wait_for_transaction_confirmation(
        &self,
        tx_hash: &str,
        confirmations: u64,
        timeout_ms: f64,
    ) -> Value {
        match self
            .deps
            .provider
            .wait_for_transaction(tx_hash, confirmations, timeout_ms)
        {
            Ok(r) => {
                let ok = r.status == Some(1);
                json!({
                    "success": true,
                    "status": if ok { "success" } else { "failed" },
                    "hash": tx_hash,
                    "blockNumber": r.block_number.to_string(),
                    "gasUsed": r.gas_used.to_dec_string()
                })
            }
            Err(e) => json!({
                "success": false,
                "status": "timeout",
                "hash": tx_hash,
                "error": e.message
            }),
        }
    }

    pub fn format_amount(&self, amount: &str, decimals: u32) -> String {
        match parse_units(amount, decimals) {
            Ok(v) => v.to_dec_string(),
            Err(e) => {
                self.log_warn(&format!(
                    "⚠️ {}: Error formatting amount: {}",
                    self.module, e
                ));
                amount.to_string()
            }
        }
    }

    pub fn parse_amount(&self, amount: &str, decimals: u32) -> String {
        match U256::from_dec_str(amount) {
            Ok(v) => format_units(&v, decimals),
            Err(_) => amount.to_string(),
        }
    }

    pub fn get_info(&self) -> Value {
        json!({
            "name": self.module,
            "version": "1.0.0",
            "network": self.config.get("network").cloned().unwrap_or(Value::Null),
            "config": self.config,
            "walletAddress": self.wallet_address(),
            "isConnected": true
        })
    }

    pub fn get_version(&self) -> &'static str {
        "1.0.0"
    }
}

fn parse_float_value(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => richer_core::jsnum::parse_float(s),
        Value::Null => f64::NAN,
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => f64::NAN,
    }
}
