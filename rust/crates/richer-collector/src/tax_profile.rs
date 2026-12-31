//! 代币税率档案链上解析（纯函数；`richer-cli token-tax-backfill` 与实时采集器共用）。
//!
//! 口径：
//! - flap: `Portal.getTokenV8Safe(token)` → buyTaxRate/sellTaxRate 已是 bps
//!   （100 = 1%），协议费固定 1% = 100 bps。
//! - four.meme: `TokenManagerHelper3.getTokenInfo(token)`（tradingFeeRate=100，
//!   /10000 = 1% = 100 bps）+ `TokenManager2._tokenInfos(token)`（template →
//!   creatorType=(t>>10)&0x3F、X Mode bit 0x10000）；creatorType 0=无税；
//!   5=TaxToken（feeRate() 已是 bps，买卖同率）；8/9=TaxToken8/9
//!   （feeRateBuy()/feeRateSell() 是百分数，×100 转 bps）。

use serde_json::{json, Value};

use crate::abi::{keccak256, word_to_decimal};

pub const FLAP_PORTAL_V8: &str = "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0";
pub const FM_HELPER3: &str = "0xF251F83e40a78868FcfA3FA4599Dad6494E46034";
pub const ZERO_ADDRESS: &str = "0x0000000000000000000000000000000000000000";
pub const FLAP_PROTOCOL_FEE_BPS: i64 = 100;

/// 4-byte function selector = keccak256(signature)[0..4].
pub fn selector4(signature: &str) -> [u8; 4] {
    let h = keccak256(signature.as_bytes());
    [h[0], h[1], h[2], h[3]]
}

pub fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    let t = s
        .strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
        .unwrap_or(s);
    if t.len() % 2 != 0 {
        return Err("hex 长度为奇数".to_string());
    }
    let bytes = t.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let hv = |b: u8| -> Result<u8, String> {
        match b {
            b'0'..=b'9' => Ok(b - b'0'),
            b'a'..=b'f' => Ok(b - b'a' + 10),
            b'A'..=b'F' => Ok(b - b'A' + 10),
            _ => Err("非法 hex 字符".to_string()),
        }
    };
    let mut i = 0;
    while i < bytes.len() {
        out.push((hv(bytes[i])? << 4) | hv(bytes[i + 1])?);
        i += 2;
    }
    Ok(out)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn addr_word(addr: &str) -> Result<[u8; 32], String> {
    let t = addr
        .strip_prefix("0x")
        .or_else(|| addr.strip_prefix("0X"))
        .unwrap_or(addr);
    if t.len() != 40 {
        return Err(format!("地址长度非法: {addr}"));
    }
    let bytes = hex_decode(t)?;
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(&bytes);
    Ok(w)
}

pub fn encode_call_addr(sel: &[u8; 4], addr: &str) -> Result<Vec<u8>, String> {
    let mut out = sel.to_vec();
    out.extend_from_slice(&addr_word(addr)?);
    Ok(out)
}

pub fn encode_call_noargs(sel: &[u8; 4]) -> Vec<u8> {
    sel.to_vec()
}

fn read_word_u64(bytes: &[u8], word_idx: usize) -> Result<u64, String> {
    let start = word_idx
        .checked_mul(32)
        .ok_or_else(|| "word 索引溢出".to_string())?;
    let end = start + 32;
    if end > bytes.len() {
        return Err(format!(
            "ABI 返回长度不足: 需要 word {}，实际 {} 字节",
            word_idx,
            bytes.len()
        ));
    }
    if bytes[start..start + 24].iter().any(|&b| b != 0) {
        return Err("uint 值超出 64 位".to_string());
    }
    let mut v = [0u8; 8];
    v.copy_from_slice(&bytes[start + 24..end]);
    Ok(u64::from_be_bytes(v))
}

fn read_word_bytes<'a>(bytes: &'a [u8], word_idx: usize) -> Result<&'a [u8], String> {
    let start = word_idx
        .checked_mul(32)
        .ok_or_else(|| "word 索引溢出".to_string())?;
    let end = start + 32;
    if end > bytes.len() {
        return Err(format!(
            "ABI 返回长度不足: 需要 word {}，实际 {} 字节",
            word_idx,
            bytes.len()
        ));
    }
    Ok(&bytes[start..end])
}

fn read_word_dec(bytes: &[u8], word_idx: usize) -> Result<String, String> {
    let w = read_word_bytes(bytes, word_idx)?;
    Ok(word_to_decimal(w))
}

fn read_word_addr(bytes: &[u8], word_idx: usize) -> Result<String, String> {
    let w = read_word_bytes(bytes, word_idx)?;
    if w[..12].iter().any(|&b| b != 0) {
        return Err("地址 word 高位非零".to_string());
    }
    Ok(format!("0x{}", hex_encode(&w[12..32])))
}

fn read_word_bool(bytes: &[u8], word_idx: usize) -> Result<bool, String> {
    match read_word_u64(bytes, word_idx)? {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err("bool word 非 0/1".to_string()),
    }
}

// ───────────────────────────── flap ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct FlapTax {
    pub status: u64,
    pub token_version: u64,
    pub quote_token: Option<String>,
    pub native_to_quote_swap_enabled: bool,
    pub extension_id: String,
    pub buy_tax_bps: i64,
    pub sell_tax_bps: i64,
    pub lp_fee_profile: i64,
    pub dex_id: i64,
    pub reserve: String,
    pub circulating_supply: String,
    pub price: String,
    pub progress: String,
}

fn dec_to_i64(s: &str, label: &str) -> Result<i64, String> {
    s.parse::<i64>()
        .map_err(|_| format!("{label} 无法转为 i64: {s}"))
}

pub fn parse_flap_v8(data: &[u8]) -> Result<FlapTax, String> {
    if data.len() < 18 * 32 {
        return Err(format!(
            "getTokenV8Safe 返回长度不足: {} 字节",
            data.len()
        ));
    }
    let status = read_word_u64(data, 0)?;
    let reserve = read_word_dec(data, 1)?;
    let circulating_supply = read_word_dec(data, 2)?;
    let price = read_word_dec(data, 3)?;
    let token_version = read_word_u64(data, 4)?;
    let quote_addr = read_word_addr(data, 9)?;
    let native_to_quote_swap_enabled = read_word_bool(data, 10)?;
    let extension_id = format!("0x{}", hex_encode(read_word_bytes(data, 11)?));
    let buy_raw = dec_to_i64(&read_word_dec(data, 12)?, "buyTaxRate")?;
    let sell_raw = dec_to_i64(&read_word_dec(data, 13)?, "sellTaxRate")?;
    let progress = read_word_dec(data, 15)?;
    let lp_fee_profile = read_word_u64(data, 16)? as i64;
    let dex_id = read_word_u64(data, 17)? as i64;
    if !(0..=10_000).contains(&buy_raw) || !(0..=10_000).contains(&sell_raw) {
        return Err(format!(
            "flap 税率越界（期望 bps 0..=10000）: buy={buy_raw} sell={sell_raw}"
        ));
    }
    let quote_token = if quote_addr.eq_ignore_ascii_case(ZERO_ADDRESS) {
        None
    } else {
        Some(quote_addr)
    };
    Ok(FlapTax {
        status,
        token_version,
        quote_token,
        native_to_quote_swap_enabled,
        extension_id,
        buy_tax_bps: buy_raw,
        sell_tax_bps: sell_raw,
        lp_fee_profile,
        dex_id,
        reserve,
        circulating_supply,
        price,
        progress,
    })
}

impl FlapTax {
    pub fn to_raw_json(&self) -> Value {
        json!({
            "call": "getTokenV8Safe",
            "status": self.status,
            "reserve": self.reserve,
            "circulatingSupply": self.circulating_supply,
            "price": self.price,
            "tokenVersion": self.token_version,
            "quoteTokenAddress": self.quote_token,
            "nativeToQuoteSwapEnabled": self.native_to_quote_swap_enabled,
            "extensionID": self.extension_id,
            "buyTaxRate": self.buy_tax_bps,
            "sellTaxRate": self.sell_tax_bps,
            "progress": self.progress,
            "lpFeeProfile": self.lp_fee_profile,
            "dexId": self.dex_id,
        })
    }
}

// ───────────────────────────── four.meme ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct HelperTokenInfo {
    pub version: String,
    pub token_manager: String,
    pub quote: String,
    pub last_price: String,
    pub trading_fee_rate: String,
    pub min_trading_fee: String,
    pub launch_time: String,
    pub offers: String,
    pub max_offers: String,
    pub funds: String,
    pub max_funds: String,
    pub liquidity_added: bool,
}

impl HelperTokenInfo {
    pub fn to_json(&self) -> Value {
        json!({
            "version": self.version,
            "tokenManager": self.token_manager,
            "quote": self.quote,
            "lastPrice": self.last_price,
            "tradingFeeRate": self.trading_fee_rate,
            "minTradingFee": self.min_trading_fee,
            "launchTime": self.launch_time,
            "offers": self.offers,
            "maxOffers": self.max_offers,
            "funds": self.funds,
            "maxFunds": self.max_funds,
            "liquidityAdded": self.liquidity_added,
        })
    }
}

pub fn parse_helper_token_info(data: &[u8]) -> Result<HelperTokenInfo, String> {
    if data.len() < 12 * 32 {
        return Err(format!(
            "getTokenInfo 返回长度不足: {} 字节",
            data.len()
        ));
    }
    Ok(HelperTokenInfo {
        version: read_word_dec(data, 0)?,
        token_manager: read_word_addr(data, 1)?,
        quote: read_word_addr(data, 2)?,
        last_price: read_word_dec(data, 3)?,
        trading_fee_rate: read_word_dec(data, 4)?,
        min_trading_fee: read_word_dec(data, 5)?,
        launch_time: read_word_dec(data, 6)?,
        offers: read_word_dec(data, 7)?,
        max_offers: read_word_dec(data, 8)?,
        funds: read_word_dec(data, 9)?,
        max_funds: read_word_dec(data, 10)?,
        liquidity_added: read_word_bool(data, 11)?,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct Tm2TokenTemplate {
    pub base: String,
    pub quote: String,
    pub template_dec: String,
    pub template_hex: String,
    pub creator_type: u64,
    pub x_mode: bool,
    pub status: String,
}

pub fn bit_of_word(word: &[u8], bit: usize) -> u64 {
    if bit >= 256 || word.len() != 32 {
        return 0;
    }
    let byte_from_end = bit / 8;
    let idx = 31 - byte_from_end;
    ((word[idx] >> (bit % 8)) & 1) as u64
}

pub fn bits_of_word(word: &[u8], start: usize, width: usize) -> u64 {
    let mut v = 0u64;
    for k in 0..width {
        v |= bit_of_word(word, start + k) << k;
    }
    v
}

pub fn parse_tm2_token_infos(data: &[u8]) -> Result<Tm2TokenTemplate, String> {
    if data.len() < 13 * 32 {
        return Err(format!("_tokenInfos 返回长度不足: {} 字节", data.len()));
    }
    let base = read_word_addr(data, 0)?;
    let quote = read_word_addr(data, 1)?;
    let tpl_word = read_word_bytes(data, 2)?;
    let template_dec = word_to_decimal(tpl_word);
    let template_hex = format!("0x{}", hex_encode(tpl_word));
    let creator_type = bits_of_word(tpl_word, 10, 6);
    let x_mode = bit_of_word(tpl_word, 16) == 1;
    Ok(Tm2TokenTemplate {
        base,
        quote,
        template_dec,
        template_hex,
        creator_type,
        x_mode,
        status: read_word_dec(data, 12)?,
    })
}

impl Tm2TokenTemplate {
    pub fn to_json(&self) -> Value {
        json!({
            "base": self.base,
            "quote": self.quote,
            "templateHex": self.template_hex,
            "creatorType": self.creator_type,
            "xMode": self.x_mode,
            "status": self.status,
        })
    }
}

pub fn parse_single_uint_dec(data: &[u8]) -> Result<String, String> {
    if data.len() < 32 {
        return Err(format!("uint 返回长度不足: {} 字节", data.len()));
    }
    read_word_dec(data, 0)
}

/// four.meme 税率归一化到 bps（见模块头注释）。
pub fn normalize_fourmeme_tax_bps(
    creator_type: u64,
    rate_call_1: &str,
    rate_call_2: Option<&str>,
) -> Result<(i64, i64), String> {
    match creator_type {
        0 => Ok((0, 0)),
        5 => {
            let r = dec_to_i64(rate_call_1, "feeRate")?;
            if !(0..=10_000).contains(&r) {
                return Err(format!("TaxToken feeRate 越界（bps 0..=10000）: {r}"));
            }
            Ok((r, r))
        }
        8 | 9 => {
            let b = dec_to_i64(rate_call_1, "feeRateBuy")?;
            let s_raw = rate_call_2.ok_or_else(|| "缺少 feeRateSell 返回".to_string())?;
            let s = dec_to_i64(s_raw, "feeRateSell")?;
            if !(0..=100).contains(&b) || !(0..=100).contains(&s) {
                return Err(format!(
                    "TaxToken8/9 税率越界（期望百分数 0..=100）: buy={b} sell={s}"
                ));
            }
            Ok((b * 100, s * 100))
        }
        other => Err(format!("未知 four.meme creatorType={other}")),
    }
}

/// 实时采集器 token_create 当场链上读取的完整税率档案（供 FA 因子 + DB 落库）。
#[derive(Debug, Clone, PartialEq)]
pub struct LiveTokenTaxProfile {
    pub buy_tax_bps: i64,
    pub sell_tax_bps: i64,
    pub is_tax_token: bool,
    pub protocol_fee_bps: Option<i64>,
    pub raw_version: Option<String>,
    pub creator_type: Option<i64>,
    pub template: Option<String>,
    pub x_mode: Option<bool>,
    pub lp_fee_profile: Option<i64>,
    pub dex_id: Option<i64>,
    pub quote_token: Option<String>,
    pub raw: Value,
}

impl LiveTokenTaxProfile {
    /// FA 税率因子 snapshot（5 键，与 `richer_fa::tax_factors::snapshot_from_tax_row` 同形状）。
    pub fn factor_snapshot(&self) -> Value {
        tax_snapshot_json(
            self.buy_tax_bps,
            self.sell_tax_bps,
            self.is_tax_token,
            self.protocol_fee_bps,
        )
    }

    /// `token_tax_profiles` upsert 行（与离线回填表结构一致；source=onchain_live）。
    pub fn db_row(
        &self,
        token_address: &str,
        platform: &str,
        observed_block: Option<u64>,
        now_iso: &str,
    ) -> Value {
        json!({
            "token_address": token_address.to_lowercase(),
            "platform": platform,
            "chain_id": 56,
            "buy_tax_bps": self.buy_tax_bps,
            "sell_tax_bps": self.sell_tax_bps,
            "is_tax_token": self.is_tax_token,
            "protocol_fee_bps": self.protocol_fee_bps,
            "raw_version": self.raw_version,
            "creator_type": self.creator_type,
            "template": self.template,
            "x_mode": self.x_mode,
            "tax_duration_sec": Value::Null,
            "tax_expires_at": Value::Null,
            "lp_fee_profile": self.lp_fee_profile,
            "dex_id": self.dex_id,
            "quote_token": self.quote_token,
            "raw": self.raw,
            "read_status": "ok",
            "read_error": Value::Null,
            "source": "onchain_live",
            "schema_version": 1,
            "observed_block": observed_block,
            "last_verified_at": now_iso,
            "updated_at": now_iso,
        })
    }
}

/// 税率 snapshot（与 `richer_fa::tax_factors::snapshot_from_tax_row` 同形状）。
pub fn tax_snapshot_json(
    buy_tax_bps: i64,
    sell_tax_bps: i64,
    is_tax_token: bool,
    protocol_fee_bps: Option<i64>,
) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("buyTaxBps".to_string(), json!(buy_tax_bps as f64));
    m.insert("sellTaxBps".to_string(), json!(sell_tax_bps as f64));
    m.insert(
        "taxRoundTripBps".to_string(),
        json!((buy_tax_bps + sell_tax_bps) as f64),
    );
    m.insert(
        "isTaxToken".to_string(),
        json!(if is_tax_token { 1.0 } else { 0.0 }),
    );
    m.insert(
        "protocolFeeBps".to_string(),
        match protocol_fee_bps {
            Some(p) => json!(p as f64),
            None => Value::Null,
        },
    );
    Value::Object(m)
}

