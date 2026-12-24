//! Minimal strict ABI encoder/decoder for four.meme / Flap Portal / PCS V2.
//! Calldata matches ethers v6 `Interface.encodeFunctionData` (verified by
//! fixtures); selectors are computed via Keccak-256 and pinned by tests.

use crate::traders::uint::U256;
use crate::traders::util::{function_selector, get_address, to_checksum_address};

pub fn sel(signature: &str) -> [u8; 4] {
    function_selector(signature)
}

pub fn selector_buy_token_amap() -> [u8; 4] {
    sel("buyTokenAMAP(address,uint256,uint256)")
}
pub fn selector_buy_token() -> [u8; 4] {
    sel("buyToken(address,uint256,uint256)")
}
pub fn selector_sell_token_4() -> [u8; 4] {
    sel("sellToken(uint256,address,uint256,uint256)")
}
pub fn selector_sell_token_7() -> [u8; 4] {
    sel("sellToken(uint256,address,address,uint256,uint256,uint256,address)")
}
pub fn selector_approve() -> [u8; 4] {
    sel("approve(address,uint256)")
}
pub fn selector_balance_of() -> [u8; 4] {
    sel("balanceOf(address)")
}
pub fn selector_allowance() -> [u8; 4] {
    sel("allowance(address,address)")
}
pub fn selector_decimals() -> [u8; 4] {
    sel("decimals()")
}
pub fn selector_quote_exact_input() -> [u8; 4] {
    sel("quoteExactInput((address,address,uint256))")
}
pub fn selector_swap_exact_input() -> [u8; 4] {
    sel("swapExactInput((address,address,uint256,uint256,bytes))")
}
pub fn selector_get_token_v8_safe() -> [u8; 4] {
    sel("getTokenV8Safe(address)")
}
pub fn selector_swap_exact_eth_for_tokens_supporting() -> [u8; 4] {
    sel("swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)")
}
pub fn selector_swap_exact_tokens_for_eth_supporting() -> [u8; 4] {
    sel("swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)")
}
pub fn selector_get_amounts_out() -> [u8; 4] {
    sel("getAmountsOut(uint256,address[])")
}
pub fn selector_get_pair() -> [u8; 4] {
    sel("getPair(address,address)")
}
pub fn selector_get_reserves() -> [u8; 4] {
    sel("getReserves()")
}
pub fn selector_token0() -> [u8; 4] {
    sel("token0()")
}
pub fn selector_token1() -> [u8; 4] {
    sel("token1()")
}

fn address_word(addr: &str) -> Result<[u8; 32], String> {
    let normalized = get_address(addr)?;
    let body = normalized.strip_prefix("0x").unwrap_or(&normalized);
    let bytes = crate::traders::util::hex_decode(body)?;
    let mut word = [0u8; 32];
    for (i, b) in bytes.iter().take(20).enumerate() {
        if let Some(slot) = word.get_mut(12 + i) {
            *slot = *b;
        }
    }
    Ok(word)
}

fn append_selector(out: &mut Vec<u8>, selector: [u8; 4]) {
    out.extend_from_slice(&selector);
}

fn append_u256(out: &mut Vec<u8>, v: &U256) {
    out.extend_from_slice(&v.to_be_bytes_32());
}

fn append_u64(out: &mut Vec<u8>, v: u64) {
    append_u256(out, &U256::from_u64(v));
}

pub fn encode_approve(spender: &str, amount: &U256) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 64);
    append_selector(&mut out, selector_approve());
    out.extend_from_slice(&address_word(spender)?);
    append_u256(&mut out, amount);
    Ok(out)
}

pub fn encode_balance_of(owner: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 32);
    append_selector(&mut out, selector_balance_of());
    out.extend_from_slice(&address_word(owner)?);
    Ok(out)
}

pub fn encode_allowance(owner: &str, spender: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 64);
    append_selector(&mut out, selector_allowance());
    out.extend_from_slice(&address_word(owner)?);
    out.extend_from_slice(&address_word(spender)?);
    Ok(out)
}

pub fn encode_decimals() -> Vec<u8> {
    selector_decimals().to_vec()
}

pub fn encode_buy_token_amap(
    token_address: &str,
    funds: &U256,
    min_amount: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 96);
    append_selector(&mut out, selector_buy_token_amap());
    out.extend_from_slice(&address_word(token_address)?);
    append_u256(&mut out, funds);
    append_u256(&mut out, min_amount);
    Ok(out)
}

pub fn encode_buy_token(
    token_address: &str,
    amount: &U256,
    max_funds: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 96);
    append_selector(&mut out, selector_buy_token());
    out.extend_from_slice(&address_word(token_address)?);
    append_u256(&mut out, amount);
    append_u256(&mut out, max_funds);
    Ok(out)
}

pub fn encode_sell_token_4(
    origin: &U256,
    token_address: &str,
    amount: &U256,
    min_funds: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 128);
    append_selector(&mut out, selector_sell_token_4());
    append_u256(&mut out, origin);
    out.extend_from_slice(&address_word(token_address)?);
    append_u256(&mut out, amount);
    append_u256(&mut out, min_funds);
    Ok(out)
}

pub fn encode_sell_token_7(
    origin: &U256,
    token_address: &str,
    from: &str,
    amount: &U256,
    min_funds: &U256,
    fee_rate: &U256,
    fee_recipient: &str,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 224);
    append_selector(&mut out, selector_sell_token_7());
    append_u256(&mut out, origin);
    out.extend_from_slice(&address_word(token_address)?);
    out.extend_from_slice(&address_word(from)?);
    append_u256(&mut out, amount);
    append_u256(&mut out, min_funds);
    append_u256(&mut out, fee_rate);
    out.extend_from_slice(&address_word(fee_recipient)?);
    Ok(out)
}

pub fn encode_quote_exact_input(
    input_token: &str,
    output_token: &str,
    input_amount: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 96);
    append_selector(&mut out, selector_quote_exact_input());
    out.extend_from_slice(&address_word(input_token)?);
    out.extend_from_slice(&address_word(output_token)?);
    append_u256(&mut out, input_amount);
    Ok(out)
}

pub fn encode_swap_exact_input(
    input_token: &str,
    output_token: &str,
    input_amount: &U256,
    min_output_amount: &U256,
    permit_data: &[u8],
) -> Result<Vec<u8>, String> {
    // swapExactInput((address,address,uint256,uint256,bytes)):
    // head: offset 0x20 to tuple; tuple head: 4 static words + offset 0xa0
    // to bytes; bytes: length + padded data.
    let mut out = Vec::new();
    append_selector(&mut out, selector_swap_exact_input());
    append_u64(&mut out, 32); // outer tuple offset
    out.extend_from_slice(&address_word(input_token)?);
    out.extend_from_slice(&address_word(output_token)?);
    append_u256(&mut out, input_amount);
    append_u256(&mut out, min_output_amount);
    append_u64(&mut out, 160); // 5 * 32 bytes relative to tuple start
    append_u64(&mut out, permit_data.len() as u64);
    out.extend_from_slice(permit_data);
    let pad = (32 - (permit_data.len() % 32)) % 32;
    for _ in 0..pad {
        out.push(0);
    }
    Ok(out)
}

pub fn encode_get_token_v8_safe(token_address: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 32);
    append_selector(&mut out, selector_get_token_v8_safe());
    out.extend_from_slice(&address_word(token_address)?);
    Ok(out)
}

fn encode_address_array(out: &mut Vec<u8>, path: &[String]) -> Result<(), String> {
    append_u64(out, path.len() as u64);
    for addr in path {
        out.extend_from_slice(&address_word(addr)?);
    }
    Ok(())
}

pub fn encode_swap_exact_eth_for_tokens(
    amount_out_min: &U256,
    path: &[String],
    to: &str,
    deadline: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    append_selector(
        &mut out,
        sel("swapExactETHForTokens(uint256,address[],address,uint256)"),
    );
    append_u256(&mut out, amount_out_min);
    append_u64(&mut out, 128);
    out.extend_from_slice(&address_word(to)?);
    append_u256(&mut out, deadline);
    encode_address_array(&mut out, path)?;
    Ok(out)
}

pub fn encode_swap_exact_eth_for_tokens_supporting(
    amount_out_min: &U256,
    path: &[String],
    to: &str,
    deadline: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    append_selector(&mut out, selector_swap_exact_eth_for_tokens_supporting());
    append_u256(&mut out, amount_out_min);
    append_u64(&mut out, 128); // offset of path (after 4 head words)
    out.extend_from_slice(&address_word(to)?);
    append_u256(&mut out, deadline);
    encode_address_array(&mut out, path)?;
    Ok(out)
}

pub fn encode_swap_exact_tokens_for_eth_supporting(
    amount_in: &U256,
    amount_out_min: &U256,
    path: &[String],
    to: &str,
    deadline: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    append_selector(&mut out, selector_swap_exact_tokens_for_eth_supporting());
    append_u256(&mut out, amount_in);
    append_u256(&mut out, amount_out_min);
    append_u64(&mut out, 160); // 5 head words
    out.extend_from_slice(&address_word(to)?);
    append_u256(&mut out, deadline);
    encode_address_array(&mut out, path)?;
    Ok(out)
}

pub fn encode_swap_exact_tokens_for_eth(
    amount_in: &U256,
    amount_out_min: &U256,
    path: &[String],
    to: &str,
    deadline: &U256,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    append_selector(
        &mut out,
        sel("swapExactTokensForETH(uint256,uint256,address[],address,uint256)"),
    );
    append_u256(&mut out, amount_in);
    append_u256(&mut out, amount_out_min);
    append_u64(&mut out, 160);
    out.extend_from_slice(&address_word(to)?);
    append_u256(&mut out, deadline);
    encode_address_array(&mut out, path)?;
    Ok(out)
}

pub fn encode_get_amounts_out(amount_in: &U256, path: &[String]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    append_selector(&mut out, selector_get_amounts_out());
    append_u256(&mut out, amount_in);
    append_u64(&mut out, 64);
    encode_address_array(&mut out, path)?;
    Ok(out)
}

pub fn encode_get_pair(a: &str, b: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(4 + 64);
    append_selector(&mut out, selector_get_pair());
    out.extend_from_slice(&address_word(a)?);
    out.extend_from_slice(&address_word(b)?);
    Ok(out)
}

pub fn encode_get_reserves() -> Vec<u8> {
    selector_get_reserves().to_vec()
}
pub fn encode_token0() -> Vec<u8> {
    selector_token0().to_vec()
}
pub fn encode_token1() -> Vec<u8> {
    selector_token1().to_vec()
}

// ───────────────────────────── decoding ─────────────────────────────

fn word_at(data: &[u8], index: usize) -> Option<&[u8]> {
    let start = index.checked_mul(32)?;
    data.get(start..start + 32)
}

pub fn decode_u256_at(data: &[u8], index: usize) -> Result<U256, String> {
    let w = word_at(data, index).ok_or_else(|| "ABI data too short".to_string())?;
    U256::from_be_bytes_32(w).ok_or_else(|| "ABI word invalid".to_string())
}

pub fn decode_uint_at(data: &[u8], index: usize) -> Result<U256, String> {
    decode_u256_at(data, index)
}

pub fn decode_u8_at(data: &[u8], index: usize) -> Result<u8, String> {
    let v = decode_u256_at(data, index)?;
    Ok((v.0[0] & 0xff) as u8)
}

pub fn decode_bool_at(data: &[u8], index: usize) -> Result<bool, String> {
    let v = decode_u256_at(data, index)?;
    Ok(!v.is_zero())
}

pub fn decode_address_at(data: &[u8], index: usize) -> Result<String, String> {
    let w = word_at(data, index).ok_or_else(|| "ABI data too short".to_string())?;
    let addr_bytes = w.get(12..32).ok_or_else(|| "ABI address invalid".to_string())?;
    let lower = format!("0x{}", crate::traders::util::hex_encode_lower(addr_bytes));
    Ok(to_checksum_address(&lower))
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TokenV8State {
    pub status: u8,
    pub reserve: U256,
    pub circulating_supply: U256,
    pub price: U256,
    pub token_version: u8,
    pub r: U256,
    pub h: U256,
    pub k: U256,
    pub dex_supply_thresh: U256,
    pub quote_token_address: String,
    pub native_to_quote_swap_enabled: bool,
    pub extension_id: U256,
    pub buy_tax_rate: U256,
    pub sell_tax_rate: U256,
    pub pool: String,
    pub progress: U256,
    pub lp_fee_profile: u8,
    pub dex_id: u8,
}

impl TokenV8State {
    pub fn decode(data: &[u8]) -> Result<Self, String> {
        if data.len() < 18 * 32 {
            return Err("ABI data too short".to_string());
        }
        Ok(Self {
            status: decode_u8_at(data, 0)?,
            reserve: decode_u256_at(data, 1)?,
            circulating_supply: decode_u256_at(data, 2)?,
            price: decode_u256_at(data, 3)?,
            token_version: decode_u8_at(data, 4)?,
            r: decode_u256_at(data, 5)?,
            h: decode_u256_at(data, 6)?,
            k: decode_u256_at(data, 7)?,
            dex_supply_thresh: decode_u256_at(data, 8)?,
            quote_token_address: decode_address_at(data, 9)?,
            native_to_quote_swap_enabled: decode_bool_at(data, 10)?,
            extension_id: decode_u256_at(data, 11)?,
            buy_tax_rate: decode_u256_at(data, 12)?,
            sell_tax_rate: decode_u256_at(data, 13)?,
            pool: decode_address_at(data, 14)?,
            progress: decode_u256_at(data, 15)?,
            lp_fee_profile: decode_u8_at(data, 16)?,
            dex_id: decode_u8_at(data, 17)?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TryBuyQuote {
    pub token_manager: String,
    pub quote: String,
    pub estimated_amount: U256,
    pub estimated_cost: U256,
    pub estimated_fee: U256,
    pub amount_msg_value: U256,
    pub amount_approval: U256,
    pub amount_funds: U256,
}

impl TryBuyQuote {
    pub fn decode(data: &[u8]) -> Result<Self, String> {
        if data.len() < 8 * 32 {
            return Err("ABI data too short".to_string());
        }
        Ok(Self {
            token_manager: decode_address_at(data, 0)?,
            quote: decode_address_at(data, 1)?,
            estimated_amount: decode_u256_at(data, 2)?,
            estimated_cost: decode_u256_at(data, 3)?,
            estimated_fee: decode_u256_at(data, 4)?,
            amount_msg_value: decode_u256_at(data, 5)?,
            amount_approval: decode_u256_at(data, 6)?,
            amount_funds: decode_u256_at(data, 7)?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TrySellQuote {
    pub token_manager: String,
    pub quote: String,
    pub funds: U256,
    pub fee: U256,
}

impl TrySellQuote {
    pub fn decode(data: &[u8]) -> Result<Self, String> {
        if data.len() < 4 * 32 {
            return Err("ABI data too short".to_string());
        }
        Ok(Self {
            token_manager: decode_address_at(data, 0)?,
            quote: decode_address_at(data, 1)?,
            funds: decode_u256_at(data, 2)?,
            fee: decode_u256_at(data, 3)?,
        })
    }
}

/// Decode a dynamic `uint256[]` return (offset + length + elements).
pub fn decode_u256_array(data: &[u8]) -> Result<Vec<U256>, String> {
    let offset_v = decode_u256_at(data, 0)?;
    let offset = offset_v
        .as_u64()
        .ok_or_else(|| "ABI offset too large".to_string())? as usize;
    let len_word = offset / 32;
    let len_v = decode_u256_at(data, len_word)?;
    let len = len_v
        .as_u64()
        .ok_or_else(|| "ABI length too large".to_string())? as usize;
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        out.push(decode_u256_at(data, len_word + 1 + i)?);
    }
    Ok(out)
}

pub fn decode_single_u256(data: &[u8]) -> Result<U256, String> {
    decode_u256_at(data, 0)
}

pub fn decode_three_u112(data: &[u8]) -> Result<(U256, U256, u32), String> {
    let r0 = decode_u256_at(data, 0)?;
    let r1 = decode_u256_at(data, 1)?;
    let ts = decode_u256_at(data, 2)?;
    let ts32 = (ts.0[0] & 0xffff_ffff) as u32;
    Ok((r0, r1, ts32))
}

/// Decode a dynamic `string` return (single offset, then bytes).
pub fn decode_string(data: &[u8]) -> Result<String, String> {
    let offset_v = decode_u256_at(data, 0)?;
    let offset = offset_v
        .as_u64()
        .ok_or_else(|| "ABI offset too large".to_string())? as usize;
    let len_word = offset / 32;
    let len_v = decode_u256_at(data, len_word)?;
    let len = len_v
        .as_u64()
        .ok_or_else(|| "ABI length too large".to_string())? as usize;
    let start = (len_word + 1) * 32;
    let end = start.saturating_add(len);
    let bytes = data
        .get(start..end)
        .ok_or_else(|| "ABI string truncated".to_string())?;
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

/// Generic static-argument encoder for ad-hoc view calls
/// (`tryBuy`, `trySell`, `getTokenInfo`, `lastPrice`, `name`, `symbol`, ...).
#[derive(Clone, Debug)]
pub enum Arg {
    Address(String),
    Uint(U256),
}

pub fn encode_call(signature: &str, args: &[Arg]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    append_selector(&mut out, sel(signature));
    for a in args {
        match a {
            Arg::Address(addr) => out.extend_from_slice(&address_word(addr)?),
            Arg::Uint(v) => append_u256(&mut out, v),
        }
    }
    Ok(out)
}
