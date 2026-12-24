//! Pool discovery / quote-rate resolution / takeover gates (port of
//! `src/collectors/external-market/pool-discovery.js`).
//!
//! Pure logic with an injected method-level `EvmRpc` trait (spec §6.6). Time is
//! injected (`now_sec`), and the module-level `QUOTE_DECIMALS` cache is made
//! explicit (`quote_decimals` map) per DIV-M4-003.

use std::cmp::Ordering;
use std::sync::Arc;

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL60};

use super::chain_configs::{ChainConfig, NATIVE_TOKEN_ADDRESS, ZERO_ADDRESS};
use super::swap_decoder::{
    decimals_of, human_i256, human_u256, spot_from_reserves, spot_from_sqrt_price_x96, PoolInfo,
};
use super::u256::{I256, U256};

pub const ZERO: &str = ZERO_ADDRESS;

pub const REASONS_NO_POOL: &str = "no_pool";
pub const REASONS_ZERO_LIQUIDITY: &str = "zero_liquidity";
pub const REASONS_NO_QUOTE_RATE: &str = "no_quote_rate";
pub const REASONS_STALE_POOL: &str = "stale_pool";
pub const REASONS_TVL_TOO_LOW: &str = "tvl_too_low";
pub const REASONS_READ_ERROR: &str = "read_error";

pub const DEFAULTS_MIN_TVL_USD: f64 = 5000.0;
pub const DEFAULTS_MIN_NATIVE_TVL_BNB: f64 = 100.0;
pub const DEFAULTS_MAX_STALE_SEC: f64 = 3600.0;
pub const DEFAULTS_QUOTE_RATE_MIN_WBNB: &str = "0.01";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockTag {
    Latest,
    Number(u64),
}

impl BlockTag {
    pub fn is_latest(&self) -> bool {
        matches!(self, BlockTag::Latest)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Slot0 {
    pub sqrt_price_x96: U256,
    pub tick: i64,
    pub observation_index: u16,
    pub observation_cardinality: u16,
    pub observation_cardinality_next: u16,
    pub fee_protocol: u8,
    pub unlocked: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Observations {
    pub block_timestamp: u32,
    pub tick_cumulative: u64,
    pub seconds_per_liquidity_cumulative_x128: u64,
    pub initialized: bool,
}


#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RpcError {
    pub message: String,
    pub code: Option<String>,
}

impl RpcError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
        }
    }
    pub fn with_code(message: impl Into<String>, code: Option<String>) -> Self {
        Self {
            message: message.into(),
            code,
        }
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RpcError {}

impl From<RpcError> for String {
    fn from(e: RpcError) -> Self {
        e.message
    }
}

/// Method-level EVM read interface (spec §6.6). Adapters adapt ethers-style
/// JSON-RPC; logical tests inject scripted stubs.
pub trait EvmRpc {
    fn block_number(&self) -> Result<u64, RpcError>;
    fn get_pair(&self, token_a: &str, token_b: &str, block: BlockTag) -> Result<String, RpcError>;
    fn get_pool(
        &self,
        factory: &str,
        token_a: &str,
        token_b: &str,
        fee: u32,
        block: BlockTag,
    ) -> Result<String, RpcError>;
    fn get_reserves(&self, pair: &str, block: BlockTag) -> Result<(U256, U256, u32), RpcError>;
    fn token0(&self, pool: &str, block: BlockTag) -> Result<String, RpcError>;
    fn token1(&self, pool: &str, block: BlockTag) -> Result<String, RpcError>;
    fn decimals(&self, token: &str, block: BlockTag) -> Result<u64, RpcError>;
    fn symbol(&self, token: &str, block: BlockTag) -> Result<String, RpcError>;
    fn balance_of(&self, token: &str, owner: &str, block: BlockTag) -> Result<U256, RpcError>;
    fn slot0(&self, pool: &str, block: BlockTag) -> Result<Slot0, RpcError>;
    fn liquidity(&self, pool: &str, block: BlockTag) -> Result<U256, RpcError>;
    fn observations(&self, pool: &str, index: u16, block: BlockTag) -> Result<Observations, RpcError>;
}

pub fn lc(a: &str) -> String {
    a.to_lowercase()
}

pub fn human(raw: &str, decimals: u32) -> Decimal {
    Decimal::from_str_with(DECIMAL60, raw)
        .unwrap_or_else(|_| Decimal::nan(DECIMAL60))
        .div(&super::swap_decoder::pow10(decimals as i64))
}

pub fn read_decimals_opt<P: EvmRpc + ?Sized>(
    provider: &P,
    address: &str,
    cache: Option<&mut IndexMap<String, u32>>,
    block: BlockTag,
) -> Result<u32, RpcError> {
    let a = lc(address);
    let mut cache = cache;
    if let Some(c) = cache.as_deref() {
        if let Some(v) = c.get(&a) {
            return Ok(*v);
        }
    }
    let raw = provider.decimals(&a, block)?;
    // JS Number(await erc.decimals()) then Number.isInteger && 0..=36 check.
    if raw > 36 {
        return Err(RpcError::new(format!("decimals 非法: {a} → {raw}")));
    }
    let d = raw as u32;
    if let Some(c) = cache.as_deref_mut() {
        c.insert(a, d);
    }
    Ok(d)
}

pub fn read_decimals<P: EvmRpc + ?Sized>(
    provider: &P,
    address: &str,
    cache: &mut IndexMap<String, u32>,
    block: BlockTag,
) -> Result<u32, RpcError> {
    read_decimals_opt(provider, address, Some(cache), block)
}

pub fn read_token_symbol<P: EvmRpc + ?Sized>(provider: &P, address: &str) -> Option<String> {
    let a = lc(address);
    match provider.symbol(&a, BlockTag::Latest) {
        Ok(s) => {
            let bytes_len = s.len();
            if bytes_len > 0 && bytes_len <= 32 {
                Some(s)
            } else {
                None
            }
        }
        Err(_) => None,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct V2State {
    pub reserve0: U256,
    pub reserve1: U256,
    pub block_timestamp_last: i64,
    pub token0: String,
    pub token1: String,
}

pub fn read_v2_state<P: EvmRpc + ?Sized>(
    provider: &P,
    pair_address: &str,
    block: BlockTag,
) -> Result<V2State, RpcError> {
    let a = lc(pair_address);
    // JS Promise.all initiates all three calls before awaiting/rejecting.
    let reserves_r = provider.get_reserves(&a, block);
    let token0_r = provider.token0(&a, block);
    let token1_r = provider.token1(&a, block);
    let reserves = reserves_r?;
    let token0 = lc(&token0_r?);
    let token1 = lc(&token1_r?);
    Ok(V2State {
        reserve0: reserves.0,
        reserve1: reserves.1,
        block_timestamp_last: reserves.2 as i64,
        token0,
        token1,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct V3State {
    pub sqrt_price_x96: U256,
    pub liquidity: U256,
    pub token0: String,
    pub token1: String,
    pub last_activity_ts: Option<i64>,
}

pub fn read_v3_state<P: EvmRpc + ?Sized>(
    provider: &P,
    pool_address: &str,
    block: BlockTag,
) -> Result<V3State, RpcError> {
    let a = lc(pool_address);
    let slot0_r = provider.slot0(&a, block);
    let liquidity_r = provider.liquidity(&a, block);
    let token0_r = provider.token0(&a, block);
    let token1_r = provider.token1(&a, block);
    let slot0 = slot0_r?;
    let liquidity = liquidity_r?;
    let token0 = lc(&token0_r?);
    let token1 = lc(&token1_r?);
    let mut last_activity_ts = None;
    if slot0.observation_index > 0 {
        match provider.observations(&a, slot0.observation_index, block) {
            Ok(obs) => last_activity_ts = Some(obs.block_timestamp as i64),
            Err(_) => last_activity_ts = None,
        }
    }
    Ok(V3State {
        sqrt_price_x96: slot0.sqrt_price_x96,
        liquidity,
        token0,
        token1,
        last_activity_ts,
    })
}

pub fn assert_pool_matches(pool: &PoolInfo) -> Result<(), String> {
    let members = [pool.token0.as_str(), pool.token1.as_str()];
    if !members.contains(&pool.token.as_str())
        || !members.contains(&pool.quote.as_str())
        || pool.token0 == pool.token1
    {
        return Err(format!(
            "池 {} 的代币对 ({}/{}) 与预期的 {}/{} 不符",
            pool.address, pool.token0, pool.token1, pool.token, pool.quote
        ));
    }
    Ok(())
}

pub fn anchor_pool<P: EvmRpc + ?Sized>(
    provider: &P,
    pool: &mut PoolInfo,
    cache: &mut IndexMap<String, u32>,
    block: BlockTag,
) -> Result<(), RpcError> {
    match pool.version {
        2 => {
            let s = read_v2_state(provider, &pool.address, block)?;
            let d0 = read_decimals(provider, &s.token0, cache, block)?;
            let d1 = read_decimals(provider, &s.token1, cache, block)?;
            pool.token0 = s.token0.clone();
            pool.token1 = s.token1.clone();
            pool.decimals0 = d0;
            pool.decimals1 = d1;
            assert_pool_matches(pool).map_err(RpcError::new)?;
            pool.reserve0 = Some(s.reserve0);
            pool.reserve1 = Some(s.reserve1);
            pool.spot = spot_from_reserves(pool, &s.reserve0, &s.reserve1);
            pool.last_activity_ts = Some(s.block_timestamp_last);
            Ok(())
        }
        3 => {
            let s = read_v3_state(provider, &pool.address, block)?;
            let d0 = read_decimals(provider, &s.token0, cache, block)?;
            let d1 = read_decimals(provider, &s.token1, cache, block)?;
            pool.token0 = s.token0.clone();
            pool.token1 = s.token1.clone();
            pool.decimals0 = d0;
            pool.decimals1 = d1;
            assert_pool_matches(pool).map_err(RpcError::new)?;
            pool.sqrt_price_x96 = Some(s.sqrt_price_x96);
            pool.liquidity = Some(s.liquidity);
            pool.spot = spot_from_sqrt_price_x96(pool, &s.sqrt_price_x96);
            pool.last_activity_ts = s.last_activity_ts;
            Ok(())
        }
        v => Err(RpcError::new(format!("未知的池版本: {v}"))),
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum PoolSpotState {
    V2 {
        reserve0: U256,
        reserve1: U256,
        block_timestamp_last: i64,
    },
    V3 {
        sqrt_price_x96: U256,
    },
}

pub fn read_pool_spot<P: EvmRpc + ?Sized>(
    provider: &P,
    pool: &PoolInfo,
    block: BlockTag,
) -> Result<(Option<Decimal>, PoolSpotState), RpcError> {
    match pool.version {
        2 => {
            let reserves = provider.get_reserves(&lc(&pool.address), block)?;
            Ok((
                spot_from_reserves(pool, &reserves.0, &reserves.1),
                PoolSpotState::V2 {
                    reserve0: reserves.0,
                    reserve1: reserves.1,
                    block_timestamp_last: reserves.2 as i64,
                },
            ))
        }
        3 => {
            let slot0 = provider.slot0(&lc(&pool.address), block)?;
            Ok((
                spot_from_sqrt_price_x96(pool, &slot0.sqrt_price_x96),
                PoolSpotState::V3 {
                    sqrt_price_x96: slot0.sqrt_price_x96,
                },
            ))
        }
        v => Err(RpcError::new(format!("未知的池版本: {v}"))),
    }
}

pub fn sort_tokens(a: &str, b: &str) -> [String; 2] {
    if a.to_lowercase() < b.to_lowercase() {
        [a.to_string(), b.to_string()]
    } else {
        [b.to_string(), a.to_string()]
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct QuoteRatePool {
    pub address: Option<String>,
    pub version: u32,
    pub token0: String,
    pub token1: String,
    pub decimals0: u32,
    pub decimals1: u32,
    pub token: String,
    pub quote: String,
    pub fee_tier: Option<u32>,
}

impl QuoteRatePool {
    pub fn to_pool_info(&self) -> PoolInfo {
        PoolInfo {
            address: self.address.clone().unwrap_or_default(),
            version: self.version,
            token: self.token.clone(),
            quote: self.quote.clone(),
            token0: self.token0.clone(),
            token1: self.token1.clone(),
            decimals0: self.decimals0,
            decimals1: self.decimals1,
            fee_tier: self.fee_tier,
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct QuoteRateEntry {
    pub pool: QuoteRatePool,
    pub rate: Decimal,
}

pub type QuoteRateCache = IndexMap<String, Arc<QuoteRateEntry>>;
pub type QuoteDecimalsCache = IndexMap<String, u32>;

pub struct FoundV3Pool {
    pub address: String,
    pub fee_tier: u32,
    pub state: V3State,
}

pub fn resolve_quote_rate_pool<P: EvmRpc + ?Sized>(
    provider: &P,
    chain: &ChainConfig,
    quote: &str,
    cache: &mut QuoteRateCache,
    quote_decimals: &mut QuoteDecimalsCache,
) -> Result<Option<Arc<QuoteRateEntry>>, String> {
    let q = lc(quote);
    if q == chain.wbnb {
        let entry = QuoteRateEntry {
            pool: QuoteRatePool {
                address: None,
                version: 2,
                token0: String::new(),
                token1: String::new(),
                decimals0: 18,
                decimals1: 18,
                token: q.clone(),
                quote: chain.wbnb.to_string(),
                fee_tier: None,
            },
            rate: Decimal::from_i64_with(DECIMAL60, 1),
        };
        return Ok(Some(Arc::new(entry)));
    }
    if let Some(hit) = cache.get(&q) {
        return Ok(Some(hit.clone()));
    }
    let mut found: Option<Arc<QuoteRateEntry>> = None;
    let pair = provider.get_pair(&q, chain.wbnb, BlockTag::Latest)?;
    let pair_lc = pair.to_lowercase();
    if !pair.is_empty() && pair_lc != ZERO {
        let s = read_v2_state(provider, &pair_lc, BlockTag::Latest)?;
        let quote_is_0 = s.token0 == q;
        let r_quote = if quote_is_0 { s.reserve0 } else { s.reserve1 };
        let r_wbnb = if quote_is_0 { s.reserve1 } else { s.reserve0 };
        let wbnb_human = human_u256(&r_wbnb, 18);
        if !r_wbnb.is_zero() && !r_quote.is_zero() && wbnb_human.gte_f64(0.01) {
            let dq = read_decimals(provider, &q, quote_decimals, BlockTag::Latest)?;
            let pool = QuoteRatePool {
                address: Some(lc(&pair)),
                version: 2,
                token0: s.token0.clone(),
                token1: s.token1.clone(),
                decimals0: if s.token0 == q { dq } else { 18 },
                decimals1: if s.token1 == q { dq } else { 18 },
                token: q.clone(),
                quote: chain.wbnb.to_string(),
                fee_tier: None,
            };
            let pool_info = pool.to_pool_info();
            let rate = spot_from_reserves(&pool_info, &s.reserve0, &s.reserve1)
                .unwrap_or_else(|| Decimal::nan(DECIMAL60));
            found = Some(Arc::new(QuoteRateEntry { pool, rate }));
        }
    }
    if found.is_none() {
        let mut pools: Vec<FoundV3Pool> = Vec::new();
        for fa in chain.v3_factories.iter() {
            for fee in chain.v3_fee_tiers.iter() {
                let sorted = sort_tokens(&q, chain.wbnb);
                let addr = provider.get_pool(fa, &sorted[0], &sorted[1], *fee, BlockTag::Latest)?;
                if addr.is_empty() || addr.to_lowercase() == ZERO {
                    continue;
                }
                let s = read_v3_state(provider, &addr, BlockTag::Latest)?;
                if !s.liquidity.is_zero() {
                    pools.push(FoundV3Pool {
                        address: lc(&addr),
                        fee_tier: *fee,
                        state: s,
                    });
                }
            }
        }
        if !pools.is_empty() {
            pools.sort_by(|a, b| b.state.liquidity.cmp_u(&a.state.liquidity));
            let best = &pools[0];
            let dq = read_decimals(provider, &q, quote_decimals, BlockTag::Latest)?;
            let pool = QuoteRatePool {
                address: Some(best.address.clone()),
                version: 3,
                token0: best.state.token0.clone(),
                token1: best.state.token1.clone(),
                decimals0: if best.state.token0 == q { dq } else { 18 },
                decimals1: if best.state.token1 == q { dq } else { 18 },
                token: q.clone(),
                quote: chain.wbnb.to_string(),
                fee_tier: Some(best.fee_tier),
            };
            let pool_info = pool.to_pool_info();
            let rate = spot_from_sqrt_price_x96(&pool_info, &best.state.sqrt_price_x96)
                .unwrap_or_else(|| Decimal::nan(DECIMAL60));
            found = Some(Arc::new(QuoteRateEntry { pool, rate }));
        }
    }
    if let Some(entry) = &found {
        if entry.rate.is_finite() && entry.rate.gt_f64(0.0) {
            cache.insert(q, entry.clone());
            return Ok(Some(entry.clone()));
        }
    }
    Ok(None)
}

pub fn resolve_quote_rate_bnb<P: EvmRpc + ?Sized>(
    provider: &P,
    chain: &ChainConfig,
    quote: &str,
    cache: &mut QuoteRateCache,
    quote_decimals: &mut QuoteDecimalsCache,
) -> Result<Option<Decimal>, String> {
    let found = resolve_quote_rate_pool(provider, chain, quote, cache, quote_decimals)?;
    Ok(found.map(|e| e.rate.clone()))
}

#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub version: u32,
    pub address: String,
    pub quote: String,
    pub fee_tier: Option<u32>,
    pub factory: Option<String>,
    pub reason: Option<String>,
    pub pool_meta: Option<PoolInfo>,
    pub last_activity_ts: Option<Option<i64>>,
    pub spot: Option<Decimal>,
    pub bnb_per_quote: Option<Decimal>,
    pub tvl_bnb: Option<Decimal>,
    pub tvl_usd: Option<Decimal>,
    pub stale_exempt: bool,
    pub error: Option<String>,
}

impl Candidate {
    fn new_v2(address: String, quote: String) -> Self {
        Self {
            version: 2,
            address,
            quote,
            fee_tier: None,
            factory: None,
            reason: None,
            pool_meta: None,
            last_activity_ts: None,
            spot: None,
            bnb_per_quote: None,
            tvl_bnb: None,
            tvl_usd: None,
            stale_exempt: false,
            error: None,
        }
    }
    fn new_v3(address: String, quote: String, fee: u32, factory: String) -> Self {
        Self {
            version: 3,
            address,
            quote,
            fee_tier: Some(fee),
            factory: Some(factory),
            reason: None,
            pool_meta: None,
            last_activity_ts: None,
            spot: None,
            bnb_per_quote: None,
            tvl_bnb: None,
            tvl_usd: None,
            stale_exempt: false,
            error: None,
        }
    }
}

pub fn enumerate_candidates<P: EvmRpc + ?Sized>(
    provider: &P,
    chain: &ChainConfig,
    token: &str,
    is_native: bool,
    extra_quotes: Option<&[String]>,
) -> Result<Vec<Candidate>, String> {
    let v2_quotes: Vec<String> = if is_native {
        vec![chain.usdt.to_string()]
    } else {
        let mut v: Vec<String> = chain.v2_quotes.iter().map(|q| q.to_string()).collect();
        if let Some(extras) = extra_quotes {
            for q in extras {
                let ql = lc(q);
                if ql != NATIVE_TOKEN_ADDRESS && ql != token && ql != ZERO {
                    v.push(ql);
                }
            }
        }
        v
    };
    let v3_quotes: Vec<String> = if is_native {
        vec![chain.usdt.to_string()]
    } else {
        chain.v3_quotes.iter().map(|q| q.to_string()).collect()
    };
    let mut out: Vec<Candidate> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for q in v2_quotes {
        if seen.contains(&q) {
            continue;
        }
        seen.push(q.clone());
        let addr = provider.get_pair(token, &q, BlockTag::Latest)?;
        if !addr.is_empty() && addr.to_lowercase() != ZERO {
            out.push(Candidate::new_v2(lc(&addr), q));
        }
    }
    for fa in chain.v3_factories.iter() {
        for q in v3_quotes.iter() {
            let sorted = sort_tokens(token, q);
            for fee in chain.v3_fee_tiers.iter() {
                let addr = provider.get_pool(fa, &sorted[0], &sorted[1], *fee, BlockTag::Latest)?;
                if !addr.is_empty() && addr.to_lowercase() != ZERO {
                    out.push(Candidate::new_v3(lc(&addr), q.clone(), *fee, fa.to_string()));
                }
            }
        }
    }
    Ok(out)
}

pub struct EvalCtx<'a> {
    pub decimals_cache: &'a mut IndexMap<String, u32>,
    pub quote_rates: &'a mut QuoteRateCache,
    pub quote_decimals: &'a mut QuoteDecimalsCache,
    pub bnb_usd: Option<Decimal>,
    pub is_native: bool,
    pub min_tvl_usd: f64,
    pub min_native_tvl_bnb: f64,
    pub max_stale_sec: f64,
    pub covered_address: Option<String>,
    pub now_sec: i64,
}

enum EvalErr {
    Reason(&'static str),
    Rpc(String),
}

struct ReadData {
    spot: Decimal,
    tvl_quote: Decimal,
}

pub fn evaluate_candidate<P: EvmRpc + ?Sized>(
    provider: &P,
    chain: &ChainConfig,
    cand: &mut Candidate,
    token_address: &str,
    ctx: &mut EvalCtx<'_>,
) {
    let fail = |cand: &mut Candidate, reason: &'static str| {
        cand.reason = Some(reason.to_string());
    };
    let mut pool = PoolInfo {
        address: cand.address.clone(),
        version: cand.version,
        quote: cand.quote.clone(),
        token: token_address.to_string(),
        fee_tier: cand.fee_tier,
        ..Default::default()
    };
    let read_result: Result<ReadData, EvalErr> = (|| {
        if cand.version == 2 {
            let s = read_v2_state(provider, &cand.address, BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            let d0 = read_decimals_opt(provider, &s.token0, Some(ctx.decimals_cache), BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            let d1 = read_decimals_opt(provider, &s.token1, Some(ctx.decimals_cache), BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            pool.token0 = s.token0.clone();
            pool.token1 = s.token1.clone();
            pool.decimals0 = d0;
            pool.decimals1 = d1;
            assert_pool_matches(&pool).map_err(EvalErr::Rpc)?;
            cand.pool_meta = Some(pool.clone());
            let spot = spot_from_reserves(&pool, &s.reserve0, &s.reserve1);
            cand.last_activity_ts = Some(Some(s.block_timestamp_last));
            let spot = match spot {
                Some(v) => v,
                None => return Err(EvalErr::Reason(REASONS_ZERO_LIQUIDITY)),
            };
            let quote_is_0 = s.token0 == pool.quote;
            let quote_reserve = if quote_is_0 { &s.reserve0 } else { &s.reserve1 };
            let quote_dec = if quote_is_0 { d0 } else { d1 };
            let tvl_quote = human_u256(quote_reserve, quote_dec)
                .times(&Decimal::from_i64_with(DECIMAL60, 2));
            Ok(ReadData { spot, tvl_quote })
        } else {
            let s = read_v3_state(provider, &cand.address, BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            let d0 = read_decimals_opt(provider, &s.token0, Some(ctx.decimals_cache), BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            let d1 = read_decimals_opt(provider, &s.token1, Some(ctx.decimals_cache), BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            pool.token0 = s.token0.clone();
            pool.token1 = s.token1.clone();
            pool.decimals0 = d0;
            pool.decimals1 = d1;
            assert_pool_matches(&pool).map_err(EvalErr::Rpc)?;
            cand.pool_meta = Some(pool.clone());
            cand.last_activity_ts = Some(s.last_activity_ts);
            if s.liquidity.is_zero() {
                return Err(EvalErr::Reason(REASONS_ZERO_LIQUIDITY));
            }
            let spot = spot_from_sqrt_price_x96(&pool, &s.sqrt_price_x96);
            let spot = match spot {
                Some(v) => v,
                None => return Err(EvalErr::Reason(REASONS_ZERO_LIQUIDITY)),
            };
            let bal_t = provider
                .balance_of(token_address, &cand.address, BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            let bal_q = provider
                .balance_of(&pool.quote, &cand.address, BlockTag::Latest)
                .map_err(|e| EvalErr::Rpc(e.message))?;
            let t0 = s.token0 == token_address;
            let token_dec = if t0 { d0 } else { d1 };
            let quote_dec = if t0 { d1 } else { d0 };
            let tvl_quote = human_u256(&bal_t, token_dec)
                .times(&spot)
                .plus(&human_u256(&bal_q, quote_dec));
            Ok(ReadData { spot, tvl_quote })
        }
    })();
    let data = match read_result {
        Ok(d) => d,
        Err(EvalErr::Reason(r)) => {
            fail(cand, r);
            return;
        }
        Err(EvalErr::Rpc(msg)) => {
            cand.error = Some(msg);
            fail(cand, REASONS_READ_ERROR);
            return;
        }
    };
    cand.spot = Some(data.spot.clone());
    let bnb_per_quote_res: Result<Option<Decimal>, String> = if ctx.is_native {
        Ok(Some(
            Decimal::from_i64_with(DECIMAL60, 1).div(&data.spot),
        ))
    } else {
        resolve_quote_rate_bnb(
            provider,
            chain,
            &pool.quote,
            ctx.quote_rates,
            ctx.quote_decimals,
        )
        .map(|r| r.map(|d| Decimal::from_decimal_with(DECIMAL60, &d)))
    };
    let bnb_per_quote = match bnb_per_quote_res {
        Ok(Some(v)) => v,
        Ok(None) => {
            fail(cand, REASONS_NO_QUOTE_RATE);
            return;
        }
        Err(msg) => {
            cand.error = Some(msg);
            fail(cand, REASONS_READ_ERROR);
            return;
        }
    };
    cand.bnb_per_quote = Some(bnb_per_quote.clone());
    let tvl_bnb = data.tvl_quote.times(&bnb_per_quote);
    cand.tvl_bnb = Some(tvl_bnb.clone());
    if let Some(last) = cand.last_activity_ts.flatten() {
        if (ctx.now_sec as f64) - (last as f64) > ctx.max_stale_sec {
            let covered = ctx
                .covered_address
                .as_deref()
                .map(|c| c == cand.address)
                .unwrap_or(false);
            if !covered {
                fail(cand, REASONS_STALE_POOL);
                return;
            }
            cand.stale_exempt = true;
        }
    }
    if ctx.is_native {
        if tvl_bnb.lt_f64(ctx.min_native_tvl_bnb) {
            fail(cand, REASONS_TVL_TOO_LOW);
        }
        return;
    }
    let bnb_usd = match &ctx.bnb_usd {
        Some(v) => v,
        None => {
            fail(cand, REASONS_NO_QUOTE_RATE);
            return;
        }
    };
    let tvl_usd = tvl_bnb.times(bnb_usd);
    cand.tvl_usd = Some(tvl_usd.clone());
    if tvl_usd.lt_f64(ctx.min_tvl_usd) {
        fail(cand, REASONS_TVL_TOO_LOW);
    }
}

#[derive(Clone, Debug, Default)]
pub struct DiscoverOptions {
    pub bnb_usd: Option<Decimal>,
    pub decimals_cache: Option<IndexMap<String, u32>>,
    pub quote_rates: Option<QuoteRateCache>,
    pub min_tvl_usd: Option<f64>,
    pub min_native_tvl_bnb: Option<f64>,
    pub max_stale_sec: Option<f64>,
    pub extra_quotes: Option<Vec<String>>,
    pub covered_pool_address: Option<String>,
    pub is_native: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TokenInfoOut {
    pub address: String,
    pub decimals: u32,
    pub symbol: Option<String>,
}

#[derive(Clone, Debug)]
pub struct DiscoveryResult {
    pub token: TokenInfoOut,
    pub candidates: Vec<Candidate>,
    pub chosen: Option<Candidate>,
    pub uncovered_reason: Option<String>,
}

pub fn discover_main_pool<P: EvmRpc + ?Sized>(
    provider: &P,
    chain: &ChainConfig,
    token_address: &str,
    o: &mut DiscoverOptions,
    quote_decimals: &mut QuoteDecimalsCache,
    now_sec: i64,
) -> Result<DiscoveryResult, String> {
    let token_address_lc = lc(token_address);
    // JS semantics (§2.3.4): o.decimalsCache / o.quoteRates are the caller's
    // Maps when supplied and must be mutated in place (token decimals write,
    // candidate cache hits, cross-token quote-rate reuse). When absent a fresh
    // internal Map is used and not exposed back.
    let had_decimals_cache = o.decimals_cache.is_some();
    let mut ctx_decimals = o.decimals_cache.take().unwrap_or_default();
    let initial_cache = if had_decimals_cache {
        Some(&mut ctx_decimals)
    } else {
        None
    };
    let decimals = match read_decimals_opt(
        provider,
        &token_address_lc,
        initial_cache,
        BlockTag::Latest,
    ) {
        Ok(v) => v,
        Err(e) => {
            if had_decimals_cache {
                o.decimals_cache = Some(ctx_decimals);
            }
            return Err(e.message);
        }
    };
    let symbol = read_token_symbol(provider, &token_address_lc);
    let token = TokenInfoOut {
        address: token_address_lc.clone(),
        decimals,
        symbol,
    };

    let had_quote_rates = o.quote_rates.is_some();
    let mut ctx_quote_rates = o.quote_rates.take().unwrap_or_default();
    let mut ctx = EvalCtx {
        decimals_cache: &mut ctx_decimals,
        quote_rates: &mut ctx_quote_rates,
        quote_decimals,
        bnb_usd: o.bnb_usd.clone(),
        is_native: o.is_native,
        min_tvl_usd: o.min_tvl_usd.unwrap_or(DEFAULTS_MIN_TVL_USD),
        min_native_tvl_bnb: o.min_native_tvl_bnb.unwrap_or(DEFAULTS_MIN_NATIVE_TVL_BNB),
        max_stale_sec: o.max_stale_sec.unwrap_or(DEFAULTS_MAX_STALE_SEC),
        covered_address: o.covered_pool_address.as_deref().map(lc),
        now_sec,
    };
    let mut candidates = match enumerate_candidates(
        provider,
        chain,
        &token.address,
        o.is_native,
        o.extra_quotes.as_deref(),
    ) {
        Ok(v) => v,
        Err(e) => {
            // Borrow of ctx ends here; restore caller Maps before returning.
            drop(ctx);
            if had_decimals_cache {
                o.decimals_cache = Some(ctx_decimals);
            }
            if had_quote_rates {
                o.quote_rates = Some(ctx_quote_rates);
            }
            return Err(e);
        }
    };
    for cand in candidates.iter_mut() {
        evaluate_candidate(provider, chain, cand, &token.address, &mut ctx);
    }
    // Release ctx borrows before moving caches back to caller options.
    drop(ctx);
    if had_decimals_cache {
        o.decimals_cache = Some(ctx_decimals);
    }
    if had_quote_rates {
        o.quote_rates = Some(ctx_quote_rates);
    }
    candidates.sort_by(|a, b| {
        let av = a.tvl_bnb.as_ref().map(|d| d.to_number()).unwrap_or(-1.0);
        let bv = b.tvl_bnb.as_ref().map(|d| d.to_number()).unwrap_or(-1.0);
        match bv.partial_cmp(&av) {
            Some(o) => o,
            None => Ordering::Equal,
        }
    });
    let chosen = candidates
        .iter()
        .find(|c| c.reason.is_none())
        .cloned();
    let uncovered_reason = if chosen.is_none() {
        if candidates.is_empty() {
            Some(REASONS_NO_POOL.to_string())
        } else {
            candidates[0].reason.clone()
        }
    } else {
        None
    };
    Ok(DiscoveryResult {
        token,
        candidates,
        chosen,
        uncovered_reason,
    })
}

pub fn discover_native_rate<P: EvmRpc + ?Sized>(
    provider: &P,
    chain: &ChainConfig,
    o: &mut DiscoverOptions,
    quote_decimals: &mut QuoteDecimalsCache,
    now_sec: i64,
) -> Result<DiscoveryResult, String> {
    // JS: discoverMainPool(provider, chain, chain.wbnb, { ...o, isNative: true, bnbUsd: null })
    // Spread creates a new options object but keeps the same caller Maps, so
    // cache writes must propagate back to `o`.
    let saved_is_native = o.is_native;
    let saved_bnb_usd = o.bnb_usd.clone();
    o.is_native = true;
    o.bnb_usd = None;
    let r = discover_main_pool(provider, chain, chain.wbnb, o, quote_decimals, now_sec);
    o.is_native = saved_is_native;
    o.bnb_usd = saved_bnb_usd;
    let r = r?;
    if r.chosen.is_none() {
        let reason = r.uncovered_reason.clone().unwrap_or_default();
        return Err(format!(
            "未找到合格的 {}/稳定币汇率池（{}）: {}",
            chain.native_symbol, chain.usdt, reason
        ));
    }
    Ok(r)
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimedJsonRpcProviderConfig {
    pub http_url: String,
    pub chain_id: u64,
    pub timeout_ms: f64,
    pub conn_timeout_ms: f64,
    pub batch_max_count: u32,
    pub static_network: bool,
    pub ctor_name: &'static str,
    pub own_key_has_timeout: bool,
}

pub fn create_provider(
    http_url: &str,
    chain: &ChainConfig,
    opts_fetch_timeout_ms: Option<f64>,
) -> TimedJsonRpcProviderConfig {
    // JS opts.fetchTimeoutMs ?? 8000 (preserve 0 / negative / fractional values).
    let timeout_val = opts_fetch_timeout_ms.unwrap_or(8000.0);
    TimedJsonRpcProviderConfig {
        http_url: http_url.to_string(),
        chain_id: chain.chain_id,
        timeout_ms: timeout_val,
        conn_timeout_ms: timeout_val,
        batch_max_count: 1,
        static_network: true,
        ctor_name: "TimedJsonRpcProvider",
        own_key_has_timeout: true,
    }
}

// Keep helper exports referenced by crate consumers.
pub fn human_i256_raw(raw: &I256, decimals: u32) -> Decimal {
    human_i256(raw, decimals)
}

pub fn decimals_of_pool(pool: &PoolInfo, which: &str) -> u32 {
    decimals_of(pool, which)
}
