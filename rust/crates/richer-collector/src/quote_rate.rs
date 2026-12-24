//! Quote rate pure math + TTL/SWR/negative-cache state (spec §4.3, §5.7, §13).
//!
//! Pure functions mirror JS Number/BigInt operation order exactly; RPC results
//! are injected through [`ChainRpc`].


use indexmap::IndexMap;
use richer_core::jsnum;
use richer_core::jsnum::bigint::BigUint;
use richer_core::launch_price::p0_bnb_from_max_raising;

use crate::abi::parse_biguint;
use crate::config::{
    Platform, PCS_V2_FACTORY, PCS_V3_FACTORY, USDT_BSC, V3_FEE_TIERS, WBNB_BSC, ZERO_ADDRESS,
};
use crate::sinks::{ChainRpc, Logger};
use crate::types::{bigint_from_rounded, format_ether_f64, format_ether_str, normalize_bigint_string};

/// `isDustV2WbnbReserve(wbnbReserveWei, minBnb=0.01)` (FM:1323 / FL:1036).
pub fn is_dust_v2_wbnb_reserve(wbnb_reserve_wei: &str, min_bnb: f64) -> bool {
    let min_wei_s = bigint_from_rounded(min_bnb * 1e18);
    let min_wei = match parse_biguint(&min_wei_s) {
        Some(b) => b,
        None => return false,
    };
    match parse_biguint(wbnb_reserve_wei) {
        Some(res) => res.cmp(&min_wei) == std::cmp::Ordering::Less,
        None => false,
    }
}

fn mul_pow10(v: &BigUint, exp: f64) -> Option<BigUint> {
    if !exp.is_finite() || exp < 0.0 || exp.fract() != 0.0 || exp > 300.0 {
        return None;
    }
    let mut out = v.clone();
    let n = exp as usize;
    for _ in 0..n {
        out.mul_small(10);
    }
    Some(out)
}

fn biguint_to_number(v: &BigUint) -> f64 {
    jsnum::string_to_number(&v.to_decimal_string())
}

fn biguint_zero(v: &BigUint) -> bool {
    v.is_zero()
}

/// Source ① V2 rate pure math:
/// `rate = Number(wbnbReserve * 10^decimals) / Number(quoteReserve * 10^18)`.
pub fn v2_rate(
    reserve0: &str,
    reserve1: &str,
    token0: &str,
    quote: &str,
    quote_decimals: f64,
) -> Result<Option<f64>, String> {
    let r0 = parse_biguint(reserve0).ok_or_else(|| "invalid reserve0 bigint".to_string())?;
    let r1 = parse_biguint(reserve1).ok_or_else(|| "invalid reserve1 bigint".to_string())?;
    if biguint_zero(&r0) || biguint_zero(&r1) {
        return Ok(None);
    }
    let quote_is_token0 = token0.to_lowercase() == quote;
    let (num_res, den_res) = if quote_is_token0 { (&r1, &r0) } else { (&r0, &r1) };
    if expt(quote_decimals).is_none() {
        return Err("invalid decimals".to_string());
    }
    let num_scaled = mul_pow10(num_res, quote_decimals)
        .ok_or_else(|| "invalid decimals".to_string())?;
    let den_scaled = mul_pow10(den_res, 18.0).ok_or_else(|| "invalid decimals".to_string())?;
    let num = biguint_to_number(&num_scaled);
    let den = biguint_to_number(&den_scaled);
    let rate = num / den;
    Ok(if rate > 0.0 { Some(rate) } else { None })
}

fn expt(dec: f64) -> Option<f64> {
    if dec.is_finite() && dec >= 0.0 && dec.fract() == 0.0 && dec <= 300.0 {
        Some(dec)
    } else {
        None
    }
}

/// Source ②/③ V3 other-per-quote pure math.
pub fn v3_other_per_quote(
    sqrt_price_x96: &str,
    token0: &str,
    quote: &str,
    quote_decimals: f64,
) -> Option<f64> {
    let sqrt_dec = normalize_bigint_string(sqrt_price_x96);
    let sqrt_b = parse_biguint(&sqrt_dec)?;
    if sqrt_b.is_zero() {
        return None;
    }
    let sqrt_num = jsnum::string_to_number(&sqrt_b.to_decimal_string());
    let denom = jsnum::pow(2.0, 96.0);
    let ratio = sqrt_num / denom;
    let raw = jsnum::pow(ratio, 2.0);
    let other_decimals = 18.0;
    let other_per_quote = if token0.to_lowercase() == quote {
        raw * jsnum::pow(10.0, quote_decimals - other_decimals)
    } else {
        1.0 / (raw * jsnum::pow(10.0, other_decimals - quote_decimals))
    };
    // JS: `if (!(otherPerQuote > 0)) return null;` — Infinity passes the JS guard.
    if other_per_quote > 0.0 {
        Some(other_per_quote)
    } else {
        None
    }
}

/// `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)` (reuses richer-core).
pub fn p0_bnb(max_raising_wei: &str, quote_bnb_rate: f64) -> Option<f64> {
    let wei_dec = normalize_bigint_string(max_raising_wei);
    match p0_bnb_from_max_raising(
        &jsnum::JsValue::BigInt(wei_dec),
        &jsnum::JsValue::Number(quote_bnb_rate),
    ) {
        Ok(v) => v,
        Err(_) => None,
    }
}

/// Multi-hop source ④ rate from last amount out (wei).
pub fn multihop_rate(amount_out_wei: &str) -> Option<f64> {
    let wbnb_out = format_ether_f64(amount_out_wei);
    if wbnb_out > 0.0 {
        Some(wbnb_out)
    } else {
        None
    }
}

/// Cached quote→BNB rate entry (`rate === null` encoded as `negative: true`).
#[derive(Debug, Clone, PartialEq)]
pub struct RateEntry {
    pub rate: Option<f64>,
    pub fetched_at_ms: f64,
    pub negative: bool,
}

#[derive(Debug, Clone)]
pub struct QuoteRateCache {
    pub entries: IndexMap<String, RateEntry>,
    pub ttl_ms: f64,
    pub stale_max_ms: f64,
    pub neg_ttl_ms: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ConversionDecision {
    /// Cached negative within negTtl → return null without refresh.
    NegativeFresh,
    /// Cached positive within ttl → return cached rate.
    PositiveFresh(f64),
    /// Cached positive beyond ttl but within staleMax → use old rate + background refresh.
    StaleUseOld(f64),
    /// No cache or expired → blocking refresh.
    Refresh,
}

impl QuoteRateCache {
    pub fn new(ttl_ms: f64, stale_max_ms: f64, neg_ttl_ms: f64) -> Self {
        Self {
            entries: IndexMap::new(),
            ttl_ms,
            stale_max_ms,
            neg_ttl_ms,
        }
    }

    pub fn has(&self, quote: &str) -> bool {
        self.entries.contains_key(quote)
    }

    pub fn size(&self) -> usize {
        self.entries.len()
    }

    pub fn set_result(&mut self, quote: &str, rate: Option<f64>, now_ms: f64) {
        self.entries.insert(
            quote.to_string(),
            RateEntry {
                rate,
                fetched_at_ms: now_ms,
                negative: rate.is_none(),
            },
        );
    }

    pub fn set_negative(&mut self, quote: &str, now_ms: f64) {
        self.entries.insert(
            quote.to_string(),
            RateEntry {
                rate: None,
                fetched_at_ms: now_ms,
                negative: true,
            },
        );
    }

    /// `_getQuoteConversion` cache decision (FM:1457 / FL:934).
    pub fn decide(&self, quote: &str, now_ms: f64) -> ConversionDecision {
        if let Some(cached) = self.entries.get(quote) {
            let age = now_ms - cached.fetched_at_ms;
            if cached.negative {
                if age < self.neg_ttl_ms {
                    return ConversionDecision::NegativeFresh;
                }
            } else if age < self.ttl_ms {
                if let Some(r) = cached.rate {
                    return ConversionDecision::PositiveFresh(r);
                }
            } else if age < self.stale_max_ms {
                if let Some(r) = cached.rate {
                    return ConversionDecision::StaleUseOld(r);
                }
            }
        }
        ConversionDecision::Refresh
    }
}

// ── RPC-backed rate sources ────────────────────────────────────────────

fn quote_decimals_of(
    rpc: &mut dyn ChainRpc,
    cache: &mut IndexMap<String, f64>,
    quote: &str,
) -> Result<f64, String> {
    if let Some(dec) = cache.get(quote) {
        return Ok(*dec);
    }
    let dec = rpc.erc20_decimals(quote)?;
    cache.insert(quote.to_string(), dec);
    Ok(dec)
}

pub fn fetch_quote_rate_v2(
    platform: Platform,
    rpc: &mut dyn ChainRpc,
    decimals_cache: &mut IndexMap<String, f64>,
    quote: &str,
    v2_min_wbnb_reserve: f64,
    v2_dust_downgraded: &mut i64,
    logger: &dyn Logger,
) -> Result<Option<f64>, String> {
    let pair = rpc.factory_get_pair(quote, WBNB_BSC)?;
    fetch_quote_rate_v2_after_pair(
        platform,
        rpc,
        decimals_cache,
        quote,
        pair,
        v2_min_wbnb_reserve,
        v2_dust_downgraded,
        logger,
    )
}

/// Continue V2 rate computation after `factory_get_pair` resolved (used by
/// deferred quote-fetch resumption).
pub fn fetch_quote_rate_v2_after_pair(
    platform: Platform,
    rpc: &mut dyn ChainRpc,
    decimals_cache: &mut IndexMap<String, f64>,
    quote: &str,
    pair: Option<String>,
    v2_min_wbnb_reserve: f64,
    v2_dust_downgraded: &mut i64,
    logger: &dyn Logger,
) -> Result<Option<f64>, String> {
    let pair = match pair {
        Some(p) if !p.is_empty() && p.to_lowercase() != ZERO_ADDRESS => p,
        _ => return Ok(None),
    };
    let (reserve0, reserve1) = rpc.pair_reserves(&pair)?;
    let token0 = rpc.pair_token0(&pair)?;
    let r0 = parse_biguint(&reserve0).ok_or_else(|| "invalid reserve0 bigint".to_string())?;
    let r1 = parse_biguint(&reserve1).ok_or_else(|| "invalid reserve1 bigint".to_string())?;
    if r0.is_zero() || r1.is_zero() {
        return Ok(None);
    }
    let quote_is_token0 = token0.to_lowercase() == quote;
    let wbnb_reserve = if quote_is_token0 { &reserve1 } else { &reserve0 };
    if is_dust_v2_wbnb_reserve(wbnb_reserve, v2_min_wbnb_reserve) {
        if platform == Platform::Flap {
            *v2_dust_downgraded += 1;
        }
        let human = format_ether_str(wbnb_reserve);
        logger.debug(&format!(
            "V2 pair WBNB 储备过小（灰尘池{}）: quote={} wbnbReserve={}",
            if platform == Platform::Flap {
                "挂价不可信，降级 V3"
            } else {
                "降级 V3"
            },
            quote,
            human
        ));
        return Ok(None);
    }
    let decimals = quote_decimals_of(rpc, decimals_cache, quote)?;
    v2_rate(&reserve0, &reserve1, &token0, quote, decimals)
}

pub fn fetch_quote_rate_v3(
    platform: Platform,
    rpc: &mut dyn ChainRpc,
    decimals_cache: &mut IndexMap<String, f64>,
    quote: &str,
    other: &str,
    logger: &dyn Logger,
) -> Result<Option<f64>, String> {
    let mut candidates: Vec<(String, u32, BigUint)> = Vec::new();
    for fee in V3_FEE_TIERS {
        let pool = rpc.v3_factory_get_pool(quote, other, fee)?;
        let pool = match pool {
            Some(p) if !p.is_empty() && p.to_lowercase() != ZERO_ADDRESS => p,
            _ => continue,
        };
        let liq_str = rpc.v3_liquidity(&pool)?;
        let liq = parse_biguint(&liq_str).ok_or_else(|| "invalid liquidity bigint".to_string())?;
        if !liq.is_zero() {
            candidates.push((pool, fee, liq));
        }
    }
    if candidates.is_empty() {
        return Ok(None);
    }
    // JS: candidates.sort((a,b)=> b.liq > a.liq ? 1 : b.liq < a.liq ? -1 : 0) — stable.
    candidates.sort_by(|a, b| b.2.cmp(&a.2));
    let (best_pool, best_fee, _) = match candidates.first() {
        Some(c) => c.clone(),
        None => return Ok(None),
    };
    let slot = rpc.v3_slot0_token0(&best_pool)?;
    let sqrt_price = slot.sqrt_price_x96;
    let sqrt_dec = normalize_bigint_string(&sqrt_price);
    let sqrt_b = match parse_biguint(&sqrt_dec) {
        Some(b) => b,
        None => return Ok(None),
    };
    if sqrt_b.is_zero() {
        return Ok(None);
    }
    let decimals = quote_decimals_of(rpc, decimals_cache, quote)?;
    let rate = match v3_other_per_quote(&sqrt_dec, &slot.token0, quote, decimals) {
        Some(r) => r,
        None => return Ok(None),
    };
    if platform == Platform::Flap {
        let src = if other == USDT_BSC {
            "USDT 中转"
        } else {
            "WBNB"
        };
        logger.info(&format!(
            "quote 汇率源=PCS V3 {}: quote={} pool={} fee={} rate(other)={}",
            src,
            quote,
            best_pool,
            best_fee,
            jsnum::number_to_string(rate)
        ));
    }
    Ok(Some(rate))
}

pub fn fetch_quote_rate_multihop(
    rpc: &mut dyn ChainRpc,
    decimals_cache: &mut IndexMap<String, f64>,
    quote: &str,
) -> Option<f64> {
    let decimals = match quote_decimals_of(rpc, decimals_cache, quote) {
        Ok(d) => d,
        Err(_) => return None,
    };
    let one_quote = mul_pow10(&BigUint::from_u64(1), decimals)?;
    let one_quote_dec = one_quote.to_decimal_string();
    let path = vec![quote.to_string(), WBNB_BSC.to_string()];
    let amounts = match rpc.router_get_amounts_out(&one_quote_dec, &path) {
        Ok(a) => a,
        Err(_) => return None,
    };
    if amounts.len() < 2 {
        return None;
    }
    let last = match amounts.last() {
        Some(v) => v,
        None => return None,
    };
    multihop_rate(last)
}

/// `_fetchQuoteRateFromRpc(quote)` (FM:1511 / FL:1003).
/// FM: V2 → V3(WBNB) → if bnbUsd>0 V3(USDT)/bnbUsd → multihop → null.
/// FL: V2 → V3(WBNB) → if bnbUsd<=0 null → V3(USDT)/bnbUsd → null.
///
/// WBNB special-case comparison is case-sensitive exactly like JS (OQ Q3 accepted-replicate):
/// `quote === WBNB_BSC` uses the mixed-case constant while quotes are lowercased.
pub fn fetch_quote_rate_from_rpc(
    platform: Platform,
    rpc: &mut dyn ChainRpc,
    decimals_cache: &mut IndexMap<String, f64>,
    quote: &str,
    bnb_usd: f64,
    v2_min_wbnb_reserve: f64,
    v2_dust_downgraded: &mut i64,
    logger: &dyn Logger,
) -> Result<Option<f64>, String> {
    let _ = (PCS_V2_FACTORY, PCS_V3_FACTORY);
    if platform == Platform::Fourmeme && quote == WBNB_BSC {
        return Ok(Some(1.0));
    }
    if let Some(r) = fetch_quote_rate_v2(
        platform,
        rpc,
        decimals_cache,
        quote,
        v2_min_wbnb_reserve,
        v2_dust_downgraded,
        logger,
    )? {
        return Ok(Some(r));
    }
    fetch_quote_rate_from_rpc_after_v2(platform, rpc, decimals_cache, quote, bnb_usd, logger)
}

/// V3 / multihop fallback chain after V2 returned None/no-pair.
pub fn fetch_quote_rate_from_rpc_after_v2(
    platform: Platform,
    rpc: &mut dyn ChainRpc,
    decimals_cache: &mut IndexMap<String, f64>,
    quote: &str,
    bnb_usd: f64,
    logger: &dyn Logger,
) -> Result<Option<f64>, String> {
    if let Some(r) = fetch_quote_rate_v3(
        platform,
        rpc,
        decimals_cache,
        quote,
        WBNB_BSC,
        logger,
    )? {
        return Ok(Some(r));
    }
    match platform {
        Platform::Fourmeme => {
            if bnb_usd > 0.0 {
                if let Some(usdt_per_quote) = fetch_quote_rate_v3(
                    platform,
                    rpc,
                    decimals_cache,
                    quote,
                    USDT_BSC,
                    logger,
                )? {
                    return Ok(Some(usdt_per_quote / bnb_usd));
                }
            }
            Ok(fetch_quote_rate_multihop(rpc, decimals_cache, quote))
        }
        Platform::Flap => {
            if bnb_usd <= 0.0 {
                return Ok(None);
            }
            match fetch_quote_rate_v3(
                platform,
                rpc,
                decimals_cache,
                quote,
                USDT_BSC,
                logger,
            )? {
                None => Ok(None),
                Some(usdt_per_quote) => Ok(Some(usdt_per_quote / bnb_usd)),
            }
        }
    }
}
