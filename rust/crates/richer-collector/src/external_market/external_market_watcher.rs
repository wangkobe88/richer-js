//! Per-experiment external-market watcher (port of
//! `src/collectors/external-market-watcher.js`).
//!
//! Pure synchronous state machine with injected `EvmRpc`, WebSocket client
//! trait, `Clock` and `Logger`. The async `_getQuoteRate` await point is
//! represented by `PendingQuote` continuations so cold-quote races can be
//! replayed deterministically (EOQ-5 accepted-replicate).

use std::collections::HashMap;
use std::rc::Rc;

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL60};
use richer_core::time::Clock;
use serde_json::{json, Value};

use super::chain_configs::{
    classify_topic0, topics_for_version, ChainConfig, BSC, NATIVE_TOKEN_ADDRESS, ZERO_ADDRESS,
};
use super::pool_discovery::{
    read_decimals_opt, read_v2_state, resolve_quote_rate_bnb, BlockTag, EvmRpc, QuoteDecimalsCache,
    QuoteRateCache, RpcError, V2State,
};
use super::swap_decoder::{
    decode_v2_swap, decode_v2_sync_data, js_string_value, parse_block_number_value,
    parse_log_index_value, spot_from_reserves, swap_from_v2, BuiltSwap, PoolInfo,
};
use super::u256::U256;

pub const DEFAULT_FETCH_TIMEOUT_MS: f64 = 8000.0;
pub const DEFAULT_QUOTE_RATE_TTL_MS: f64 = 30_000.0;
pub const DEFAULT_PING_INTERVAL_MS: f64 = 10_000.0;

/// Discovery provenance labels exposed on `Watch` / smoke reports.
pub const DISCOVERY_PROVIDED_PAIR: &str = "provided_pair";
pub const DISCOVERY_FACTORY_GET_PAIR: &str = "factory_get_pair";
pub const DISCOVERY_OVERRIDE: &str = "override";

#[derive(Clone, Debug)]
pub struct WatchError {
    pub message: String,
    pub code: Option<String>,
}

impl WatchError {
    pub fn plain(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
        }
    }
    pub fn coded(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
        }
    }
    pub fn from_rpc(e: RpcError) -> Self {
        Self {
            message: e.message,
            code: e.code,
        }
    }
}

#[derive(Clone, Debug)]
pub struct WatcherConfig {
    pub fetch_timeout_ms: f64,
    pub quote_rate_ttl_ms: f64,
    pub ping_interval_ms: f64,
    pub ws_url: Option<String>,
    pub endpoint: Option<String>,
    pub http_url: Option<String>,
    /// Optional AnkrWsClient tunables mirrored from JS watcher config
    /// (`heartbeatMs`/`rpcTimeoutMs`/`subAckMs`/`reconnectMinMs`/`reconnectMaxMs`).
    pub heartbeat_ms: Option<f64>,
    pub rpc_timeout_ms: Option<f64>,
    pub sub_ack_ms: Option<f64>,
    pub reconnect_min_ms: Option<f64>,
    pub reconnect_max_ms: Option<f64>,
}

fn opt_f64_field(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) => super::swap_decoder::js_string_value(x)
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite()),
    }
}

fn f64_field_or_null_default(v: Option<&Value>, default: f64) -> f64 {
    match v {
        None | Some(Value::Null) => default,
        Some(x) => super::swap_decoder::js_string_value(x)
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .unwrap_or_else(|| {
                if let Value::Number(n) = x {
                    n.as_f64().unwrap_or(default)
                } else {
                    default
                }
            }),
    }
}

impl WatcherConfig {
    pub fn from_json(config: &Value) -> Self {
        let obj = config.as_object();
        let get = |k: &str| obj.and_then(|m| m.get(k));
        let str_opt = |k: &str| -> Option<String> {
            match get(k) {
                Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            }
        };
        Self {
            fetch_timeout_ms: f64_field_or_null_default(get("fetchTimeoutMs"), DEFAULT_FETCH_TIMEOUT_MS),
            quote_rate_ttl_ms: f64_field_or_null_default(get("quoteRateTtlMs"), DEFAULT_QUOTE_RATE_TTL_MS),
            ping_interval_ms: f64_field_or_null_default(get("pingIntervalMs"), DEFAULT_PING_INTERVAL_MS),
            ws_url: str_opt("wsUrl"),
            endpoint: str_opt("endpoint"),
            http_url: str_opt("httpUrl"),
            heartbeat_ms: opt_f64_field(get("heartbeatMs")),
            rpc_timeout_ms: opt_f64_field(get("rpcTimeoutMs")),
            sub_ack_ms: opt_f64_field(get("subAckMs")),
            reconnect_min_ms: opt_f64_field(get("reconnectMinMs")),
            reconnect_max_ms: opt_f64_field(get("reconnectMaxMs")),
        }
    }

    pub fn default_config() -> Self {
        Self::from_json(&json!({}))
    }

    fn explicit_ws(&self) -> Option<&str> {
        self.ws_url.as_deref().or(self.endpoint.as_deref())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WatcherInitInfo {
    pub client_kind: &'static str,
    pub provider_kind: &'static str,
    pub has_factory_v2: bool,
    pub fetch_timeout_ms: f64,
    pub quote_rate_ttl_ms: f64,
    pub ping_interval_ms: f64,
    pub client_url_masked: Option<String>,
    pub client_ping_ms: Option<f64>,
    pub provider_timeout_ms: Option<f64>,
}

pub fn mask_url(url: &str) -> String {
    super::ankr_ws_client::mask_ws_url(url)
}

impl WatcherInitInfo {
    /// Pure constructor-resolution logic (env/config boundary parity).
    pub fn resolve(
        config: &WatcherConfig,
        inject_ws_client: bool,
        inject_provider: bool,
        env_ankr_ws_url: Option<&str>,
    ) -> Result<Self, WatchError> {
        if inject_ws_client && inject_provider {
            return Ok(Self {
                client_kind: "injected",
                provider_kind: "injected",
                has_factory_v2: true,
                fetch_timeout_ms: config.fetch_timeout_ms,
                quote_rate_ttl_ms: config.quote_rate_ttl_ms,
                ping_interval_ms: config.ping_interval_ms,
                client_url_masked: None,
                client_ping_ms: None,
                provider_timeout_ms: None,
            });
        }
        let explicit = config.explicit_ws();
        let urls = if explicit.is_some() && inject_provider {
            super::chain_configs::AnkrUrls {
                ws_url: explicit.unwrap_or("").to_string(),
                http_url: String::new(),
            }
        } else {
            super::chain_configs::resolve_ankr_urls_from_env(&BSC, env_ankr_ws_url)
                .map_err(WatchError::plain)?
        };
        let client_created = !inject_ws_client;
        let provider_created = !inject_provider;
        let client_url = explicit
            .map(|s| s.to_string())
            .unwrap_or_else(|| urls.ws_url.clone());
        Ok(Self {
            client_kind: if inject_ws_client { "injected" } else { "AnkrWsClient" },
            provider_kind: if inject_provider { "injected" } else { "TimedJsonRpcProvider" },
            has_factory_v2: true,
            fetch_timeout_ms: config.fetch_timeout_ms,
            quote_rate_ttl_ms: config.quote_rate_ttl_ms,
            ping_interval_ms: config.ping_interval_ms,
            client_url_masked: if client_created { Some(mask_url(&client_url)) } else { None },
            client_ping_ms: if client_created { Some(config.ping_interval_ms) } else { None },
            provider_timeout_ms: if provider_created { Some(config.fetch_timeout_ms) } else { None },
        })
    }
}

pub trait WatcherLogger {
    fn log(&mut self, level: &str, experiment_id: &str, module: &str, message: &str);
}

pub struct NoopLogger;
impl WatcherLogger for NoopLogger {
    fn log(&mut self, _level: &str, _experiment_id: &str, _module: &str, _message: &str) {}
}

#[derive(Clone, Debug, PartialEq)]
pub struct WsClientError {
    pub message: String,
    pub code: Option<String>,
}

pub trait WatcherWsClient {
    fn connect(&mut self);
    fn stop(&mut self);
    fn is_open(&self) -> bool;
    fn add_subscription(&mut self, name: &str, params: Value) -> Result<String, WsClientError>;
    fn remove_subscription(&mut self, name: &str);
}

#[derive(Clone, Debug, Default)]
pub struct WatcherStats {
    pub watch_requests: u64,
    pub watched: u64,
    pub unwatched: u64,
    pub logs_received: u64,
    pub dropped_foreign_logs: u64,
    pub stale_logs: u64,
    pub decode_errors: u64,
    pub price_events: u64,
    pub anchor_count: u64,
    pub subscribe_failures: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WatchCursor {
    pub block_number: i64,
    pub log_index: i64,
}

#[derive(Clone, Debug)]
pub struct Watch {
    pub token: String,
    pub pair: String,
    pub quote: String,
    /// How the pair was actually discovered (`provided_pair` only when the
    /// caller-provided `dexPool` passed validation; a failed `dexPool` read or
    /// token check falls back to `factory.getPair` and is labelled
    /// `factory_get_pair`).
    pub discovery_source: &'static str,
    pub platform: Option<String>,
    pub pool: PoolInfo,
    pub reserve0: U256,
    pub reserve1: U256,
    pub cursor: Option<WatchCursor>,
    pub active: bool,
    pub last_emit_tx: Option<String>,
    pub last_price_quote: Option<Decimal>,
    pub last_price_bnb: Option<Decimal>,
    pub last_event_at: Option<f64>,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct QuoteRateCacheEntry {
    pub rate: Decimal,
    pub at_ms: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum QuoteRateCall {
    Override { quote: String, deferred: bool, index: Option<usize> },
}

#[derive(Clone, Debug)]
pub struct PriceEvent {
    pub token_address: String,
    pub pair: String,
    pub quote_token: String,
    pub platform: Option<String>,
    pub price_quote: Decimal,
    pub price_bnb: Decimal,
    pub kind: &'static str,
    pub swap: Option<BuiltSwap>,
    pub tx_hash: String,
    pub block_number: i64,
    pub log_index: i64,
    pub event_ts_ms: f64,
}

#[derive(Clone, Debug)]
enum DiscoveryOverride {
    Empty,
    Return { pair: Option<String>, quote: Option<String> },
    Error { message: String, code: Option<String> },
}

#[derive(Clone, Debug)]
enum ReadDecimalsOverride {
    Number(u32),
    Map(HashMap<String, u32>),
}

#[derive(Clone, Debug)]
struct PendingQuote {
    name: String,
    token: String,
    pair: String,
    quote: String,
    platform: Option<String>,
    kind: &'static str,
    swap: Option<BuiltSwap>,
    spot: Decimal,
    tx_hash: String,
    block_number: i64,
    log_index: i64,
    event_ts_ms: f64,
}

pub struct ExternalMarketWatcher {
    pub config: WatcherConfig,
    pub experiment_id: String,
    pub chain: &'static ChainConfig,
    provider: Rc<dyn EvmRpc>,
    client: Box<dyn WatcherWsClient>,
    clock: Rc<dyn Clock>,
    logger: Box<dyn WatcherLogger>,
    on_price: Box<dyn FnMut(PriceEvent)>,
    pub watches: IndexMap<String, Watch>,
    pub pair_to_token: IndexMap<String, String>,
    pub quote_rate_cache: IndexMap<String, QuoteRateCacheEntry>,
    pub decimals_cache: IndexMap<String, u32>,
    quote_decimals_cache: QuoteDecimalsCache,
    started: bool,
    stopped: bool,
    pub stats: WatcherStats,
    pub last_log_at: Option<f64>,
    discovery_override: Option<DiscoveryOverride>,
    read_decimals_override: Option<ReadDecimalsOverride>,
    pub quote_rate_override: Option<String>,
    pub deferred_quote_rate: bool,
    pub quote_rate_calls: Vec<QuoteRateCall>,
    deferreds: Vec<Option<PendingQuote>>,
}

pub struct WatcherWatchArgs {
    pub token: Option<String>,
    pub quote_token: Option<String>,
    pub dex_pool: Option<String>,
    pub platform: Option<String>,
}

impl ExternalMarketWatcher {
    pub fn new(
        config: WatcherConfig,
        experiment_id: String,
        chain: &'static ChainConfig,
        provider: Rc<dyn EvmRpc>,
        client: Box<dyn WatcherWsClient>,
        clock: Rc<dyn Clock>,
        logger: Box<dyn WatcherLogger>,
        on_price: Box<dyn FnMut(PriceEvent)>,
    ) -> Self {
        Self {
            config,
            experiment_id,
            chain,
            provider,
            client,
            clock,
            logger,
            on_price,
            watches: IndexMap::new(),
            pair_to_token: IndexMap::new(),
            quote_rate_cache: IndexMap::new(),
            decimals_cache: IndexMap::new(),
            quote_decimals_cache: QuoteDecimalsCache::new(),
            started: false,
            stopped: false,
            stats: WatcherStats::default(),
            last_log_at: None,
            discovery_override: None,
            read_decimals_override: None,
            quote_rate_override: None,
            deferred_quote_rate: false,
            quote_rate_calls: Vec::new(),
            deferreds: Vec::new(),
        }
    }

    pub fn set_discovery_override_empty(&mut self) {
        self.discovery_override = Some(DiscoveryOverride::Empty);
    }
    pub fn set_discovery_override_return(&mut self, pair: Option<String>, quote: Option<String>) {
        self.discovery_override = Some(DiscoveryOverride::Return { pair, quote });
    }
    pub fn set_discovery_override_error(&mut self, message: String, code: Option<String>) {
        self.discovery_override = Some(DiscoveryOverride::Error { message, code });
    }
    pub fn set_read_decimals_override_number(&mut self, v: u32) {
        self.read_decimals_override = Some(ReadDecimalsOverride::Number(v));
    }
    pub fn set_read_decimals_override_map(&mut self, map: HashMap<String, u32>) {
        self.read_decimals_override = Some(ReadDecimalsOverride::Map(map));
    }
    pub fn set_quote_rate_override(&mut self, s: String) {
        self.quote_rate_override = Some(s);
    }
    pub fn enable_deferred_quote_rate(&mut self) {
        self.deferred_quote_rate = true;
    }

    fn log(&mut self, level: &str, msg: &str) {
        let exp = self.experiment_id.clone();
        // JS `_log` wraps logger invocation in try/catch: logger failure must
        // never break quote processing. In Rust a panicking logger is the
        // closest analogue, so contain it here.
        let logger = &mut self.logger;
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            logger.log(level, &exp, "ExternalMarket", msg);
        }));
    }

    pub fn started(&self) -> bool {
        self.started
    }
    pub fn stopped(&self) -> bool {
        self.stopped
    }
    pub fn active_watches_count(&self) -> usize {
        self.watches.values().filter(|w| w.active).count()
    }
    pub fn subscribed_pairs(&self) -> Vec<String> {
        self.watches
            .values()
            .filter(|w| w.active)
            .map(|w| w.pair.clone())
            .collect()
    }
    pub fn client_connect_calls_placeholder(&self) -> u64 {
        0
    }
    pub fn client_stop_calls_placeholder(&self) -> u64 {
        0
    }

    pub fn start(&mut self) {
        if self.stopped {
            return;
        }
        self.started = true;
        self.client.connect();
    }

    pub fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        self.started = false;
        self.client.stop();
        self.watches.clear();
        self.pair_to_token.clear();
    }

    pub fn is_watching(&self, token_address: &str) -> bool {
        let t = lc(token_address);
        self.watches.get(&t).map(|w| w.active).unwrap_or(false)
    }

    pub fn get_watch(&self, token_address: &str) -> Option<&Watch> {
        self.watches.get(&lc(token_address))
    }

    fn read_v2_state_impl(&self, pair: &str, block: BlockTag) -> Result<V2State, RpcError> {
        read_v2_state(&*self.provider, pair, block)
    }

    fn discover_v2_pair(
        &self,
        token_lc: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
    ) -> Result<(Option<String>, Option<String>, &'static str), WatchError> {
        let zero_lc = ZERO_ADDRESS;
        let norm_quote: Option<String> = match quote_token {
            Some(q) if !q.is_empty() => {
                let ql = lc(q);
                if ql != zero_lc && ql != NATIVE_TOKEN_ADDRESS {
                    Some(ql)
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(dp) = dex_pool {
            if !dp.is_empty() && lc(dp) != zero_lc {
                match self.read_v2_state_impl(&lc(dp), BlockTag::Latest) {
                    Ok(s) => {
                        let m0 = lc(&s.token0);
                        let m1 = lc(&s.token1);
                        if m0 == token_lc || m1 == token_lc {
                            let quote = if m0 == token_lc { m1 } else { m0 };
                            if let Some(nq) = &norm_quote {
                                if &quote != nq {
                                    return Err(WatchError::coded(
                                        "QUOTE_MISMATCH",
                                        format!(
                                            "dexPool {dp} 配对币 {quote} ≠ 毕业事件 quote {nq}"
                                        ),
                                    ));
                                }
                            }
                            return Ok((Some(lc(dp)), Some(quote), DISCOVERY_PROVIDED_PAIR));
                        }
                    }
                    Err(_) => {
                        // swallow read failure and continue standard discovery
                    }
                }
            }
        }
        let mut preferred: Vec<String> = Vec::new();
        if let Some(nq) = &norm_quote {
            preferred.push(nq.clone());
        }
        if !preferred.iter().any(|q| q == self.chain.wbnb) {
            preferred.push(self.chain.wbnb.to_string());
        }
        for q in &preferred {
            let pair = self
                .provider
                .get_pair(token_lc, q, BlockTag::Latest)
                .map_err(WatchError::from_rpc)?;
            if !pair.is_empty() && lc(&pair) != zero_lc {
                return Ok((
                    Some(lc(&pair)),
                    Some(q.clone()),
                    DISCOVERY_FACTORY_GET_PAIR,
                ));
            }
        }
        for q in self.chain.v2_quotes.iter() {
            if preferred.iter().any(|p| p == q) {
                continue;
            }
            let pair = self
                .provider
                .get_pair(token_lc, q, BlockTag::Latest)
                .map_err(WatchError::from_rpc)?;
            if !pair.is_empty() && lc(&pair) != zero_lc {
                return Ok((
                    Some(lc(&pair)),
                    Some((*q).to_string()),
                    DISCOVERY_FACTORY_GET_PAIR,
                ));
            }
        }
        // V3-only probe
        let mut v3quotes: Vec<String> = Vec::new();
        if let Some(nq) = &norm_quote {
            v3quotes.push(nq.clone());
        }
        for q in self.chain.v3_quotes.iter() {
            if !v3quotes.iter().any(|x| x == q) {
                v3quotes.push((*q).to_string());
            }
        }
        for fa in self.chain.v3_factories.iter() {
            for q in &v3quotes {
                let (a, b) = if lc(token_lc) < lc(q) {
                    (token_lc.to_string(), q.clone())
                } else {
                    (q.clone(), token_lc.to_string())
                };
                for fee in self.chain.v3_fee_tiers.iter() {
                    let pool = self
                        .provider
                        .get_pool(fa, &a, &b, *fee, BlockTag::Latest)
                        .map_err(WatchError::from_rpc)?;
                    if !pool.is_empty() && lc(&pool) != zero_lc {
                        if let Ok(liq) = self.provider.liquidity(&lc(&pool), BlockTag::Latest) {
                            if !liq.is_zero() {
                                return Err(WatchError::coded(
                                    "V3_UNSUPPORTED",
                                    format!(
                                        "主池仅在 PCS V3（pool={} quote={} fee={}）— 暂不自动卖",
                                        lc(&pool),
                                        q,
                                        fee
                                    ),
                                ));
                            }
                        }
                    }
                }
            }
        }
        Err(WatchError::coded(
            "NO_V2_POOL",
            format!(
                "未找到 {token_lc} 的 PCS V2 交易对（quote={}）",
                norm_quote.as_deref().unwrap_or("WBNB/候选枚举")
            ),
        ))
    }

    fn anchor_watch_by_token(&mut self, token_lc: &str) -> Result<(), WatchError> {
        if self.stopped {
            return Ok(());
        }
        let pair = match self.watches.get(token_lc) {
            Some(w) => w.pair.clone(),
            None => return Ok(()),
        };
        let block_num = self.provider.block_number().map_err(WatchError::from_rpc)?;
        let state = read_v2_state(&*self.provider, &pair, BlockTag::Number(block_num))
            .map_err(WatchError::from_rpc)?;
        let reserve0 = state.reserve0;
        let reserve1 = state.reserve1;
        if let Some(w) = self.watches.get_mut(token_lc) {
            w.reserve0 = reserve0;
            w.reserve1 = reserve1;
            w.cursor = Some(WatchCursor {
                block_number: block_num as i64,
                log_index: -1,
            });
        }
        self.stats.anchor_count += 1;
        let msg = format!(
            "重锚 {} @block {} reserve0={} reserve1={}",
            pair,
            richer_core::jsnum::number_to_string(block_num as f64),
            reserve0,
            reserve1
        );
        self.log("debug", &msg);
        Ok(())
    }

    pub fn handle_subscribed(&mut self, name: &str) {
        let pair = match name.strip_prefix("pool:") {
            Some(p) => p.to_string(),
            None => return,
        };
        let token = match self.pair_to_token.get(&pair) {
            Some(t) => t.clone(),
            None => return,
        };
        let watch_pair = match self.watches.get(&token) {
            Some(w) => w.pair.clone(),
            None => return,
        };
        if let Err(e) = self.anchor_watch_by_token(&token) {
            let msg = format!("重锚失败 {}: {}", watch_pair, e.message);
            self.log("error", &msg);
        }
    }

    pub fn watch(&mut self, args: &WatcherWatchArgs) -> Result<Watch, WatchError> {
        let token = match args.token.as_deref() {
            Some(t) if !t.is_empty() => t.to_string(),
            _ => return Err(WatchError::plain("watch: token 必填")),
        };
        if self.stopped {
            return Err(WatchError::plain("watcher 已停止"));
        }
        let token_lc = lc(&token);
        if let Some(existing) = self.watches.get(&token_lc) {
            if existing.active && !existing.pair.is_empty() {
                return Ok(existing.clone());
            }
        }
        self.stats.watch_requests += 1;
        let disc = match &self.discovery_override {
            Some(DiscoveryOverride::Empty) => Ok((None, None, DISCOVERY_OVERRIDE)),
            Some(DiscoveryOverride::Return { pair, quote }) => {
                Ok((pair.clone(), quote.clone(), DISCOVERY_OVERRIDE))
            }
            Some(DiscoveryOverride::Error { message, code }) => {
                Err(WatchError {
                    message: message.clone(),
                    code: code.clone(),
                })
            }
            None => self.discover_v2_pair(
                &token_lc,
                args.quote_token.as_deref(),
                args.dex_pool.as_deref(),
            ),
        };
        let (pair_opt, quote_opt, discovery_source) = disc?;
        let pair_ok = pair_opt.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
            && quote_opt.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
        if !pair_ok {
            return Err(WatchError::coded(
                "NO_PAIR",
                format!("未找到 {token_lc} 的可路由 V2 主池"),
            ));
        }
        let pair = pair_opt.unwrap_or_default();
        let quote = quote_opt.unwrap_or_default();
        let state = self
            .read_v2_state_impl(&pair, BlockTag::Latest)
            .map_err(WatchError::from_rpc)?;
        let member0 = lc(&state.token0);
        let member1 = lc(&state.token1);
        if member0 != token_lc && member1 != token_lc {
            return Err(WatchError::coded(
                "PAIR_MISMATCH",
                format!(
                    "池 {pair} 不含目标代币 {token_lc} (token0={member0}, token1={member1})"
                ),
            ));
        }
        let actual_quote = if member0 == token_lc { member1.clone() } else { member0.clone() };
        if !quote.is_empty() && lc(&quote) != actual_quote {
            return Err(WatchError::coded(
                "QUOTE_MISMATCH",
                format!(
                    "池 {pair} 配对币 {actual_quote} ≠ 预期 quote {}",
                    lc(&quote)
                ),
            ));
        }
        let d0 = self.read_decimals_value(&state.token0)?;
        let d1 = self.read_decimals_value(&state.token1)?;
        let pool = PoolInfo {
            address: lc(&pair),
            version: 2,
            token: token_lc.clone(),
            quote: actual_quote.clone(),
            token0: member0.clone(),
            token1: member1.clone(),
            decimals0: d0,
            decimals1: d1,
            ..Default::default()
        };
        let watch = Watch {
            token: token_lc.clone(),
            pair: lc(&pair),
            quote: actual_quote.clone(),
            discovery_source,
            platform: args.platform.clone().filter(|p| !p.is_empty()),
            pool,
            reserve0: state.reserve0,
            reserve1: state.reserve1,
            cursor: None,
            active: false,
            last_emit_tx: None,
            last_price_quote: None,
            last_price_bnb: None,
            last_event_at: None,
            last_error: None,
        };
        let watch_pair = watch.pair.clone();
        let watch_quote = watch.quote.clone();
        let watch_platform = watch.platform.clone();
        self.watches.insert(token_lc.clone(), watch);
        self.pair_to_token.insert(watch_pair.clone(), token_lc.clone());
        let sub_name = format!("pool:{}", watch_pair);
        let topics_vec = topics_for_version(2).map_err(WatchError::plain)?;
        let params = json!([
            "logs",
            {
                "address": watch_pair,
                "topics": [topics_vec],
            }
        ]);
        let sub_res = self.client.add_subscription(&sub_name, params);
        if let Err(e) = sub_res {
            self.rollback_watch(&token_lc, &watch_pair, &sub_name);
            let code = e.code.unwrap_or_else(|| "SUBSCRIBE_FAILED".to_string());
            return Err(WatchError::coded(
                code,
                format!("订阅 {} 失败: {}", watch_pair, e.message),
            ));
        }
        if let Some(w) = self.watches.get_mut(&token_lc) {
            w.active = true;
        }
        if let Err(e) = self.anchor_watch_by_token(&token_lc) {
            self.rollback_watch(&token_lc, &watch_pair, &sub_name);
            let code = e.code.unwrap_or_else(|| "SUBSCRIBE_FAILED".to_string());
            return Err(WatchError::coded(
                code,
                format!("订阅 {} 失败: {}", watch_pair, e.message),
            ));
        }
        self.stats.watched += 1;
        let quote_disp = if watch_quote == self.chain.wbnb {
            "WBNB".to_string()
        } else {
            watch_quote.clone()
        };
        let msg = format!(
            "外盘订阅就绪 | {} pair={} quote={} platform={}",
            token_lc,
            watch_pair,
            quote_disp,
            watch_platform.as_deref().unwrap_or("?")
        );
        self.log("info", &msg);
        self.watches
            .get(&token_lc)
            .cloned()
            .ok_or_else(|| WatchError::plain("watch lost"))
    }

    fn rollback_watch(&mut self, token_lc: &str, watch_pair: &str, sub_name: &str) {
        if let Some(w) = self.watches.get_mut(token_lc) {
            w.active = false;
        }
        self.stats.subscribe_failures += 1;
        self.watches.shift_remove(token_lc);
        self.pair_to_token.shift_remove(watch_pair);
        self.client.remove_subscription(sub_name);
    }

    fn read_decimals_value(&mut self, address: &str) -> Result<u32, WatchError> {
        match &self.read_decimals_override {
            Some(ReadDecimalsOverride::Number(n)) => Ok(*n),
            Some(ReadDecimalsOverride::Map(m)) => m
                .get(&lc(address))
                .copied()
                .ok_or_else(|| WatchError::plain(format!("readDecimals override miss {}", lc(address)))),
            None => read_decimals_opt(
                &*self.provider,
                address,
                Some(&mut self.decimals_cache),
                BlockTag::Latest,
            )
            .map_err(WatchError::from_rpc),
        }
    }

    pub fn unwatch(&mut self, token_address: &str) -> bool {
        let token_lc = lc(token_address);
        let watch = match self.watches.shift_remove(&token_lc) {
            Some(w) => w,
            None => return false,
        };
        if !watch.pair.is_empty() {
            if let Some(t) = self.pair_to_token.get(&watch.pair) {
                if t == &token_lc {
                    self.pair_to_token.shift_remove(&watch.pair);
                }
            }
        }
        let sub_name = format!("pool:{}", watch.pair);
        self.client.remove_subscription(&sub_name);
        self.stats.unwatched += 1;
        let msg = format!("外盘退订 | {} pair={}", token_lc, watch.pair);
        self.log("info", &msg);
        true
    }

    fn handle_notification_error(&mut self, name: &str, message: &str) {
        self.stats.decode_errors += 1;
        let msg = format!("外盘日志处理异常 {}: {}", name, message);
        self.log("warn", &msg);
    }

    fn quote_rate_for(
        &mut self,
        quote: &str,
    ) -> Result<QuoteRateOutcome, String> {
        let q = lc(quote);
        if let Some(ov) = self.quote_rate_override.clone() {
            self.quote_rate_calls.push(QuoteRateCall::Override {
                quote: q.clone(),
                deferred: false,
                index: None,
            });
            let d = Decimal::from_str_with(DECIMAL60, &ov).map_err(|e| e.to_string())?;
            return Ok(QuoteRateOutcome::Ready(d));
        }
        if self.deferred_quote_rate {
            let idx = self.deferreds.len();
            self.deferreds.push(None);
            self.quote_rate_calls.push(QuoteRateCall::Override {
                quote: q.clone(),
                deferred: true,
                index: Some(idx),
            });
            return Ok(QuoteRateOutcome::Pending(idx));
        }
        if q == self.chain.wbnb {
            return Ok(QuoteRateOutcome::Ready(Decimal::from_i64_with(DECIMAL60, 1)));
        }
        let now = self.clock.now_ms();
        if let Some(cached) = self.quote_rate_cache.get(&q) {
            if now - cached.at_ms < self.config.quote_rate_ttl_ms {
                return Ok(QuoteRateOutcome::Ready(cached.rate.clone()));
            }
        }
        let mut rate_cache = QuoteRateCache::new();
        let resolved = resolve_quote_rate_bnb(
            &*self.provider,
            self.chain,
            &q,
            &mut rate_cache,
            &mut self.quote_decimals_cache,
        )?;
        let rate = match resolved {
            Some(r) if r.is_finite() && r.gt_f64(0.0) => r,
            _ => return Err(format!("quote→BNB 汇率不可得: {q}")),
        };
        self.quote_rate_cache.insert(
            q,
            QuoteRateCacheEntry {
                rate: rate.clone(),
                at_ms: now,
            },
        );
        Ok(QuoteRateOutcome::Ready(rate))
    }

    fn apply_price(
        &mut self,
        token: &str,
        quote: &str,
        pair: &str,
        platform: Option<&str>,
        kind: &'static str,
        swap: Option<BuiltSwap>,
        spot: &Decimal,
        tx_hash: &str,
        block_number: i64,
        log_index: i64,
        event_ts_ms: f64,
        rate: &Decimal,
    ) {
        let price_bnb = spot.times(rate);
        if !price_bnb.is_finite() || price_bnb.lte_f64(0.0) {
            let msg = format!(
                "quote→BNB 汇率非法，跳过价格 {} quote={}",
                pair, quote
            );
            self.log("warn", &msg);
            return;
        }
        let event_ts = self
            .watches
            .get(token)
            .and_then(|w| w.last_event_at)
            .unwrap_or(event_ts_ms);
        if let Some(w) = self.watches.get_mut(token) {
            w.last_price_quote = Some(spot.clone());
            w.last_price_bnb = Some(price_bnb.clone());
            w.last_emit_tx = Some(tx_hash.to_string());
        }
        self.stats.price_events += 1;
        let evt = PriceEvent {
            token_address: token.to_string(),
            pair: pair.to_string(),
            quote_token: quote.to_string(),
            platform: platform.map(|s| s.to_string()),
            price_quote: spot.clone(),
            price_bnb,
            kind,
            swap,
            tx_hash: tx_hash.to_string(),
            block_number,
            log_index,
            event_ts_ms: event_ts,
        };
        (self.on_price)(evt);
    }

    /// Process one notification. Returns `Some(deferred_index)` when the quote
    /// rate await is suspended on a deferred promise (EOQ-5), else `None`.
    pub fn on_client_notification(&mut self, name: &str, log: &Value) -> Option<usize> {
        // JS: `if (!log || !log.address) return;` — JS truthiness (0/false/
        // empty string/null/undefined/NaN early-return without touching stats).
        if !crate::types::truthy(Some(log)) {
            return None;
        }
        let address_val = match log.get("address") {
            Some(v) if crate::types::truthy(Some(v)) => v,
            _ => return None,
        };
        let address = js_string_value(address_val);
        let pair_from_name = name.strip_prefix("pool:").map(|s| s.to_string());
        let addr_lc = lc(&address);
        let token = self.pair_to_token.get(&addr_lc).cloned();
        match (&pair_from_name, &token) {
            (Some(p), Some(t)) if &addr_lc == p => {
                let _ = t;
            }
            _ => {
                self.stats.dropped_foreign_logs += 1;
                return None;
            }
        }
        let token = token.unwrap_or_default();
        self.stats.logs_received += 1;
        let watch_snapshot = match self.watches.get(&token) {
            Some(w) if w.active => w.clone(),
            _ => return None,
        };
        let block_number = match parse_block_number_value(log) {
            Ok(v) => v,
            Err(e) => {
                self.handle_notification_error(name, &e);
                return None;
            }
        };
        let log_index = match parse_log_index_value(log) {
            Ok(v) => v,
            Err(e) => {
                self.handle_notification_error(name, &e);
                return None;
            }
        };
        if let Some(cursor) = &watch_snapshot.cursor {
            if block_number < cursor.block_number
                || (block_number == cursor.block_number && log_index <= cursor.log_index)
            {
                self.stats.stale_logs += 1;
                return None;
            }
        }
        let topics = log.get("topics").and_then(|v| v.as_array());
        let kind = topics
            .and_then(|a| a.first())
            .map(|first| lc(&js_string_value(first)))
            .and_then(|t| classify_topic0(&t));
        let kind = match kind {
            Some(k) => k,
            None => return None,
        };
        let data = log
            .get("data")
            .map(js_string_value)
            .unwrap_or_else(|| "undefined".to_string());
        let mut swap_info: Option<BuiltSwap> = None;
        let mut new_reserves: Option<(U256, U256)> = None;
        if kind == "v2-sync" {
            match decode_v2_sync_data(&data) {
                Ok(dec) => new_reserves = Some((dec.reserve0, dec.reserve1)),
                Err(e) => {
                    self.handle_notification_error(name, &e);
                    return None;
                }
            }
        } else if kind == "v2-swap" {
            let topics_vec: Vec<String> = topics
                .map(|a| a.iter().map(js_string_value).collect())
                .unwrap_or_default();
            let dec = match decode_v2_swap(&topics_vec, &data) {
                Ok(d) => d,
                Err(e) => {
                    self.handle_notification_error(name, &e);
                    return None;
                }
            };
            match swap_from_v2(&dec, &watch_snapshot.pool) {
                Ok(s) => swap_info = Some(s),
                Err(e) => {
                    self.stats.decode_errors += 1;
                    let msg = format!("Swap 解码失败 {}: {}", watch_snapshot.pair, e);
                    self.log("warn", &msg);
                    return None;
                }
            }
        } else {
            return None;
        }
        let now = self.clock.now_ms();
        if let Some(w) = self.watches.get_mut(&token) {
            if let Some((r0, r1)) = new_reserves {
                w.reserve0 = r0;
                w.reserve1 = r1;
            }
            w.cursor = Some(WatchCursor {
                block_number,
                log_index,
            });
            w.last_event_at = Some(now);
        }
        self.last_log_at = Some(now);
        let updated = match self.watches.get(&token) {
            Some(w) => w.clone(),
            None => return None,
        };
        let tx_hash = lc_opt(log.get("transactionHash"));
        if kind == "v2-swap" && updated.last_emit_tx.as_deref() == Some(tx_hash.as_str()) {
            return None;
        }
        let spot = spot_from_reserves(&updated.pool, &updated.reserve0, &updated.reserve1);
        let spot = match spot {
            Some(s) if s.is_finite() && s.gt_f64(0.0) => s,
            _ => {
                let msg = format!("池储备为 0，跳过价格 {}", updated.pair);
                self.log("warn", &msg);
                return None;
            }
        };
        match self.quote_rate_for(&updated.quote) {
            Ok(QuoteRateOutcome::Ready(rate)) => {
                self.apply_price(
                    &token,
                    &updated.quote,
                    &updated.pair,
                    updated.platform.as_deref(),
                    kind,
                    swap_info,
                    &spot,
                    &tx_hash,
                    block_number,
                    log_index,
                    now,
                    &rate,
                );
                None
            }
            Ok(QuoteRateOutcome::Pending(idx)) => {
                self.deferreds[idx] = Some(PendingQuote {
                    name: name.to_string(),
                    token: token.clone(),
                    pair: updated.pair.clone(),
                    quote: updated.quote.clone(),
                    platform: updated.platform.clone(),
                    kind,
                    swap: swap_info,
                    spot,
                    tx_hash,
                    block_number,
                    log_index,
                    event_ts_ms: now,
                });
                Some(idx)
            }
            Err(e) => {
                self.handle_notification_error(name, &e);
                None
            }
        }
    }

    pub fn resolve_deferred(&mut self, index: usize, value_str: &str) -> Result<(), String> {
        if index >= self.deferreds.len() {
            return Err(format!("resolveDeferred: 不存在 deferred[{index}]"));
        }
        let pending = match self.deferreds[index].take() {
            Some(p) => p,
            None => return Err(format!("resolveDeferred: 不存在 deferred[{index}]")),
        };
        let rate = Decimal::from_str_with(DECIMAL60, value_str)
            .map_err(|e| e.to_string())?;
        let _ = &pending.name;
        self.apply_price(
            &pending.token,
            &pending.quote,
            &pending.pair,
            pending.platform.as_deref(),
            pending.kind,
            pending.swap,
            &pending.spot,
            &pending.tx_hash,
            pending.block_number,
            pending.log_index,
            pending.event_ts_ms,
            &rate,
        );
        Ok(())
    }

    pub fn on_client_error(&mut self, message: &str) {
        let msg = format!("外盘 WSS 错误: {}", message);
        self.log("warn", &msg);
    }

    pub fn on_client_close(&mut self, why: Option<&str>) {
        let w = match why {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => "unknown".to_string(),
        };
        let msg = format!("外盘 WSS 关闭: {}", w);
        self.log("warn", &msg);
    }

    pub fn provider_calls_note(&self) {}
}

enum QuoteRateOutcome {
    Ready(Decimal),
    Pending(usize),
}

pub fn lc(a: &str) -> String {
    a.to_lowercase()
}

fn lc_opt(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.to_lowercase(),
        Some(Value::Bool(b)) => if *b { "true".to_string() } else { "false".to_string() },
        Some(Value::Number(n)) => n.as_f64().map(|x| {
            if x == 0.0 {
                String::new()
            } else {
                richer_core::jsnum::number_to_string(x).to_lowercase()
            }
        }).unwrap_or_default(),
        Some(Value::Object(_)) | Some(Value::Array(_)) => String::new(),
    }
}
