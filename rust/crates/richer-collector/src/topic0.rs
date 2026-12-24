//! Event signatures & topic0 constants (spec §4.1, §5.1).

use crate::abi::keccak256_hex;

pub const FM_EVENT_SIGS: [(&str, &str); 5] = [
    (
        "TokenCreate",
        "TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)",
    ),
    (
        "TokenPurchase",
        "TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)",
    ),
    (
        "TokenSale",
        "TokenSale(address,address,uint256,uint256,uint256,uint256,uint256,uint256)",
    ),
    (
        "LiquidityAdded",
        "LiquidityAdded(address,uint256,address,uint256)",
    ),
    ("TradeStop", "TradeStop(address)"),
];

pub const FL_EVENT_SIGS: [(&str, &str); 5] = [
    (
        "TokenCreated",
        "TokenCreated(uint256,address,uint256,address,string,string,string)",
    ),
    (
        "TokenBought",
        "TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)",
    ),
    (
        "TokenSold",
        "TokenSold(uint256,address,address,uint256,uint256,uint256,uint256)",
    ),
    (
        "LaunchedToDEX",
        "LaunchedToDEX(address,address,uint256,uint256)",
    ),
    ("TokenQuoteSet", "TokenQuoteSet(address,address)"),
];

pub const FL_TOKEN_SOLD_SIG: &str =
    "TokenSold(uint256,address,address,uint256,uint256,uint256,uint256)";

// FM topic0 (ethers.id verified against Node v23.4.0 baseline 093732b3)
pub const FM_TOKEN_CREATE_TOPIC0: &str =
    "0x396d5e902b675b032348d3d2e9517ee8f0c4a926603fbc075d3d282ff00cad20";
pub const FM_TOKEN_PURCHASE_TOPIC0: &str =
    "0x7db52723a3b2cdd6164364b3b766e65e540d7be48ffa89582956d8eaebe62942";
pub const FM_TOKEN_SALE_TOPIC0: &str =
    "0x0a5575b3648bae2210cee56bf33254cc1ddfbc7bf637c0af2ac18b14fb1bae19";
pub const FM_LIQUIDITY_ADDED_TOPIC0: &str =
    "0xc18aa71171b358b706fe3dd345299685ba21a5316c66ffa9e319268b033c44b0";
pub const FM_TRADE_STOP_TOPIC0: &str =
    "0x8f9ab4bd7eff0d085f91575d50cd83f97aa5258e24ded7630d4fd6739e857132";

// FL topic0
pub const FL_TOKEN_CREATED_TOPIC0: &str =
    "0x504e7f360b2e5fe33cbaaae4c593bc55305328341bf79009e43e0e3b7f699603";
pub const FL_TOKEN_BOUGHT_TOPIC0: &str =
    "0xa800a2038683844fac66747f771bfdfae862eb28b16bcfa387afa9fbacce8ff7";
pub const FL_TOKEN_SOLD_TOPIC0: &str =
    "0x03a4693e592f5e75dc7c136acb39b146d2b4966c0e509c34f362dee02b3b861a";
pub const FL_LAUNCHED_TO_DEX_TOPIC0: &str =
    "0x6e4f47630b8745b8cacbd44f42a8a33e7eea7cc08ef22fc7630f4f385784ff7d";
pub const FL_TOKEN_QUOTE_SET_TOPIC0: &str =
    "0x3ceb902d3c555c21c3415b6aa839104b18e4825b2f8324011ff979089a507a8c";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FmEvent {
    TokenCreate,
    TokenPurchase,
    TokenSale,
    LiquidityAdded,
    TradeStop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlEvent {
    TokenCreated,
    TokenBought,
    TokenSold,
    LaunchedToDex,
    TokenQuoteSet,
}

/// FM `TOPIC0_MAP` in JS Map insertion order.
pub fn fm_topic0_map() -> Vec<(String, FmEvent)> {
    vec![
        (FM_TOKEN_CREATE_TOPIC0.to_string(), FmEvent::TokenCreate),
        (FM_TOKEN_PURCHASE_TOPIC0.to_string(), FmEvent::TokenPurchase),
        (FM_TOKEN_SALE_TOPIC0.to_string(), FmEvent::TokenSale),
        (FM_LIQUIDITY_ADDED_TOPIC0.to_string(), FmEvent::LiquidityAdded),
        (FM_TRADE_STOP_TOPIC0.to_string(), FmEvent::TradeStop),
    ]
}

pub fn fm_topic0_lookup(topic0: &str) -> Option<FmEvent> {
    match topic0 {
        FM_TOKEN_CREATE_TOPIC0 => Some(FmEvent::TokenCreate),
        FM_TOKEN_PURCHASE_TOPIC0 => Some(FmEvent::TokenPurchase),
        FM_TOKEN_SALE_TOPIC0 => Some(FmEvent::TokenSale),
        FM_LIQUIDITY_ADDED_TOPIC0 => Some(FmEvent::LiquidityAdded),
        FM_TRADE_STOP_TOPIC0 => Some(FmEvent::TradeStop),
        _ => None,
    }
}

pub fn fl_topic0_lookup(topic0: &str) -> Option<FlEvent> {
    match topic0 {
        FL_TOKEN_CREATED_TOPIC0 => Some(FlEvent::TokenCreated),
        FL_TOKEN_BOUGHT_TOPIC0 => Some(FlEvent::TokenBought),
        FL_TOKEN_SOLD_TOPIC0 => Some(FlEvent::TokenSold),
        FL_LAUNCHED_TO_DEX_TOPIC0 => Some(FlEvent::LaunchedToDex),
        FL_TOKEN_QUOTE_SET_TOPIC0 => Some(FlEvent::TokenQuoteSet),
        _ => None,
    }
}

pub fn fm_whitelist_topics() -> Vec<String> {
    fm_topic0_map().into_iter().map(|(t, _)| t).collect()
}

/// FL `TOPIC0_MAP` in JS Map insertion order.
pub fn fl_whitelist_topics() -> Vec<String> {
    vec![
        FL_TOKEN_CREATED_TOPIC0.to_string(),
        FL_TOKEN_BOUGHT_TOPIC0.to_string(),
        FL_TOKEN_SOLD_TOPIC0.to_string(),
        FL_LAUNCHED_TO_DEX_TOPIC0.to_string(),
        FL_TOKEN_QUOTE_SET_TOPIC0.to_string(),
    ]
}

pub fn fm_event_name(e: FmEvent) -> &'static str {
    match e {
        FmEvent::TokenCreate => "TokenCreate",
        FmEvent::TokenPurchase => "TokenPurchase",
        FmEvent::TokenSale => "TokenSale",
        FmEvent::LiquidityAdded => "LiquidityAdded",
        FmEvent::TradeStop => "TradeStop",
    }
}

pub fn fl_event_name(e: FlEvent) -> &'static str {
    match e {
        FlEvent::TokenCreated => "TokenCreated",
        FlEvent::TokenBought => "TokenBought",
        FlEvent::TokenSold => "TokenSold",
        FlEvent::LaunchedToDex => "LaunchedToDEX",
        FlEvent::TokenQuoteSet => "TokenQuoteSet",
    }
}

/// Compute topic0 for a signature using local keccak256.
pub fn topic0_of(sig: &str) -> String {
    keccak256_hex(sig.as_bytes())
}
