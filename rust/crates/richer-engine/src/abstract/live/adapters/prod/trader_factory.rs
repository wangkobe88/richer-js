//! Production `traits::TraderFactory` bridging the landed `richer-engine::traders`
//! implementations (`FourMemeDirectTrader`, `FlapPortalTrader`,
//! `PancakeSwapV2Trader`) to the engine `traits::Trader` seam.
//!
//! All chain access goes through an injected `adapters::ChainRpc` (production
//! `HttpChainRpc` over the safe curl transport; fakes in tests). Wallet creation
//! goes through an injected `WalletFactory` (production fail-loud placeholder
//! because no secp256k1 backend is available offline).

use std::sync::Arc;

use serde_json::{json, Value};

use crate::r#abstract::live::adapters::{
    AddressCodec, ChainRpc, LatencySink, LiveClock, ThreeArgLogger, WalletFactory,
};
use crate::r#abstract::live::adapters::PureAddressCodec;
use crate::traders::pre_trade_check::AssertArg;
use crate::traders::{
    AmountInput, ITrader, TradeOptions, TraderDeps, TraderResult,
};
use crate::traits::{
    BuyTokenOptions, BuyTokenResult, SellTokenOptions, SellTokenResult, Trader, TraderFactory,
};

pub struct ProdTraderFactory {
    pub provider: Arc<dyn ChainRpc>,
    pub recovery_providers: Vec<Arc<dyn ChainRpc>>,
    pub clock: Arc<dyn LiveClock>,
    pub logger: Arc<dyn ThreeArgLogger>,
    pub latency: Arc<dyn LatencySink>,
    pub address_codec: Arc<dyn AddressCodec>,
    pub wallet_factory: Arc<dyn WalletFactory>,
}

impl ProdTraderFactory {
    pub fn new(
        provider: Arc<dyn ChainRpc>,
        clock: Arc<dyn LiveClock>,
        logger: Arc<dyn ThreeArgLogger>,
        latency: Arc<dyn LatencySink>,
        wallet_factory: Arc<dyn WalletFactory>,
    ) -> Self {
        Self {
            provider,
            recovery_providers: Vec::new(),
            clock,
            logger,
            latency,
            address_codec: Arc::new(PureAddressCodec),
            wallet_factory,
        }
    }

    pub fn with_recovery_providers(mut self, providers: Vec<Arc<dyn ChainRpc>>) -> Self {
        self.recovery_providers = providers;
        self
    }

    fn deps(&self) -> TraderDeps {
        TraderDeps::new(
            self.provider.clone(),
            self.clock.clone(),
            self.logger.clone(),
            self.latency.clone(),
            self.address_codec.clone(),
            self.wallet_factory.clone(),
        )
        .with_recovery_providers(self.recovery_providers.clone())
    }

    fn create_inner(&self, kind: &str, rpc_url: Option<&str>, trader_config: &Value) -> Result<Box<dyn Trader>, String> {
        let mut cfg = match trader_config {
            Value::Object(m) => Value::Object(m.clone()),
            _ => json!({}),
        };
        if let Some(obj) = cfg.as_object_mut() {
            if !obj.contains_key("blockchain") {
                obj.insert("blockchain".to_string(), Value::String("bsc".to_string()));
            }
            if !obj.contains_key("chain") {
                obj.insert("chain".to_string(), Value::String("bsc".to_string()));
            }
            if let Some(rpc) = rpc_url.filter(|s| !s.is_empty()) {
                let has_rpc = obj
                    .get("network")
                    .and_then(|n| n.get("rpcUrl"))
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                if !has_rpc {
                    obj.insert("network".to_string(), json!({ "rpcUrl": rpc }));
                }
            }
        }
        let inner = crate::traders::create_trader(kind, Some(&cfg), self.deps())?;
        Ok(Box::new(ProdTraderAdapter { inner }))
    }
}

impl TraderFactory for ProdTraderFactory {
    fn create(&self, kind: &str, rpc_url: Option<&str>) -> Result<Box<dyn Trader>, String> {
        self.create_inner(kind, rpc_url, &Value::Null)
    }

    fn create_with_config(
        &self,
        kind: &str,
        rpc_url: Option<&str>,
        trader_config: &Value,
    ) -> Result<Box<dyn Trader>, String> {
        self.create_inner(kind, rpc_url, trader_config)
    }
}

/// Engine `Trader` adapter over the trader slice `ITrader`.
pub struct ProdTraderAdapter {
    pub inner: Box<dyn ITrader>,
}

fn buy_options_to_trade(o: &BuyTokenOptions) -> TradeOptions {
    TradeOptions {
        slippage_tolerance: Some(o.slippage_tolerance),
        max_gas_price: Some(o.max_gas_price),
        min_out_ratio: Some(o.min_out_ratio),
        expected_token_out: match o.expected_token_out {
            Some(v) => AssertArg::Number(v),
            None => AssertArg::Missing,
        },
        ..Default::default()
    }
}

fn sell_options_to_trade(o: &SellTokenOptions) -> TradeOptions {
    match o {
        SellTokenOptions::Platform {
            slippage_tolerance,
            max_gas_price,
            min_out_ratio,
            expected_native_out,
        } => TradeOptions {
            slippage_tolerance: Some(*slippage_tolerance),
            max_gas_price: Some(*max_gas_price),
            min_out_ratio: Some(*min_out_ratio),
            expected_native_out: match expected_native_out {
                Some(v) => AssertArg::Number(*v),
                None => AssertArg::Missing,
            },
            ..Default::default()
        },
        SellTokenOptions::Pcs {
            slippage,
            quote_address,
            quote_token,
        } => TradeOptions {
            slippage: Some(*slippage),
            quote_address: quote_address.clone(),
            quote_token: quote_token.clone(),
            ..Default::default()
        },
    }
}

fn map_buy_result(r: TraderResult) -> BuyTokenResult {
    BuyTokenResult {
        success: r.success,
        tx_hash: r.transaction_hash.or(r.tx_hash),
        actual_amount_out: r.actual_amount_out,
        gas_used: r.gas_used,
        gas_price: r.gas_price,
        protocol: r.protocol,
        method: r.method,
        error: r.error,
        preflight_reject: r.preflight_reject,
    }
}

fn map_sell_result(r: TraderResult) -> SellTokenResult {
    SellTokenResult {
        success: r.success,
        tx_hash: r.transaction_hash.or(r.tx_hash),
        actual_received: r.actual_received,
        gas_used: r.gas_used,
        gas_price: r.gas_price,
        protocol: r.protocol,
        method: r.method,
        error: r.error,
    }
}

impl Trader for ProdTraderAdapter {
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        self.inner.set_wallet(private_key)
    }

    fn share_signer_from(&mut self, first: &dyn Trader) -> Result<(), String> {
        let other = first
            .as_any()
            .and_then(|a| a.downcast_ref::<ProdTraderAdapter>())
            .ok_or_else(|| {
                "share_signer_from: 源 trader 类型不匹配（需同款生产适配器）".to_string()
            })?;
        self.inner.share_signer_from(other.inner.as_ref())
    }

    fn wallet_address(&self) -> Option<String> {
        self.inner.wallet_address()
    }

    fn wallet_private_key(&self) -> Option<String> {
        self.inner.base().wallet_private_key.clone()
    }

    fn network_rpc_url(&self) -> Option<String> {
        let s = self.inner.network_rpc_url();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }

    fn get_native_balance(&self) -> Result<String, String> {
        self.inner.get_native_balance()
    }

    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in_wei: &str,
        options: &BuyTokenOptions,
    ) -> Result<BuyTokenResult, String> {
        let trade_opts = buy_options_to_trade(options);
        let amount = AmountInput::Str(amount_in_wei.to_string());
        let res = self
            .inner
            .buy_token(token_address, &amount, &trade_opts)?;
        Ok(map_buy_result(res))
    }

    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out_wei: &str,
        options: &SellTokenOptions,
    ) -> Result<SellTokenResult, String> {
        let trade_opts = sell_options_to_trade(options);
        let amount = AmountInput::Str(amount_out_wei.to_string());
        let res = self
            .inner
            .sell_token(token_address, &amount, &trade_opts)?;
        Ok(map_sell_result(res))
    }

    fn prefetch_pending_nonce(&mut self) {
        if let Some(signer) = self.inner.base().signer() {
            signer.prefetch_pending_nonce();
        }
    }

    fn set_tx_wait_timeout_ms(&mut self, ms: f64) {
        self.inner.set_tx_wait_timeout_ms(ms);
    }

    fn is_pcs_trader(&self) -> bool {
        self.inner.kind() == "pancakeswap-v2"
    }

    fn as_any(&self) -> Option<&dyn std::any::Any> {
        Some(self)
    }
}
