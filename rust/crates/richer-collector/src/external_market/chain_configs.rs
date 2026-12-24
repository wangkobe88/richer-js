//! Chain constants / event signatures / topic0 / ABI / Ankr URL resolution
//! (port of `src/collectors/external-market/chain-configs.js`, pure data/fns).

use crate::abi::keccak256_hex;

pub const PANCAKE_V2_ROUTER: &str = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
pub const PANCAKE_V2_FACTORY: &str = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
pub const WBNB: &str = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
pub const V2_QUOTE_CANDIDATES: [&str; 9] = [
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
pub const PANCAKE_V3_SWAP_ROUTER: &str = "0x1b81D678ffb9C0263b24A97847620C99d213eB14";
pub const PANCAKE_V3_FACTORY_CLASSIC: &str = "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865";
pub const PANCAKE_V3_FACTORY_ALPHA: &str = "0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7";
pub const PANCAKE_V3_FEE_TIERS: [u32; 5] = [100, 500, 2500, 5000, 10000];
pub const PANCAKE_UNIVERSAL_ROUTER: &str = "0xd9C500DfF816a1Da21A48A732d3498Bf09dc9AEB";
pub const USDT: &str = "0x55d398326f99059fF775485246999027B3197955";
pub const NATIVE_TOKEN_ADDRESS: &str = "0x0000000000000000000000000000000000000000";
pub const ZERO_ADDRESS: &str = "0x0000000000000000000000000000000000000000";

pub const V2_SWAP_SIG: &str = "Swap(address,uint256,uint256,uint256,uint256,address)";
pub const V2_SYNC_SIG: &str = "Sync(uint112,uint112)";
pub const V3_SWAP_SIG: &str = "Swap(address,address,int256,int256,uint160,uint128,int24)";
pub const V3_SWAP_EXT_SIG: &str = "Swap(address,address,int256,int256,uint160,uint128,int24,uint128,uint128)";

pub fn lc(s: &str) -> String {
    s.to_lowercase()
}

pub struct ChainConfig {
    pub key: &'static str,
    pub chain_id: u64,
    pub ankr_chain: &'static str,
    pub explorer: &'static str,
    pub native_symbol: &'static str,
    pub avg_block_time_sec: f64,
    pub wbnb: &'static str,
    pub usdt: &'static str,
    pub v2_factory: &'static str,
    pub v2_router: &'static str,
    pub v3_swap_router: &'static str,
    pub v3_factories: [&'static str; 2],
    pub v3_fee_tiers: [u32; 5],
    pub universal_router: &'static str,
    pub v2_quotes: [&'static str; 10],
    pub v3_quotes: [&'static str; 2],
}

pub const BSC: ChainConfig = ChainConfig {
    key: "bsc",
    chain_id: 56,
    ankr_chain: "bsc",
    explorer: "https://bscscan.com",
    native_symbol: "BNB",
    avg_block_time_sec: 0.45,
    wbnb: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
    usdt: "0x55d398326f99059ff775485246999027b3197955",
    v2_factory: "0xca143ce32fe78f1f7019d7d551a6402fc5350c73",
    v2_router: "0x10ed43c718714eb63d5aa57b78b54704e256024e",
    v3_swap_router: "0x1b81d678ffb9c0263b24a97847620c99d213eb14",
    v3_factories: [
        "0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865",
        "0xdb1d10011ad0ff90774d0c6bb92e5c5c8b4461f7",
    ],
    v3_fee_tiers: [100, 500, 2500, 5000, 10000],
    universal_router: "0xd9c500dff816a1da21a48a732d3498bf09dc9aeb",
    v2_quotes: [
        "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
        "0x55d398326f99059ff775485246999027b3197955",
        "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c",
        "0x7130d2a12f9bd5362f08013cd8c9bbe410505c1c",
        "0x2170ed0880ac9c78564b509826e207999377226f",
        "0xe9e7cea3dedca5984780bafc599bd69add087d56",
        "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
        "0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1",
        "0x205812cdbed920aff76c6580abd681a46d11efc7",
        "0x7138b48df7d98d7e3cc221bfe7192d0a178182d8",
    ],
    v3_quotes: [
        "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
        "0x55d398326f99059ff775485246999027b3197955",
    ],
};

pub struct Topic0 {
    pub v2_swap: String,
    pub v2_sync: String,
    pub v3_swap: String,
    pub v3_swap_ext: String,
}

pub fn topic0() -> Topic0 {
    Topic0 {
        v2_swap: keccak256_hex(V2_SWAP_SIG.as_bytes()),
        v2_sync: keccak256_hex(V2_SYNC_SIG.as_bytes()),
        v3_swap: keccak256_hex(V3_SWAP_SIG.as_bytes()),
        v3_swap_ext: keccak256_hex(V3_SWAP_EXT_SIG.as_bytes()),
    }
}

pub fn topic0_v2_swap() -> String {
    keccak256_hex(V2_SWAP_SIG.as_bytes())
}
pub fn topic0_v2_sync() -> String {
    keccak256_hex(V2_SYNC_SIG.as_bytes())
}
pub fn topic0_v3_swap() -> String {
    keccak256_hex(V3_SWAP_SIG.as_bytes())
}
pub fn topic0_v3_swap_ext() -> String {
    keccak256_hex(V3_SWAP_EXT_SIG.as_bytes())
}

pub fn topics_for_version(version: i64) -> Result<Vec<String>, String> {
    if version == 2 {
        Ok(vec![topic0_v2_swap(), topic0_v2_sync()])
    } else if version == 3 {
        Ok(vec![topic0_v3_swap(), topic0_v3_swap_ext()])
    } else {
        Err(format!("未知的池版本: {version}"))
    }
}

pub fn classify_topic0(topic0: &str) -> Option<&'static str> {
    if topic0 == topic0_v2_swap() {
        Some("v2-swap")
    } else if topic0 == topic0_v2_sync() {
        Some("v2-sync")
    } else if topic0 == topic0_v3_swap() || topic0 == topic0_v3_swap_ext() {
        Some("v3-swap")
    } else {
        None
    }
}

pub const ABI_ERC20: [&str; 3] = [
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function balanceOf(address) view returns (uint256)",
];
pub const ABI_FACTORY_V2: [&str; 1] = ["function getPair(address,address) view returns (address)"];
pub const ABI_FACTORY_V3: [&str; 1] = ["function getPool(address,address,uint24) view returns (address)"];
pub const ABI_PAIR: [&str; 3] = [
    "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
    "function token0() view returns (address)",
    "function token1() view returns (address)",
];
pub const ABI_POOL_V3: [&str; 5] = [
    "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
    "function liquidity() view returns (uint128)",
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function observations(uint256) view returns (uint32 blockTimestamp, uint56 tickCumulative, uint56 secondsPerLiquidityCumulativeX128, bool initialized)",
];

pub const SOURCES_V2_QUOTE_CANDIDATES: [&str; 9] = V2_QUOTE_CANDIDATES;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnkrUrls {
    pub ws_url: String,
    pub http_url: String,
}

/// `resolveAnkrUrls(chainCfg)` with the environment value passed explicitly
/// (assembly layer reads `ANKR_WS_URL`).
pub fn resolve_ankr_urls_from_env(chain_cfg: &ChainConfig, ankr_ws_url_env: Option<&str>) -> Result<AnkrUrls, String> {
    let ws_url = ankr_ws_url_env.unwrap_or("").trim().to_string();
    if ws_url.is_empty() {
        return Err("ANKR_WS_URL 环境变量必须设置（形如 wss://rpc.ankr.com/bsc/ws/<key>）".to_string());
    }
    let trimmed = ws_url.trim_end_matches('/');
    let key = trimmed.split('/').last().unwrap_or("");
    if key.is_empty() || key.len() < 20 {
        return Err("ANKR_WS_URL 格式不符：末段应为 Ankr API key（wss://rpc.ankr.com/<chain>/ws/<key>）".to_string());
    }
    Ok(AnkrUrls {
        http_url: format!("https://rpc.ankr.com/{}/{}", chain_cfg.ankr_chain, key),
        ws_url,
    })
}

pub fn resolve_ankr_urls(chain_cfg: &ChainConfig) -> Result<AnkrUrls, String> {
    let env_value = std::env::var("ANKR_WS_URL").ok();
    resolve_ankr_urls_from_env(chain_cfg, env_value.as_deref())
}
