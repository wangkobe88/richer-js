//! FM/FL event ABI decode & info object builders (spec §4.1, §5.1–5.2).

use serde_json::{Map, Value};

use richer_core::jsnum;

use crate::abi::{abi_decode, AbiType, AbiValue};
use crate::types::f64_json;

pub const FM_TRADE_TYPES: [AbiType; 8] = [
    AbiType::Address,
    AbiType::Address,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
];
pub const FM_CREATE_TYPES: [AbiType; 8] = [
    AbiType::Address,
    AbiType::Address,
    AbiType::Uint256,
    AbiType::String,
    AbiType::String,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
];
pub const FM_LIQ_TYPES: [AbiType; 4] = [
    AbiType::Address,
    AbiType::Uint256,
    AbiType::Address,
    AbiType::Uint256,
];
pub const FM_TRADE_STOP_TYPES: [AbiType; 1] = [AbiType::Address];

pub const FL_CREATE_TYPES: [AbiType; 7] = [
    AbiType::Uint256,
    AbiType::Address,
    AbiType::Uint256,
    AbiType::Address,
    AbiType::String,
    AbiType::String,
    AbiType::String,
];
pub const FL_TRADE_TYPES: [AbiType; 7] = [
    AbiType::Uint256,
    AbiType::Address,
    AbiType::Address,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
    AbiType::Uint256,
];
pub const FL_LAUNCH_TYPES: [AbiType; 4] = [
    AbiType::Address,
    AbiType::Address,
    AbiType::Uint256,
    AbiType::Uint256,
];
pub const FL_QUOTE_SET_TYPES: [AbiType; 2] = [AbiType::Address, AbiType::Address];

fn lower(s: &str) -> String {
    s.to_lowercase()
}

fn want_addr(v: &AbiValue) -> Result<String, String> {
    v.as_address()
        .map(lower)
        .ok_or_else(|| "invalid address value".to_string())
}

fn want_uint(v: &AbiValue) -> Result<String, String> {
    v.as_uint_dec()
        .map(|s| s.to_string())
        .ok_or_else(|| "invalid uint value".to_string())
}

fn want_string(v: &AbiValue) -> Result<String, String> {
    v.as_string()
        .map(|s| s.to_string())
        .ok_or_else(|| "invalid string value".to_string())
}

#[derive(Debug, Clone, PartialEq)]
pub struct FmTradeDecoded {
    pub token: String,
    pub trader: String,
    pub price_wei: String,
    pub token_amount_wei: String,
    pub bnb_amount_wei: String,
    pub offers_wei: String,
    pub funds_wei: String,
}

pub fn decode_fm_trade(data: &str) -> Result<FmTradeDecoded, String> {
    let d = abi_decode(&FM_TRADE_TYPES, data)?;
    Ok(FmTradeDecoded {
        token: want_addr(&d[0])?,
        trader: want_addr(&d[1])?,
        price_wei: want_uint(&d[2])?,
        token_amount_wei: want_uint(&d[3])?,
        bnb_amount_wei: want_uint(&d[4])?,
        offers_wei: want_uint(&d[6])?,
        funds_wei: want_uint(&d[7])?,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct FmLiqDecoded {
    pub token: String,
    pub offers_wei: String,
    pub quote: String,
    pub funds_wei: String,
}

pub fn decode_fm_liq(data: &str) -> Result<FmLiqDecoded, String> {
    let d = abi_decode(&FM_LIQ_TYPES, data)?;
    Ok(FmLiqDecoded {
        token: want_addr(&d[0])?,
        offers_wei: want_uint(&d[1])?,
        quote: want_addr(&d[2])?,
        funds_wei: want_uint(&d[3])?,
    })
}

pub fn decode_fm_trade_stop(data: &str) -> Result<String, String> {
    let d = abi_decode(&FM_TRADE_STOP_TYPES, data)?;
    want_addr(&d[0])
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlTradeDecoded {
    pub event_ts: String,
    pub token: String,
    pub trader: String,
    pub token_amount_wei: String,
    pub bnb_amount_wei: String,
    pub fee_wei: String,
    pub post_price_wei: String,
}

pub fn decode_fl_trade(data: &str) -> Result<FlTradeDecoded, String> {
    let d = abi_decode(&FL_TRADE_TYPES, data)?;
    Ok(FlTradeDecoded {
        event_ts: want_uint(&d[0])?,
        token: want_addr(&d[1])?,
        trader: want_addr(&d[2])?,
        token_amount_wei: want_uint(&d[3])?,
        bnb_amount_wei: want_uint(&d[4])?,
        fee_wei: want_uint(&d[5])?,
        post_price_wei: want_uint(&d[6])?,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlLaunchDecoded {
    pub token: String,
    pub pool: String,
    pub token_amount_wei: String,
    pub eth_wei: String,
}

pub fn decode_fl_launch(data: &str) -> Result<FlLaunchDecoded, String> {
    let d = abi_decode(&FL_LAUNCH_TYPES, data)?;
    Ok(FlLaunchDecoded {
        token: want_addr(&d[0])?,
        pool: want_addr(&d[1])?,
        token_amount_wei: want_uint(&d[2])?,
        eth_wei: want_uint(&d[3])?,
    })
}

pub fn decode_fl_quote_set(data: &str) -> Result<(String, String), String> {
    let d = abi_decode(&FL_QUOTE_SET_TYPES, data)?;
    Ok((want_addr(&d[0])?, want_addr(&d[1])?))
}

/// Decode token address for FL blind-window stash check (trade/launch).
pub fn decode_stash_token(event_is_launch: bool, data: &str) -> Option<String> {
    if event_is_launch {
        decode_fl_launch(data).ok().map(|d| d.token)
    } else {
        decode_fl_trade(data).ok().map(|d| d.token)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FmTokenCreateInfo {
    pub creator: String,
    pub token: String,
    pub request_id: String,
    pub name: String,
    pub symbol: String,
    pub total_supply: f64,
}

pub fn parse_fm_token_create_fields(data: &str) -> Result<FmTokenCreateInfo, String> {
    let d = abi_decode(&FM_CREATE_TYPES, data)?;
    let total_supply_wei = want_uint(&d[5])?;
    Ok(FmTokenCreateInfo {
        creator: want_addr(&d[0])?,
        token: want_addr(&d[1])?,
        request_id: want_uint(&d[2])?,
        name: want_string(&d[3])?,
        symbol: want_string(&d[4])?,
        total_supply: crate::types::format_ether_f64(&total_supply_wei),
    })
}

fn insert_tx_hash(m: &mut Map<String, Value>, tx_hash: Option<&str>) {
    if let Some(h) = tx_hash {
        m.insert("txHash".to_string(), Value::String(h.to_string()));
    }
}

fn insert_number(m: &mut Map<String, Value>, key: &str, v: f64) {
    m.insert(key.to_string(), f64_json(v));
}

/// `_parseTokenCreateInfo(data, blockNumber, blockTimeMs, txHash)` (FM:804-818).
pub fn parse_fm_token_create_info(
    data: &str,
    block_number: f64,
    block_time_ms: f64,
    tx_hash: Option<&str>,
) -> Result<Value, String> {
    let f = parse_fm_token_create_fields(data)?;
    let mut m = Map::new();
    m.insert("creator".to_string(), Value::String(f.creator));
    m.insert("token".to_string(), Value::String(f.token));
    m.insert("requestId".to_string(), Value::String(f.request_id));
    m.insert("name".to_string(), Value::String(f.name));
    m.insert("symbol".to_string(), Value::String(f.symbol));
    insert_number(&mut m, "totalSupply", f.total_supply);
    insert_number(&mut m, "blockNumber", block_number);
    insert_number(&mut m, "blockTimeMs", block_time_ms);
    insert_tx_hash(&mut m, tx_hash);
    Ok(Value::Object(m))
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlTokenCreatedInfo {
    pub event_ts_sec: f64,
    pub creator: String,
    pub nonce: String,
    pub token: String,
    pub name: String,
    pub symbol: String,
    pub meta: String,
    pub tax_token: bool,
}

pub fn parse_fl_token_created_fields(data: &str) -> Result<FlTokenCreatedInfo, String> {
    let d = abi_decode(&FL_CREATE_TYPES, data)?;
    let ts_str = want_uint(&d[0])?;
    let event_ts_sec = jsnum::string_to_number(&ts_str);
    let creator = want_addr(&d[1])?;
    let nonce = want_uint(&d[2])?;
    let token = want_addr(&d[3])?;
    let tax_token = token.ends_with("7777");
    Ok(FlTokenCreatedInfo {
        event_ts_sec,
        creator,
        nonce,
        token,
        name: want_string(&d[4])?,
        symbol: want_string(&d[5])?,
        meta: want_string(&d[6])?,
        tax_token,
    })
}

/// `_parseTokenCreatedInfo(data, blockNumber, blockTimeMs, txHash)` (FL:1287-1303).
pub fn parse_fl_token_created_info(
    data: &str,
    block_number: f64,
    block_time_ms: f64,
    tx_hash: Option<&str>,
) -> Result<Value, String> {
    let f = parse_fl_token_created_fields(data)?;
    let mut m = Map::new();
    insert_number(&mut m, "eventTsSec", f.event_ts_sec);
    m.insert("creator".to_string(), Value::String(f.creator));
    m.insert("nonce".to_string(), Value::String(f.nonce));
    m.insert("token".to_string(), Value::String(f.token));
    m.insert("name".to_string(), Value::String(f.name));
    m.insert("symbol".to_string(), Value::String(f.symbol));
    m.insert("meta".to_string(), Value::String(f.meta));
    m.insert("taxToken".to_string(), Value::Bool(f.tax_token));
    insert_number(&mut m, "blockNumber", block_number);
    insert_number(&mut m, "blockTimeMs", block_time_ms);
    insert_tx_hash(&mut m, tx_hash);
    Ok(Value::Object(m))
}
