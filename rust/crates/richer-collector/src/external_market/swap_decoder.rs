//! Swap log decoder / price pure functions (port of
//! `src/collectors/external-market/swap-decoder.js`).
//!
//! Uses `richer_core::decimal::DECIMAL60` exclusively for human-unit prices.

use richer_core::decimal::{Decimal, DECIMAL60};
use richer_core::jsnum;
use serde_json::Value;

use super::chain_configs::classify_topic0;
use super::u256::{I256, U256};

/// Pool metadata shape shared across decoder / discovery / watcher.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PoolInfo {
    pub address: String,
    pub version: u32,
    pub token: String,
    pub quote: String,
    pub token0: String,
    pub token1: String,
    pub decimals0: u32,
    pub decimals1: u32,
    pub fee_tier: Option<u32>,
    pub reserve0: Option<U256>,
    pub reserve1: Option<U256>,
    pub sqrt_price_x96: Option<U256>,
    pub liquidity: Option<U256>,
    pub spot: Option<Decimal>,
    pub last_activity_ts: Option<i64>,
}

pub fn pow10(n: i64) -> Decimal {
    Decimal::from_i64_with(DECIMAL60, 10).pow_int(n)
}

pub fn human_raw_str(raw: &str, decimals: u32) -> Decimal {
    let d = Decimal::from_str_with(DECIMAL60, raw).unwrap_or_else(|_| Decimal::nan(DECIMAL60));
    d.div(&pow10(decimals as i64))
}

pub fn human_i256(raw: &I256, decimals: u32) -> Decimal {
    human_raw_str(&raw.to_dec_string(), decimals)
}

pub fn human_u256(raw: &U256, decimals: u32) -> Decimal {
    human_raw_str(&raw.to_dec_string(), decimals)
}

/// `topicAddress(word)`: no length validation (JS `String(word).slice(26)`).
pub fn topic_address(word: &str) -> String {
    let chars: Vec<char> = word.chars().collect();
    let tail: String = if chars.len() > 26 {
        chars[26..].iter().collect()
    } else {
        String::new()
    };
    format!("0x{}", tail.to_lowercase())
}

/// JS `String(value)` for JSON-like values plus fixture undefined marker.
pub fn js_string_value(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                jsnum::number_to_string(f)
            } else {
                n.to_string()
            }
        }
        Value::String(s) => s.clone(),
        Value::Array(a) => {
            let parts: Vec<String> = a
                .iter()
                .map(|x| match x {
                    Value::Null => String::new(),
                    _ => js_string_value(x),
                })
                .collect();
            parts.join(",")
        }
        Value::Object(m) => {
            if m.len() == 1 && m.contains_key("$jsUndefined") {
                "undefined".to_string()
            } else if m.len() == 1 && m.contains_key("$jsBigInt") {
                m.get("$jsBigInt")
                    .and_then(|x| x.as_str())
                    .unwrap_or("0")
                    .to_string()
            } else if m.len() == 1 && m.contains_key("$jsNumber") {
                m.get("$jsNumber")
                    .and_then(|x| x.as_str())
                    .unwrap_or("0")
                    .to_string()
            } else {
                "[object Object]".to_string()
            }
        }
    }
}

/// Parse a 64-hex-char word string to U256 (lowercase hex). Returns None if the
/// string is shorter than 64 chars (dataWords skips incomplete tail words).
pub fn word_to_u256(word: &str) -> Option<U256> {
    if word.len() < 64 {
        return None;
    }
    U256::from_hex_str(&word[..64])
}

/// `dataWords(data)`: lowercase, strip leading 0x, split full 64-hex words.
/// Invalid hex inside a full word mirrors BigInt('0x...') SyntaxError; we
/// surface an Err for that case.
pub fn data_words_checked(data: &str) -> Result<Vec<U256>, String> {
    let lower = data.to_lowercase();
    let hex = lower.strip_prefix("0x").unwrap_or(&lower);
    let mut out = Vec::new();
    let bytes = hex.as_bytes();
    let mut i = 0usize;
    while i + 64 <= bytes.len() {
        let word = std::str::from_utf8(&bytes[i..i + 64]).map_err(|_| "SyntaxError".to_string())?;
        match U256::from_hex_str(word) {
            Some(v) => out.push(v),
            None => return Err("SyntaxError: invalid hex word".to_string()),
        }
        i += 64;
    }
    Ok(out)
}

pub fn data_words(data: &str) -> Vec<U256> {
    data_words_checked(data).unwrap_or_default()
}

pub fn to_int256(v: U256) -> I256 {
    I256::from_u256_twos_complement(v)
}

/// JS `parseInt(text, 16)` for a single value (Number semantics).
pub fn parse_int_hex_text(text: &str) -> Option<f64> {
    let t = text.trim_matches(|c: char| {
        matches!(
            c,
            '\u{0009}' | '\u{000A}' | '\u{000B}' | '\u{000C}' | '\u{000D}' | '\u{0020}' | '\u{00A0}'
                | '\u{FEFF}' | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}'
        )
    });
    if t.is_empty() {
        return None;
    }
    let bytes = t.as_bytes();
    let mut i = 0usize;
    let mut neg = false;
    if bytes[i] == b'-' {
        neg = true;
        i += 1;
    } else if bytes[i] == b'+' {
        i += 1;
    }
    if i + 1 < bytes.len() && bytes[i] == b'0' && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X') {
        i += 2;
    }
    let start = i;
    let mut val: f64 = 0.0;
    let mut digits = 0usize;
    while i < bytes.len() {
        let d = match bytes[i] {
            b'0'..=b'9' => (bytes[i] - b'0') as f64,
            b'a'..=b'f' => (bytes[i] - b'a' + 10) as f64,
            b'A'..=b'F' => (bytes[i] - b'A' + 10) as f64,
            _ => break,
        };
        // For values within safe integer range this accumulation is exact;
        // beyond that we only need to report non-safe-integer.
        if val <= 1.0e18 {
            val = val * 16.0 + d;
        } else {
            val = val * 16.0;
        }
        digits += 1;
        i += 1;
    }
    if i == start || digits == 0 {
        return None;
    }
    Some(if neg { -val } else { val })
}

fn parse_number_field(value: &Value, name: &str) -> Result<i64, String> {
    let text = js_string_value(value);
    let parsed = match value {
        Value::String(s) => parse_int_hex_text(s),
        Value::Number(n) => {
            // parseInt(number, 16) converts the number via Number::toString
            let s = n
                .as_f64()
                .map(jsnum::number_to_string)
                .unwrap_or_else(|| n.to_string());
            parse_int_hex_text(&s)
        }
        _ => parse_int_hex_text(&text),
    };
    match parsed {
        Some(n) if n.is_finite() && n >= 0.0 && n <= 9_007_199_254_740_991.0 && n.fract() == 0.0 => {
            Ok(n as i64)
        }
        _ => Err(format!("{name} 非法: {text}")),
    }
}

pub fn parse_block_number_value(log: &Value) -> Result<i64, String> {
    match log.get("blockNumber") {
        Some(v) => parse_number_field(v, "blockNumber"),
        None => Err("blockNumber 非法: undefined".to_string()),
    }
}

pub fn parse_log_index_value(log: &Value) -> Result<i64, String> {
    match log.get("logIndex") {
        Some(v) => parse_number_field(v, "logIndex"),
        None => Err("logIndex 非法: undefined".to_string()),
    }
}

/// Low-level variant used by tests / direct callers with raw field values.
pub fn parse_block_number_raw(value: &Value) -> Result<i64, String> {
    parse_number_field(value, "blockNumber")
}

pub fn parse_log_index_raw(value: &Value) -> Result<i64, String> {
    parse_number_field(value, "logIndex")
}

pub fn classify_log_value(log: Option<&Value>) -> Option<&'static str> {
    let log = log?;
    let topics = log.get("topics")?.as_array()?;
    if topics.is_empty() {
        return None;
    }
    let first = js_string_value(&topics[0]).to_lowercase();
    classify_topic0(&first)
}

#[derive(Clone, Debug, PartialEq)]
pub struct V2SyncDecoded {
    pub reserve0: U256,
    pub reserve1: U256,
    pub block_timestamp_last: Option<f64>,
}

pub fn decode_v2_sync_data(data: &str) -> Result<V2SyncDecoded, String> {
    let w = data_words_checked(data)?;
    if w.len() < 2 {
        return Err(format!("V2 Sync data 不足 2 字: {}", w.len()));
    }
    let block_timestamp_last = if w.len() >= 3 {
        Some(w[2].to_f64())
    } else {
        None
    };
    Ok(V2SyncDecoded {
        reserve0: w[0],
        reserve1: w[1],
        block_timestamp_last,
    })
}

pub fn decode_v2_sync_log(log: &Value) -> Result<V2SyncDecoded, String> {
    let data = log.get("data").map(js_string_value).unwrap_or_else(|| "undefined".to_string());
    decode_v2_sync_data(&data)
}

#[derive(Clone, Debug, PartialEq)]
pub struct V2SwapDecoded {
    pub sender: String,
    pub recipient: String,
    pub amount0_in: U256,
    pub amount1_in: U256,
    pub amount0_out: U256,
    pub amount1_out: U256,
}

pub fn decode_v2_swap(topics: &[String], data: &str) -> Result<V2SwapDecoded, String> {
    let w = data_words_checked(data)?;
    if w.len() < 4 {
        return Err(format!("V2 Swap data 不足 4 字: {}", w.len()));
    }
    if topics.len() < 3 {
        return Err("V2 Swap topics 不足 3 项".to_string());
    }
    Ok(V2SwapDecoded {
        sender: topic_address(&topics[1]),
        recipient: topic_address(&topics[2]),
        amount0_in: w[0],
        amount1_in: w[1],
        amount0_out: w[2],
        amount1_out: w[3],
    })
}

pub fn decode_v2_swap_log(log: &Value) -> Result<V2SwapDecoded, String> {
    let topics: Vec<String> = log
        .get("topics")
        .and_then(|t| t.as_array())
        .map(|a| a.iter().map(js_string_value).collect())
        .unwrap_or_default();
    let data = log.get("data").map(js_string_value).unwrap_or_else(|| "undefined".to_string());
    decode_v2_swap(&topics, &data)
}

#[derive(Clone, Debug, PartialEq)]
pub struct V3SwapDecoded {
    pub sender: String,
    pub recipient: String,
    pub amount0: I256,
    pub amount1: I256,
    pub sqrt_price_x96: U256,
    pub liquidity: U256,
    pub tick: f64,
}

pub fn decode_v3_swap(topics: &[String], data: &str) -> Result<V3SwapDecoded, String> {
    let w = data_words_checked(data)?;
    if w.len() < 5 {
        return Err(format!("V3 Swap data 不足 5 字: {}", w.len()));
    }
    if topics.len() < 3 {
        return Err("V3 Swap topics 不足 3 项".to_string());
    }
    let tick_i = to_int256(w[4]);
    Ok(V3SwapDecoded {
        sender: topic_address(&topics[1]),
        recipient: topic_address(&topics[2]),
        amount0: to_int256(w[0]),
        amount1: to_int256(w[1]),
        sqrt_price_x96: w[2],
        liquidity: w[3],
        tick: tick_i.to_f64(),
    })
}

pub fn decode_v3_swap_log(log: &Value) -> Result<V3SwapDecoded, String> {
    let topics: Vec<String> = log
        .get("topics")
        .and_then(|t| t.as_array())
        .map(|a| a.iter().map(js_string_value).collect())
        .unwrap_or_default();
    let data = log.get("data").map(js_string_value).unwrap_or_else(|| "undefined".to_string());
    decode_v3_swap(&topics, &data)
}

pub fn token_is_0(pool: &PoolInfo) -> bool {
    pool.token0 == pool.token
}

pub fn decimals_of(pool: &PoolInfo, which: &str) -> u32 {
    let addr = if which == "token" {
        &pool.token
    } else {
        &pool.quote
    };
    if addr == &pool.token0 {
        pool.decimals0
    } else {
        pool.decimals1
    }
}

pub fn spot_from_reserves_dec(pool: &PoolInfo, reserve0: &I256, reserve1: &I256) -> Option<Decimal> {
    let r0_pos = reserve0.positive_magnitude();
    let r1_pos = reserve1.positive_magnitude();
    if r0_pos.is_zero() || r1_pos.is_zero() {
        return None;
    }
    let t0 = token_is_0(pool);
    let r_token = if t0 { r0_pos } else { r1_pos };
    let r_quote = if t0 { r1_pos } else { r0_pos };
    let quote_dec = decimals_of(pool, "quote");
    let token_dec = decimals_of(pool, "token");
    let quote_h = human_u256(&r_quote, quote_dec);
    let token_h = human_u256(&r_token, token_dec);
    Some(quote_h.div(&token_h))
}

pub fn spot_from_reserves(pool: &PoolInfo, reserve0: &U256, reserve1: &U256) -> Option<Decimal> {
    if reserve0.is_zero() || reserve1.is_zero() {
        return None;
    }
    let t0 = token_is_0(pool);
    let r_token = if t0 { *reserve0 } else { *reserve1 };
    let r_quote = if t0 { *reserve1 } else { *reserve0 };
    let quote_dec = decimals_of(pool, "quote");
    let token_dec = decimals_of(pool, "token");
    let quote_h = human_u256(&r_quote, quote_dec);
    let token_h = human_u256(&r_token, token_dec);
    Some(quote_h.div(&token_h))
}

pub fn spot_from_sqrt_price_x96(pool: &PoolInfo, sqrt_price_x96: &U256) -> Option<Decimal> {
    if sqrt_price_x96.is_zero() {
        return None;
    }
    let q192 = Decimal::from_i64_with(DECIMAL60, 2).pow_int(192);
    let sqrt_dec = Decimal::from_str_with(DECIMAL60, &sqrt_price_x96.to_dec_string())
        .unwrap_or_else(|_| Decimal::nan(DECIMAL60));
    let raw = sqrt_dec.pow_int(2).div(&q192);
    let diff = pool.decimals0 as i64 - pool.decimals1 as i64;
    let token1_per_token0 = raw.times(&pow10(diff));
    if token_is_0(pool) {
        Some(token1_per_token0)
    } else {
        Some(Decimal::from_i64_with(DECIMAL60, 1).div(&token1_per_token0))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OrientedAmounts {
    pub token_in: U256,
    pub token_out: U256,
    pub quote_in: U256,
    pub quote_out: U256,
}

pub fn orient_amounts(
    pool: &PoolInfo,
    token0_in: U256,
    token0_out: U256,
    token1_in: U256,
    token1_out: U256,
) -> OrientedAmounts {
    if token_is_0(pool) {
        OrientedAmounts {
            token_in: token0_in,
            token_out: token0_out,
            quote_in: token1_in,
            quote_out: token1_out,
        }
    } else {
        OrientedAmounts {
            token_in: token1_in,
            token_out: token1_out,
            quote_in: token0_in,
            quote_out: token0_out,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct BuiltSwap {
    pub side: &'static str,
    pub amount_token: Decimal,
    pub amount_quote: Decimal,
    pub price_quote: Option<Decimal>,
}

pub fn build_swap(pool: &PoolInfo, o: &OrientedAmounts) -> BuiltSwap {
    let side = if !o.quote_in.is_zero() { "buy" } else { "sell" };
    let token_raw = if side == "buy" { &o.token_out } else { &o.token_in };
    let quote_raw = if side == "buy" { &o.quote_in } else { &o.quote_out };
    let amount_token = human_u256(token_raw, decimals_of(pool, "token"));
    let amount_quote = human_u256(quote_raw, decimals_of(pool, "quote"));
    let price_quote = if amount_token.is_zero() {
        None
    } else {
        Some(amount_quote.div(&amount_token))
    };
    BuiltSwap {
        side,
        amount_token,
        amount_quote,
        price_quote,
    }
}

pub fn swap_from_v2(decoded: &V2SwapDecoded, pool: &PoolInfo) -> Result<BuiltSwap, String> {
    let o = orient_amounts(pool, decoded.amount0_in, decoded.amount0_out, decoded.amount1_in, decoded.amount1_out);
    let contradictory = (!o.quote_in.is_zero() && !o.quote_out.is_zero())
        || (!o.token_in.is_zero() && !o.token_out.is_zero());
    if contradictory || (o.quote_in.is_zero() && o.quote_out.is_zero()) {
        return Err("V2 Swap 数量自相矛盾（in/out 同侧非零或 quote 两侧皆 0）".to_string());
    }
    Ok(build_swap(pool, &o))
}

#[derive(Clone, Debug, PartialEq)]
pub struct BuiltV3Swap {
    pub swap: BuiltSwap,
    pub spot: Option<Decimal>,
}

pub fn swap_from_v3(decoded: &V3SwapDecoded, pool: &PoolInfo) -> Result<BuiltV3Swap, String> {
    let o = orient_amounts(
        pool,
        decoded.amount0.positive_magnitude(),
        decoded.amount0.negative_magnitude(),
        decoded.amount1.positive_magnitude(),
        decoded.amount1.negative_magnitude(),
    );
    if o.quote_in.is_zero() && o.quote_out.is_zero() {
        return Err("V3 Swap quote 两侧皆 0".to_string());
    }
    let swap = build_swap(pool, &o);
    let spot = spot_from_sqrt_price_x96(pool, &decoded.sqrt_price_x96);
    Ok(BuiltV3Swap { swap, spot })
}

pub fn format_numeric(d: Option<&Decimal>, places: i32) -> Option<String> {
    let d = d?;
    if !d.is_finite() {
        return None;
    }
    let s = d.to_fixed(places);
    let parsed = Decimal::from_str_with(DECIMAL60, &s).ok()?;
    if parsed.is_zero() {
        None
    } else {
        Some(s)
    }
}
